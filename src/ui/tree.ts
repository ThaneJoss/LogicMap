import { element } from './model'
import type { Edge, Graph, Sentence } from './model'

export interface TreeView {
  show(id: string | null, reveal?: boolean): void
}
export function renderTree(
  host: HTMLElement, details: HTMLElement, sentences: Sentence[], graph: Graph, processed: number,
  hover: (id: string | null) => void, select: (id: string) => void
): TreeView {
  host.replaceChildren()
  details.replaceChildren()
  const sentenceById = new Map(sentences.map(s => [s.id, s]))
  const done = sentences.slice(0, processed)
  const orphans = new Set(graph.orphans)
  const notes = new Map(graph.notes.map(note => [note.id, note]))
  const rootLabels = {
    guide: '行文引导', reference: '图表或公式说明', passage: '承接段落',
    conflict: '判定不一致，待核', missing: '承接对象待核', weak: '选择依据不足，待核'
  }
  const edgeLabel = (edge: Edge) => edge.label + (edge.typeUncertain ? '（类型待核）' : '')
  const incoming = new Map<string, Edge[]>()
  const outgoing = new Map<string, Edge[]>()
  const parents = new Map<string, string>()
  for (const edge of graph.edges) {
    if (!sentenceById.has(edge.source) || !sentenceById.has(edge.target)) continue
    if (!incoming.has(edge.target)) incoming.set(edge.target, [])
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, [])
    incoming.get(edge.target)?.push(edge)
    outgoing.get(edge.source)?.push(edge)
    if (edge.primary) parents.set(edge.target, edge.source)
  }

  const buttons = new Map<string, HTMLButtonElement>()
  const rows: { sentence: Sentence; item: HTMLLIElement; depth: number }[] = []
  const toggles = new Map<string, HTMLButtonElement>()
  const collapsed = new Set<string>()
  const reflectVisibility = () => {
    let hiddenBelow: number | null = null
    for (const row of rows) {
      if (hiddenBelow !== null && row.depth <= hiddenBelow) hiddenBelow = null
      row.item.hidden = hiddenBelow !== null
      if (hiddenBelow === null && collapsed.has(row.sentence.id)) hiddenBelow = row.depth
    }
  }
  const visited = new Set<string>()
  const processedIds = new Set(done.map(s => s.id))
  const rootList = element('ul', 'tree')
  const contextLinks = (edges: Edge[], direction: 'source' | 'target') => {
    const fragment = document.createDocumentFragment()
    for (const edge of edges) {
      const next = sentenceById.get(edge[direction])
      if (!next) continue
      const action = element('button', 'context-link')
      action.type = 'button'
      action.append(element('span', 'sid', next.id.toUpperCase()), element('span', '', (edge.primary ? '' : '交叉联系 · ') + edgeLabel(edge)), element('span', 'excerpt', next.text))
      action.addEventListener('click', () => select(next.id))
      fragment.append(action)
    }
    return fragment
  }

  // Flat preorder keeps a 3000-sentence chain within browser layout and stack limits.
  const stack = done.filter(s => !parents.has(s.id)).reverse().map(sentence => {
    const note = notes.get(sentence.id)
    const label = note ? rootLabels[note.kind] : orphans.has(sentence.id) ? '承接对象待核' : '起点'
    return { sentence, depth: 0, label }
  })
  while (stack.length) {
    const entry = stack.pop()
    if (!entry) break
    const { sentence, label, depth } = entry
    if (visited.has(sentence.id)) continue
    visited.add(sentence.id)
    const children = (outgoing.get(sentence.id) ?? []).filter(edge => edge.primary && processedIds.has(edge.target))
    const item = element('li', 'branch depth-' + Math.min(4, depth))
    const line = element('div', 'node-row')
    const action = element('button', 'node')
    action.type = 'button'
    action.dataset.id = sentence.id
    const meta = element('span', 'node-meta')
    const parentId = parents.get(sentence.id)
    const relationLabel = parentId ? parentId.toUpperCase() + ' → ' + label : label
    meta.append(element('span', 'sid', sentence.id.toUpperCase()), element('span', orphans.has(sentence.id) ? 'orphan-label' : '', relationLabel))
    action.append(meta, element('span', 'node-text', sentence.text))
    action.title = sentence.text
    action.addEventListener('pointermove', event => {
      if (event.pointerType !== 'touch' && (event.movementX || event.movementY)) hover(sentence.id)
    })
    action.addEventListener('pointerleave', () => hover(null))
    action.addEventListener('focus', () => hover(sentence.id))
    action.addEventListener('blur', () => hover(null))
    action.addEventListener('click', () => select(sentence.id))
    buttons.set(sentence.id, action)
    item.append(line)
    rows.push({ sentence, item, depth })
    rootList.append(item)
    if (children.length) {
      const toggle = element('button', 'toggle', '⌄')
      toggle.type = 'button'
      toggle.setAttribute('aria-label', '展开或折叠 ' + sentence.id.toUpperCase() + ' 的后续分支')
      toggle.setAttribute('aria-expanded', 'true')
      toggle.addEventListener('click', () => {
        if (collapsed.has(sentence.id)) collapsed.delete(sentence.id)
        else collapsed.add(sentence.id)
        toggle.setAttribute('aria-expanded', String(!collapsed.has(sentence.id)))
        reflectVisibility()
      })
      toggles.set(sentence.id, toggle)
      line.append(toggle, action)
      for (const edge of children.toReversed()) {
        const child = sentenceById.get(edge.target)
        if (child) stack.push({ sentence: child, label: edgeLabel(edge), depth: depth + 1 })
      }
    } else {
      line.append(element('span', 'leaf-dot'), action)
    }
  }
  if (processed > 0) host.append(rootList)
  else host.append(element('p', 'empty', '分析完成后，在这里查看各句的承接与展开。'))
  let last: string | null | undefined
  return {
    show(id, reveal = false) {
      const action = id ? buttons.get(id) : undefined
      if (id && reveal && action) {
        let parent = parents.get(id)
        const seen = new Set<string>()
        let expanded = false
        while (parent && !seen.has(parent)) {
          seen.add(parent)
          if (collapsed.delete(parent)) {
            expanded = true
            toggles.get(parent)?.setAttribute('aria-expanded', 'true')
          }
          parent = parents.get(parent)
        }
        if (expanded) reflectVisibility()
        const scroll = host.parentElement
        if (scroll) {
          const diff = action.getBoundingClientRect().top - scroll.getBoundingClientRect().top
          if (diff < 0 || diff + action.offsetHeight > scroll.clientHeight) scroll.scrollTop += diff - scroll.clientHeight / 3
        }
      }
      if (id === last) return
      if (last) buttons.get(last)?.removeAttribute('aria-current')
      action?.setAttribute('aria-current', 'true')
      last = id
      const sentence = id ? sentenceById.get(id) : undefined
      details.replaceChildren()
      if (!sentence) { details.append(element('p', 'empty', '悬浮查看上下文，点击句子固定选择。')); return }
      const caption = element('p', 'context-caption')
      caption.append(element('span', 'sid', sentence.id.toUpperCase()), element('span', '', '第 ' + sentence.page + ' 页'))
      details.append(caption, element('p', 'context-text', sentence.text))
      if (!processedIds.has(sentence.id)) { details.append(element('p', 'empty', '该句等待分析。')); return }
      const before = incoming.get(sentence.id) ?? []
      const after = outgoing.get(sentence.id) ?? []
      details.append(element('p', 'link-heading', '承接自'))
      const note = notes.get(sentence.id)
      if (before.length) {
        details.append(contextLinks(before, 'source'))
        const main = before.find(edge => edge.primary)
        if (main?.parentConfidence !== undefined) {
          details.append(element('p', 'empty', '前文选择 ' + main.parentConfidence.toFixed(2) + ' · 关系类型 ' + main.confidence.toFixed(2)))
        }
      } else if (note?.kind === 'passage') {
        details.append(element('p', 'empty', '本句承接以下整段内容。'))
        for (const source of note.sources) {
          const action = element('button', 'context-link')
          action.type = 'button'
          action.append(element('span', 'sid', source.toUpperCase()), element('span', 'excerpt', sentenceById.get(source)?.text))
          action.addEventListener('click', () => select(source))
          details.append(action)
        }
      } else {
        const reason = note ? rootLabels[note.kind] : orphans.has(sentence.id) ? '尚未确定承接对象。' : '这句话是此分支的起点。'
        details.append(element('p', 'empty', reason))
      }
      details.append(element('p', 'link-heading', '后续展开'))
      if (after.length) details.append(contextLinks(after, 'target'))
      else details.append(element('p', 'empty', processed < sentences.length ? '当前已分析部分中暂无后续展开。' : '暂无后续展开。'))
    }
  }
}
