import { element } from './model'
import type { Edge } from './model'
import { edgeLabel, rootLabel } from './reading'
import type { Reading } from './reading'

export function renderContext(host: HTMLElement, reading: Reading, id: string | null) {
  const { sentenceById, incoming, outgoing, processedIds, notes } = reading
  const sentence = id ? sentenceById.get(id) : undefined
  host.replaceChildren()
  host.scrollTop = 0
  if (!sentence) {
    host.append(element('p', 'empty', '悬浮查看上下文，点击句子固定选择。'))
    return
  }
  const caption = element('h4', 'context-caption')
  caption.append(element('span', 'sid', sentence.id.toUpperCase()), element('span', '', '第 ' + sentence.page + ' 页'))
  if (sentence.section) caption.append(element('span', 'context-section', sentence.section))
  host.append(caption, element('p', 'context-text', sentence.text))
  if (!processedIds.has(sentence.id)) {
    host.append(element('p', 'empty', '该句等待分析。'))
    return
  }

  function link(nextId: string, edge?: Edge) {
    const next = sentenceById.get(nextId)
    if (!next) return
    const action = element('button', 'context-link')
    action.type = 'button'
    action.append(element('span', 'sid', nextId.toUpperCase()))
    if (edge) {
      const label = (edge.primary ? '' : '交叉联系 · ') + edgeLabel(edge)
      action.append(element('span', edge.primary ? 'relation' : 'relation cross', label))
    }
    action.append(element('span', 'excerpt', next.text))
    action.addEventListener('click', () => reading.select(next.id))
    host.append(action)
  }

  const before = incoming.get(sentence.id) ?? []
  const after = outgoing.get(sentence.id) ?? []
  const note = notes.get(sentence.id)
  if (before.length || note?.kind === 'passage') {
    host.append(element('p', 'link-heading', note?.kind === 'passage' ? '共同承接的段落' : '承接自'))
    for (const edge of before) link(edge.source, edge)
    if (note?.kind === 'passage') for (const source of note.sources) link(source)
  } else {
    host.append(element('p', 'empty', rootLabel(reading, sentence.id)))
  }
  host.append(element('p', 'link-heading', '后续展开'))
  for (const edge of after) link(edge.target, edge)
  if (!after.length) {
    host.append(element('p', 'empty', processedIds.size < reading.sentences.length ? '当前已分析部分中暂无后续展开。' : '暂无后续展开。'))
  }
  const main = before.find(edge => edge.primary)
  if (main?.parentConfidence !== undefined) {
    host.append(element('p', 'scores', '前文选择 ' + main.parentConfidence.toFixed(2) + ' · 关系类型 ' + main.confidence.toFixed(2)))
  }
}
