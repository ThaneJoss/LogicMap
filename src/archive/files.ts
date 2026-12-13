import type { D1Database } from '@cloudflare/workers-types'
import { RequestError } from '../request.ts'
import type { ArchiveBindings } from './index.ts'

export function fileName(headers: Headers) {
  const encoded = headers.get('X-File-Name')
  if (!encoded) return null
  let name: string
  try {
    name = decodeURIComponent(encoded).trim()
  } catch {
    throw new RequestError(400, '文件名编码无效。')
  }
  if (!name || name.length > 512 || /[\\/\p{Cc}\p{Bidi_Control}]/u.test(name)) {
    throw new RequestError(400, '请使用不含路径和控制字符的文件名。')
  }
  return name
}

interface FileRow {
  hash: string
  name: string | null
  bytes: number
  uploadedAt: number
}

export async function listFiles(request: Request, db: D1Database, userId: string) {
  const offset = Number(request.headers.get('X-File-Offset') ?? 0)
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RequestError(400, '文件列表位置无效。')
  const limit = 30
  // Older signed-in imports have an owner but no saved filename. Reopening a
  // document creates a restore event, not another upload or a change of order.
  const { results } = await db.prepare(`SELECT d.hash, n.name, d.bytes, MAX(v.created_at) AS uploadedAt
    FROM visits v JOIN activity a ON a.visit_id = v.id AND a.kind = 'import'
    JOIN documents d ON d.hash = v.document_hash AND d.deleting = 0
    LEFT JOIN document_names n ON n.user_id = v.user_id AND n.document_hash = d.hash
    WHERE v.user_id = ? GROUP BY d.hash ORDER BY uploadedAt DESC, MAX(a.id) DESC LIMIT ? OFFSET ?`)
    .bind(userId, limit + 1, offset).all<FileRow>()
  const files = results.slice(0, limit).map(row => ({
    ...row, name: row.name ?? '论文 ' + new Date(row.uploadedAt * 1000).toISOString().slice(0, 10) + ' · ' + row.hash.slice(0, 8) + '.pdf',
  }))
  return { files, hasMore: results.length > limit }
}

export function fileHash(headers: Headers) {
  const hash = headers.get('X-Content-SHA256') ?? ''
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new RequestError(400, '文档摘要无效。')
  return hash
}

// A restore is not an independent grant of access to the original.
export const ownedUpload = `SELECT 1 FROM visits v
  JOIN activity a ON a.visit_id = v.id AND a.kind = 'import'
  JOIN documents d ON d.hash = v.document_hash
  WHERE v.user_id = ? AND v.document_hash = ? AND d.deleting = 0 LIMIT 1`

export async function requireFile(db: D1Database, userId: string, hash: string) {
  const owned = await db.prepare(ownedUpload).bind(userId, hash).first()
  if (!owned) throw unavailable()
}

export function unavailable() {
  return new RequestError(404, '文件已删除或不可用，请重新上传。', 'file_unavailable')
}

export async function readFile(request: Request, env: ArchiveBindings, userId: string) {
  const hash = fileHash(request.headers)
  await requireFile(env.DB, userId, hash)
  const object = await env.PDFS.get(hash + '.pdf')
  if (!object) throw unavailable()
  // The same hash may now refer to another account's upload after admin deletion.
  try {
    await requireFile(env.DB, userId, hash)
  } catch (error) {
    await object.body.cancel()
    throw error
  }
  // Workers and the DOM type the end of the same stream differently. Stream it without buffering a second PDF.
  return new Response(object.body as unknown as ReadableStream<Uint8Array>, { headers: {
    'Content-Type': 'application/pdf',
    'Content-Disposition': 'attachment; filename="document.pdf"',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  } })
}
