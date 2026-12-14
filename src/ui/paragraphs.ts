import type { Sentence } from './model'

// Paragraphs can continue across pages and analysis batches.
export function groupParagraphs(sentences: readonly Sentence[]): Sentence[][] {
  const groups: Sentence[][] = []
  for (const sentence of sentences) {
    const current = groups.at(-1)
    if (!current || sentence.block || sentence.section !== current[0].section) groups.push([sentence])
    else current.push(sentence)
  }
  return groups
}
