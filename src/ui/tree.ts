import { element } from './model'
import { edgeLabel, rootLabel, sentenceButton } from './reading'
import type { Reading, ReadingView } from './reading'

export function renderTree(host: HTMLElement, reading: Reading): ReadingView {
  const { processedIds, orphans, outgoing, incoming, collapsed } = reading
  const buttons = new Map<string, HTMLButtonElement>()
  const rows: { id: string; item: HTMLLIElement; depth: number }[] = []
  const toggles = new Map<string, HTMLButtonElement>()
  const reflectVisibility = () => {
    let hiddenBelow: number | null = null
    for (const row of rows) {
      if (hiddenBelow !== null && row.depth <= hiddenBelow) hiddenBelow = null
      row.item.hidden = hiddenBelow !== null
      if (hiddenBelow === null && collapsed.has(row.id)) hiddenBelow = row.depth
    }
  }
  const parent = (id: string) => incoming.get(id)?.find(edge => edge.primary)
  const rootList = element('ul', 'tree')
  // Flat preorder keeps a 3000-sentence chain within browser layout and stack limits.
  const stack = [...processedIds].filter(id => !parent(id)).reverse().map(id => ({ id, depth: 0 }))
  while (stack.length) {
    const entry = stack.pop()
    if (!entry) break
    const { id, depth } = entry
    const sentence = reading.sentenceById.get(id)
    if (!sentence || buttons.has(id)) continue
    const children = (outgoing.get(id) ?? []).filter(edge => edge.primary)
    const item = element('li', 'branch depth-' + Math.min(4, depth))
    const line = element('div', 'node-row')
    const action = sentenceButton(reading, sentence, 'node')
    const meta = element('span', 'node-meta')
    const main = parent(id)
    const label = main ? main.source.toUpperCase() + ' → ' + edgeLabel(main) : rootLabel(reading, id)
    meta.append(element('span', 'sid', id.toUpperCase()), element('span', orphans.has(id) ? 'orphan-label' : '', label))
    action.append(meta, element('span', 'node-text', sentence.text))
    action.title = sentence.text
    buttons.set(id, action)
    item.append(line)
    rows.push({ id, item, depth })
    rootList.append(item)
    if (children.length) {
      const toggle = element('button', 'toggle', '⌄')
      toggle.type = 'button'
      toggle.setAttribute('aria-label', '展开或折叠 ' + id.toUpperCase() + ' 的后续分支')
      toggle.setAttribute('aria-expanded', String(!collapsed.has(id)))
      toggle.addEventListener('click', () => {
        if (collapsed.has(id)) collapsed.delete(id)
        else collapsed.add(id)
        toggle.setAttribute('aria-expanded', String(!collapsed.has(id)))
        reflectVisibility()
      })
      toggles.set(id, toggle)
      line.append(toggle, action)
      for (const edge of children.toReversed()) stack.push({ id: edge.target, depth: depth + 1 })
    } else {
      line.append(element('span', 'leaf-dot'), action)
    }
  }
  reflectVisibility()
  if (processedIds.size) host.append(rootList)
  else host.append(element('p', 'empty', '分析后可按主要承接关系查看大纲。'))
  let current: HTMLButtonElement | undefined
  return {
    show(id, reveal) {
      if (id && reveal && collapsed.size) {
        let ancestor = parent(id)?.source
        while (ancestor) {
          if (collapsed.delete(ancestor)) toggles.get(ancestor)?.setAttribute('aria-expanded', 'true')
          ancestor = parent(ancestor)?.source
        }
        reflectVisibility()
      }
      current?.removeAttribute('aria-current')
      current = id ? buttons.get(id) : undefined
      current?.setAttribute('aria-current', 'true')
    }
  }
}
