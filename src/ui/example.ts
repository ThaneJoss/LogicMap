import { RELATIONS } from '../analysis/relations.ts'
import type { RelationId } from '../analysis/relations.ts'
import type { Graph, Sentence } from './model'

const lines = [
  'Comparing a query with every passage makes long-document retrieval expensive.',
  'We test whether a small set of passages can preserve retrieval quality.',
  'A lightweight filter selects passages before a ranking model evaluates them.',
  'Filtering reduced median query latency from 180 to 112 milliseconds.',
  'Recall at ten stayed within one percentage point of the unfiltered baseline.',
  'Together, these results suggest that selective ranking can reduce latency while retaining relevant passages.',
  'The evaluation set contains queries in six languages.',
  'Two of those languages have fewer than one hundred labeled examples.'
]
const pairs: [number, number, RelationId, boolean][] = [
  [1, 2, 'question', true], [2, 3, 'method', true],
  [3, 4, 'consequence', true], [3, 5, 'consequence', true],
  [4, 6, 'inference', true], [5, 6, 'inference', false],
  [7, 8, 'elaboration', true]
]

export function annotateExample(sentences: Sentence[]): Graph {
  // pdf2md can fold a heading into the first sentence of its paragraph.
  const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')
  const ids = lines.map(line => sentences.find(sentence => normalize(sentence.text).includes(normalize(line)))?.id)
  const edges = pairs.flatMap(([sourceIndex, targetIndex, relation, primary]) => {
    const source = ids[sourceIndex - 1]
    const target = ids[targetIndex - 1]
    return source && target && source !== target ? [{ source, target, relation, label: RELATIONS[relation].label, primary, confidence: 1 }] : []
  })
  const hasParent = new Set(edges.filter(edge => edge.primary).map(edge => edge.target))
  return {
    edges,
    roots: sentences.filter(sentence => !hasParent.has(sentence.id)).map(sentence => sentence.id),
    notes: [],
    orphans: ids[6] ? [ids[6]] : []
  }
}

export async function exampleFile(signal: AbortSignal): Promise<File> {
  const url = new URL('./example.pdf', import.meta.url).href
  // Vite embeds small assets as data URLs. Decode them locally under a self-only CSP.
  const bytes = url.startsWith('data:')
    ? Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), char => char.charCodeAt(0))
    : await fetch(url, { signal }).then(response => {
      if (!response.ok) throw new Error('示例 PDF 读取失败。')
      return response.arrayBuffer()
    })
  return new File([bytes], 'selective-ranking.pdf', { type: 'application/pdf' })
}
