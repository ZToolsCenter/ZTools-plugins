'use strict'

/**
 * 链接转 IDM 下载 —— preload
 *
 * 运行在插件页面的 preload 上下文（contextIsolation: false / sandbox: false），
 * 因此可以直接 require Node 模块，并把能力挂到 window 上供 index.js 调用。
 */

const http = require('node:http')
const https = require('node:https')
const fs = require('node:fs')

const urlParse = require('./lib/url-parse')
const idm = require('./lib/idm')

/** Electron 渲染进程模块，preload 里可直接拿到剪贴板能力 */
let electronClipboard = null
try {
  const electron = require('electron')
  electronClipboard = electron.clipboard || null
} catch {
  electronClipboard = null
}

const STORAGE_KEY_SETTINGS = 'link-to-idm:settings'
const STORAGE_KEY_PENDING = 'link-to-idm:pending'

const DEFAULT_SETTINGS = {
  saveDir: '',
  autoSend: true,
  queueOnly: false,
  probeHeaders: true
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

/** 上一次发送记录，用于 30 秒内重复发送提示 */
let lastSent = { url: '', fileName: '', at: 0 }

/** 等待处理的项目（由 onPluginEnter 写入，界面读取） */
let pending = null

/** 界面注册的待处理变更回调 */
const pendingListeners = new Set()

/**
 * 取宿主 API，未就绪时返回 null（用于可选能力）。
 * @returns {object | null}
 */
function tryZtools() {
  return window.ztools || null
}

/**
 * 读取设置。
 * @returns {{ saveDir: string, autoSend: boolean, queueOnly: boolean, probeHeaders: boolean }}
 */
function getSettings() {
  const host = tryZtools()
  let stored = null
  try {
    stored = host ? host.dbStorage.getItem(STORAGE_KEY_SETTINGS) : null
  } catch {
    stored = null
  }
  if (!stored || typeof stored !== 'object') {
    return { ...DEFAULT_SETTINGS }
  }
  return {
    saveDir: typeof stored.saveDir === 'string' ? stored.saveDir : DEFAULT_SETTINGS.saveDir,
    autoSend: typeof stored.autoSend === 'boolean' ? stored.autoSend : DEFAULT_SETTINGS.autoSend,
    queueOnly: typeof stored.queueOnly === 'boolean' ? stored.queueOnly : DEFAULT_SETTINGS.queueOnly,
    probeHeaders: typeof stored.probeHeaders === 'boolean'
      ? stored.probeHeaders
      : DEFAULT_SETTINGS.probeHeaders
  }
}

/**
 * 保存设置。
 * @param {Partial<typeof DEFAULT_SETTINGS>} patch 需要修改的字段
 * @returns {{ saveDir: string, autoSend: boolean, queueOnly: boolean, probeHeaders: boolean }}
 */
function saveSettings(patch = {}) {
  const next = { ...getSettings() }
  if (typeof patch.saveDir === 'string') next.saveDir = patch.saveDir
  if (typeof patch.autoSend === 'boolean') next.autoSend = patch.autoSend
  if (typeof patch.queueOnly === 'boolean') next.queueOnly = patch.queueOnly
  if (typeof patch.probeHeaders === 'boolean') next.probeHeaders = patch.probeHeaders

  const host = tryZtools()
  try {
    if (host) host.dbStorage.setItem(STORAGE_KEY_SETTINGS, next)
  } catch (error) {
    console.warn('[link-to-idm] 保存设置失败:', error)
  }
  return next
}

/**
 * 实际使用的保存目录：用户设置优先，否则取 IDM 默认目录。
 * @returns {{ saveDir: string, source: 'settings' | 'registry' | 'default' }}
 */
function resolveSaveDir() {
  const settings = getSettings()
  if (settings.saveDir) {
    return { saveDir: settings.saveDir, source: 'settings' }
  }
  const fallback = idm.resolveDefaultSaveDir()
  return { saveDir: fallback.saveDir, source: fallback.source }
}

/**
 * 通过 HEAD 请求读取 content-disposition / content-type，用于补全文件名。
 * 只做最多 3 次跳转，5 秒超时；任何失败都静默返回空结果。
 *
 * @param {string} url 链接
 * @returns {Promise<{ fileName: string, contentType: string, contentLength: number }>}
 */
function probeHeaders(url, redirectCount = 0) {
  return new Promise((resolve) => {
    const empty = { fileName: '', contentType: '', contentLength: 0 }
    let target
    try {
      target = new URL(url)
    } catch {
      resolve(empty)
      return
    }

    const client = target.protocol === 'http:' ? http : https
    let request
    try {
      request = client.request(
        target,
        {
          method: 'HEAD',
          timeout: 5000,
          headers: {
            'User-Agent': USER_AGENT,
            Accept: '*/*'
          }
        },
        (response) => {
          const status = response.statusCode || 0

          // 跟随跳转
          if (status >= 300 && status < 400 && response.headers.location && redirectCount < 3) {
            response.resume()
            let nextUrl
            try {
              nextUrl = new URL(response.headers.location, target).href
            } catch {
              resolve(empty)
              return
            }
            probeHeaders(nextUrl, redirectCount + 1).then(resolve)
            return
          }

          const headers = response.headers || {}
          const fileName = urlParse.fileNameFromContentDisposition(headers['content-disposition'])
          const contentType = String(headers['content-type'] || '')
          const contentLength = Number(headers['content-length'] || 0)

          response.resume()
          resolve({
            fileName,
            contentType,
            contentLength: Number.isFinite(contentLength) ? contentLength : 0
          })
        }
      )
    } catch {
      resolve(empty)
      return
    }

    request.on('timeout', () => {
      request.destroy()
      resolve(empty)
    })
    request.on('error', () => resolve(empty))
    request.end()
  })
}

/**
 * 分析一段输入，得到下载信息。
 *
 * @param {unknown} input 用户输入
 * @param {{ probe?: boolean }} [options] probe 是否允许发 HEAD 请求
 * @returns {Promise<{
 *   ok: boolean,
 *   reason?: string,
 *   url: string,
 *   fileName: string,
 *   extension: string,
 *   nameSource: 'path' | 'query' | 'header' | 'timestamp' | 'none',
 *   contentLength: number,
 *   host: string
 * }>}
 */
async function analyze(input, options = {}) {
  const parsed = urlParse.parseDownloadUrl(input)
  if (!parsed.ok) {
    return {
      ok: false,
      reason: parsed.reason,
      url: '',
      fileName: '',
      extension: '',
      nameSource: 'none',
      contentLength: 0,
      host: ''
    }
  }

  const url = parsed.url
  let host = ''
  try {
    host = new URL(url).host
  } catch {
    host = ''
  }

  const fromUrl = urlParse.fileNameFromUrl(url)
  let fileName = fromUrl.fileName
  let nameSource = fromUrl.source
  let contentLength = 0

  const needProbe = options.probe !== false && (!fileName || !urlParse.looksLikeFileName(fileName))
  if (needProbe) {
    const probe = await probeHeaders(url)
    contentLength = probe.contentLength
    if (probe.fileName) {
      fileName = probe.fileName
      nameSource = 'header'
    } else if (fileName && !urlParse.looksLikeFileName(fileName)) {
      const ext = urlParse.extensionFromContentType(probe.contentType)
      if (ext) {
        fileName = fileName + '.' + ext
        nameSource = fromUrl.source === 'none' ? 'header' : fromUrl.source
      }
    }
  }

  if (!fileName) {
    fileName = urlParse.buildTimestampFileName()
    nameSource = 'timestamp'
  }

  fileName = urlParse.truncateFileName(urlParse.sanitizeFileName(fileName) || fileName)
  const { ext } = urlParse.splitExtension(fileName)

  return {
    ok: true,
    url,
    fileName,
    extension: ext,
    nameSource,
    contentLength,
    host
  }
}

/**
 * 把一条下载任务发送给 IDM。
 *
 * @param {{ url: string, fileName?: string, saveDir?: string, queueOnly?: boolean }} task 任务
 * @returns {Promise<{ ok: boolean, error?: string, fileName?: string, saveDir?: string, exePath?: string, duplicate?: boolean }>}
 */
async function send(task = {}) {
  const settings = getSettings()
  const target = resolveSaveDir()
  const saveDir = typeof task.saveDir === 'string' && task.saveDir.trim()
    ? task.saveDir.trim()
    : target.saveDir

  const parsed = urlParse.parseDownloadUrl(task.url)
  if (!parsed.ok) {
    return { ok: false, error: parsed.reason }
  }

  const fileName = urlParse.truncateFileName(
    urlParse.sanitizeFileName(task.fileName || '') || urlParse.buildTimestampFileName()
  )

  if (!saveDir) {
    return { ok: false, error: '未设置保存目录' }
  }
  if (!fs.existsSync(saveDir)) {
    return { ok: false, error: '保存目录不存在: ' + saveDir }
  }

  const now = Date.now()
  if (lastSent.url === parsed.url && lastSent.fileName === fileName && now - lastSent.at < 30000) {
    return {
      ok: false,
      duplicate: true,
      error: '30 秒内已经发送过同一个任务，请勿重复操作',
      fileName,
      saveDir
    }
  }

  const queueOnly = typeof task.queueOnly === 'boolean' ? task.queueOnly : settings.queueOnly
  const result = await idm.sendToIdm({
    url: parsed.url,
    saveDir,
    fileName,
    queueOnly
  })

  if (result.ok) {
    lastSent = { url: parsed.url, fileName, at: now }
  }

  return {
    ok: result.ok,
    error: result.error,
    unverified: Boolean(result.unverified),
    fileName,
    saveDir,
    exePath: result.exePath
  }
}

/**
 * 记录一条待处理任务并通知界面。
 * @param {object} item 任务
 * @returns {void}
 */
function setPending(item) {
  pending = item
  const host = tryZtools()
  try {
    if (host) host.dbStorage.setItem(STORAGE_KEY_PENDING, item)
  } catch {
    // 忽略存储失败，内存里仍可用
  }
  for (const listener of pendingListeners) {
    try {
      listener(item)
    } catch (error) {
      console.warn('[link-to-idm] pending 回调异常:', error)
    }
  }
}

/**
 * 读取待处理任务。
 * @returns {object | null}
 */
function getPending() {
  if (pending) return pending
  const host = tryZtools()
  try {
    const stored = host ? host.dbStorage.getItem(STORAGE_KEY_PENDING) : null
    if (stored && typeof stored === 'object') {
      pending = stored
      return stored
    }
  } catch {
    // 忽略
  }
  return null
}

/**
 * 清空待处理任务。
 * @returns {void}
 */
function clearPending() {
  pending = null
  const host = tryZtools()
  try {
    if (host) host.dbStorage.removeItem(STORAGE_KEY_PENDING)
  } catch {
    // 忽略
  }
}

/**
 * 处理一次「进入插件」：解析输入，按设置决定是否立即发送。
 *
 * 注意：从搜索栏 mainPush 结果进入时，宿主会把选中项放在 action.option 里，
 * 并把 from 置为 "main"。此时用户已经在搜索结果里做过选择，不能再自动发送一次，
 * 否则会重复提交给 IDM。
 *
 * @param {{ code?: string, type?: string, payload?: unknown, from?: string, option?: object }} action
 *   宿主传入的进入参数
 * @returns {Promise<object | null>} 分析结果
 */
async function handleEnter(action) {
  const type = action && action.type ? action.type : 'text'
  const payload = action ? action.payload : ''
  const code = action && action.code ? action.code : ''
  const fromMainPush = Boolean(action && (action.from === 'main' || action.option))

  // 通过「打开面板」关键词进入：不分析输入，直接给空白面板
  if (code === 'open-panel') {
    return null
  }

  if (type !== 'regex' && type !== 'text' && type !== 'over') {
    return null
  }
  if (typeof payload !== 'string' || !payload.trim()) {
    return null
  }

  const info = await analyze(payload)

  if (!info.ok) {
    setPending({ ...info, raw: payload, code, handled: false })
    return info
  }

  // 从搜索栏结果进入：只展示面板，不自动发送
  if (fromMainPush) {
    setPending({ ...info, raw: payload, code, handled: false, fromMainPush: true })
    return info
  }

  const settings = getSettings()

  if (settings.autoSend) {
    const result = await send({ url: info.url, fileName: info.fileName })
    setPending({ ...info, raw: payload, code, handled: true, result })
    const host = tryZtools()
    try {
      if (host) {
        if (result.ok) {
          const text = result.unverified
            ? '已提交给 IDM：' + info.fileName + '（请确认是否已入队）'
            : '已发送到 IDM：' + info.fileName
          await host.showToast(text, { type: 'success' })
        } else {
          await host.showToast(result.error || '发送失败', { type: 'error' })
        }
      }
    } catch {
      // toast 失败不影响主流程
    }
    return { ...info, result }
  }

  setPending({ ...info, raw: payload, code, handled: false })
  return info
}

/**
 * 注册搜索栏内联结果（mainPush）。
 *
 * 与 send-to-idm 功能共用同一条 regex 命令，因此需要用户在插件详情里
 * 手动开启「搜索栏推送」后才会出现；关闭时不影响粘贴链接直接下载。
 *
 * @returns {void}
 */
function registerMainPush() {
  const host = tryZtools()
  if (!host || typeof host.onMainPush !== 'function') return

  host.onMainPush(
    ({ payload }) => {
      const info = urlParse.parseDownloadUrl(payload)
      if (!info.ok) {
        return { type: 'list', data: [] }
      }
      const nameInfo = urlParse.fileNameFromUrl(info.url)
      const title = nameInfo.fileName || info.url
      return {
        type: 'list',
        data: [
          {
            text: '用 IDM 下载',
            title,
            icon: 'logo.png',
            action: 'send',
            url: info.url,
            fileName: nameInfo.fileName
          },
          {
            text: '打开面板调整',
            title: '可修改文件名和保存目录',
            icon: 'logo.png',
            action: 'panel',
            url: info.url,
            fileName: nameInfo.fileName
          }
        ]
      }
    },
    ({ option }) => {
      // 宿主把用户选中的结果项原样放在 option 里
      if (!option || typeof option.url !== 'string') return false
      if (option.action === 'send') {
        void send({ url: option.url, fileName: option.fileName }).then((result) => {
          const current = tryZtools()
          try {
            if (current) {
              if (result.ok) {
                const text = result.unverified
                  ? '已提交给 IDM：' + result.fileName + '（请确认是否已入队）'
                  : '已发送到 IDM：' + result.fileName
                void current.showToast(text, { type: 'success' })
              } else {
                void current.showToast(result.error || '发送失败', { type: 'error' })
              }
            }
          } catch {
            // 忽略
          }
        })
        return false
      }
      // 打开面板：交给 handleEnter 填充待处理项，这里只要求进入插件
      return option.action === 'panel'
    }
  )
}

/**
 * 选择保存目录。
 * @returns {string} 选中的目录，取消返回空串
 */
function chooseDir() {
  const host = tryZtools()
  if (!host || typeof host.showOpenDialog !== 'function') return ''
  try {
    const paths = host.showOpenDialog({
      title: '选择 IDM 下载保存目录',
      properties: ['openDirectory', 'createDirectory']
    })
    if (Array.isArray(paths) && paths.length > 0) {
      return paths[0]
    }
    return ''
  } catch (error) {
    console.warn('[link-to-idm] 选择目录失败:', error)
    return ''
  }
}

/**
 * 组装界面需要的完整状态。
 * @returns {object}
 */
function getState() {
  const env = idm.getEnvironment()
  const settings = getSettings()
  const target = resolveSaveDir()
  return {
    settings,
    saveDir: target.saveDir,
    saveDirSource: target.source,
    env,
    pending: getPending(),
    isWindows: (() => {
      const host = tryZtools()
      try {
        return host && typeof host.isWindows === 'function' ? host.isWindows() : process.platform === 'win32'
      } catch {
        return process.platform === 'win32'
      }
    })()
  }
}

// ---------------------------------------------------------------------------
// 暴露给页面
// ---------------------------------------------------------------------------

window.linkToIdm = {
  getState,
  analyze,
  send,
  getSettings,
  saveSettings,
  chooseDir,
  getPending,
  clearPending,
  resolveSaveDir,
  openIdmWebsite() {
    const host = tryZtools()
    if (host && typeof host.shellOpenExternal === 'function') {
      host.shellOpenExternal('https://www.internetdownloadmanager.com/')
    }
  },
  openFolder(dir) {
    const host = tryZtools()
    const target = dir || resolveSaveDir().saveDir
    if (host && typeof host.shellOpenPath === 'function' && target) {
      host.shellOpenPath(target)
    }
  },
  copyText(text) {
    const host = tryZtools()
    if (host && typeof host.copyText === 'function') {
      host.copyText(String(text || ''))
      return true
    }
    return false
  },
  /**
   * 读取剪贴板纯文本。优先用 Electron clipboard，其次退回 navigator.clipboard。
   * @returns {Promise<string>}
   */
  async readClipboardText() {
    try {
      if (electronClipboard && typeof electronClipboard.readText === 'function') {
        return String(electronClipboard.readText() || '')
      }
    } catch {
      // 继续走兜底
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.readText) {
        return String((await navigator.clipboard.readText()) || '')
      }
    } catch {
      // 忽略
    }
    return ''
  },
  hideMainWindow() {
    const host = tryZtools()
    if (host && typeof host.hideMainWindow === 'function') {
      void host.hideMainWindow()
    }
  },
  setHeight(height) {
    const host = tryZtools()
    if (host && typeof host.setExpendHeight === 'function') {
      void host.setExpendHeight(Number(height) || 560)
    }
  },
  toast(message, type) {
    const host = tryZtools()
    if (host && typeof host.showToast === 'function') {
      void host.showToast(String(message || ''), type ? { type } : undefined)
    }
  },
  onPendingChange(callback) {
    if (typeof callback !== 'function') return () => {}
    pendingListeners.add(callback)
    return () => pendingListeners.delete(callback)
  }
}

// ---------------------------------------------------------------------------
// 宿主事件
// ---------------------------------------------------------------------------

const host = tryZtools()

if (host && typeof host.onPluginEnter === 'function') {
  host.onPluginEnter((action) => {
    handleEnter(action).catch((error) => {
      console.error('[link-to-idm] 处理进入事件失败:', error)
      try {
        if (host.showToast) {
          void host.showToast('处理链接失败: ' + (error && error.message ? error.message : error), {
            type: 'error'
          })
        }
      } catch {
        // 忽略
      }
    })
  })
}

registerMainPush()
