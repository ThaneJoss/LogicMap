import './style.css'
import { BATCH_SIZE } from '../archive/shared'
import type { PaperPdf, PdfView } from '../pdf'
import {
  AccountKeyError, analyzeBatch, archiveDocument, DocumentAccessError, FileUnavailableError,
  getAnalysisKeyState, getSession, loadArchivedPdf, LoginRequiredError, signOut
} from './client'
import type { LibraryFile, User } from './client'
import { annotateExample, exampleFile } from './example'
import { createLibrary } from './library'
import { byId, element, emptyGraph } from './model'
import type { Graph } from './model'
import { renderTree } from './tree'
import type { TreeView } from './tree'

const library = createLibrary(loadDocument, refreshSession)
const reader = byId('reader')
const input = byId<HTMLInputElement>('file')
const analyzeButton = byId<HTMLButtonElement>('analyze')
const retryButton = byId<HTMLButtonElement>('retry-archive')
const demoButton = byId<HTMLButtonElement>('demo')
const signOutButton = byId<HTMLButtonElement>('sign-out')
const pager = byId('page-tools')
const sessionChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('logicmap-session') : null
let user: User | null = null
let checking: Promise<boolean> | null = null
let checkFailed = false
let signingOut: 'pending' | 'failed' | null = null
let paper: PaperPdf | null = null
let view: PdfView | null = null
let tree: TreeView | null = null
let graph: Graph = emptyGraph()
let completed = 0
let selected: string | null = null
let currentPage = 1
let original: File | null = null
let savedHash: string | null = null
let documentToken: string | null = null
let pendingDocument: AbortController | null = null
let pendingArchive: AbortController | null = null
let analysis: AbortController | null = null
let keyCheck: AbortController | null = null
let keyAction: 'analyze' | 'recharge' | 'retry' | null = null

function notice(id: string, message = '', isError = false) {
  const node = byId(id)
  node.textContent = message
  node.hidden = !message
  node.classList.toggle('failure', isError)
}

function displayUser(next: User | null) {
  user = next
  byId('login').hidden = !!user
  byId('account').hidden = !user
  byId('user-name').textContent = user?.name ?? ''
  signOutButton.hidden = !user
  signOutButton.disabled = signingOut === 'pending'
  signOutButton.textContent = signingOut === 'failed' ? '重试退出' : '退出'
  byId('login-upload').hidden = !!user
  byId('upload').hidden = !user || !!signingOut
  input.disabled = !user || !!signingOut
  library.setUser(signingOut ? null : user?.id ?? null)
}

// Remove the old document synchronously, even if loading the example later fails.
function clearWorkspace() {
  resetKeyState()
  pendingDocument?.abort()
  pendingArchive?.abort()
  analysis?.abort()
  pendingDocument = pendingArchive = analysis = null
  input.value = ''
  paper?.destroy()
  paper = view = tree = original = savedHash = documentToken = selected = null
  library.select(null)
  graph = emptyGraph()
  completed = 0
  for (const id of ['reader', 'forest', 'context-body', 'doc-meta', 'map-meta', 'pagination']) {
    byId(id).replaceChildren()
  }
  byId('doc-title').textContent = '交互示例'
  demoButton.hidden = pager.hidden = true
  notice('upload-status')
  notice('analysis-status')
  actions()
}

function refreshSession(): Promise<boolean> {
  if (signingOut) return Promise.resolve(false)
  if (checking) return checking
  const request = getSession().then(next => {
    if (checking !== request) return false
    const previous = user
    displayUser(next)
    if (previous && previous.id !== next?.id) {
      clearWorkspace()
      void loadDocument()
      notice('session-status', next ? '已切换账户，请从「我的文件」打开或上传 PDF。' : '登录已失效，请重新登录后打开文件。')
    } else if (checkFailed || (next && !previous)) {
      notice('session-status')
    }
    checkFailed = false
    return !!next
  }).catch(() => {
    if (checking !== request) return false
    checkFailed = true
    notice('session-status', '暂时无法确认登录状态，请检查网络后重试。', true)
    return false
  }).finally(() => {
    if (checking === request) checking = null
  })
  checking = request
  return request
}

