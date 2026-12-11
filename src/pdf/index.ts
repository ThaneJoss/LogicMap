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

function cleanPdf(data: ArrayBuffer, assets: string, signal?: AbortSignal): Promise<string> {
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
      else reject(new Error(event.data.error || 'pdf2md 无法读取这份文档。'))
    }
    worker.onerror = event => { stop(); reject(new Error(event.message || 'pdf2md 启动失败。')) }
    worker.postMessage({ data, assets }, [data])
  })
}

export async function openPdf(file: File, signal?: AbortSignal): Promise<PaperPdf> {
  signal?.throwIfAborted()
  if (file.size > 50 * 1024 * 1024) throw new Error('请选择不超过 50 MiB 的 PDF 文件。')
  const header = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer())
  if (!header.includes('%PDF-')) throw new Error('请选择有效的 PDF 文件。')
  const buffer = await file.arrayBuffer()
  signal?.throwIfAborted()
  GlobalWorkerOptions.workerSrc = workerUrl
  const assetRoot = new URL(import.meta.env.BASE_URL + 'pdf-assets/', location.href).href
  const loader = getDocument({
    data: buffer.slice(0), cMapUrl: assetRoot + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: assetRoot + 'standard_fonts/', wasmUrl: assetRoot + 'wasm/',
    isEvalSupported: false, enableXfa: false,
  })
  const dispose = () => { void loader.destroy().catch(() => {}) }
  signal?.addEventListener('abort', dispose, { once: true })
  try {
    const pdf = await loader.promise
    const markdown = await cleanPdf(buffer, assetRoot, signal)
    const { sentences, fragments } = segmentMarkdown(markdown)
    if (!sentences.length) throw new Error('没有提取到可读句子。如果是扫描件，请先进行 OCR，再上传带文字层的 PDF。')
    const emptyPages = markdown.split(/<!--\s*PAGE_BREAK\s*-->/iu)
      .flatMap((page, index) => /[\p{L}\p{N}]/u.test(page) ? [] : [index + 1])
    let mounted: PdfView | undefined
    let destroyed = false
    return {
      sentences, markdown, emptyPages, pageCount: pdf.numPages,
      async mount(host, events) {
        if (destroyed) throw new Error('当前文档已关闭。')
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
      throw new Error('这份 PDF 已加密，请上传解锁后的副本。')
    }
    if (error instanceof Error && error.name === 'InvalidPDFException') {
      throw new Error('PDF 文件已损坏或无法识别，请检查文件后重试。')
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', dispose)
  }
}
