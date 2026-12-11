import pdf2md from '@opendocsg/pdf2md'

self.onmessage = async (event: MessageEvent<ArrayBuffer>) => {
  try {
    const markdown = await pdf2md(event.data)
    self.postMessage({ type: 'pdf2md-result', markdown })
  } catch (error) {
    self.postMessage({ type: 'pdf2md-result', error: error instanceof Error ? error.message : String(error) })
  }
}