function sessionExpired() {
  checking = null
  displayUser(null)
  clearWorkspace()
  void loadDocument()
  notice('session-status', '登录已失效或账户已切换，请确认身份后重新打开文件。', true)
  void refreshSession()
}

async function logout() {
  if (signingOut === 'pending' || !user) return
  signingOut = 'pending'
  checking = null
  displayUser(user)
  clearWorkspace()
  void loadDocument()
  notice('session-status', '正在退出登录…')
  try {
    await signOut()
    signingOut = null
    displayUser(null)
    notice('session-status', '已退出登录。')
    sessionChannel?.postMessage('signed-out')
  } catch {
    // A focus event or timer must not repopulate the cleared library after a network error.
    signingOut = 'failed'
    displayUser(user)
    notice('session-status', '已清空本机工作台，但未能确认退出登录。请重试退出。', true)
  }
}

function show(id: string | null, revealTree: boolean, revealPage: boolean) {
  view?.select(id, revealPage)
  tree?.show(id, revealTree)
}
function activate(id: string | null) {
  show(id ?? selected, false, false)
}
function select(id: string, fromPaper: boolean) {
  selected = id
  show(id, true, !fromPaper)
}
function refreshTree() {
  if (!paper) return
  tree = renderTree(byId('forest'), byId('context-body'), paper.sentences, graph, completed,
    activate, id => select(id, false))
  byId('map-meta').textContent = completed ? graph.edges.length + ' 条联系 · ' + graph.orphans.length + ' 个分支待核' : ''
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
  const unfinished = !!documentToken && completed < total
  const ready = unfinished && !analysis && !pendingDocument && !keyCheck
  retryButton.textContent = savedHash ? '重新加载' : '重试存档'
  retryButton.hidden = !original || !!documentToken || !!pendingArchive || !!pendingDocument
  analyzeButton.hidden = !ready || keyAction !== 'analyze'
  byId('recharge').hidden = !ready || keyAction !== 'recharge'
  byId('retry-key').hidden = !ready || keyAction !== 'retry'
  analyzeButton.textContent = completed ? '继续分析' : '分析句间关系'
  byId('analysis-info').hidden = !unfinished
  byId('stop').hidden = !analysis
}

function resetKeyState() {
  keyCheck?.abort()
  keyCheck = null
  keyAction = null
  notice('key-status')
}

async function checkAnalysisKey() {
  if (!user || !paper || !documentToken || completed >= paper.sentences.length ||
      signingOut || pendingDocument || analysis || keyCheck) return
  const controller = new AbortController()
  keyCheck = controller
  actions()
  notice('key-status', '正在检查个人密钥…')
  try {
    const state = await getAnalysisKeyState(user.id, controller.signal)
    if (controller.signal.aborted) return
    keyAction = state === 'active' ? 'analyze' : 'recharge'
    notice('key-status', {
      active: '你的个人密钥已启用。',
      missing: '请先前往账户中心充值，填写自己的密钥。',
      exhausted: '你的个人密钥额度已用尽，请充值后继续。',
      invalid: '你的个人密钥已失效，请前往账户中心更换。',
      blocked: '你的个人密钥暂不可用，请前往账户中心检查。'
    }[state])
  } catch (error) {
    if (controller.signal.aborted) return
    if (error instanceof LoginRequiredError) return sessionExpired()
    keyAction = 'retry'
    notice('key-status', '暂时无法确认个人密钥状态，请稍后重新检查。')
  } finally {
    if (keyCheck === controller) {
      keyCheck = null
      actions()
    }
  }
}

function stopAnalysis() {
  if (!analysis) return
  analysis.abort()
  analysis = null
  actions()
  notice('analysis-status', completed ? '已停止分析。已保存前 ' + completed + ' 句的结果，可继续分析。' : '已停止分析。')
}

