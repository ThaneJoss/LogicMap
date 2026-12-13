// pdf2md can interleave a column break with an entire figure, split a display
// equation over several blocks, or put prose after an equation in the same block.
interface Paragraph {
  parts: { page: number; text: string }[]
  section?: string
  block: 'paragraph' | 'item'
}

const sentenceEnd = /[。！？.!?][”’"')\]]*$/u
// Keep decimals and signed measurements intact. Chinese numbering need not
// be followed by whitespace.
const listMarker = /^(?:(?:\d{1,3}[.)．）]|[（(][一二三四五六七八九十\d]{1,3}[）)])(?=\s|$|\p{Script=Han})|[一二三四五六七八九十\d]{1,3}、|[•●◦▪‣]|[-*+](?=\s)(?!\s*[+\d.−]))\s*/u
const caption = /^(?:fig(?:ure)?\.?|table|图|表)\s*(?:[A-Z]?\d+(?:[.-]\d+)*[a-z]?|[IVXLCDM]+)\s*(?:[:：。]|[.—–](?=\s|$))/iu
const equationNumber = /^[,，]?\s*\(\d+[a-z]?\)$/iu
const displayMath = /^(?:\{[^}]+\}|[\p{L}\d_]+(?:\([^)]*\))?)\s*(?:=|∈|≈|≔)/u
const unfinished = /(?:\b(?:a|an|the|on|of|and|or|from|to|in|by|with|using|for|between|was|were)|[,，、])$/u
const appendixTitle = /^(?:(?:appendix|appendices|supplementary material)(?:\s+(?:[a-z]|\d+|[ivxlcdm]+))?|附录\s*(?:[a-z]|\d+|[一二三四五六七八九十]+)?)$/iu

