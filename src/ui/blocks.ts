import './blocks.css'
import { element } from './model'
import { groupParagraphs } from './paragraphs'
import { edgeLabel, rootLabel, sentenceButton } from './reading'
import type { Reading, ReadingView } from './reading'

interface BlockEntry {
  button: HTMLButtonElement
  block: HTMLElement
  expand: () => void
}

export function renderBlocks(host: HTMLElement, reading: Reading): ReadingView {
  const entries = new Map<string, BlockEntry>()
  const list = element('div', 'reading-blocks')
  for (const paragraph of groupParagraphs(reading.sentences)) {
    const first = paragraph[0]
    const last = paragraph[paragraph.length - 1]
    const range = first === last ? first.id : first.id + '–' + last.id
    const block = element('section', 'reading-block')
    const heading = element('button', 'block-heading')
    heading.type = 'button'
    const title = first.section || '第 ' + first.page + ' 页'
    const name = element('span', 'block-title', first.block === 'item' ? '• ' + title : title)
    name.title = title
    heading.append(name, element('span', 'block-range', range.toUpperCase()))
    const body = element('ol', 'block-body')
    body.id = 'paragraph-' + first.id
    heading.setAttribute('aria-controls', body.id)
    function setExpanded(expanded: boolean) {
      body.hidden = !expanded
      heading.setAttribute('aria-expanded', String(expanded))
      if (expanded) reading.collapsed.delete(first.id)
      else reading.collapsed.add(first.id)
    }
    setExpanded(!reading.collapsed.has(first.id))
    heading.addEventListener('click', () => setExpanded(!!body.hidden))
    const expand = () => setExpanded(true)
    for (const sentence of paragraph) {
      const row = element('li', 'block-row')
      const button = sentenceButton(reading, sentence, 'block-sentence')
      button.textContent = sentence.text
      const meta = sentenceLinks(reading, sentence.id)
      meta.id = 'links-' + sentence.id
      button.setAttribute('aria-describedby', meta.id)
      row.append(meta, button)
      body.append(row)
      entries.set(sentence.id, { button, block, expand })
    }
    block.append(heading, body)
    list.append(block)
  }
  host.replaceChildren(list)

  let current: BlockEntry | undefined
  return {
    show(id, reveal = false) {
      const next = id ? entries.get(id) : undefined
      if (reveal) next?.expand()
      if (next === current) return
      current?.button.removeAttribute('aria-current')
      current?.block.classList.remove('current-block')
      next?.button.setAttribute('aria-current', 'true')
      next?.block.classList.add('current-block')
      current = next
    }
  }
}

function sentenceLinks(reading: Reading, id: string) {
  const meta = element('div', 'block-meta')
  meta.append(element('span', 'sid', id.toUpperCase()))
  const links = element('div', 'block-links')
  meta.append(links)
  const incoming = reading.incoming.get(id)
  if (!incoming?.length) {
    links.append(element('span', reading.orphans.has(id) ? 'orphan-label' : '', rootLabel(reading, id)))
    const note = reading.notes.get(id)
    if (note?.kind === 'passage') {
      for (const source of note.sources) links.append(sourceLink(reading, source, ''))
    }
    return meta
  }
  // A conclusion can draw on several results with the same relation.
  for (const [label, edges] of Map.groupBy(incoming, edgeLabel)) {
    const group = element('span', 'block-relation')
    const review = edges.some(edge => edge.typeUncertain || edge.relation === 'gap')
    group.append(element('span', review ? 'orphan-label' : '', label))
    for (const edge of edges) group.append(sourceLink(reading, edge.source, edge.primary ? '承接' : '交叉'))
    links.append(group)
  }
  return meta
}

function sourceLink(reading: Reading, id: string, kind: string) {
  const link = element('button', 'block-source')
  link.type = 'button'
  link.dataset.source = id
  if (kind) link.append(kind + ' ')
  link.append(element('span', '', id.toUpperCase()))
  link.title = reading.sentenceById.get(id)?.text ?? ''
  link.addEventListener('click', () => reading.select(id))
  return link
}
