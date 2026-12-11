import pdf2md from '@opendocsg/pdf2md'
import { getResolvedPDFJS, definePDFJSModule } from 'unpdf'

self.onmessage = async (event: MessageEvent<{ data: ArrayBuffer; assets: string }>) => {
  try {
    const { data, assets } = event.data
    const pdfjs = await getResolvedPDFJS()
    await definePDFJSModule(async () => ({
      ...pdfjs,
      getDocument: (options: { data: Uint8Array<ArrayBuffer> }) => pdfjs.getDocument({
        ...options, cMapPacked: true, useWorkerFetch: true,
        cMapUrl: assets + 'cmaps/', standardFontDataUrl: assets + 'standard_fonts/',
        wasmUrl: assets + 'wasm/',
      }),
    }))
    const markdown = await pdf2md(data)
    self.postMessage({ type: 'pdf2md-result', markdown })
  } catch (error) {
    self.postMessage({ type: 'pdf2md-result', error: error instanceof Error ? error.message : String(error) })
  }
}
