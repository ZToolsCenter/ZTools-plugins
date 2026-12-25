// 插件 preload：向渲染进程暴露 window.services.anydoc。
// 重活（文档转换、OCR、ASR、组件下载）都在 worker 子进程里跑；这里负责生命周期、宿主 API 和事件转发。
const { spawn, spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { StringDecoder } = require('node:string_decoder')

const ztools = window.ztools

const DATA_DIR = path.join(ztools.getPath('userData'), 'anydoc')
const TMP_DIR = path.join(DATA_DIR, 'tmp')
const HISTORY_PATH = path.join(DATA_DIR, 'history.json')
const WORKER_PATH = path.join(__dirname, 'worker', 'index.cjs')

const ACTIVE_STATES = new Set(['running', 'need-download', 'need-confirm'])
const MAX_HISTORY = 50
const HISTORY_TEXT_CAP = 1_000_000 // 历史记录每条最多保留的字符数
const PREVIEW_CAP = 200_000

let worker = null
let workerDecoder = null
let workerBuffer = ''
let active = null // 当前/最近一次任务的状态，供重新进入时恢复
let activeFfmpeg = null // { jobId, promise } 正在运行的宿主 ffmpeg
let pendingRequests = new Map() // reqId -> resolve
let reqSeq = 0
const results = new Map() // resultId -> 完整文本
const MAX_RESULTS = 3
let history = loadHistory()

function log(...args) {
  console.error('[anydoc]', ...args)
}

// ---------- 解析历史 ----------

function loadHistory() {
  try {
    const raw = fs.readFileSync(HISTORY_PATH, 'utf8')
    const list = JSON.parse(raw)
    if (!Array.isArray(list)) return []
    return list
      .filter((e) => e && typeof e.id === 'string' && typeof e.text === 'string')
      .slice(0, MAX_HISTORY)
  } catch {
    return []
  }
}

function saveHistory() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    const tmp = `${HISTORY_PATH}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(history), 'utf8')
    fs.renameSync(tmp, HISTORY_PATH)
  } catch (err) {
    log('save history failed', err.message)
  }
}

function trimResults() {
  while (results.size > MAX_RESULTS) {
    const oldest = results.keys().next().value
    results.delete(oldest)
  }
}

function historyMeta(entry) {
  return {
    id: entry.id,
    fileName: entry.fileName,
    filePath: entry.filePath,
    engine: entry.engine,
    format: entry.format,
    totalChars: entry.totalChars,
    durationMs: entry.durationMs,
    warnings: entry.warnings || [],
    createdAt: entry.createdAt,
    textTruncated: Boolean(entry.textTruncated)
  }
}

function resultFromEntry(entry) {
  const preview = entry.text.slice(0, PREVIEW_CAP)
  const warnings = Array.isArray(entry.warnings) ? [...entry.warnings] : []
  if (entry.textTruncated && !warnings.some((w) => String(w).includes('历史记录仅保留'))) {
    warnings.push(`完整内容超过 ${HISTORY_TEXT_CAP.toLocaleString()} 字符，历史记录仅保留前 ${HISTORY_TEXT_CAP.toLocaleString()} 字符`)
  }
  return {
    resultId: entry.id,
    format: entry.format,
    preview,
    totalChars: entry.totalChars,
    truncatedForPreview: entry.totalChars > preview.length,
    engine: entry.engine,
    durationMs: entry.durationMs,
    warnings
  }
}

function recordHistory({ id, fileName, filePath, fullText, meta }) {
  const text = fullText.length > HISTORY_TEXT_CAP ? fullText.slice(0, HISTORY_TEXT_CAP) : fullText
  let fileSize = -1
  let mtimeMs = -1
  if (filePath) {
    try {
      const st = fs.statSync(filePath)
      fileSize = st.size
      mtimeMs = st.mtimeMs
    } catch {
      /* 文件可能已被移走，仍然记录历史 */
    }
  }
  const entry = {
    id,
    fileName: fileName || '未命名',
    filePath: filePath || '',
    fileSize,
    mtimeMs,
    engine: meta.engine,
    format: meta.format,
    totalChars: meta.totalChars,
    durationMs: meta.durationMs,
    warnings: meta.warnings || [],
    createdAt: Date.now(),
    text,
    textTruncated: fullText.length > HISTORY_TEXT_CAP
  }
  // 同一个文件重新解析时替换旧记录，避免历史里出现重复文件
  const isSameFile = (e) =>
    filePath && e.filePath === filePath && e.fileSize === fileSize && e.mtimeMs === mtimeMs
  history = [entry, ...history.filter((e) => e.id !== id && !isSameFile(e))].slice(0, MAX_HISTORY)
  saveHistory()
}

// 同一个文件（路径 + 大小 + 修改时间都一致）直接复用上次结果，不重复解析
function findCachedEntry(filePath) {
  if (!filePath) return null
  let st
  try {
    st = fs.statSync(filePath)
  } catch {
    return null
  }
  if (!st.isFile()) return null
  const index = history.findIndex(
    (e) => e.filePath === filePath && e.fileSize === st.size && e.mtimeMs === st.mtimeMs
  )
  if (index < 0) return null
  const entry = history[index]
  if (index > 0) {
    history = [entry, ...history.filter((e) => e.id !== entry.id)]
    saveHistory()
  }
  return entry
}

function showEntryAsActive(entry, listener) {
  results.set(entry.id, entry.text)
  trimResults()
  const result = resultFromEntry(entry)
  const event = { type: 'done', jobId: entry.id, result }
  active = {
    jobId: entry.id,
    filePath: entry.filePath || '',
    fileName: entry.fileName || '未命名',
    state: 'done',
    listener: listener !== undefined ? listener : active ? active.listener : null,
    lastEvent: event,
    result,
    error: null,
    cleanupPath: null,
    cancelRequested: false,
    resolve: null
  }
  return event
}

function getHistory() {
  return history.map(historyMeta)
}

function openHistory(id) {
  const entry = history.find((e) => e.id === id)
  if (!entry) return { ok: false, error: '历史记录不存在' }
  if (active && ACTIVE_STATES.has(active.state)) cancelActiveInternal()
  if (history[0] !== entry) {
    history = [entry, ...history.filter((e) => e.id !== id)]
    saveHistory()
  }
  const event = showEntryAsActive(entry)
  return {
    ok: true,
    jobId: entry.id,
    fileName: entry.fileName,
    filePath: entry.filePath || '',
    result: event.result
  }
}

function removeHistory(id) {
  const next = history.filter((e) => e.id !== id)
  if (next.length === history.length) return getHistory()
  history = next
  saveHistory()
  results.delete(id)
  return getHistory()
}

function clearHistory() {
  history = []
  saveHistory()
  return getHistory()
}

function send(cmd) {
  if (!worker || !worker.stdin || worker.stdin.destroyed) return false
  try {
    worker.stdin.write(JSON.stringify(cmd) + '\n')
    return true
  } catch (err) {
    log('send failed', err.message)
    return false
  }
}

function forward(event) {
  if (!active) return
  active.lastEvent = event
  if (active.listener) {
    try {
      active.listener(event)
    } catch (err) {
      log('listener error', err.message)
    }
  }
}

function killWorkerTree() {
  const child = worker
  worker = null
  workerBuffer = ''
  if (!child) return
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } else {
      child.kill()
    }
  } catch (err) {
    log('kill worker failed', err.message)
  }
}

function ensureWorker() {
  if (worker && !worker.killed && worker.exitCode === null) return worker
  const child = spawn(process.execPath, [WORKER_PATH], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ANYDOC_DATA_DIR: DATA_DIR },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })
  worker = child
  workerDecoder = new StringDecoder('utf8')
  workerBuffer = ''

  child.stdout.on('data', (chunk) => {
    workerBuffer += workerDecoder.write(chunk)
    let index
    while ((index = workerBuffer.indexOf('\n')) >= 0) {
      const line = workerBuffer.slice(0, index)
      workerBuffer = workerBuffer.slice(index + 1)
      if (line.trim()) handleWorkerLine(line)
    }
  })
  child.stderr.on('data', (chunk) => {
    log('worker:', chunk.toString('utf8').trimEnd())
  })
  child.on('error', (err) => {
    log('worker process error', err.message)
  })
  child.on('exit', (code) => {
    if (worker === child) {
      worker = null
      workerBuffer = ''
    }
    // 所有等待中的请求失败
    for (const [reqId, entry] of pendingRequests) {
      pendingRequests.delete(reqId)
      entry.reject(new Error('后台进程已退出'))
    }
    if (active && ACTIVE_STATES.has(active.state)) {
      const cancelled = active.cancelRequested
      const event = cancelled
        ? { type: 'error', jobId: active.jobId, code: 'CANCELLED', message: '已取消' }
        : { type: 'error', jobId: active.jobId, code: 'IO', message: `后台处理进程意外退出（代码 ${code}）` }
      finishJob(event)
    }
  })
  return child
}

function finishJob(event) {
  if (!active) return
  if (event.type === 'done') {
    active.state = 'done'
    active.result = event.result
    active.error = null
  } else if (event.type === 'error') {
    active.error = { code: event.code, message: event.message }
    active.state = event.code === 'CANCELLED' ? 'idle' : 'error'
  }
  if (active.cleanupPath) {
    try {
      fs.rmSync(active.cleanupPath, { force: true })
    } catch {
      /* ignore */
    }
    active.cleanupPath = null
  }
  forward(event)
  if (active && active.resolve) {
    const resolve = active.resolve
    active.resolve = null
    resolve(event)
  }
}

function handleWorkerLine(line) {
  let event
  try {
    event = JSON.parse(line)
  } catch {
    log('invalid worker output', line.slice(0, 200))
    return
  }

  if (event.type === 'status') {
    const entry = pendingRequests.get(event.reqId)
    if (entry) {
      pendingRequests.delete(event.reqId)
      entry.resolve(event.components || [])
    }
    return
  }

  if (event.type === 'request-audio') {
    handleRequestAudio(event)
    return
  }

  if (!active || event.jobId !== active.jobId) return

  if (event.type === 'done') {
    const fullText = event.result && event.result.fullText
    if (typeof fullText === 'string') {
      results.set(event.result.resultId, fullText)
      trimResults()
    }
    const meta = { ...event.result }
    delete meta.fullText
    if (typeof fullText === 'string') {
      recordHistory({
        id: meta.resultId,
        fileName: active.fileName,
        filePath: active.filePath,
        fullText,
        meta
      })
    }
    finishJob({ type: 'done', jobId: event.jobId, result: meta })
    return
  }
  if (event.type === 'error') {
    finishJob(event)
    return
  }
  if (event.type === 'need-component') {
    active.state = 'need-download'
  } else if (event.type === 'need-confirm') {
    active.state = 'need-confirm'
  } else if (event.type === 'stage' || event.type === 'progress') {
    if (ACTIVE_STATES.has(active.state)) active.state = 'running'
  }
  forward(event)
}

// 宿主 ffmpeg 初始化/下载失败时，引导用户手动放置 ffmpeg.exe
const FFMPEG_MANUAL_PATH = '~\\.ztools\\extends\\ffmpeg.exe'

function isFfmpegInitError(err) {
  const raw = err && err.message ? err.message : String(err)
  try {
    const exe = path.join(os.homedir(), '.ztools', 'extends', 'ffmpeg.exe')
    if (!fs.existsSync(exe)) return true
  } catch {
    return true
  }
  return /spawn|ENOENT|ENOEXEC|download|下载|初始化|所有下载节点/i.test(raw)
}

function formatFfmpegError(err) {
  const raw = err && err.message ? err.message : String(err)
  if (isFfmpegInitError(err)) {
    return `ffmpeg 初始化失败。请自行下载 ffmpeg.exe 并放到 ${FFMPEG_MANUAL_PATH} 后重试${raw ? `（原因：${raw}）` : ''}`
  }
  return raw
}

async function handleRequestAudio(event) {
  const { jobId, input, outPath } = event
  try {
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    const args = ['-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', outPath]
    const promise = ztools.runFFmpeg(args, {
      onProgress: (progress) => {
        if (active && active.jobId === jobId) {
          const time = progress && progress.time ? ` ${progress.time}` : ''
          forward({ type: 'progress', jobId, stage: 'ffmpeg', message: `正在提取音频…${time}` })
        }
      }
    })
    activeFfmpeg = { jobId, promise }
    await promise
    send({ cmd: 'audio-ready', jobId, ok: true, wavPath: outPath })
  } catch (err) {
    const message = formatFfmpegError(err)
    log('ffmpeg failed', message)
    send({ cmd: 'audio-ready', jobId, ok: false, error: message })
  } finally {
    if (activeFfmpeg && activeFfmpeg.jobId === jobId) activeFfmpeg = null
  }
}

function killActiveFfmpeg() {
  if (!activeFfmpeg) return
  const { promise } = activeFfmpeg
  activeFfmpeg = null
  try {
    if (promise && typeof promise.kill === 'function') promise.kill()
    else if (promise && typeof promise.quit === 'function') promise.quit()
  } catch {
    /* ignore */
  }
}

function cancelActiveInternal() {
  if (!active || !ACTIVE_STATES.has(active.state)) return
  active.cancelRequested = true
  const jobId = active.jobId
  if (activeFfmpeg && activeFfmpeg.jobId === jobId) killActiveFfmpeg()
  const sent = send({ cmd: 'cancel', jobId })
  if (!sent) {
    ensureWorker()
    send({ cmd: 'cancel', jobId })
  }
  // 兜底：worker 卡在同步原生调用里时，超时后强杀
  setTimeout(() => {
    if (active && active.jobId === jobId && ACTIVE_STATES.has(active.state)) {
      killWorkerTree()
      finishJob({ type: 'error', jobId, code: 'CANCELLED', message: '已取消' })
    }
  }, 2500)
}

function extractFile(filePath, options = {}, cleanupPath = null) {
  // 同一个文件（路径、大小、修改时间都没变）直接复用上次解析结果；force 时强制重新解析
  if (!options.force && !cleanupPath) {
    const cached = findCachedEntry(filePath)
    if (cached) {
      if (active && ACTIVE_STATES.has(active.state)) cancelActiveInternal()
      const listener = typeof options.onEvent === 'function' ? options.onEvent : null
      const event = showEntryAsActive(cached, listener !== null ? listener : undefined)
      if (listener) {
        try {
          listener(event)
        } catch (err) {
          log('listener error', err.message)
        }
      }
      return { jobId: cached.id, done: Promise.resolve(event), cancel: () => {} }
    }
  }

  if (active && ACTIVE_STATES.has(active.state)) cancelActiveInternal()

  const jobId = crypto.randomUUID()
  let resolveJob
  const donePromise = new Promise((resolve) => {
    resolveJob = resolve
  })
  active = {
    jobId,
    filePath,
    fileName: path.basename(filePath),
    state: 'running',
    listener: typeof options.onEvent === 'function' ? options.onEvent : null,
    lastEvent: { type: 'stage', jobId, stage: 'route', message: '正在识别文件类型…' },
    result: null,
    error: null,
    cleanupPath,
    cancelRequested: false,
    startedAt: Date.now(),
    resolve: resolveJob
  }
  ensureWorker()
  send({ cmd: 'extract', jobId, filePath })
  if (active.listener) {
    try {
      active.listener(active.lastEvent)
    } catch (err) {
      log('listener error', err.message)
    }
  }
  return {
    jobId,
    done: donePromise,
    cancel: () => cancelJob(jobId)
  }
}

function extract(filePath, options = {}) {
  return extractFile(filePath, options, null)
}

function extractImageDataUrl(dataUrl, options = {}) {
  const match = /^data:image\/([a-z0-9+.-]+);base64,(.*)$/i.exec(dataUrl || '')
  if (!match) {
    const jobId = crypto.randomUUID()
    const event = { type: 'error', jobId, code: 'UNSUPPORTED', message: '剪贴板里不是可识别的图片数据' }
    if (typeof options.onEvent === 'function') options.onEvent(event)
    return { jobId, done: Promise.resolve(event), cancel: () => {} }
  }
  let ext = match[1].toLowerCase()
  if (ext === 'jpeg') ext = 'jpg'
  if (ext === 'svg+xml') ext = 'svg'
  fs.mkdirSync(TMP_DIR, { recursive: true })
  const filePath = path.join(TMP_DIR, `clipboard-${Date.now()}.${ext}`)
  fs.writeFileSync(filePath, Buffer.from(match[2], 'base64'))
  return extractFile(filePath, options, filePath)
}

function cancelJob(jobId) {
  if (active && active.jobId === jobId) cancelActiveInternal()
}

function confirm(jobId, ok) {
  if (!active || active.jobId !== jobId) return false
  if (ok && active.state === 'need-download') active.state = 'running'
  if (ok && active.state === 'need-confirm') active.state = 'running'
  return send({ cmd: 'confirm', jobId, ok: Boolean(ok) })
}

function getJobState(listener) {
  if (!active) return { status: 'idle' }
  if (typeof listener === 'function') active.listener = listener
  return {
    status: active.state,
    jobId: active.jobId,
    filePath: active.filePath,
    fileName: active.fileName,
    lastEvent: active.lastEvent,
    result: active.result,
    error: active.error,
    startedAt: active.startedAt || Date.now()
  }
}

function request(cmd, extra = {}) {
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq
    pendingRequests.set(reqId, { resolve, reject })
    ensureWorker()
    if (!send({ cmd, reqId, ...extra })) {
      pendingRequests.delete(reqId)
      return reject(new Error('后台进程未就绪'))
    }
    setTimeout(() => {
      if (pendingRequests.has(reqId)) {
        pendingRequests.delete(reqId)
        reject(new Error('请求超时'))
      }
    }, 15000)
  })
}

function getComponents() {
  return request('status')
}

function removeComponents() {
  return request('remove-components')
}

function chooseFile() {
  const files = ztools.showOpenDialog({
    title: '选择文件',
    properties: ['openFile']
  })
  return files && files.length ? files[0] : null
}

// 拖拽进来的 File 对象 → 真实磁盘路径。
// ZTools 在宿主 preload 里提供了 ztools.getPathForFile（内部走 Electron webUtils）；
// 再回退到 Electron webUtils / 旧版 File.path。
let webUtilsGetPath = null
try {
  const electron = require('electron')
  if (electron && electron.webUtils && typeof electron.webUtils.getPathForFile === 'function') {
    webUtilsGetPath = electron.webUtils.getPathForFile.bind(electron.webUtils)
  }
} catch {
  /* 非 electron 环境（如单测）忽略 */
}

function getPathForFile(file) {
  if (!file) return ''
  if (typeof ztools.getPathForFile === 'function') {
    try {
      const p = ztools.getPathForFile(file)
      if (typeof p === 'string' && p) return p
    } catch {
      /* 回退 */
    }
  }
  if (webUtilsGetPath) {
    try {
      const p = webUtilsGetPath(file)
      if (typeof p === 'string' && p) return p
    } catch {
      /* 回退到 file.path */
    }
  }
  return typeof file.path === 'string' ? file.path : ''
}

function copyResult(resultId) {
  const text = results.get(resultId)
  if (typeof text !== 'string') return { ok: false, error: '结果已失效，请重新提取' }
  const ok = ztools.copyText(text)
  return ok ? { ok: true } : { ok: false, error: '复制失败' }
}

function saveResult(resultId, suggestedName) {
  const text = results.get(resultId)
  if (typeof text !== 'string') return { ok: false, error: '结果已失效，请重新提取' }
  const ext = path.extname(suggestedName || '').toLowerCase() === '.txt' ? 'txt' : 'md'
  const name = suggestedName || `extract.${ext}`
  const defaultPath = path.join(ztools.getPath('downloads'), name)
  const target = ztools.showSaveDialog({
    title: '保存文本',
    defaultPath,
    filters: [
      { name: 'Markdown', extensions: ['md'] },
      { name: '文本文件', extensions: ['txt'] }
    ]
  })
  if (!target) return { ok: false, canceled: true }
  try {
    fs.writeFileSync(target, text, 'utf8')
    return { ok: true, path: target }
  } catch (err) {
    return { ok: false, error: `保存失败：${err.message}` }
  }
}

function shutdown() {
  if (active && ACTIVE_STATES.has(active.state)) {
    active.cancelRequested = true
    send({ cmd: 'cancel', jobId: active.jobId })
  }
  killActiveFfmpeg()
  killWorkerTree()
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

window.services = {
  anydoc: {
    extract,
    extractImageDataUrl,
    cancel: cancelJob,
    confirm,
    getJobState,
    chooseFile,
    getPathForFile,
    copyResult,
    saveResult,
    getComponents,
    removeComponents,
    getHistory,
    openHistory,
    removeHistory,
    clearHistory
  }
}

// 隐藏插件不取消任务；进程真正退出时清理 worker 与临时文件
if (ztools.onPluginOut) {
  ztools.onPluginOut((processExit) => {
    if (processExit) shutdown()
  })
}
window.addEventListener('beforeunload', shutdown)
