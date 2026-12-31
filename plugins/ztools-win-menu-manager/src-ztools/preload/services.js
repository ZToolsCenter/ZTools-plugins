const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFile, spawn } = require('node:child_process')

// ============================================================
// Win11 右键菜单管理：与渲染进程交互的服务
//
// 设计要点：
// - ZTools 宿主进程没有管理员权限，也不应该重启整个宿主。
// - 所有注册表读写都交给独立的提权助手 WinMenuHelper.exe 完成：
//   1) 插件通过 PowerShell Start-Process -Verb RunAs 触发一次 UAC，让助手以「常驻服务」模式启动；
//   2) 助手与插件通过会话目录里的 JSON 文件（req-xxxxxx.json / res-xxxxxx.json）通信；
//   3) 之后的「扫描」「批量应用」都走这个已提权的助手，不再重复弹 UAC；
//   4) 所有插件页面共享同一个提权助手（固定会话目录 %TEMP%\ztmm-session），页面存活时每 10 秒写心跳保活；
//      所有页面关闭/切出后心跳停止，助手在 45 秒空闲后自动退出；旧版本遗留的会话目录会在加载时被清理。
// - 助手只接受固定白名单操作（按 CLSID 屏蔽/恢复扩展、给经典动词加/删 LegacyDisable），
//   且所有写入都限定在当前用户 HKCU（或已存在动词所在的 Classes 键）。
// ============================================================

const SESSION_PREFIX = 'ztmm-'
const HELPER_PROCESS_ARG = '--session'
const READY_FILE = 'ready.json'
const REQUEST_TIMEOUT_MS = 30000
const APPLY_TIMEOUT_MS = 90000
const READY_TIMEOUT_MS = 20000
const UAC_PROMPT_TIMEOUT_MS = 180000
const HELPER_IDLE_SECONDS = 45

// ---------------- 自动独立窗口（避免 UAC 弹窗顶掉主窗口） ----------------
// ZTools 的自动分离配置保存在宿主数据库的 auto-detach-plugin 键中（值为插件名数组），
// 通过 internal API 读写需要先申请 internal:db-get / internal:db-put 通道权限。
const PLUGIN_FALLBACK_NAME = 'ztools-win-menu-manager'
const AUTO_DETACH_KEY = 'auto-detach-plugin'
const AUTO_DETACH_APIS = ['internal:db-get', 'internal:db-put']
const AUTO_DETACH_REASON =
  '检测并开启「自动分离为独立窗口」，避免执行 UAC 提权时主窗口失焦隐藏、需要重新打开插件'

/**
 * 确保当前插件已开启「自动分离为独立窗口」。
 * - 先通过 requestInternalApiPermissionsAndWait 申请 internal:db-get / internal:db-put 权限；
 * - 已配置：什么都不改，返回 alreadySet=true；
 * - 未配置：写入 auto-detach-plugin 列表，返回 alreadySet=false（调用方应重定向到独立窗口重新打开）。
 */
async function ensureAutoDetach() {
  try {
    const zt = window.ztools
    if (
      !zt ||
      typeof zt.requestInternalApiPermissionsAndWait !== 'function' ||
      !zt.internal ||
      typeof zt.internal.dbGet !== 'function' ||
      typeof zt.internal.dbPut !== 'function'
    ) {
      return {
        ok: false,
        supported: false,
        error: '当前 ZTools 版本缺少 requestInternalApiPermissionsAndWait 或 internal 数据库 API'
      }
    }

    const res = await zt.requestInternalApiPermissionsAndWait(AUTO_DETACH_APIS, AUTO_DETACH_REASON)
    if (!res || !res.success) {
      return {
        ok: false,
        status: res && res.status,
        error: (res && res.error) || '高级 API 授权申请失败'
      }
    }
    const granted = Array.isArray(res.grantedApis) ? res.grantedApis : []
    const missing = AUTO_DETACH_APIS.filter((api) => granted.indexOf(api) === -1)
    if (missing.length > 0) {
      return {
        ok: false,
        status: res.status || 'rejected',
        pluginName: res.pluginName,
        error: '未授予所需的高级 API 权限：' + missing.join(', ')
      }
    }

    const pluginName =
      typeof res.pluginName === 'string' && res.pluginName.trim()
        ? res.pluginName.trim()
        : PLUGIN_FALLBACK_NAME

    const raw = await zt.internal.dbGet(AUTO_DETACH_KEY)
    const list = Array.isArray(raw) ? raw.filter((n) => typeof n === 'string' && n) : []
    if (list.indexOf(pluginName) !== -1) {
      return { ok: true, pluginName, alreadySet: true }
    }

    const updated = list.concat([pluginName])
    await zt.internal.dbPut(AUTO_DETACH_KEY, updated)
    return { ok: true, pluginName, alreadySet: false, updated }
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) }
  }
}

