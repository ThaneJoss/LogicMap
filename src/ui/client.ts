import { RELATIONS } from '../analysis/relations'
import type { Edge, Graph, Sentence } from './model'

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

export async function analyzeBatch(sentences: Sentence[], start: number, count: number, key: string, signal: AbortSignal): Promise<Graph> {
  const response = await fetch('/api/analyze', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ sentences, start, count }), cache: 'no-store', credentials: 'omit', signal
  })
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = isRecord(data) && typeof data.error === 'string' ? data.error : '服务返回 ' + response.status + '，请稍后重试。'
    throw new Error(message)
  }
  if (!isRecord(data) || !Array.isArray(data.edges) || !data.edges.every(isEdge) || !isIdList(data.roots) || !isIdList(data.orphans)) {
    throw new Error('分析服务返回的关系数据格式不完整。')
  }
  return { edges: data.edges, roots: data.roots, orphans: data.orphans }
}
