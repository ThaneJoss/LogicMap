import type { D1Database, R2Bucket, RateLimit } from '@cloudflare/workers-types'
import { analyzeSentences, DecisionsError, TAXONOMY_VERSION } from '../analysis/index.ts'
import type { AnalysisResult, AnalysisSentence, Decide, DecisionRecord } from '../analysis/index.ts'
import { RequestError } from '../request.ts'
import { fileHash, fileName, ownedUpload, requireFile, unavailable } from './files.ts'
import { BATCH_SIZE, fingerprint, hashText, sha256 } from './shared.ts'

export interface ArchiveBindings {
  DB: D1Database
  PDFS: R2Bucket
  UPLOAD_LIMIT: RateLimit
}

// Bump for changes to PDF cleanup, segmentation, model, prompt, batching or edge selection.
// A new generation invalidates old visits and batches even for identical sentence text.
const version = TAXONOMY_VERSION + '/analysis-5'
const digestPattern = /^[a-f0-9]{64}$/
const maxPdfBytes = 50 * 1024 * 1024

interface Visit {
  id: string
  document_hash: string
  sentences_hash: string
  sentence_count: number
}

interface Batch {
  start_index: number
  sentence_count: number
  graph: string
}

function activity(db: D1Database, visit: Visit, kind: 'import' | 'restore' | 'analyze' | 'reuse' | 'error',
  start: number, count: number, status = 200) {
  if (kind === 'restore') {
    return db.prepare(`INSERT INTO activity (document_hash, visit_id, kind, start_index, sentence_count, status)
      SELECT document_hash, id, 'restore', ?, ?, ? FROM visits WHERE id = ?`).bind(start, count, status, visit.id)
  }
  return db.prepare(`INSERT INTO activity (document_hash, visit_id, kind, start_index, sentence_count, status)
    VALUES (?, ?, ?, ?, ?, ?)`).bind(visit.document_hash, visit.id, kind, start, count, status)
}

function batches(db: D1Database, visit: Visit, start?: number) {
  // Keep per-question decisions private on fresh reads, cache hits and restores.
  const query = `SELECT start_index, sentence_count, json_remove(graph, '$.decisions') AS graph FROM relation_batches
    WHERE document_hash = ? AND sentences_hash = ? AND version = ?`
  const key = [visit.document_hash, visit.sentences_hash, version]
  if (start === undefined) return db.prepare(query + ' ORDER BY start_index').bind(...key)
  return db.prepare(query + ' AND start_index = ?').bind(...key, start)
}

function restore(rows: Batch[], total: number) {
  const graph: AnalysisResult = { taxonomyVersion: TAXONOMY_VERSION, edges: [], roots: [], orphans: [], notes: [] }
  let completed = 0
  for (const row of rows) {
    if (row.start_index !== completed || row.sentence_count !== Math.min(BATCH_SIZE, total - completed)) break
    const batch: AnalysisResult = JSON.parse(row.graph)
    graph.edges.push(...batch.edges)
    graph.roots.push(...batch.roots)
    graph.orphans.push(...batch.orphans)
    graph.notes.push(...batch.notes)
    completed += row.sentence_count
  }
  return { completed, graph }
}