/**
 * 通过 ZTools 的 redirect 重新进入本插件；此时 auto-detach-plugin 已包含本插件，
 * 宿主会在独立窗口中创建插件视图，从而不会因 UAC 弹窗失焦而隐藏。
 */
function relaunchInDetachedWindow() {
  try {
    if (window.ztools && typeof window.ztools.redirect === 'function') {
      window.ztools.redirect('右键菜单')
      return true
    }
  } catch (e) {}
  return false
}

function helperExePath() {
  // preload/services.js -> <plugin>/resources/WinMenuHelper*.exe
  // 正常情况下使用 WinMenuHelper.exe；若旧 exe 被运行中的会话占用，构建脚本会生成
  // WinMenuHelper.new-<time>.exe，这里优先选用 mtime 最新的助手。
  const dir = path.resolve(__dirname, '..', 'resources')
  const main = path.join(dir, 'WinMenuHelper.exe')
  let best = main
  let bestTime = -1
  try {
    bestTime = fs.existsSync(main) ? fs.statSync(main).mtimeMs : -1
    for (const f of fs.readdirSync(dir)) {
      if (!/^WinMenuHelper(?:\.new(?:-\d+)?)?\.exe$/i.test(f)) continue
      const full = path.join(dir, f)
      const t = fs.statSync(full).mtimeMs
      if (t > bestTime) {
        best = full
        bestTime = t
      }
    }
  } catch (e) {}
  return best
}

const SHARED_SESSION_NAME = 'ztmm-session'
const SHARED_SESSION_DIR = path.join(os.tmpdir(), SHARED_SESSION_NAME)
const HEARTBEAT_FILE = 'heartbeat'
const HEARTBEAT_INTERVAL_MS = 10000
const SESSION_LOCK_FILE = 'session.lock'
const SESSION_LOCK_STALE_MS = 20000
const SESSION_LOCK_WAIT_MS = 25000

let session = null // { dir, token, clientId, seq, pid, elevated, version, startedAt, heartbeatTimer }

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    return null
  }
}

function writeJsonAtomic(file, obj) {
  const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8')
  fs.renameSync(tmp, file)
}

function isProcessAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e && e.code === 'EPERM'
  }
}

function isSessionAlive(s) {
  if (!s) return false
  if (!fs.existsSync(s.dir)) return false
  if (!isProcessAlive(s.pid)) return false
  return true
}

// 清理旧版本「每个页面实例一个会话目录」遗留的会话：
// 写入 stop.flag 让遗留的提权助手立刻退出，并删除目录（共享会话目录 ztmm-session 除外）。
function cleanupLegacySessions() {
  try {
    const base = os.tmpdir()
    for (const name of fs.readdirSync(base)) {
      if (!name.startsWith(SESSION_PREFIX) || name === SHARED_SESSION_NAME) continue
      const dir = path.join(base, name)
      try {
        const st = fs.statSync(dir)
        if (!st.isDirectory()) continue
        try {
          fs.writeFileSync(path.join(dir, 'stop.flag'), '')
        } catch (e) {}
        try {
          fs.rmSync(dir, { recursive: true, force: true })
        } catch (e) {}
      } catch (e) {}
    }
  } catch (e) {}
}
cleanupLegacySessions()

// ---------------- 共享会话心跳：页面存活时保活，全部页面关闭/暂停后助手自动退出 ----------------
function touchHeartbeat(s) {
  try {
    fs.writeFileSync(path.join(s.dir, HEARTBEAT_FILE), String(Date.now()), 'utf8')
  } catch (e) {}
}

function stopHeartbeat(s) {
  if (!s) return
  if (s.heartbeatTimer) {
    try {
      clearInterval(s.heartbeatTimer)
    } catch (e) {}
    s.heartbeatTimer = null
  }
}

function startHeartbeat(s) {
  stopHeartbeat(s)
  touchHeartbeat(s)
  s.heartbeatTimer = setInterval(() => {
    touchHeartbeat(s)
  }, HEARTBEAT_INTERVAL_MS)
  if (s.heartbeatTimer && typeof s.heartbeatTimer.unref === 'function') s.heartbeatTimer.unref()
}

