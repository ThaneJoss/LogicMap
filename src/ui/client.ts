import { RELATIONS } from '../analysis/relations'
import { BATCH_SIZE, fingerprint, sha256 } from '../archive/shared'
import type { Edge, Graph, Sentence } from './model'
import type { RootNote } from '../analysis/index'

export class DocumentAccessError extends Error {}
export class FileUnavailableError extends Error {}
export class LoginRequiredError extends Error {}
export class AccountKeyError extends Error {}

export interface User {
  id: string
  name: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

const sameOrigin = {
  credentials: 'same-origin', redirect: 'error', cache: 'no-store', mode: 'same-origin',
  // The Worker checks Origin. The page's no-referrer policy can turn it into "null".
  referrerPolicy: 'strict-origin'
} as const

export async function getSession(): Promise<User | null> {
  const response = await fetch('/api/auth/get-session', { ...sameOrigin, signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error('暂时无法确认登录状态。')
  const data: unknown = await response.json()
  if (data === null) return null
  if (!isRecord(data) || !isRecord(data.user) || typeof data.user.id !== 'string' || !data.user.id ||
      typeof data.user.name !== 'string') throw new Error('登录信息格式错误。')
  return { id: data.user.id, name: data.user.name }
}

export async function getAnalysisKeyState(userId: string, signal: AbortSignal) {
  const response = await fetch('/api/auth/analysis-key', {
    ...sameOrigin, headers: { 'X-LogicMap-User': userId },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])
  })
  if (response.status === 401) throw new LoginRequiredError('登录已失效或账户已切换。')
  if (!response.ok) throw new Error('暂时无法确认个人密钥状态。')
  const data: unknown = await response.json()
  const state = isRecord(data) ? data.state : null
  if (state === 'active' || state === 'missing' || state === 'exhausted' || state === 'invalid' || state === 'blocked') {
    return state
  }
  throw new Error('个人密钥状态无效。')
}

export async function signOut() {
  const response = await fetch('/api/auth/sign-out', {
    ...sameOrigin, method: 'POST', signal: AbortSignal.timeout(10000)
  })
  const data: unknown = await response.json()
  if (!response.ok || !isRecord(data) || data.success !== true) throw new Error('未能确认退出登录。')
}

function isEdge(value: unknown): value is Edge {
  return isRecord(value) && typeof value.source === 'string' && typeof value.target === 'string' &&
    typeof value.relation === 'string' && Object.hasOwn(RELATIONS, value.relation) && typeof value.label === 'string' &&
    typeof value.confidence === 'number' && typeof value.primary === 'boolean' &&
    (value.typeUncertain === undefined || typeof value.typeUncertain === 'boolean') &&
    (value.parentConfidence === undefined || typeof value.parentConfidence === 'number')
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id: unknown) => typeof id === 'string')
}

function isRootNote(value: unknown): value is RootNote {
  if (!isRecord(value) || typeof value.id !== 'string') return false
  if (value.kind === 'passage') return isIdList(value.sources) && value.sources.length >= 2 && value.sources.length <= BATCH_SIZE
  return value.kind === 'reference' || value.kind === 'guide' || value.kind === 'missing' ||
    value.kind === 'weak' || value.kind === 'conflict'
}

function parseGraph(data: unknown, sentences: readonly Sentence[], start: number, end: number): Graph {
  if (!isRecord(data) || !Array.isArray(data.edges) || !data.edges.every(isEdge) || !isIdList(data.roots) || !isIdList(data.orphans) ||
      !Array.isArray(data.notes) || !data.notes.every(isRootNote)) {
    throw new Error('分析服务返回的关系数据格式不完整。')
  }
  const order = new Map(sentences.slice(0, end).map((sentence, index) => [sentence.id, index]))
  const inBatch = (id: string) => (order.get(id) ?? -1) >= start
  const roots = new Set(data.roots)
  if (!data.notes.every(note => roots.has(note.id) && (note.kind !== 'passage' ||
      note.sources.every(source => (order.get(source) ?? end) < (order.get(note.id) ?? -1)))) ||
      !data.roots.every(inBatch) || !data.orphans.every(inBatch) ||
      !data.edges.every(edge => inBatch(edge.target) && (order.get(edge.source) ?? end) < (order.get(edge.target) ?? -1))) {
    throw new Error('分析结果与当前文稿的句子不匹配，请重新导入。')
  }
  return { edges: data.edges, roots: data.roots, orphans: data.orphans, notes: data.notes }
}