async function savePdf({ DB: db, PDFS }: ArchiveBindings, hash: string, pdf: ArrayBuffer) {
  const key = hash + '.pdf'
  const [, state] = await db.batch([
    db.prepare('INSERT INTO documents (hash, bytes) VALUES (?, ?) ON CONFLICT(hash) DO NOTHING')
      .bind(hash, pdf.byteLength),
    db.prepare('SELECT hash FROM documents WHERE hash = ? AND deleting = 0').bind(hash),
  ])
  if (!state.results.length) throw new RequestError(409, '文件正在删除，请稍后重新导入。')
  if (await PDFS.head(key)) return

  // Exclude admin deletion during a write, including repair of a missing object.
  // A crashed Worker cannot hold the lock permanently.
  const lease = await db.prepare(`UPDATE documents SET writing_until = unixepoch() + 300
    WHERE hash = ? AND deleting = 0 AND writing_until <= unixepoch() RETURNING writing_until`)
    .bind(hash).first<number>('writing_until')
  if (!lease) throw new RequestError(409, '文件正在存档或删除，请稍后重试。')
  try {
    await PDFS.put(key, pdf, {
      onlyIf: { etagDoesNotMatch: '*' }, sha256: hash,
      httpMetadata: { contentType: 'application/pdf', contentDisposition: 'attachment', cacheControl: 'private, no-store' },
    })
  } finally {
    await db.prepare('UPDATE documents SET writing_until = 0 WHERE hash = ? AND writing_until = ?')
      .bind(hash, lease).run()
  }
}

function documentInfo(headers: Headers) {
  const hash = fileHash(headers)
  const sentencesHash = headers.get('X-Sentences-SHA256') ?? ''
  const count = Number(headers.get('X-Sentence-Count'))
  if (!digestPattern.test(sentencesHash) || !Number.isSafeInteger(count) || count < 1) {
    throw new RequestError(400, '文档摘要或句子数量无效。')
  }
  return { id: crypto.randomUUID(), document_hash: hash, sentences_hash: sentencesHash, sentence_count: count }
}

export async function reopenDocument(request: Request, env: ArchiveBindings, userId: string) {
  const visit = documentInfo(request.headers)
  await requireFile(env.DB, userId, visit.document_hash)
  if (!await env.PDFS.head(visit.document_hash + '.pdf')) throw unavailable()
  return startVisit(env.DB, userId, visit, 'restore', null)
}

export async function importDocument(request: Request, env: ArchiveBindings, userId: string) {
  const headers = request.headers
  if (headers.get('Content-Type') !== 'application/pdf' || headers.has('Content-Encoding')) {
    throw new RequestError(415, '请直接上传 PDF 文件。')
  }
  const visit = documentInfo(headers)
  const name = fileName(headers)
  const length = Number(headers.get('Content-Length'))
  if (!Number.isSafeInteger(length) || length < 1) throw new RequestError(411, '需要提供 PDF 文件长度。')
  if (length > maxPdfBytes) throw new RequestError(413, '请选择不超过 50 MiB 的 PDF 文件。')
  const limit = await env.UPLOAD_LIMIT.limit({ key: headers.get('CF-Connecting-IP') ?? 'local' })
  if (!limit.success) throw new RequestError(429, '导入过于频繁，请稍后重试。')

  // Only a verified upload grants access to the stored original.
  const pdf = await request.arrayBuffer()
  if (pdf.byteLength !== length || !new TextDecoder().decode(pdf.slice(0, 1024)).includes('%PDF-') ||
      await sha256(pdf) !== visit.document_hash) {
    throw new RequestError(400, 'PDF 文件或文件摘要校验失败。')
  }

  await savePdf(env, visit.document_hash, pdf)
  return startVisit(env.DB, userId, visit, 'import', name)
}

async function startVisit(db: D1Database, userId: string, visit: Visit, kind: 'import' | 'restore', name: string | null) {
  const { document_hash: hash, sentences_hash: sentencesHash, sentence_count: count } = visit
  const token = crypto.randomUUID()
  const rows = await batches(db, visit).all<Batch>()
  const saved = restore(rows.results, count)
  // Recheck inside the write transaction in case the PDF was deleted and re-uploaded meanwhile.
  const [created] = await db.batch([
    db.prepare(`INSERT INTO visits (id, token_hash, document_hash, sentences_hash, sentence_count, version, user_id)
      SELECT ?, ?, hash, ?, ?, ?, ? FROM documents WHERE hash = ? AND deleting = 0
        AND (? = 'import' OR EXISTS (${ownedUpload}))`)
      .bind(visit.id, await hashText(token), sentencesHash, count, version, userId, hash, kind, userId, hash),
    ...(name ? [db.prepare(`INSERT INTO document_names (user_id, document_hash, name) VALUES (?, ?, ?)
      ON CONFLICT(user_id, document_hash) DO UPDATE SET name = excluded.name`).bind(userId, hash, name)] : []),
    ...(kind === 'import' ? [activity(db, visit, 'import', 0, count)] : []),
    ...(kind === 'restore' || saved.completed ? [activity(db, visit, 'restore', 0, saved.completed)] : []),
  ])
  if (!created.meta.changes) throw unavailable()
  return { token, ...saved }
}