function psQuote(value) {
  return "'" + String(value).replace(/'/g, "''") + "'"
}

// 通过 PowerShell Start-Process -Verb RunAs 触发 UAC 并启动提权助手
function launchElevatedHelper(sessionDir, token) {
  return new Promise((resolve) => {
    const helper = helperExePath()
    if (!fs.existsSync(helper)) {
      resolve({ ok: false, cancelled: false, error: '未找到提权助手：' + helper })
      return
    }
    // Start-Process 的 ArgumentList 以空格拼接，含空格的路径需要自行加双引号
    const args = [
      psQuote('serve'),
      psQuote(HELPER_PROCESS_ARG),
      psQuote('"' + sessionDir + '"'),
      psQuote('--token'),
      psQuote(token)
    ]
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      '  Start-Process -FilePath ' + psQuote(helper) + ' -ArgumentList @(' + args.join(',') + ') -Verb RunAs | Out-Null',
      '  exit 0',
      '} catch {',
      '  [Console]::Error.WriteLine($_.Exception.Message)',
      '  exit 1',
      '}'
    ].join('; ')

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: UAC_PROMPT_TIMEOUT_MS },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ ok: true })
          return
        }
        const msg = String((stderr || '') + ' ' + (err.message || '')).trim()
        const cancelled = /cancel|取消|canceled|cancelled/i.test(msg)
        resolve({ ok: false, cancelled, error: cancelled ? '已取消提权' : msg || '启动提权助手失败' })
      }
    )
  })
}

function buildSession(dir, token, readyData) {
  return {
    dir,
    token,
    clientId: crypto.randomBytes(4).toString('hex'),
    seq: 0,
    pid: readyData.pid,
    elevated: !!readyData.elevated,
    version: readyData.version,
    startedAt: readyData.startedAt,
    heartbeatTimer: null
  }
}

// 复用已经存活的共享提权助手（其他页面已启动 / 上次打开仍存活），避免重复拉起多个进程
async function adoptSharedSession() {
  const info = readJson(path.join(SHARED_SESSION_DIR, 'session.json'))
  const ready = readJson(path.join(SHARED_SESSION_DIR, READY_FILE))
  if (!info || !info.token) return false
  if (!ready || !ready.ok || !ready.data || !ready.data.pid) return false
  if (!isProcessAlive(ready.data.pid)) return false
  const cand = buildSession(SHARED_SESSION_DIR, info.token, ready.data)
  const ping = await sendToHelper(cand, 'ping', {}, 4000)
  if (!ping || !ping.ok) return false
  session = cand
  startHeartbeat(session)
  return true
}

function tryAcquireSessionLock() {
  try {
    const fd = fs.openSync(path.join(SHARED_SESSION_DIR, SESSION_LOCK_FILE), 'wx')
    try {
      fs.writeSync(fd, String(process.pid) + '|' + Date.now())
    } catch (e) {}
    try {
      fs.closeSync(fd)
    } catch (e) {}
    return true
  } catch (e) {
    return false
  }
}

function releaseSessionLock() {
  try {
    fs.unlinkSync(path.join(SHARED_SESSION_DIR, SESSION_LOCK_FILE))
  } catch (e) {}
}

function removeStaleSessionLock() {
  try {
    const p = path.join(SHARED_SESSION_DIR, SESSION_LOCK_FILE)
    const st = fs.statSync(p)
    if (Date.now() - st.mtimeMs > SESSION_LOCK_STALE_MS) {
      fs.unlinkSync(p)
      return true
    }
  } catch (e) {}
  return false
}

