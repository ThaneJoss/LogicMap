import { renderBlocks } from './blocks'
import { renderContext } from './context'
import { renderGraph } from './graph'
import { byId } from './model'
import type { Graph, Sentence } from './model'
import { createReading } from './reading'
import type { Reading, ReadingView } from './reading'
import { renderTree } from './tree'

const modes = ['graph', 'blocks', 'tree'] as const
type Mode = typeof modes[number]

export function createMap(hover: Reading['hover'], select: Reading['select']) {
  const host = byId('forest')
  const scroll = byId('map-scroll')
  const details = byId('context-body')
  const focus = byId<HTMLButtonElement>('graph-focus')
  const collapsed = { tree: new Set<string>(), blocks: new Set<string>(), graph: new Set<string>() }
  let mode: Mode = 'graph'
  let reading: Reading | null = null
  let view: ReadingView | null = null
  let selected: string | null = null
  let preview: string | null = null
  let focused = false

  function paint(id: string | null, reveal: boolean) {
    if (!reading || !view) return
    if (reveal || id !== preview) view.show(id, reveal)
    if (id !== preview || !details.childElementCount) renderContext(details, reading, id)
    preview = id
    if (!reveal || !scroll.clientHeight) return
    const current = host.querySelector<HTMLElement>('[aria-current]')
    if (!current) return
    const block = current.closest<HTMLElement>('.reading-block')
    const target = block && block.offsetHeight <= scroll.clientHeight - 16
      ? block : current.closest<HTMLElement>('.block-row') ?? current
    const diff = target.getBoundingClientRect().top - scroll.getBoundingClientRect().top
    if (diff < 0 || diff + target.offsetHeight > scroll.clientHeight) {
      // Leave room above a conclusion to read its antecedents.
      const anchor = mode === 'graph' ? .7 : .33
      scroll.scrollTop += diff - Math.max(8, (scroll.clientHeight - target.offsetHeight) * anchor)
    }
  }

  function render(reveal: boolean) {
    for (const type of modes) byId('view-' + type).setAttribute('aria-pressed', String(type === mode))
    host.dataset.view = mode
    byId('graph-tools').hidden = mode !== 'graph' || !reading?.processedIds.size
    focus.disabled = !selected || !reading?.processedIds.has(selected)
    focus.setAttribute('aria-pressed', String(focused))
    view?.destroy?.()
    view = null
    host.replaceChildren()
    details.replaceChildren()
    preview = null
    if (!reading) return
    reading.collapsed = collapsed[mode]
    if (mode === 'tree') view = renderTree(host, reading)
    else if (mode === 'blocks') view = renderBlocks(host, reading)
    else view = renderGraph(host, reading, focused ? selected : null)
    paint(selected, reveal)
  }

  for (const type of modes) {
    byId('view-' + type).addEventListener('click', () => {
      if (mode === type) return
      mode = type
      scroll.scrollTop = 0
      render(true)
    })
  }
  focus.addEventListener('click', () => {
    focused = !focused
    render(true)
  })

  return {
    clear() {
      for (const ids of Object.values(collapsed)) ids.clear()
      focused = false
      selected = preview = reading = null
      byId('map-meta').textContent = ''
      scroll.scrollTop = 0
      render(false)
    },
    update(sentences: Sentence[], graph: Graph, processed: number, id: string | null) {
      const fresh = reading?.sentences !== sentences
      if (fresh) this.clear()
      const wasPending = id !== null && !reading?.processedIds.has(id)
      reading = createReading(sentences, graph, processed, hover, select, collapsed[mode])
      selected = id
      const review = graph.orphans.length ? ' · ' + graph.orphans.length + ' 待核' : ''
      byId('map-meta').textContent = processed ? graph.edges.length + ' 条联系' + review : ''
      // A new batch should not pull the panel back to a previously selected sentence.
      render(fresh || (wasPending && reading.processedIds.has(id)))
    },
    show(id: string | null, reveal: boolean) {
      if (reveal && id !== selected) {
        selected = id
        focus.disabled = !id || !reading?.processedIds.has(id)
        if (focused) {
          if (focus.disabled) focused = false
          if (mode === 'graph') return render(true)
        }
      }
      paint(id, reveal)
    }
  }
}