async function post(path: string, userId: string, headers: Record<string, string>, body: BodyInit | null, signal: AbortSignal) {
  const response = await fetch(path, {
    ...sameOrigin, method: 'POST', headers: { ...headers, 'X-LogicMap-User': userId }, body, signal
  })
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null)
    const message = isRecord(data) && typeof data.error === 'string' && data.error.trim()
      ? data.error : '服务返回 ' + response.status + '，请稍后重试。'
    const code = isRecord(data) ? data.code : null
    if (response.status === 401 && code === 'login_required') throw new LoginRequiredError(message)
    if (code === 'file_unavailable') throw new FileUnavailableError(message)
    if (code === 'document_access') throw new DocumentAccessError(message)
    if (code === 'key_missing' || code === 'key_exhausted' || code === 'key_invalid' || code === 'key_blocked') {
      throw new AccountKeyError(message)
    }
    throw new Error(message)
  }
  return response
}

export interface LibraryFile {
  hash: string
  name: string
  bytes: number
  uploadedAt: number
}

function isLibraryFile(value: unknown): value is LibraryFile {
  return isRecord(value) && typeof value.name === 'string' && !!value.name &&
    typeof value.hash === 'string' && /^[a-f0-9]{64}$/.test(value.hash) &&
    typeof value.bytes === 'number' && Number.isSafeInteger(value.bytes) && value.bytes > 0 &&
    typeof value.uploadedAt === 'number' && Number.isSafeInteger(value.uploadedAt)
}

export async function listDocuments(userId: string, offset: number, signal: AbortSignal) {
  const response = await post('/api/documents/list', userId, { 'X-File-Offset': String(offset) },
    null, AbortSignal.any([signal, AbortSignal.timeout(10000)]))
  const data: unknown = await response.json()
  if (!isRecord(data) || !Array.isArray(data.files) || !data.files.every(isLibraryFile) ||
      typeof data.hasMore !== 'boolean') throw new Error('文件列表格式错误。')
  return { files: data.files, hasMore: data.hasMore }
}

export async function loadArchivedPdf(userId: string, file: LibraryFile, signal: AbortSignal) {
  const response = await post('/api/documents/file', userId, { 'X-Content-SHA256': file.hash },
    null, AbortSignal.any([signal, AbortSignal.timeout(120000)]))
  const pdf = await response.arrayBuffer()
  if (pdf.byteLength !== file.bytes || await sha256(pdf) !== file.hash) {
    throw new Error('文件校验失败，请重新打开。')
  }
  signal.throwIfAborted()
  return new File([pdf], file.name, { type: 'application/pdf' })
}

export async function archiveDocument(userId: string, file: File, sentences: readonly Sentence[], signal: AbortSignal, savedHash: string | null) {
  const digest = savedHash ?? await sha256(await file.arrayBuffer())
  signal.throwIfAborted()
  const headers = {
    'X-Content-SHA256': digest,
    'X-Sentences-SHA256': await fingerprint(sentences),
    'X-Sentence-Count': String(sentences.length)
  }
  const response = savedHash
    ? await post('/api/documents/reopen', userId, headers, null, signal)
    : await post('/api/documents', userId, {
      ...headers, 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent(file.name)
    }, file, signal)
  const data: unknown = await response.json()
  if (!isRecord(data) || typeof data.token !== 'string' || !data.token.trim() ||
      typeof data.completed !== 'number' || !Number.isInteger(data.completed) || data.completed < 0 ||
      data.completed > sentences.length || (data.completed < sentences.length && data.completed % BATCH_SIZE !== 0)) {
    throw new Error('服务返回的存档进度无效。')
  }
  const graph = parseGraph(data.graph, sentences, 0, data.completed)
  return { token: data.token, completed: data.completed, graph, hash: digest }
}

export async function analyzeBatch(userId: string, sentences: readonly Sentence[], start: number, count: number, token: string, signal: AbortSignal): Promise<Graph> {
  const response = await post('/api/analyze', userId, {
    'Content-Type': 'application/json', 'X-Document-Token': token
  }, JSON.stringify({ sentences, start, count }), signal)
  return parseGraph(await response.json(), sentences, start, start + count)
}
