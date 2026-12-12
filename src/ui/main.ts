import './style.css'
import { BATCH_SIZE } from '../archive/shared'
import type { PaperPdf, PdfView } from '../pdf'
import { analyzeBatch, archiveDocument, DocumentAccessError } from './client'
import { annotateExample, exampleFile } from './example'
import { element, emptyGraph } from './model'
import type { Graph } from './model'
import { renderTree } from './tree'
import type { TreeView } from './tree'

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error('页面缺少元素 ' + id)
  return el as T
}
const reader = byId('reader')
const input = byId<HTMLInputElement>('file')
const dialog = byId<HTMLDialogElement>('key-dialog')
const secretInput = byId<HTMLInputElement>('key')
const analyzeButton = byId<HTMLButtonElement>('analyze')
const retryButton = byId<HTMLButtonElement>('retry-archive')
const demoButton = byId<HTMLButtonElement>('demo')
const pager = byId('page-tools')
let paper: PaperPdf | null = null
let view: PdfView | null = null
let tree: TreeView | null = null
let graph: Graph = emptyGraph()
let completed = 0
let selected: string | null = null
let currentPage = 1
let original: File | null = null
let documentToken: string | null = null
let pendingDocument: AbortController | null = null
let pendingArchive: AbortController | null = null
let analysis: AbortController | null = null

function notice(id: string, message = '', isError = false) {
  const node = byId(id)
  node.textContent = message
  node.hidden = !message
  node.classList.toggle('failure', isError)
}
function show(id: string | null, revealTree: boolean, revealPage: boolean) {
  view?.select(id, revealPage)
  tree?.show(id, revealTree)
}
function activate(id: string | null, fromPaper: boolean) {
  show(id ?? selected, fromPaper && id !== null, false)
}
function select(id: string, fromPaper: boolean) {
  selected = id
  show(id, true, !fromPaper)
}
function refreshTree() {
  if (!paper) return
  tree = renderTree(byId('forest'), byId('context-body'), paper.sentences, graph, completed,
    id => activate(id, false), id => select(id, false))
  byId('map-meta').textContent = completed ? graph.edges.length + ' 条联系 · ' + graph.orphans.length + ' 个待核孤儿分支' : ''
  tree.show(selected)
}
function updatePage(page: number) {
  currentPage = page
  byId('pagination').textContent = page + ' / ' + (paper?.pageCount ?? 1)
  byId<HTMLButtonElement>('prev').disabled = page <= 1
  byId<HTMLButtonElement>('next').disabled = page >= (paper?.pageCount ?? 1)
}
function actions() {
  const total = paper?.sentences.length ?? 0
  retryButton.hidden = !original || !!documentToken || !!pendingArchive || !!pendingDocument
  analyzeButton.hidden = !documentToken || !!analysis || !total || completed >= total
  analyzeButton.disabled = !!pendingDocument
  analyzeButton.textContent = completed ? '继续分析' : '分析句间关系'
  byId('stop').hidden = !analysis
}
function openKeyDialog() {
  if (!paper || !documentToken || pendingDocument || analysis || completed >= paper.sentences.length) return
  secretInput.value = ''
  dialog.showModal()
  secretInput.focus()
}
function stopAnalysis() {
  if (!analysis) return
  analysis.abort()
  analysis = null
  actions()
  notice('analysis-status', completed ? '已停止分析。已保存前 ' + completed + ' 句的结果，可继续分析。' : '已停止分析。')
}

async function loadDocument(file?: File) {
  pendingDocument?.abort()
  if (pendingArchive) {
    pendingArchive.abort()
    pendingArchive = null
    notice('analysis-status', '存档已中断，暂时只能阅读本地文稿。请重试存档。', true)
  }
  stopAnalysis()
  if (dialog.open) dialog.close()
  const loading = new AbortController()
  pendingDocument = loading
  notice('upload-status', file ? '正在本地读取 PDF 并定位句子…' : '正在打开交互示例…')
  actions()
  let nextPaper: PaperPdf | undefined
  try {
    const { openPdf } = await import('../pdf')
    const source = file ?? await exampleFile(loading.signal)
    nextPaper = await openPdf(source, loading.signal)
    loading.signal.throwIfAborted()
    const host = element('div', 'pdf-host')
    const nextView = await nextPaper.mount(host, {
      onHover: id => activate(id, true), onSelect: id => select(id, true), onPageChange: updatePage
    })
    // Keep the current paper and its token together until the new reader is ready.
    loading.signal.throwIfAborted()
    paper?.destroy()
    paper = nextPaper
    view = nextView
    original = file ?? null
    documentToken = null
    const isExample = !file
    completed = isExample ? paper.sentences.length : 0
    graph = isExample ? annotateExample(paper.sentences) : emptyGraph()
    selected = (isExample ? paper.sentences[1] : paper.sentences[0])?.id ?? null
    reader.replaceChildren(host)
    byId('doc-title').textContent = isExample ? '交互示例' : source.name
    byId('doc-meta').textContent = paper.pageCount + ' 页 · ' + paper.sentences.length + ' 句' + (isExample ? ' · 人工标注' : '')
      + (paper.emptyPages.length ? ' · ' + paper.emptyPages.length + ' 页无可提取文字' : '')
    demoButton.hidden = isExample
    byId('sample-label').hidden = true
    pager.hidden = false
    byId<HTMLSelectElement>('zoom').value = '1'
    updatePage(1)
    notice('analysis-status')
    refreshTree()
    show(selected, false, false)
    notice('upload-status')
    if (file) void saveDocument()
  } catch (error) {
    if (nextPaper !== paper) nextPaper?.destroy()
    if (loading.signal.aborted) return
    notice('upload-status', error instanceof Error ? error.message : '无法打开 PDF。', true)
    if (!paper) {
      byId('doc-title').textContent = '未打开文稿'
      demoButton.hidden = false
    }
  } finally {
    if (pendingDocument === loading) { pendingDocument = null; actions() }
  }
}