async function loadDocument(file?: File | LibraryFile) {
  if (file && signingOut) return
  if (file && !user) {
    notice('session-status', '请先登录，再选择或拖入 PDF。当前文件未上传。')
    byId('login-upload').focus()
    return
  }
  pendingDocument?.abort()
  if (pendingArchive) {
    pendingArchive.abort()
    pendingArchive = null
    notice('analysis-status', savedHash ? '恢复已中断，请重新加载。' : '存档已中断，暂时只能阅读本地文稿。请重试存档。', true)
  }
  stopAnalysis()
  const loading = new AbortController()
  pendingDocument = loading
  const archived = file instanceof File ? null : file
  if (archived) notice('upload-status', '正在打开 ' + archived.name + '…')
  else notice('upload-status', file ? '正在本地读取 PDF 并定位句子…' : '正在打开交互示例…')
  actions()
  let nextPaper: PaperPdf | undefined
  try {
    const { openPdf } = await import('../pdf')
    let source: File
    if (!file) source = await exampleFile(loading.signal)
    else if (file instanceof File) source = file
    else {
      if (!user || loading.signal.aborted) return
      source = await loadArchivedPdf(user.id, file, loading.signal)
    }
    nextPaper = await openPdf(source, loading.signal)
    loading.signal.throwIfAborted()
    const host = element('div', 'pdf-host')
    const nextView = await nextPaper.mount(host, {
      onHover: activate, onSelect: id => select(id, true), onPageChange: updatePage
    })
    // Keep the current paper and its token together until the new reader is ready.
    loading.signal.throwIfAborted()
    paper?.destroy()
    paper = nextPaper
    view = nextView
    original = file ? source : null
    savedHash = archived?.hash ?? null
    library.select(savedHash)
    documentToken = null
    resetKeyState()
    const isExample = !file
    completed = isExample ? paper.sentences.length : 0
    graph = isExample ? annotateExample(paper.sentences) : emptyGraph()
    selected = (isExample ? paper.sentences[1] : paper.sentences[0])?.id ?? null
    setPane('paper')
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
    if (error instanceof LoginRequiredError) return sessionExpired()
    if (error instanceof FileUnavailableError) library.refresh()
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
  if (!user || !original || !paper || documentToken || pendingArchive) return
  const owner = user.id
  const file = original
  const controller = new AbortController()
  pendingArchive = controller
  actions()
  const reopening = savedHash !== null
  notice('analysis-status', reopening ? '正在恢复分析结果…' : '正在保存 PDF 原件并查找已有分析结果，可先阅读原文。')
  const sentences = paper.sentences
  try {
    if (!await refreshSession() || controller.signal.aborted) {
      if (!controller.signal.aborted) notice('analysis-status', '未能确认登录状态，请重试。', true)
      return
    }
    const saved = await archiveDocument(owner, file, sentences, controller.signal, savedHash)
    if (controller.signal.aborted) return
    graph = saved.graph
    completed = saved.completed
    refreshTree()
    documentToken = saved.token
    savedHash = saved.hash
    library.select(savedHash)
    if (!reopening) library.refresh()
    let message = reopening ? '已打开存档。' : 'PDF 原件已保存。'
    if (completed === sentences.length) message += '已恢复全部 ' + completed + ' 句的分析结果。'
    else if (completed) message += '已恢复前 ' + completed + ' 句的分析结果，共 ' + sentences.length + ' 句，可继续分析。'
    notice('analysis-status', message)
    void checkAnalysisKey()
  } catch (error) {
    if (controller.signal.aborted) return
    if (error instanceof LoginRequiredError) return sessionExpired()
    if (error instanceof FileUnavailableError) {
      library.refresh()
      notice('analysis-status', error.message, true)
      return
    }
    const reason = error instanceof Error ? error.message : '请检查网络连接。'
    if (reopening) {
      notice('analysis-status', '未能恢复分析结果。' + reason + ' 请重新加载。', true)
      return
    }
    notice('analysis-status', '未能确认存档。' + reason + ' 仍可阅读本地文稿，请重试存档后再分析。', true)
  } finally {
    if (pendingArchive === controller) { pendingArchive = null; actions() }
  }
}

async function runAnalysis() {
  if (!user || !paper || !documentToken || analysis || pendingDocument || keyCheck ||
      keyAction !== 'analyze' || completed >= paper.sentences.length) return
  const owner = user.id
  const controller = new AbortController()
  const sentences = paper.sentences
  const token = documentToken
  analysis = controller
  actions()
  try {
    if (!await refreshSession() || controller.signal.aborted) return
    while (completed < sentences.length) {
      const count = Math.min(BATCH_SIZE, sentences.length - completed)
      notice('analysis-status', '正在分析第 ' + (completed + 1) + '–' + (completed + count) + ' 句，共 ' + sentences.length + ' 句。')
      const result = await analyzeBatch(owner, sentences, completed, count, token, controller.signal)
      if (controller.signal.aborted) return
      graph.edges.push(...result.edges)
      graph.roots.push(...result.roots)
      graph.orphans.push(...result.orphans)
      graph.notes.push(...result.notes)
      completed += count
      refreshTree()
    }
    notice('analysis-status', '已保存全部 ' + completed + ' 句的分析结果，点击树节点可定位原文。')
  } catch (error) {
    if (controller.signal.aborted) return
    if (error instanceof LoginRequiredError) return sessionExpired()
    if (error instanceof DocumentAccessError) {
      documentToken = null
      resetKeyState()
      notice('analysis-status', error.message + ' 点击「重新加载」可继续使用当前 PDF。', true)
    } else if (error instanceof AccountKeyError) {
      keyAction = 'recharge'
      notice('key-status', error.message)
      notice('analysis-status', completed ? '已保存前 ' + completed + ' 句的分析结果。' : '')
    } else {
      notice('analysis-status', error instanceof Error ? error.message : '服务暂时不可用。', true)
    }
  } finally {
    if (analysis === controller) { analysis = null; actions() }
  }
}

// Returning from the account center may fire both events. Share one session
// check and key lookup, and leave the next paid analysis to an explicit click.
async function onReturn() {
  if (!document.hidden && await refreshSession()) void checkAnalysisKey()
}

signOutButton.addEventListener('click', () => { void logout() })
window.addEventListener('focus', onReturn)
document.addEventListener('visibilitychange', onReturn)
window.addEventListener('pagehide', () => {
  checking = null
  displayUser(null)
  clearWorkspace()
})
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
sessionChannel?.addEventListener('message', () => { checking = null; void refreshSession() })
window.setInterval(() => { if (user && !document.hidden) void refreshSession() }, 60000)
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
byId('retry-key').addEventListener('click', () => { void checkAnalysisKey() })
analyzeButton.addEventListener('click', () => { void runAnalysis() })
byId('stop').addEventListener('click', stopAnalysis)
byId('prev').addEventListener('click', () => view?.goToPage(currentPage - 1))
byId('next').addEventListener('click', () => view?.goToPage(currentPage + 1))
byId<HTMLSelectElement>('zoom').addEventListener('change', event => view?.setZoom(Number((event.target as HTMLSelectElement).value)))

let readingPosition: { y: number; id: string | null } | null = null
function setPane(pane: 'paper' | 'map') {
  if (pane === 'paper') readingPosition = null
  byId('panels').classList.toggle('mobile-map', pane === 'map')
  for (const item of ['map', 'paper']) byId('tab-' + item).setAttribute('aria-pressed', String(item === pane))
}
byId('tab-paper').addEventListener('click', () => {
  const position = readingPosition
  if (!position) return
  setPane('paper')
  if (position.id === selected) window.scrollTo(0, position.y)
  else view?.select(selected, true)
})
byId('tab-map').addEventListener('click', () => {
  if (readingPosition) return
  readingPosition = { y: window.scrollY, id: selected }
  setPane('map')
  tree?.show(selected, true)
})
void refreshSession()
void loadDocument()
