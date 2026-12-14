import { element } from './model.ts'
import type { Edge, Graph, Sentence } from './model.ts'

export interface ReadingView {
  destroy?(): void
  show(id: string | null, reveal?: boolean): void
}

export interface Reading {
  sentences: Sentence[]
  sentenceById: Map<string, Sentence>
  processedIds: Set<string>
  orphans: Set<string>
  notes: Map<string, Graph['notes'][number]>
  incoming: Map<string, Edge[]>
  outgoing: Map<string, Edge[]>
  collapsed: Set<string>
  hover(id: string | null): void
  select(id: string): void
}

export function createReading(
  sentences: Sentence[], graph: Graph, processed: number,
  hover: Reading['hover'], select: Reading['select'], collapsed: Set<string>
): Reading {
  const processedIds = new Set(sentences.slice(0, processed).map(sentence => sentence.id))
  const incoming = new Map<string, Edge[]>()
  const outgoing = new Map<string, Edge[]>()
  for (const edge of graph.edges) {
    if (!processedIds.has(edge.source) || !processedIds.has(edge.target)) continue
    if (!incoming.has(edge.target)) incoming.set(edge.target, [])
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, [])
    incoming.get(edge.target)?.push(edge)
    outgoing.get(edge.source)?.push(edge)
  }
  return {
    sentences, processedIds, incoming, outgoing, collapsed, hover, select,
    sentenceById: new Map(sentences.map(sentence => [sentence.id, sentence])),
    orphans: new Set(graph.orphans),
    notes: new Map(graph.notes.map(note => [note.id, note]))
  }
}

const rootLabels = {
  guide: '行文引导', reference: '图表或公式说明', passage: '承接段落',
  conflict: '判定不一致，待核', missing: '承接对象待核', weak: '选择依据不足，待核'
}

export function rootLabel(reading: Reading, id: string) {
  if (!reading.processedIds.has(id)) return '待分析'
  const note = reading.notes.get(id)
  if (note) return rootLabels[note.kind]
  return reading.orphans.has(id) ? '承接对象待核' : '起点'
}

export function edgeLabel(edge: Edge) {
  return edge.label + (edge.typeUncertain ? '（类型待核）' : '')
}

export function sentenceButton(reading: Reading, sentence: Sentence, className: string) {
  const action = element('button', className)
  action.type = 'button'
  action.dataset.id = sentence.id
  action.addEventListener('pointermove', event => {
    // Scrolling under a stationary pointer must not replace the reader's selection.
    if (event.pointerType !== 'touch' && (event.movementX || event.movementY)) reading.hover(sentence.id)
  })
  action.addEventListener('pointerleave', () => reading.hover(null))
  action.addEventListener('focus', () => reading.hover(sentence.id))
  action.addEventListener('blur', () => reading.hover(null))
  action.addEventListener('click', () => reading.select(sentence.id))
  return action
}
