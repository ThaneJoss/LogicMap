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
    shell.setAttribute('aria-label', '第 ' + (index + 1) + ' 页')
    shell.style.aspectRatio = initial.width + ' / ' + initial.height
    root.append(shell)
    return { shell, page: index + 1, revision: 0, active: false }
  })
  const sentencePages = new Map(sentences.map(sentence => [sentence.id, sentence.page]))
  const active = new Set<RenderSlot>()
  let zoom = 1
  let selected: string | null = null
  let target: string | null = null
  let width = 0
  let currentPage = 1
  let bottomPage: number | null = null
  let frame = 0

  // Include the sticky reader controls and, on small screens, the tab bar.
  function headerHeight() {
    const toolbar = host.closest('.source-panel')?.querySelector<HTMLElement>('.panelbar')
    return toolbar ? toolbar.offsetHeight + (parseFloat(getComputedStyle(toolbar).top) || 0) : 0
  }

  function atBottom() {
    return window.scrollY + innerHeight >= document.documentElement.scrollHeight - 1
  }
  function readingPage() {
    // Several short pages can fit at the end. Let the pager select any of
    // them even when the browser cannot scroll the requested page to the top.
    if (atBottom()) return bottomPage ?? (window.scrollY > 0 ? slots.length : currentPage)
    bottomPage = null
    const line = Math.min(innerHeight / 2, headerHeight() + 150)
    let distance = Infinity
    let page = currentPage
    for (const slot of active) {
      const bounds = slot.shell.getBoundingClientRect()
      const gap = Math.max(0, bounds.top - line, line - bounds.bottom)
      if (gap < distance) {
        distance = gap
        page = slot.page
      }
    }
    return page
  }
  function trackPage() {
    frame = 0
    if (!host.clientWidth) return
    const page = readingPage()
    if (page !== currentPage) {
      currentPage = page
      events.onPageChange?.(currentPage)
    }
  }
  function scheduleTracking() {
    if (!frame) frame = requestAnimationFrame(trackPage)
  }

  function styleHighlights(scope: HTMLElement) {
    for (const node of scope.querySelectorAll<HTMLElement>('[data-pdf-sentence]')) {
      node.classList.toggle('logic-pdf-emphasis', node.dataset.pdfSentence === selected)
    }
  }
  function reveal() {
    if (!target || !host.clientWidth) return
    const mark = root.querySelector<HTMLElement>('[data-pdf-sentence="' + CSS.escape(target) + '"]')
    if (mark) {
      target = null
      mark.scrollIntoView({ block: 'center', inline: 'nearest' })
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
      if (target && sentencePages.get(target) === slot.page) {
        reveal()
        target = null
      }
    } catch (error) {
      if (revision !== slot.revision) return
      slot.shell.textContent = '第 ' + slot.page + ' 页渲染失败。' + (error instanceof Error ? error.message : '')
    }
  }
  function resize() {
    // Detached readers and hidden tabs have no usable width.
    if (!host.clientWidth) return
    const style = getComputedStyle(host)
    const available = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const next = Math.max(100, Math.floor(available * zoom))
    if (width === next) return
    const anchor = slots[currentPage - 1].shell
    const before = anchor.getBoundingClientRect()
    const line = Math.min(innerHeight / 2, Math.max(headerHeight(), before.bottom - 1))
    const preserve = width && before.top <= line && before.bottom > line
    width = next
    root.style.width = width + 'px'
    if (preserve) {
      const after = anchor.getBoundingClientRect()
      window.scrollBy(0, after.top + (line - before.top) * after.height / before.height - line)
    }
    for (const slot of active) void render(slot)
    scheduleTracking()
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
    scheduleTracking()
  }, { rootMargin: '800px 0px' })
  for (const { shell } of slots) visible.observe(shell)
  const passive = { passive: true, signal: lifetime.signal }
  window.addEventListener('scroll', scheduleTracking, passive)
  // A late text layer must never take the reader back after manual scrolling.
  const cancelReveal = () => { target = null }
  window.addEventListener('wheel', cancelReveal, passive)
  window.addEventListener('touchmove', cancelReveal, passive)
  window.addEventListener('keydown', cancelReveal, passive)
  window.addEventListener('pointerdown', cancelReveal, passive)
  function scrollToPage(page: number) {
    const shell = slots[page - 1]?.shell
    if (!shell || !host.clientWidth) return
    window.scrollBy(0, shell.getBoundingClientRect().top - headerHeight())
    bottomPage = atBottom() ? page : null
    scheduleTracking()
  }
  const getHit = (node: EventTarget | null) => node instanceof Element
    ? node.closest<HTMLElement>('[data-pdf-sentence]')?.dataset.pdfSentence ?? null : null
  // A stationary pointer also receives pointerover as text scrolls under it.
  root.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch' && (e.movementX || e.movementY)) events.onHover(getHit(e.target))
  }, passive)
  root.addEventListener('pointerleave', () => events.onHover(null), passive)
  root.addEventListener('click', e => {
    const id = getHit(e.target)
    if (id) events.onSelect(id)
  }, { signal: lifetime.signal })

  return {
    select(id, scroll = false) {
      if (id !== selected) {
        selected = id
        styleHighlights(root)
      }
      if (!scroll || !id || !host.clientWidth) return
      target = id
      const page = sentencePages.get(id)
      if (page) {
        reveal()
        if (target) scrollToPage(page)
      }
    },
    goToPage(page) {
      target = null
      scrollToPage(page)
    },
    setZoom(scale) {
      if (!Number.isFinite(scale)) return
      zoom = Math.min(3, Math.max(0.4, scale))
      resize()
    },
    destroy() {
      lifetime.abort()
      cancelAnimationFrame(frame)
      visible.disconnect()
      sizes.disconnect()
      for (const slot of slots) release(slot)
      root.remove()
    },
  }
}