async function createSession() {
  try {
    fs.mkdirSync(SHARED_SESSION_DIR, { recursive: true })
  } catch (e) {}

  // 清理上次会话遗留的旧文件（保留 session.lock）
  try {
    for (const f of fs.readdirSync(SHARED_SESSION_DIR)) {
      if (/^(ready\.json|session\.json|heartbeat|stop\.flag|req-.*\.json|res-.*\.json)$/i.test(f)) {
        try {
          fs.unlinkSync(path.join(SHARED_SESSION_DIR, f))
        } catch (e) {}
      }
    }
  } catch (e) {}

  const token = crypto.randomBytes(16).toString('hex')
  writeJsonAtomic(path.join(SHARED_SESSION_DIR, 'session.json'), { token, createdAt: Date.now() })

  const launch = await launchElevatedHelper(SHARED_SESSION_DIR, token)
  if (!launch.ok) {
    for (const f of ['session.json', 'ready.json']) {
      try {
        fs.unlinkSync(path.join(SHARED_SESSION_DIR, f))
      } catch (e) {}
    }
    return { ok: false, cancelled: launch.cancelled, error: launch.error }
  }

  // 等待助手写入 ready.json
  const readyPath = path.join(SHARED_SESSION_DIR, READY_FILE)
  const deadline = Date.now() + READY_TIMEOUT_MS
  let ready = null
  while (Date.now() < deadline) {
    ready = readJson(readyPath)
    if (ready && ready.ok && ready.data && ready.data.pid) break
    await sleep(60)
  }
  if (!ready || !ready.ok || !ready.data || !ready.data.pid) {
    try {
      fs.writeFileSync(path.join(SHARED_SESSION_DIR, 'stop.flag'), '')
    } catch (e) {}
    for (const f of ['session.json', 'ready.json']) {
      try {
        fs.unlinkSync(path.join(SHARED_SESSION_DIR, f))
      } catch (e) {}
    }
    return { ok: false, cancelled: false, error: '提权助手未就绪（可能被安全软件拦截）' }
  }

  session = buildSession(SHARED_SESSION_DIR, token, ready.data)
  startHeartbeat(session)
  return { ok: true, session }
}

function dropSession() {
  if (!session) return
  const s = session
  stopHeartbeat(s)
  session = null
}

async function ensureSession() {
  if (isSessionAlive(session)) return { ok: true, session }
  if (session) {
    stopHeartbeat(session)
    session = null
  }
  try {
    fs.mkdirSync(SHARED_SESSION_DIR, { recursive: true })
  } catch (e) {}

  // 1) 复用已存在的共享提权会话（其他页面 / 上次打开仍存活）
  if (await adoptSharedSession()) return { ok: true, session }

  // 2) 抢锁后创建，避免多个插件页面同时拉起多个提权助手
  let locked = false
  const lockDeadline = Date.now() + SESSION_LOCK_WAIT_MS
  while (Date.now() < lockDeadline) {
    if (tryAcquireSessionLock()) {
      locked = true
      break
    }
    if (removeStaleSessionLock()) continue
    await sleep(180)
    if (await adoptSharedSession()) return { ok: true, session }
  }
  if (!locked) {
    if (await adoptSharedSession()) return { ok: true, session }
    return { ok: false, error: '等待提权助手会话超时' }
  }
  try {
    if (await adoptSharedSession()) return { ok: true, session }
    return await createSession()
  } finally {
    releaseSessionLock()
  }
}

// 发送一个请求给提权助手，并等待对应响应文件。请求 ID 含每个页面实例独立的 clientId，支持多客户端共享会话
function sendToHelper(s, type, payload, timeoutMs) {
  return new Promise((resolve) => {
    if (!isSessionAlive(s)) {
      resolve({ ok: false, error: '提权会话已失效', sessionLost: true })
      return
    }
    s.seq += 1
    const id = s.clientId + '-' + s.seq
    const reqPath = path.join(s.dir, 'req-' + id + '.json')
    const resPath = path.join(s.dir, 'res-' + id + '.json')
    try {
      writeJsonAtomic(reqPath, Object.assign({ id, token: s.token, type }, payload || {}))
    } catch (e) {
      resolve({ ok: false, error: '写入请求失败: ' + e.message })
      return
    }
    const deadline = Date.now() + timeoutMs
    const timer = setInterval(() => {
      const res = readJson(resPath)
      if (res) {
        clearInterval(timer)
        try {
          fs.unlinkSync(resPath)
        } catch (e) {}
        resolve(res)
        return
      }
      if (!isProcessAlive(s.pid)) {
        // 助手已退出（空闲自毁 / 被结束）：立即按会话丢失处理，避免干等超时
        clearInterval(timer)
        try {
          fs.unlinkSync(reqPath)
        } catch (e) {}
        resolve({ ok: false, error: '提权助手已退出', sessionLost: true })
        return
      }
      if (Date.now() > deadline) {
        clearInterval(timer)
        try {
          fs.unlinkSync(reqPath)
        } catch (e) {}
        resolve({ ok: false, error: '提权助手响应超时', sessionLost: false })
      }
    }, 50)
  })
}

