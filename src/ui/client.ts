import { RELATIONS } from '../analysis/relations'
import { BATCH_SIZE, fingerprint, sha256 } from '../archive/shared'
import type { Edge, Graph, Sentence } from './model'

export class DocumentAccessError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isEdge(value: unknown): value is Edge {
  return isRecord(value) && typeof value.source === 'string' && typeof value.target === 'string' &&
    typeof value.relation === 'string' && Object.hasOwn(RELATIONS, value.relation) && typeof value.label === 'string' &&
    typeof value.confidence === 'number' && typeof value.primary === 'boolean'
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id: unknown) => typeof id === 'string')
}

function parseGraph(data: unknown, sentences: readonly Sentence[], start: number, end: number): Graph {
  if (!isRecord(data) || !Array.isArray(data.edges) || !data.edges.every(isEdge) || !isIdList(data.roots) || !isIdList(data.orphans)) {
    throw new Error('分析服务返回的关系数据格式不完整。')
  }
  const order = new Map(sentences.slice(0, end).map((sentence, index) => [sentence.id, index]))
  const inBatch = (id: string) => (order.get(id) ?? -1) >= start
  if (!data.roots.every(inBatch) || !data.orphans.every(inBatch) ||
      !data.edges.every(edge => inBatch(edge.target) && (order.get(edge.source) ?? end) < (order.get(edge.target) ?? -1))) {
    throw new Error('分析结果与当前文稿的句子不匹配，请重新导入。')
  }
  return { edges: data.edges, roots: data.roots, orphans: data.orphans }
}

async function post(path: string, headers: Record<string, string>, body: BodyInit, signal: AbortSignal) {
  const response = await fetch(path, {
    method: 'POST', headers, body, cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
    // The Worker verifies Origin. The page-wide no-referrer policy can turn it into "null".
    mode: 'same-origin', referrerPolicy: 'strict-origin'
  })
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = isRecord(data) && typeof data.error === 'string' ? data.error : '服务返回 ' + response.status + '，请稍后重试。'
    if (isRecord(data) && data.code === 'document_access') throw new DocumentAccessError(message)
    throw new Error(message)
  }
  return data
}

export async function archiveDocument(file: File, sentences: readonly Sentence[], signal: AbortSignal) {
  const digest = await sha256(await file.arrayBuffer())
  signal.throwIfAborted()
  const data = await post('/api/documents', {
    'Content-Type': 'application/pdf',
    'X-Content-SHA256': digest,
    'X-Sentences-SHA256': await fingerprint(sentences),
    'X-Sentence-Count': String(sentences.length)
  }, file, signal)
  if (!isRecord(data) || typeof data.token !== 'string' || !data.token.trim() ||
      typeof data.completed !== 'number' || !Number.isInteger(data.completed) || data.completed < 0 ||
      data.completed > sentences.length || (data.completed < sentences.length && data.completed % BATCH_SIZE !== 0)) {
    throw new Error('服务返回的存档进度无效。')
  }
  const graph = parseGraph(data.graph, sentences, 0, data.completed)
  return { token: data.token, completed: data.completed, graph }
}

export async function analyzeBatch(sentences: readonly Sentence[], start: number, count: number, token: string, key: string, signal: AbortSignal): Promise<Graph> {
  const data = await post('/api/analyze', {
    'Content-Type': 'application/json', Authorization: 'Bearer ' + key, 'X-Document-Token': token
  }, JSON.stringify({ sentences, start, count }), signal)
  return parseGraph(data, sentences, start, start + count)
}
