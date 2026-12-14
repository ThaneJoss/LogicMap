import './graph.css'
import { element } from './model'
import type { Edge } from './model'
import { edgeLabel, rootLabel, sentenceButton } from './reading'
import type { Reading, ReadingView } from './reading'
import { edgePath, layoutGraph, rowHeight } from './graph-layout'

function svg<K extends keyof SVGElementTagNameMap>(tag: K) {
  return document.createElementNS('http://www.w3.org/2000/svg', tag)
}

function routes() {
  const canvas = svg('svg')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.setAttribute('width', '128')
  const defs = svg('defs')
  for (const type of ['main', 'cross', 'active', 'review']) {
    const tip = svg('marker')
    tip.id = 'arrow-' + type
    tip.setAttribute('orient', 'auto')
    tip.setAttribute('markerUnits', 'userSpaceOnUse')
    tip.setAttribute('markerWidth', '8')
    tip.setAttribute('markerHeight', '8')
    tip.setAttribute('refX', '7')
    tip.setAttribute('refY', '4')
    const arrow = svg('path')
    arrow.setAttribute('d', 'M0 0 L8 4 L0 8 L2 4 Z')
    arrow.setAttribute('fill', 'var(--route-' + type + ')')
    tip.append(arrow)
    defs.append(tip)
  }
  canvas.append(defs)
  return canvas
}

export function renderGraph(host: HTMLElement, reading: Reading, focus: string | null): ReadingView {
  const { points, sources, branches, paths } = layoutGraph(reading, focus)
  if (!points.size) {
    const message = reading.processedIds.size ? '该句等待分析。' : '分析后可查看句间联系。现在可以在「论证块」中阅读原文。'
    host.append(element('p', 'empty', message))
    return { show() {} }
  }
  const chart = element('div', 'sentence-graph')
  chart.classList.toggle('focused', !!focus)
  const canvas = routes()
  canvas.setAttribute('height', String(points.size * rowHeight))
  chart.style.setProperty('--row-height', rowHeight + 'px')
  chart.append(canvas)
  const buttons = new Map<string, HTMLButtonElement>()
  const lines = new Map<Edge, SVGPathElement>()
  for (const [edge, { from, to, track }] of paths) {
    const path = svg('path')
    path.setAttribute('d', edgePath(from, to, track))
    path.classList.add('route', edge.primary ? 'main' : 'cross')
    if (edge.typeUncertain || edge.relation === 'gap') path.classList.add('review')
    path.dataset.source = edge.source
    path.dataset.target = edge.target
    canvas.append(path)
    lines.set(edge, path)
  }

  for (const [id, point] of points) {
    const sentence = reading.sentenceById.get(id)!
    const button = sentenceButton(reading, sentence, 'graph-point')
    button.style.setProperty('--x', point.x + 'px')
    const dot = element('span', 'graph-dot', id.toUpperCase())
    if (id.length > 3) dot.classList.add('wide-id')
    if (reading.orphans.has(id)) button.classList.add('orphan')
    const text = element('span', 'graph-copy')
    const role = element('span', 'graph-role')
    const parents = sources.get(id) ?? []
    if (!parents.length) {
      const label = focus && id !== focus ? '直接前文' : rootLabel(reading, id)
      role.append(element('span', 'main', label))
      if (sentence.section) role.append(element('span', 'graph-section', sentence.section))
    }
    for (const [label, links] of Map.groupBy(parents, edgeLabel)) {
      const relation = element('span', 'graph-relation')
      for (const [i, edge] of links.entries()) {
        if (i) relation.append('、')
        relation.append(element('span', edge.primary ? 'main' : 'cross', edge.source.toUpperCase()))
      }
      relation.append(' → ' + label)
      if (links.some(edge => edge.typeUncertain || edge.relation === 'gap')) relation.classList.add('orphan-label')
      role.append(relation)
    }
    text.append(role, element('span', 'graph-excerpt', sentence.text))
    button.append(dot, text)
    button.title = sentence.text
    chart.append(button)
    buttons.set(id, button)
  }
  host.append(chart)

  // Focus mode exposes whole sentences. Only this smaller, variable-height
  // diagram needs to measure rows after reflow or a mobile panel switch.
  const observer = focus ? new ResizeObserver(() => {
    if (!chart.clientHeight) return
    for (const [id, button] of buttons) points.get(id)!.y = button.offsetTop + button.offsetHeight / 2
    canvas.setAttribute('height', String(chart.clientHeight))
    for (const [edge, { from, to, track }] of paths) lines.get(edge)?.setAttribute('d', edgePath(from, to, track))
  }) : null
  observer?.observe(chart)

  let previous: string | null = null
  function highlight(id: string, current: boolean) {
    const point = buttons.get(id)
    if (current) point?.setAttribute('aria-current', 'true')
    else point?.removeAttribute('aria-current')
    for (const edge of [...sources.get(id) ?? [], ...branches.get(id) ?? []]) {
      const path = lines.get(edge)!
      path.classList.toggle('active', current)
      if (current) canvas.append(path)
      const other = edge.source === id ? edge.target : edge.source
      buttons.get(other)?.classList.toggle('neighbour', current)
    }
  }
  return {
    destroy() { observer?.disconnect() },
    show(id) {
      if (id === previous) return
      if (previous) highlight(previous, false)
      if (id) highlight(id, true)
      previous = id
    }
  }
}
