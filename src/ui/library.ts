import { listDocuments, LoginRequiredError } from './client'
import type { LibraryFile } from './client'
import { byId, element } from './model'

function fileButton(file: LibraryFile) {
  const button = element('button', 'file-row')
  button.type = 'button'
  button.title = '重新打开 ' + file.name
  const icon = element('span', 'file-mark')
  icon.setAttribute('aria-hidden', 'true')
  const date = new Date(file.uploadedAt * 1000).toLocaleDateString('zh-CN')
  const size = file.bytes < 1048576
    ? Math.ceil(file.bytes / 1024) + ' KiB'
    : (file.bytes / 1048576).toFixed(1) + ' MiB'
  button.append(icon, element('bdi', '', file.name), element('span', 'file-detail', date + ' · ' + size))
  return button
}

export function createLibrary(open: (file: LibraryFile) => void, checkSession: () => void) {
  const list = byId('file-list')
  const status = byId('file-status')
  const more = byId<HTMLButtonElement>('more-files')
  const buttons = new Map<string, HTMLButtonElement>()
  let owner: string | null = null
  let active: string | null = null
  let pending: AbortController | null = null
  let offset = 0

  function select(hash: string | null) {
    if (active) buttons.get(active)?.removeAttribute('aria-current')
    active = hash
    if (active) buttons.get(active)?.setAttribute('aria-current', 'true')
  }

  function refresh() {
    pending?.abort()
    buttons.clear()
    list.replaceChildren()
    more.hidden = true
    offset = 0
    if (owner) void loadPage()
    else {
      status.textContent = '登录后可打开已上传的文件'
      status.hidden = false
    }
  }

  async function loadPage() {
    if (!owner) return
    const controller = new AbortController()
    pending = controller
    more.hidden = true
    status.textContent = '正在加载文件列表…'
    status.hidden = false
    try {
      const page = await listDocuments(owner, offset, controller.signal)
      if (controller.signal.aborted) return
      offset += page.files.length
      for (const file of page.files) {
        if (buttons.has(file.hash)) continue
        const button = fileButton(file)
        buttons.set(file.hash, button)
        if (file.hash === active) button.setAttribute('aria-current', 'true')
        button.addEventListener('click', () => open(file))
        const row = document.createElement('li')
        row.append(button)
        list.append(row)
      }
      status.hidden = buttons.size > 0
      status.textContent = buttons.size ? '' : '还没有文件，上传后可在这里重新打开'
      more.textContent = '加载更多'
      more.hidden = !page.hasMore
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof LoginRequiredError) {
        buttons.clear()
        list.replaceChildren()
        offset = 0
        checkSession()
      }
      status.textContent = '暂时无法加载文件列表'
      more.textContent = '重试加载'
      more.hidden = false
    } finally {
      if (pending === controller) pending = null
    }
  }

  more.addEventListener('click', () => { void loadPage() })
  function setUser(id: string | null) {
    if (owner === id) return
    owner = id
    active = null
    refresh()
  }
  return { setUser, select, refresh }
}
