import { proseParagraphs } from './paragraphs.ts'

export interface PaperSentence {
  id: string
  text: string
  page: number
  section?: string
  block?: 'paragraph' | 'item'
}

export interface PageFragment {
  id: string
  text: string
}

// Keep each column and page fragment separate for matching against PDF.js runs,
// even when they contribute to the same sentence.
export function segmentMarkdown(markdown: string) {
  const fragments = new Map<number, PageFragment[]>()
  const sentences: PaperSentence[] = []
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' })
  for (const paragraph of proseParagraphs(markdown)) {
    let full = ''
    const spans: { page: number; start: number; end: number }[] = []
    for (const part of paragraph.parts) {
      if (full && !/[\p{Script=Han}；]$/u.test(full)) {
        if (full.endsWith('-') && /^\p{Ll}/u.test(part.text)) {
          full = full.slice(0, -1)
          spans[spans.length - 1].end--
        } else full += ' '
      }
      const start = full.length
      full += part.text
      spans.push({ page: part.page, start, end: full.length })
    }
    let start = 0
    for (const segment of segmenter.segment(full)) {
      const end = segment.index + segment.segment.length
      const text = full.slice(start, end).trim()
      // Intl occasionally splits figure references and author abbreviations.
      if (end < full.length && /\b(?:Fig|Figs|Eq|Eqs|Sec|Ref|Refs|Dr|Prof|e\.g|i\.e)\.$/iu.test(text)) continue
      if (/\bet al\.$/iu.test(text) && /^[\d(]/u.test(full.slice(end))) continue
      if (text) {
        const id = 's' + (sentences.length + 1)
        const parts = spans.filter(span => span.end > start && span.start < end)
        const sentence: PaperSentence = { id, text, page: parts[0].page, section: paragraph.section }
        if (start === 0) sentence.block = paragraph.block
        sentences.push(sentence)
        for (const span of parts) {
          let list = fragments.get(span.page)
          if (!list) fragments.set(span.page, list = [])
          list.push({ id, text: full.slice(Math.max(start, span.start), Math.min(end, span.end)).trim() })
        }
      }
      start = end
    }
  }
  return { sentences, fragments }
}

export interface HighlightRange {
  start: number
  end: number
  id: string
}

type SourceCharacter = { item: number; start: number; end: number }

// Map normalized Unicode glyphs back to PDF.js's actual UTF-16 text spans.
// Ignoring spacing and discretionary punctuation handles soft line breaks,
// hyphenation and ligatures without guessing at page coordinates.
function fold(character: string) {
  return character.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, '')
}

export function mapPageRuns(runs: string[], fragments: PageFragment[]) {
  const coordinates: SourceCharacter[] = []
  let source = ''
  for (const [item, run] of runs.entries()) {
    let offset = 0
    for (const character of run) {
      const normalized = fold(character)
      for (let i = 0; i < normalized.length; i++) {
        coordinates.push({ item, start: offset, end: offset + character.length })
      }
      source += normalized
      offset += character.length
    }
  }

  const ranges = new Map<number, HighlightRange[]>()
  const used = new Uint8Array(source.length)
  let cursor = 0
  function locate(needle: string, after: number) {
    let pos = source.indexOf(needle, after)
    while (pos >= 0 && used.subarray(pos, pos + needle.length).includes(1)) {
      pos = source.indexOf(needle, pos + 1)
    }
    return pos
  }
  function claim(id: string, pos: number, length: number, prefix = '', suffix = '') {
    const end = pos + length
    used.fill(1, pos, end)
    for (let i = pos; i < end;) {
      const first = coordinates[i++]
      let last = first
      while (i < end && coordinates[i].item === first.item) last = coordinates[i++]
      let list = ranges.get(first.item)
      if (!list) ranges.set(first.item, list = [])
      let startOffset = first.start
      let endOffset = last.end
      if (first === coordinates[pos] && runs[first.item].slice(0, startOffset).endsWith(prefix)) {
        startOffset -= prefix.length
      }
      if (last === coordinates[end - 1] && runs[last.item].slice(endOffset).startsWith(suffix)) {
        endOffset += suffix.length
      }
      list.push({ id, start: startOffset, end: endOffset })
    }
    cursor = end
  }

  for (const fragment of fragments) {
    const needle = [...fragment.text].map(fold).join('')
    if (!needle) continue
    let pos = locate(needle, cursor)
    if (pos === -1) pos = locate(needle, 0)
    if (pos >= 0) {
      const prefix = fragment.text.match(/^[^\p{L}\p{N}\p{M}\s]+/u)?.[0]
      const suffix = fragment.text.match(/[^\p{L}\p{N}\p{M}\s]+$/u)?.[0]
      claim(fragment.id, pos, needle.length, prefix, suffix)
      continue
    }
    // PDF reading order may interleave columns. In that case link only
    // sufficiently long, unique pieces, never the nearest unrelated sentence.
    for (let start = 0; start + 10 <= needle.length;) {
      const anchor = needle.slice(start, start + 10)
      const hit = source.indexOf(anchor)
      if (hit < 0 || source.indexOf(anchor, hit + 1) >= 0 || used[hit]) { start++; continue }
      let size = 0
      while (start + size < needle.length && source[hit + size] === needle[start + size] && !used[hit + size]) size++
      if (size >= 10) claim(fragment.id, hit, size)
      start += Math.max(1, size)
    }
  }
  return ranges
}