async function saveDocument() {
  if (!original || !paper || documentToken || pendingArchive) return
  const controller = new AbortController()
  pendingArchive = controller
  actions()
  notice('analysis-status', '正在保存 PDF 原件并查找已有分析结果，可先阅读原文。')
  const sentences = paper.sentences
  try {
    const saved = await archiveDocument(original, sentences, controller.signal)
    if (controller.signal.aborted) return
    graph = saved.graph
    completed = saved.completed
    refreshTree()
    documentToken = saved.token
    let message = 'PDF 原件已保存。'
    if (completed === sentences.length) message += '已恢复全部 ' + completed + ' 句的分析结果。'
    else if (completed) message += '已恢复前 ' + completed + ' 句的分析结果，共 ' + sentences.length + ' 句，可继续分析。'
    notice('analysis-status', message)
  } catch (error) {
    if (controller.signal.aborted) return
    const reason = error instanceof Error ? error.message : '请检查网络连接。'
    notice('analysis-status', '未能确认存档。' + reason + ' 仍可阅读本地文稿，请重试存档后再分析。', true)
  } finally {
    if (pendingArchive === controller) { pendingArchive = null; actions() }
  }
}

async function runAnalysis(key: string) {
  if (!paper || !documentToken || analysis || pendingDocument || completed >= paper.sentences.length) return
  const controller = new AbortController()
  const sentences = paper.sentences
  const token = documentToken
  analysis = controller
  actions()
  try {
    while (completed < sentences.length) {
      const count = Math.min(BATCH_SIZE, sentences.length - completed)
      notice('analysis-status', '正在分析第 ' + (completed + 1) + '–' + (completed + count) + ' 句，共 ' + sentences.length + ' 句。')
      const result = await analyzeBatch(sentences, completed, count, token, key, controller.signal)
      if (controller.signal.aborted) return
      graph.edges.push(...result.edges)
      graph.roots.push(...result.roots)
      graph.orphans.push(...result.orphans)
      completed += count
      refreshTree()
    }
    notice('analysis-status', '已保存全部 ' + completed + ' 句的分析结果，点击树节点可定位原文。')
  } catch (error) {
    if (controller.signal.aborted) return
    if (error instanceof DocumentAccessError) {
      documentToken = null
      notice('analysis-status', error.message + ' 点击「重试存档」可重新导入当前 PDF。', true)
    } else {
      const reason = error instanceof Error ? error.message : '服务暂时不可用。'
      notice('analysis-status', reason + ' 已完成 ' + completed + ' / ' + sentences.length + ' 句，可从当前进度重试。', true)
    }
  } finally {
    if (analysis === controller) { analysis = null; actions() }
  }
}

byId('upload').addEventListener('click', () => input.click())
input.addEventListener('change', () => {
  const file = input.files?.[0]
  input.value = ''
  if (file) void loadDocument(file)
})
const drop = byId('drop')
drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('over') })
drop.addEventListener('dragleave', () => drop.classList.remove('over'))
drop.addEventListener('drop', event => {
  event.preventDefault()
  drop.classList.remove('over')
  const file = event.dataTransfer?.files[0]
  if (file) void loadDocument(file)
})
demoButton.addEventListener('click', () => { void loadDocument() })
retryButton.addEventListener('click', () => { if (!pendingDocument) void saveDocument() })
analyzeButton.addEventListener('click', openKeyDialog)
byId('cancel-key').addEventListener('click', () => dialog.close())
dialog.addEventListener('close', () => { secretInput.value = '' })
byId('key-form').addEventListener('submit', event => {
  event.preventDefault()
  const key = secretInput.value.trim()
  if (!key) return
  secretInput.value = ''
  dialog.close()
  void runAnalysis(key)
})
byId('stop').addEventListener('click', stopAnalysis)
byId('prev').addEventListener('click', () => view?.goToPage(currentPage - 1))
byId('next').addEventListener('click', () => view?.goToPage(currentPage + 1))
byId<HTMLSelectElement>('zoom').addEventListener('change', event => view?.setZoom(Number((event.target as HTMLSelectElement).value)))
for (const pane of ['paper', 'map']) {
  byId('tab-' + pane).addEventListener('click', () => {
    byId('panels').classList.toggle('mobile-map', pane === 'map')
    for (const item of ['map', 'paper']) byId('tab-' + item).setAttribute('aria-pressed', String(item === pane))
    if (pane === 'paper') view?.select(selected, true)
    else tree?.show(selected, true)
  })
}
void loadDocument()