function parseBlock(raw: string) {
  const plain = raw.replace(/\*\*|__/gu, '')
  const marker = listMarker.exec(plain)?.[0]
  const text = plain.slice(marker?.length ?? 0)
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/^\s*(?:#{1,6}\s+|>\s*)/gmu, '')
    .replace(/(?<!\w)[*_](?=\S)|(?<=\S)[*_](?!\w)|`/gu, '')
    .replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1')
    .replace(/(?<=\p{L})-\s+(?=\p{Lu})|(?<=\d)-\s+(?=\p{L})/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
  const heading = (/^#{1,6}\s/u.test(raw) || /^\*\*[^*]+\*\*$/u.test(raw)) && !sentenceEnd.test(text)
  return { text, heading, list: !!marker }
}

type Block = ReturnType<typeof parseBlock>

function labelStrength({ text, list, heading }: Block) {
  if (list || !text || caption.test(text) || sentenceEnd.test(text)) return
  if (isTableRow(text)) return 'strong'
  if (text.length > 72 || unfinished.test(text) ||
      /[:：;；-]$|^(?:(?:we|this|the|our|these|it)\b|我们|本文|本研究)/iu.test(text)) return
  const tokens = text.split(' ')
  if (tokens.length > 8) return
  if (heading) return 'strong'
  if (/\p{Script=Han}/u.test(text)) return /^\p{Script=Han}{1,4}$/u.test(text) ? 'strong' : undefined
  if (tokens.length <= 4 && tokens.every(token => /^[\p{Lu}\d.+−-]/u.test(token))) return 'strong'
  // Split words, lower-case operators and mixed-case legends need nearby
  // evidence. Length alone cannot distinguish them from column breaks.
  if (text.length > 48 || /[=∈≈≔,;:!?]|\.\s|\b(?:is|are|was|were|can|the|of|in|and|by|with|across)\b/iu.test(text)) return
  if (tokens.every(token => /^[\p{Lu}\d#.+−-]/u.test(token))) return 'strong'
  return 'weak'
}

function figureStart(blocks: Block[], end: number) {
  let start = end
  let strictStart = end
  let nextStrong = false
  let headings = 0
  for (let j = end - 1; j >= 0; j--) {
    const strength = labelStrength(blocks[j])
    if (!strength) break
    if (strength === 'strong') {
      if (blocks[j].heading) headings++
      if (j === strictStart - 1) strictStart = j
      // Start at two consecutive clear labels. Preserve a lone section
      // heading and require at least four blocks to include weaker labels.
      if (nextStrong && (!blocks[j].heading || headings > 1) && (j === strictStart || end - j >= 4)) start = j
    }
    nextStrong = strength === 'strong'
  }
  return start
}

function isTableRow(text: string) {
  const tokens = text.split(' ')
  const numbers = tokens.filter(t => /^[+-]?\d+(?:\.\d+)?%?$/u.test(t)).length
  return numbers >= 4 && numbers * 3 >= tokens.length && !sentenceEnd.test(text)
}

// A single newline also occurs inside prose. A wrapped figure number or
// measurement needs to stay in its sentence, even when followed by a period.
function splitItems(raw: string) {
  const lines = raw.trim().split('\n')
  if (lines.length === 1) return lines
  const parts: string[] = []
  let start = 0
  let listing = false
  for (const [i, line] of lines.entries()) {
    const marker = listMarker.exec(line.trimStart().replace(/\*\*|__/gu, ''))?.[0]
    if (!marker) continue
    if (i && !listing && !/[:：]\s*$/u.test(lines[i - 1]) && !/^[-*+•●◦▪‣]/u.test(marker)) continue
    if (i > start) parts.push(lines.slice(start, i).join('\n'))
    start = i
    listing = true
  }
  parts.push(lines.slice(start).join('\n'))
  return parts
}

// Use nearby captions to distinguish labels and measurements from short prose.
// A reference like "Figure 2 shows ..." is not a caption.
function pageBlocks(page: string) {
  const blocks = page.split(/\n\s*\n/u).flatMap(splitItems).map(raw => parseBlock(raw.trim())).filter(b => b.text || b.list)
  const excluded = new Set<number>()
  for (const [i, block] of blocks.entries()) {
    if (!caption.test(block.text)) continue
    excluded.add(i)
    if (/^(?:table|表)/iu.test(block.text)) {
      for (const direction of [-1, 1]) {
        for (let j = i + direction; blocks[j] && !blocks[j].list && isTableRow(blocks[j].text); j += direction) excluded.add(j)
      }
    } else {
      for (let j = figureStart(blocks, i); j < i; j++) excluded.add(j)
    }
  }
  return blocks.filter(({ text }, i) => {
    if (excluded.has(i) || /^[-*_\s]+$/u.test(text)) return false
    if (/^(?:corresponding authors?\s*[:.]|copyright\s*©|©\s*\d{4})/iu.test(text)) return false
    const margin = i === 0 || i === blocks.length - 1
    return !(margin && text.length < 160 && /^(?:\d{1,5}|.*\b(?:conference|symposium|proceedings)\b.*\d{2}\))$/iu.test(text))
  })
}

function continues(previous: string, next: string, acrossPages: boolean) {
  if (sentenceEnd.test(previous) || /[:：]$/u.test(previous)) return false
  return /[;；]$/u.test(previous) || /^\p{Ll}/u.test(next) || unfinished.test(previous) ||
    (/^\p{Script=Han}/u.test(next) && (acrossPages || /\p{Script=Han}$/u.test(previous)))
}

// Only strip the front matter at an explicit abstract heading or an affiliation
// merged with the abstract. A later section may itself discuss abstract topics.
function fromAbstract(blocks: Block[]) {
  for (const [i, block] of blocks.entries()) {
    const { text } = block
    const mark = /(?:^|\s)(Abstract|摘\s*要)(?:\s*[:：—–-]\s*|\s+|$)/iu.exec(text)
    if (mark) {
      const prefix = text.slice(0, mark.index)
      const rest = text.slice(mark.index + mark[0].length)
      const affiliation = /\(\^\d|@|\b(?:University|Institute)\b|学院|大学/u.test(prefix)
      if (affiliation || (!prefix && (!rest || /[:：—–-]/u.test(mark[0])))) {
        const body = blocks.slice(i + 1)
        if (rest) body.unshift({ text: rest, heading: false, list: false })
        return [{ text: mark[1], heading: true, list: false }, ...body]
      }
    }
    if (sentenceEnd.test(text) || /^(?:introduction|methods?|引言|绪论)$/iu.test(text)) break
  }
  return blocks
}

// A numbered equation can share its block with the next paragraph. Keep that
// paragraph, and be conservative with values in prose such as "N = 60 patients".
function afterEquation(text: string, continuing: boolean) {
  if (!displayMath.test(text)) {
    const fragment = continuing && !sentenceEnd.test(text) && text.length < 100 && /[∑∏×÷⊕=^+−]/u.test(text)
    return fragment ? '' : text
  }
  const number = /\s\(\d+[a-z]?\)\s+(?=\p{L})/iu.exec(text)
  const formula = text.slice(0, number?.index)
  // A measurement can end a column with just one word after its value.
  if (/\d%?\s+\p{L}{2,}$/u.test(formula)) return text
  if (/[。！？!?]|\.\s|\b\p{L}{2,}\s+\p{L}{2,}\b|\p{Script=Han}{3}/u.test(formula)) return text
  if (!number) return sentenceEnd.test(text) ? text : ''
  return /[()×+−∑∈\p{Script=Greek}]/u.test(formula) ? text.slice(number.index + number[0].length) : text
}

export function proseParagraphs(markdown: string) {
  const paragraphs: Paragraph[] = []
  let section: string | undefined
  let skipSection = false
  let previous: Paragraph | undefined
  let pendingItem = false
  const pages = markdown.split(/<!--\s*PAGE_BREAK\s*-->/iu)
  for (const [index, page] of pages.entries()) {
    const blocks = pageBlocks(page)
    let inEquation = false
    for (const block of index === 0 ? fromAbstract(blocks) : blocks) {
      let { text } = block
      const item = block.list || pendingItem
      pendingItem = false
      if (!text && block.list) {
        // Some list numbers occupy their own block. A display equation can
        // also end with a separate number, which must not label the next prose.
        pendingItem = !skipSection && !inEquation
        inEquation = false
        previous = undefined
        continue
      }
      if (equationNumber.test(text)) {
        previous = undefined
        inEquation = false
        continue
      }
      const title = text.replace(/^(?:\d+|[IVX]+)\.?\s+/iu, '').replace(/[:：]$/u, '')
      if (/^(?:references|bibliography|literature cited|acknowledge?ments?|参考文献|致谢)$/iu.test(title)) {
        skipSection = true
        previous = undefined
        continue
      }
      const appendix = appendixTitle.test(title) && !unfinished.test(previous?.parts.at(-1)?.text ?? '')
      if (block.heading || appendix) skipSection = false
      if (skipSection) continue
      text = afterEquation(text, inEquation)
      inEquation = !text
      if (!text) {
        previous = undefined
        continue
      }
      if (block.heading || appendix) {
        section = text
        previous = undefined
        continue
      }
      if (item) previous = undefined
      const part = { page: index + 1, text }
      const last = previous?.parts.at(-1)
      if (previous && last && part.page - last.page <= 1 && continues(last.text, text, part.page !== last.page)) {
        previous.parts.push(part)
      } else {
        previous = { parts: [part], section, block: item ? 'item' : 'paragraph' }
        paragraphs.push(previous)
      }
    }
  }
  return paragraphs
}