// 统一处理：确保有会话 -> 发请求 -> 会话丢失时清掉旧状态并重新拉起一次
async function requestWithSession(type, payload, timeoutMs) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ensured = await ensureSession()
    if (!ensured.ok) {
      return { ok: false, cancelled: ensured.cancelled, error: ensured.error }
    }
    const s = session
    const res = await sendToHelper(s, type, payload, timeoutMs)
    if (res && res.ok) return res
    if (res && res.sessionLost) {
      dropSession()
      try {
        fs.unlinkSync(path.join(SHARED_SESSION_DIR, READY_FILE))
      } catch (e) {}
      continue
    }
    return res || { ok: false, error: '未知错误' }
  }
  return { ok: false, error: '提权助手连接失败' }
}

// 非提权扫描（只读预览 / UAC 被取消时的降级方案）
function scanReadonly() {
  return new Promise((resolve) => {
    const helper = helperExePath()
    if (!fs.existsSync(helper)) {
      resolve({ ok: false, error: '未找到提权助手：' + helper })
      return
    }
    const outFile = path.join(os.tmpdir(), 'ztmm-scan-' + crypto.randomBytes(6).toString('hex') + '.json')
    execFile(helper, ['scan', '--out', outFile], { windowsHide: true, timeout: REQUEST_TIMEOUT_MS }, (err) => {
      const res = readJson(outFile)
      try {
        fs.unlinkSync(outFile)
      } catch (e) {}
      if (res && res.ok) resolve({ ok: true, catalog: res.data })
      else resolve({ ok: false, error: (res && res.error) || (err && err.message) || '扫描失败' })
    })
  })
}

// 提权加载：首次会弹一次 UAC；之后复用同一提权会话
async function scanElevated() {
  const res = await requestWithSession('scan', {}, REQUEST_TIMEOUT_MS)
  if (!res.ok) return { ok: false, cancelled: !!res.cancelled, error: res.error || '扫描失败' }
  return { ok: true, catalog: res.data }
}

// 批量应用所有更改（一次提权会话内完成，并返回最新快照）
async function applyOps(ops) {
  const res = await requestWithSession('apply', { ops: ops || [] }, APPLY_TIMEOUT_MS)
  if (!res.ok) return { ok: false, cancelled: !!res.cancelled, error: res.error || '应用失败' }
  return { ok: true, results: res.data.results || [], catalog: res.data.catalog }
}

// 重启资源管理器（非提权，先 taskkill 再确保 explorer 重新启动）
function restartExplorer() {
  return new Promise((resolve) => {
    execFile('taskkill.exe', ['/f', '/im', 'explorer.exe'], { windowsHide: true }, (err) => {
      if (err) {
        // 可能没有可结束的 explorer 或权限不足；继续检查并尝试启动
      }
      setTimeout(() => {
        execFile(
          'tasklist.exe',
          ['/fi', 'imagename eq explorer.exe', '/nh'],
          { windowsHide: true },
          (e2, stdout) => {
            const running = String(stdout || '').toLowerCase().indexOf('explorer.exe') >= 0
            if (!running) {
              try {
                const child = spawn('explorer.exe', [], { detached: true, stdio: 'ignore' })
                child.unref()
              } catch (e) {}
            }
            resolve({ ok: true })
          }
        )
      }, 1200)
    })
  })
}

function closeSession() {
  dropSession()
}

// 插件页面切出 / 切回时暂停、恢复心跳，让没有页面在使用的助手尽快自行退出
function suspendHeartbeat() {
  if (session) stopHeartbeat(session)
}

function resumeHeartbeat() {
  if (session && isSessionAlive(session)) startHeartbeat(session)
}

window.services = {
  menu: {
    scanElevated,
    apply: applyOps,
    scanReadonly,
    restartExplorer,
    closeSession,
    ensureAutoDetach,
    relaunchInDetachedWindow,
    suspend: suspendHeartbeat,
    resume: resumeHeartbeat,
    helperPath: helperExePath(),
    idleSeconds: HELPER_IDLE_SECONDS,
    // 调试辅助
    getSessionInfo: () => (session ? Object.assign({}, session) : null)
  }
}

// 页面关闭 / 跳转时停止心跳（例如独立窗口关闭、页面刷新）
try {
  if (typeof window !== 'undefined' && window.addEventListener) {
    const stopBeat = () => {
      if (session) stopHeartbeat(session)
    }
    window.addEventListener('pagehide', stopBeat)
    window.addEventListener('beforeunload', stopBeat)
  }
} catch (e) {}
