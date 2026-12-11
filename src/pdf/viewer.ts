import { TextLayer } from 'pdfjs-dist'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { mapPageRuns } from './sentences'
import type { PageFragment, PaperSentence } from './sentences'
import './viewer.css'

export interface ReaderEvents {
  onHover(id: string | null): void
  onSelect(id: string): void
  onPageChange?(page: number): void
}

export interface PdfView {
  select(id: string | null, scroll?: boolean): void
  goToPage(page: number): void
  setZoom(scale: number): void
  destroy(): void
}

interface RenderSlot {
  page: number
  shell: HTMLDivElement
  revision: number
  active: boolean
  task?: RenderTask
  layer?: TextLayer
}

export async function mountReader(
  pdf: PDFDocumentProxy, fragments: Map<number, PageFragment[]>, sentences: PaperSentence[],
  host: HTMLElement, events: ReaderEvents,
): Promise<PdfView> {
  const first = await pdf.getPage(1)
  const initial = first.getViewport({ scale: 1 })
  const root = document.createElement('div')
  root.className = 'logic-pdf-pages'
  host.replaceChildren(root)
  const lifetime = new AbortController()
  const slots: RenderSlot[] = Array.from({ length: pdf.numPages }, (_, index) => {
    const shell = document.createElement('div')
    shell.className = 'logic-pdf-page'
    shell.dataset.page = String(index + 1)
    shell.setAttribute('role', 'group')
    shell.setAttribute('aria-label', 'Page ' + (index + 1))
    shell.style.aspectRatio = initial.width + ' / ' + initial.height
    root.append(shell)
    return { shell, page: index + 1, revision: 0, active: false }
  })
  const sentencePages = new Map(sentences.map(sentence => [sentence.id, sentence.page]))
  const active = new Set<RenderSlot>()
  let zoom = 1
  let selected: string | null = null
  let hovered: string | null = null
  let target: string | null = null
  let width = 0

  function styleHighlights(scope: HTMLElement) {
    for (const node of scope.querySelectorAll<HTMLElement>('[data-pdf-sentence]')) {
      node.classList.toggle('logic-pdf-emphasis', node.dataset.pdfSentence === (hovered ?? selected))
    }
  }
  function reveal() {
    if (!target) return
    const mark = root.querySelector<HTMLElement>('[data-pdf-sentence="' + CSS.escape(target) + '"]')
    if (mark) {
      mark.scrollIntoView({ block: 'center', inline: 'nearest' })
      target = null
    }
  }
  function release(slot: RenderSlot) {
    slot.revision++
    slot.task?.cancel()
    slot.layer?.cancel()
    slot.task = undefined
    slot.layer = undefined
    slot.shell.replaceChildren()
  }
  async function render(slot: RenderSlot) {
    release(slot)
    const revision = slot.revision
    try {
      const page = await pdf.getPage(slot.page)
      if (revision !== slot.revision) return
      const natural = page.getViewport({ scale: 1 })
      const scale = Math.max(1, slot.shell.clientWidth) / natural.width
      const viewport = page.getViewport({ scale })
      slot.shell.style.aspectRatio = natural.width + ' / ' + natural.height
      slot.shell.style.setProperty('--total-scale-factor', String(scale * page.userUnit))
      const canvas = document.createElement('canvas')
      canvas.setAttribute('aria-hidden', 'true')
      const ratio = Math.min(devicePixelRatio || 1, 2, 4096 / Math.max(viewport.width, viewport.height))
      canvas.width = Math.max(1, Math.round(viewport.width * ratio))
      canvas.height = Math.max(1, Math.round(viewport.height * ratio))
      const layerElement = document.createElement('div')
      layerElement.className = 'logic-pdf-text'
      slot.shell.append(canvas, layerElement)
      slot.task = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
      const task = slot.task
      const [content] = await Promise.all([page.getTextContent(), task.promise])
      if (revision !== slot.revision) return
      const layer = new TextLayer({ textContentSource: content, container: layerElement, viewport })
      slot.layer = layer
      await layer.render()
      if (revision !== slot.revision) return
      const ranges = mapPageRuns(layer.textContentItemsStr, fragments.get(slot.page) ?? [])
      for (const [item, sentenceRanges] of ranges) {
        const span = layer.textDivs[item]
        const text = layer.textContentItemsStr[item]
        let offset = 0
        const content = document.createDocumentFragment()
        for (const range of sentenceRanges.sort((a, b) => a.start - b.start)) {
          content.append(text.slice(offset, range.start))
          const mark = document.createElement('span')
          mark.dataset.pdfSentence = range.id
          mark.textContent = text.slice(range.start, range.end)
          content.append(mark)
          offset = range.end
        }
        content.append(text.slice(offset))
        span.replaceChildren(content)
      }
      styleHighlights(layerElement)
      reveal()
    } catch (error) {
      if (revision !== slot.revision) return
      slot.shell.textContent = 'Page ' + slot.page + ' could not be rendered. ' + (error instanceof Error ? error.message : '')
    }
  }
  function resize() {
    const style = getComputedStyle(host)
    const available = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const next = Math.max(100, Math.floor(available * zoom))
    if (width === next) return
    width = next
    root.style.width = width + 'px'
    for (const slot of active) void render(slot)
  }
  resize()
  const sizes = new ResizeObserver(resize)
  sizes.observe(host)
  const visible = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const slot = slots[Number((entry.target as HTMLElement).dataset.page) - 1]
      if (entry.isIntersecting && !slot.active) {
        slot.active = true
        active.add(slot)
        void render(slot)
      } else if (!entry.isIntersecting && slot.active) {
        slot.active = false
        active.delete(slot)
        release(slot)
      }
    }
  }, { root: host, rootMargin: '300px 0px' })
  for (const { shell } of slots) visible.observe(shell)
  let currentPage = 1
  host.addEventListener('scroll', () => {
    const line = host.getBoundingClientRect().top + Math.min(host.clientHeight / 3, 150)
    for (const slot of active) {
      const bounds = slot.shell.getBoundingClientRect()
      if (bounds.top <= line && bounds.bottom >= line && slot.page !== currentPage) {
        currentPage = slot.page
        events.onPageChange?.(currentPage)
        break
      }
    }
  }, { passive: true, signal: lifetime.signal })
  const getHit = (node: EventTarget | null) => node instanceof Element
    ? node.closest<HTMLElement>('[data-pdf-sentence]')?.dataset.pdfSentence ?? null : null
  const setHover = (id: string | null) => {
    if (id === hovered) return
    hovered = id
    styleHighlights(root)
    events.onHover(id)
  }
  root.addEventListener('pointerover', e => setHover(getHit(e.target)), { signal: lifetime.signal })
  root.addEventListener('pointerleave', () => setHover(null), { signal: lifetime.signal })
  root.addEventListener('click', e => {
    const id = getHit(e.target)
    if (id) events.onSelect(id)
  }, { signal: lifetime.signal })

  return {
    select(id, scroll = false) {
      selected = id
      target = scroll ? id : null
      styleHighlights(root)
      if (target) {
        const page = sentencePages.get(target)
        if (page) slots[page - 1].shell.scrollIntoView({ block: 'start', inline: 'nearest' })
        reveal()
      }
    },
    goToPage(page) {
      target = null
      slots[page - 1]?.shell.scrollIntoView({ block: 'start', inline: 'nearest' })
    },
    setZoom(scale) {
      if (!Number.isFinite(scale)) return
      zoom = Math.min(3, Math.max(0.4, scale))
      resize()
    },
    destroy() {
      lifetime.abort()
      visible.disconnect()
      sizes.disconnect()
      for (const slot of slots) release(slot)
      root.remove()
    },
  }
}
