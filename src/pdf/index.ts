import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { segmentMarkdown } from './sentences'
import type { PaperSentence } from './sentences'
import { mountReader } from './viewer'
import type { PdfView, ReaderEvents } from './viewer'

export type { PaperSentence, PdfView, ReaderEvents }

export interface PaperPdf {
  markdown: string
  sentences: PaperSentence[]
  pageCount: number
  emptyPages: number[]
  mount(host: HTMLElement, events: ReaderEvents): Promise<PdfView>
  destroy(): void
}

function cleanPdf(data: ArrayBuffer, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const worker = new Worker(new URL('./clean.worker.ts', import.meta.url), { type: 'module' })
    const stop = () => {
      worker.terminate()
      signal?.removeEventListener('abort', abort)
    }
    const abort = () => { stop(); reject(signal?.reason) }
    signal?.addEventListener('abort', abort, { once: true })
    worker.onmessage = (event: MessageEvent<{ type?: string; markdown?: string; error?: string }>) => {
      // The embedded PDF.js build also emits its own worker transport messages.
      if (event.data?.type !== 'pdf2md-result') return
      stop()
      if (typeof event.data.markdown === 'string') resolve(event.data.markdown)
      else reject(new Error(event.data.error || 'PDF2MD could not read this document.'))
    }
    worker.onerror = event => { stop(); reject(new Error(event.message || 'PDF2MD failed to start.')) }
    worker.postMessage(data, [data])
  })
}

export async function openPdf(file: File, signal?: AbortSignal): Promise<PaperPdf> {
  signal?.throwIfAborted()
  if (file.size > 50 * 1024 * 1024) throw new Error('PDF files must be 50 MB or smaller.')
  const header = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer())
  if (!header.includes('%PDF-')) throw new Error('Choose a valid PDF document.')
  const buffer = await file.arrayBuffer()
  signal?.throwIfAborted()
  GlobalWorkerOptions.workerSrc = workerUrl
  const assetRoot = import.meta.env.BASE_URL + 'pdf-assets/'
  const loader = getDocument({
    data: buffer.slice(0), cMapUrl: assetRoot + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: assetRoot + 'standard_fonts/', wasmUrl: assetRoot + 'wasm/',
    isEvalSupported: false, enableXfa: false,
  })
  const dispose = () => { void loader.destroy().catch(() => {}) }
  signal?.addEventListener('abort', dispose, { once: true })
  try {
    const pdf = await loader.promise
    const markdown = await cleanPdf(buffer, signal)
    const { sentences, fragments } = segmentMarkdown(markdown)
    if (!sentences.length) throw new Error('This PDF contains no readable sentences. For scanned pages, upload a PDF with an OCR text layer.')
    const emptyPages = markdown.split(/<!--\s*PAGE_BREAK\s*-->/iu)
      .flatMap((page, index) => /[\p{L}\p{N}]/u.test(page) ? [] : [index + 1])
    let mounted: PdfView | undefined
    let destroyed = false
    return {
      sentences, markdown, emptyPages, pageCount: pdf.numPages,
      async mount(host, events) {
        if (destroyed) throw new Error('This document is closed.')
        mounted?.destroy()
        const view = await mountReader(pdf, fragments, sentences, host, events)
        if (destroyed) view.destroy()
        else mounted = view
        return view
      },
      destroy() {
        if (destroyed) return
        destroyed = true
        mounted?.destroy()
        dispose()
      },
    }
  } catch (error) {
    dispose()
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new Error('This PDF is password protected. Upload an unlocked copy.')
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', dispose)
  }
}