export async function analyzeDocument(request: Request, db: D1Database, userId: string, decide: Decide,
  { sentences, start, count }: { sentences: AnalysisSentence[]; start: number; count: number }) {
  if (start % BATCH_SIZE || count !== Math.min(BATCH_SIZE, sentences.length - start)) {
    throw new RequestError(400, '分析批次与文稿范围不符。')
  }
  const token = request.headers.get('X-Document-Token')
  const visit = token && token.length === 36 && await db.prepare(`SELECT v.id, document_hash, sentences_hash, sentence_count
    FROM visits v JOIN documents d ON d.hash = v.document_hash
    WHERE token_hash = ? AND v.user_id = ? AND version = ? AND v.created_at > unixepoch() - 86400 AND d.deleting = 0`)
    .bind(await hashText(token), userId, version).first<Visit>()
  if (!visit) throw new RequestError(403, '本次文稿访问已过期或文件已移除。', 'document_access')
  if (sentences.length !== visit.sentence_count || await fingerprint(sentences) !== visit.sentences_hash) {
    throw new RequestError(409, '句子与已存档的文稿不一致。', 'document_access')
  }

  const lookup = batches(db, visit, start)
  const cached = await lookup.first<Batch>()
  if (cached) {
    await activity(db, visit, 'reuse', start, count).run()
    return JSON.parse(cached.graph) as AnalysisResult
  }

  const decisions: DecisionRecord[] = []
  let result: AnalysisResult
  try {
    result = await analyzeSentences(sentences, decide, { start, count, signal: request.signal, decisions })
  } catch (error) {
    const status = error instanceof DecisionsError ? error.status : 502
    await activity(db, visit, 'error', start, count, status).run()
    throw error
  }

  // Save the graph and its audit entry together. If another request won the
  // race, both callers render the same persisted batch.
  const [, , stored] = await db.batch<Batch>([
    db.prepare(`INSERT INTO relation_batches
      (document_hash, sentences_hash, version, start_index, sentence_count, graph)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
      .bind(visit.document_hash, visit.sentences_hash, version, start, count, JSON.stringify({ ...result, decisions })),
    activity(db, visit, 'analyze', start, count),
    lookup,
  ])
  return JSON.parse(stored.results[0].graph) as AnalysisResult
}

// Only the account center receives these totals. No filenames, content or hashes.
export async function monthlyUsage(db: D1Database, userId: string, now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const from = start.getTime() / 1000
  const row = await db.prepare(`SELECT COUNT(*) AS imports, COUNT(DISTINCT v.document_hash) AS documents,
    (SELECT COUNT(*) FROM activity a JOIN visits v ON v.id = a.visit_id
      WHERE v.user_id = ? AND a.kind = 'analyze' AND a.created_at >= ?) AS analyzedBatches
    FROM visits v JOIN activity a ON a.visit_id = v.id AND a.kind = 'import'
    WHERE v.user_id = ? AND v.created_at >= ?`)
    .bind(userId, from, userId, from).first<{ imports: number; documents: number; analyzedBatches: number }>()
  if (!row) throw new Error('用量查询失败。')
  return { period: { start: start.toISOString(), end: now.toISOString() }, ...row }
}
