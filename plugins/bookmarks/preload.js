const path = require('path')
const fs = require('fs')
const cp = require('child_process')
const {
  readBookmarksData,
  searchBookmarks,
  isBookmarksLoaded,
  getEnabledBrowsers,
  setEnabledBrowsers,
  getBrowserStatusList
} = require('./bookmarks')
const { registerTools } = require('./mcp')

registerTools()

function openUrlByChrome(url) {
  if (process.platform === 'win32') {
    const suffix = `${path.sep}Google${path.sep}Chrome${path.sep}Application${path.sep}chrome.exe`
    const prefixes = [process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter(Boolean)
    const prefix = prefixes.find(prefix => fs.existsSync(path.join(prefix, suffix)))
    const chromeApp = path.join(prefix, suffix)
    if (chromeApp) {
      cp.spawn(chromeApp, [url], { detached: true })
    } else {
      window.ztools.shellOpenExternal(url)
    }
    return
  }
  if (process.platform === 'darwin') {
    const chromeApp = '/Applications/Google Chrome.app'
    if (fs.existsSync(chromeApp)) {
      cp.spawn('open', ['-a', chromeApp, url], { detached: true })
    } else {
      window.ztools.shellOpenExternal(url)
    }
  }
}

function openUrlByEdge(url) {
  if (process.platform === 'win32') {
    // const args = ['shell:AppsFolder\\Microsoft.MicrosoftEdge_8wekyb3d8bbwe!MicrosoftEdge']
    cp.spawn('start', ['microsoft-edge:' + url], { shell: 'cmd.exe', detached: true }).once('error', () => {
      window.ztools.shellOpenExternal(url)
    })
    return
  }
  if (process.platform === 'darwin') {
    const edgeApp = '/Applications/Microsoft Edge.app'
    if (fs.existsSync(edgeApp)) {
      cp.spawn('open', ['-a', edgeApp, url], { detached: true })
    } else {
      window.ztools.shellOpenExternal(url)
    }
  }
}


function openUrlByEgoLite(url) {
  if (process.platform === 'win32') {
    const suffixes = [
      path.join('Citro Labs', 'ego lite', 'Application', 'ego lite.exe'),
      path.join('Citro Labs', 'ego lite', 'Application', 'ego.exe')
    ]
    const prefixes = [process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter(Boolean)
    let egoLiteApp = null
    for (const prefix of prefixes) {
      for (const suffix of suffixes) {
        const candidate = path.join(prefix, suffix)
        if (fs.existsSync(candidate)) {
          egoLiteApp = candidate
          break
        }
      }
      if (egoLiteApp) break
    }
    if (egoLiteApp) {
      cp.spawn(egoLiteApp, [url], { detached: true })
    } else {
      window.ztools.shellOpenExternal(url)
    }
    return
  }
  if (process.platform === 'darwin') {
    const egoLiteApp = '/Applications/ego lite.app'
    if (fs.existsSync(egoLiteApp)) {
      cp.spawn('open', ['-a', egoLiteApp, url], { detached: true })
    } else {
      window.ztools.shellOpenExternal(url)
    }
  }
}

function openBookmarkUrl(item) {
  if (!item || !item.url) return
  if (item.browser === 'chrome') {
    openUrlByChrome(item.url)
  } else if (item.browser === 'edge') {
    openUrlByEdge(item.url)
  } else if (item.browser === 'egolite') {
    openUrlByEgoLite(item.url)
  } else {
    window.ztools.shellOpenExternal(item.url)
  }
}


window.ztools.onMainPush(({ payload }) => {
  if (!isBookmarksLoaded()) readBookmarksData(window.ztools.getPath('appData'))
  const bookmarks = searchBookmarks(payload)
  const data = bookmarks.slice(0, 6).map(x => ({ text: x.title + ' ' + x.url, title: x.description, icon: x.icon, browser: x.browser, url: x.url }))
  if (bookmarks.length > 6) {
    data.pop()
    data.push({ highlight: false, text: '共搜索到 ' + bookmarks.length + ' 条书签，查看更多...' })
  }
  return { type: 'list', data }
}, ({ option }) => {
  openBookmarkUrl(option)
})

const featureAction = {
  mode: 'list',
  args: {
    enter: (action, callbackSetList) => {
      removeSettingsOverlay()
      if (!isBookmarksLoaded()) readBookmarksData(window.ztools.getPath('appData'))
      if (action.code === 'search') setTimeout(() => { window.ztools.setSubInputValue(action.payload) })
    },
    search: (action, searchWord, callbackSetList) => {
      callbackSetList(searchBookmarks(searchWord))
    },
    select: (action, itemData) => {
      window.ztools.hideMainWindow(false)
      openBookmarkUrl(itemData)
      window.ztools.outPlugin()
    }
  }
}

window.exports = {
  bookmarks: featureAction,
  search: featureAction
}

function escHtml (s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

let toastTimer = null
function showSettingsToast (msg) {
  const root = document.getElementById('bm-settings-root')
  if (!root) return
  let toast = document.getElementById('bm-settings-toast')
  if (!toast) {
    toast = document.createElement('div')
    toast.id = 'bm-settings-toast'
    toast.className = 'bm-toast'
    root.appendChild(toast)
  }
  toast.textContent = msg
  toast.classList.add('show')
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.classList.remove('show')
  }, 1800)
}

function injectSettingsStyle () {
  if (document.getElementById('bm-settings-style')) return
  const style = document.createElement('style')
  style.id = 'bm-settings-style'
  style.textContent = `
    #bm-settings-root {
      --bm-text: #1d1d1f;
      --bm-muted: #6e6e73;
      --bm-card-bg: rgba(255, 255, 255, 0.78);
      --bm-card-border: rgba(0, 0, 0, 0.08);
      --bm-row-hover: rgba(0, 0, 0, 0.03);
      --bm-divider: rgba(0, 0, 0, 0.06);
      --bm-switch-off: #d1d1d6;
      --bm-switch-on: #34c759;
      --bm-badge-ok-bg: rgba(52, 199, 89, 0.14);
      --bm-badge-ok-text: #248a3d;
      --bm-badge-none-bg: rgba(142, 142, 147, 0.15);
      --bm-badge-none-text: #6e6e73;
      --bm-toast-bg: rgba(28, 28, 30, 0.88);
      --bm-toast-text: #ffffff;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      color: var(--bm-text);
      padding: 18px 20px 22px;
      box-sizing: border-box;
      user-select: none;
    }
    html.dark #bm-settings-root {
      --bm-text: #f5f5f7;
      --bm-muted: #98989d;
      --bm-card-bg: rgba(44, 44, 46, 0.72);
      --bm-card-border: rgba(255, 255, 255, 0.1);
      --bm-row-hover: rgba(255, 255, 255, 0.04);
      --bm-divider: rgba(255, 255, 255, 0.08);
      --bm-switch-off: #48484a;
      --bm-switch-on: #30d158;
      --bm-badge-ok-bg: rgba(48, 209, 88, 0.18);
      --bm-badge-ok-text: #30d158;
      --bm-badge-none-bg: rgba(152, 152, 157, 0.16);
      --bm-badge-none-text: #98989d;
      --bm-toast-bg: rgba(245, 245, 247, 0.92);
      --bm-toast-text: #1c1c1e;
    }
    .bm-header {
      margin-bottom: 14px;
    }
    .bm-title {
      font-size: 16px;
      font-weight: 600;
      margin: 0 0 4px;
      line-height: 1.3;
    }
    .bm-subtitle {
      font-size: 12px;
      color: var(--bm-muted);
      margin: 0;
    }
    .bm-card {
      background: var(--bm-card-bg);
      border: 1px solid var(--bm-card-border);
      border-radius: 12px;
      overflow: hidden;
    }
    .bm-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px;
      gap: 12px;
      transition: background 0.15s ease;
    }
    .bm-row + .bm-row {
      border-top: 1px solid var(--bm-divider);
    }
    .bm-row:hover {
      background: var(--bm-row-hover);
    }
    .bm-row-left {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .bm-icon {
      width: 30px;
      height: 30px;
      border-radius: 7px;
      object-fit: contain;
      flex-shrink: 0;
    }
    .bm-info {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }
    .bm-name-line {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .bm-name {
      font-size: 14px;
      font-weight: 500;
    }
    .bm-badge {
      font-size: 11px;
      padding: 1px 7px;
      border-radius: 999px;
      line-height: 1.5;
    }
    .bm-badge-ok {
      background: var(--bm-badge-ok-bg);
      color: var(--bm-badge-ok-text);
    }
    .bm-badge-none {
      background: var(--bm-badge-none-bg);
      color: var(--bm-badge-none-text);
    }
    .bm-path {
      font-size: 11px;
      color: var(--bm-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 440px;
    }
    .bm-switch {
      position: relative;
      display: inline-block;
      width: 42px;
      height: 24px;
      flex-shrink: 0;
      cursor: pointer;
    }
    .bm-switch input {
      opacity: 0;
      width: 0;
      height: 0;
      position: absolute;
    }
    .bm-slider {
      position: absolute;
      inset: 0;
      background-color: var(--bm-switch-off);
      border-radius: 24px;
      transition: background-color 0.2s ease;
    }
    .bm-slider::before {
      content: "";
      position: absolute;
      height: 20px;
      width: 20px;
      left: 2px;
      top: 2px;
      background-color: #ffffff;
      border-radius: 50%;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
      transition: transform 0.2s ease;
    }
    .bm-switch input:checked + .bm-slider {
      background-color: var(--bm-switch-on);
    }
    .bm-switch input:checked + .bm-slider::before {
      transform: translateX(18px);
    }
    .bm-toast {
      position: fixed;
      left: 50%;
      bottom: 16px;
      transform: translateX(-50%) translateY(8px);
      background: var(--bm-toast-bg);
      color: var(--bm-toast-text);
      font-size: 12px;
      padding: 6px 14px;
      border-radius: 999px;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.18s ease, transform 0.18s ease;
    }
    .bm-toast.show {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
  `
  document.head.appendChild(style)
}

function removeSettingsOverlay () {
  if (typeof document === 'undefined') return
  const root = document.getElementById('bm-settings-root')
  if (root) root.remove()
  try {
    const listEl = document.querySelector('.ztools-list')
    if (listEl && listEl.style.display === 'none') {
      listEl.style.display = ''
    }
  } catch (e) {}
}

function applyTheme () {
  if (typeof document === 'undefined') return
  try {
    let isDark = false
    if (window.ztools && typeof window.ztools.isDarkColors === 'function') {
      isDark = !!window.ztools.isDarkColors()
    } else if (window.matchMedia) {
      isDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    }
    document.documentElement.classList.toggle('dark', isDark)
  } catch (e) {}
}

function renderSettingsPage () {
  if (typeof document === 'undefined') return
  try { window.ztools.removeSubInput() } catch (e) {}
  injectSettingsStyle()
  applyTheme()

  try {
    const listEl = document.querySelector('.ztools-list')
    if (listEl) listEl.style.display = 'none'
  } catch (e) {}

  let root = document.getElementById('bm-settings-root')
  if (!root) {
    root = document.createElement('div')
    root.id = 'bm-settings-root'
    document.body.appendChild(root)
  }
  root.style.cssText = 'width:100%;box-sizing:border-box;background:transparent;'

  const appData = window.ztools.getPath('appData')
  const browsers = getBrowserStatusList(appData)

  const rowsHtml = browsers.map(b => {
    const badgeClass = b.detected ? 'bm-badge bm-badge-ok' : 'bm-badge bm-badge-none'
    const badgeText = b.detected ? '已检测到' : '未检测到'
    const checkedAttr = b.enabled ? ' checked' : ''
    return `
      <div class="bm-row">
        <div class="bm-row-left">
          <img class="bm-icon" src="${escHtml(b.icon)}" alt="${escHtml(b.name)}" />
          <div class="bm-info">
            <div class="bm-name-line">
              <span class="bm-name">${escHtml(b.name)}</span>
              <span class="${badgeClass}">${badgeText}</span>
            </div>
            <div class="bm-path" title="${escHtml(b.dataDir)}">${escHtml(b.dataDir || '当前平台不支持')}</div>
          </div>
        </div>
        <label class="bm-switch" title="${b.enabled ? '关闭扫描' : '开启扫描'}">
          <input type="checkbox" data-browser-id="${escHtml(b.id)}" data-browser-name="${escHtml(b.name)}"${checkedAttr} />
          <span class="bm-slider"></span>
        </label>
      </div>
    `
  }).join('')

  root.innerHTML = `
    <div class="bm-settings">
      <div class="bm-header">
        <h2 class="bm-title">浏览器书签扫描设置</h2>
        <p class="bm-subtitle">选择需要扫描书签的浏览器，切换开关后立即生效</p>
      </div>
      <div class="bm-card">${rowsHtml}</div>
    </div>
  `

  root.querySelectorAll('input[data-browser-id]').forEach(input => {
    input.addEventListener('change', () => {
      const browserId = input.getAttribute('data-browser-id')
      const browserName = input.getAttribute('data-browser-name')
      const enabledSet = new Set(getEnabledBrowsers())
      if (input.checked) {
        enabledSet.add(browserId)
      } else {
        enabledSet.delete(browserId)
      }
      setEnabledBrowsers(Array.from(enabledSet))
      readBookmarksData(appData)
      showSettingsToast(`${input.checked ? '已开启' : '已关闭'} ${browserName} 书签扫描`)
    })
  })

  try {
    window.ztools.setExpendHeight(1)
    setTimeout(() => {
      try {
        const h = Math.min(Math.max(root.scrollHeight || 0, 260), 560)
        window.ztools.setExpendHeight(h)
      } catch (e) {}
    }, 60)
  } catch (e) {}
  setTimeout(() => { try { window.ztools.removeSubInput() } catch (e) {} }, 100)
}

try {
  if (window.ztools && typeof window.ztools.onThemeChange === 'function') {
    window.ztools.onThemeChange((themeInfo) => {
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('dark', !!(themeInfo && themeInfo.isDark))
      }
    })
  }
} catch (e) {}

try {
  if (window.ztools && typeof window.ztools.onPluginEnter === 'function') {
    window.ztools.onPluginEnter((payload) => {
      if (payload && payload.code === 'settings') {
        renderSettingsPage()
      } else {
        removeSettingsOverlay()
      }
    })
  }
} catch (e) {}

