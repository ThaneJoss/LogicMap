import type { AnalysisResult, AnalysisSentence, RelationEdge } from '../analysis/index'

export type Sentence = AnalysisSentence & { page: number }
export type Edge = RelationEdge
export type Graph = Pick<AnalysisResult, 'edges' | 'roots' | 'orphans'>

export function emptyGraph(): Graph {
  return { edges: [], roots: [], orphans: [] }
}

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
