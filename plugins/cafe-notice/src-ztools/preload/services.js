const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const CHANNEL = 'cafe-notice:notice'
const INSTANCE = Math.random().toString(36).slice(2, 8)
const WPN_DIR = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'Notifications')
const WPN_COPY_DIR = path.join(os.tmpdir(), 'cafe-notice-wpn')
const POLL_MS = 1500

let ipcRenderer = null
try {
  ipcRenderer = require('electron').ipcRenderer
} catch (e) {
  /* 无 IPC 时浮层收不到推送，历史与主窗口仍可用 */
}

// 读 Windows 通知库需要 SQLite。ZTools 3.3.0 的 Electron 35 没把 sqlite 编进内置模块
// （require('node:sqlite') 直接抛 No such built-in module），所以优先用原生、不可用退回纯 JS。
let DatabaseSync = null
try {
  DatabaseSync = require('node:sqlite').DatabaseSync
} catch (e) {
  DatabaseSync = null
}
const sqliteLite = require('./sqlite-lite')

const KNOWN_APPS = {
  'com.qoder.app': 'Qoder',
  'top.z-tools': 'ZTools',
  'windows.immersivecontrolpanel': '设置',
  'Microsoft.Windows.ContentDeliveryManager': 'Windows 聚焦',
  'Microsoft.WindowsStore_8wekyb3d8bbwe!App': 'Microsoft Store',
  'Microsoft.MicrosoftEdge_8wekyb3d8bbwe!MicrosoftEdge': 'Edge'
}

const PALETTE = ['#4f8cff', '#a06bff', '#ff8f4f', '#3ecf6b', '#ff5c7a', '#22b8cf', '#f2c94c', '#9575cd']

const DEFAULT_CONFIG = {
  enabled: '1',
  danmaku: '1',
  list: '1',
  stayMs: '4000',
  keepDays: '30',
  keepMax: '5000',
  historyLimit: '200',
  mergeWindowMs: '5000',
  mergeAfter: '3',
  dmSpeed: '140',
  dmDirection: 'rtl',
  dmPosition: 'top',
  dmLanes: '3',
  dmFontSize: '13',
  dmBg: '#14161c',
  dmOpacity: '0.78',
  dmSpan: 'all',
  dmText: '',
  dmBorder: 'none',
  dmEmoji: '',
  dmContent: 'full',
  dmMaxLen: '60',
  dmShape: 'pill',
  dmRadius: '12',
  dmScheme: 'ink',
  dmBadgePos: 'tr',  showApp: '1',
  showTime: '0',
  listDisplay: 'primary',
  listCorner: 'tr',
  listWidth: '380',
  listMax: '6',
  listBg: '#181a20',
  listOpacity: '0.92',
  listText: '',
  listScheme: '',
  listBadgePos: 'tr'
}

// —— 本地存储 ——
// 不要用 require('node:sqlite')：ZTools 3.3.0 把 Electron 固定到 35.0.0-alpha.2
// （Node 22.9，且这版 Electron 没有把 sqlite 内置模块编进去），preload 一 require
// 就抛 "No such built-in module: node:sqlite"，后面的 window.services 根本不会赋值，
// 渲染层于是报 Cannot read properties of undefined (reading 'notice')。
// 这里改成纯 JS 存储：配置/应用设置写小 JSON，通知历史写只追加的 JSONL。
const DATA_DIR = path.join(window.ztools.getPath('userData'), 'cafe-notice')
const CONFIG_FILE = path.join(DATA_DIR, 'config.json')
const STATE_FILE = path.join(DATA_DIR, 'state.json')
const APPS_FILE = path.join(DATA_DIR, 'apps.json')
const HISTORY_FILE = path.join(DATA_DIR, 'history.jsonl')
const LEGACY_DB = path.join(DATA_DIR, 'history.db')
const LEGACY_FLAG = path.join(DATA_DIR, '.legacy-imported')

let dataDirReady = false
function ensureDataDir() {
  if (dataDirReady) return
  fs.mkdirSync(DATA_DIR, { recursive: true })
  dataDirReady = true
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch (e) {
    return fallback
  }
}

/** mtime+size 摘要，文件没变时用来跳过重复的磁盘读取 */
function fileStamp(file) {
  try {
    const s = fs.statSync(file)
    return s.mtimeMs + ':' + s.size
  } catch (e) {
    return ''
  }
}

function writeJson(file, value) {
  const text = JSON.stringify(value)
  try {
    fs.writeFileSync(file + '.tmp', text, 'utf-8')
    fs.renameSync(file + '.tmp', file)
  } catch (e) {
    try {
      fs.writeFileSync(file, text, 'utf-8')
    } catch (e2) {
      /* 磁盘异常时只保留内存态，不阻断通知采集 */
    }
  }
}

// 运行期状态（采集游标、统计、选主锁、横幅原值）与用户配置分文件存放，
// 避免每 1.5s 一次的采集写入顺手覆盖掉用户刚改的设置
const STATE_KEYS = new Set(['lastFiletime', 'stats', 'collectorLock'])

// 配置合并结果按两个文件的 mtime+size 缓存：getConfig 在采集循环里每 tick
// 被调用多次，不缓存就是每 tick 十几次磁盘读 + JSON 解析
let cfgCache = { key: '', merged: null }

function getConfig() {
  const key = fileStamp(CONFIG_FILE) + '|' + fileStamp(STATE_FILE)
  if (cfgCache.key === key && cfgCache.merged) return cfgCache.merged
  const merged = Object.assign({}, DEFAULT_CONFIG, readJson(CONFIG_FILE, {}), readJson(STATE_FILE, {}))
  cfgCache = { key, merged }
  return merged
}

function setConfig(patch) {
  ensureDataDir()
  const config = {}
  const state = {}
  for (const [key, value] of Object.entries(patch || {})) {
    if (STATE_KEYS.has(key) || key.startsWith('bannerOrig:')) state[key] = String(value)
    else config[key] = String(value)
  }
  if (Object.keys(config).length) writeJson(CONFIG_FILE, Object.assign(readJson(CONFIG_FILE, {}), config))
  if (Object.keys(state).length) writeJson(STATE_FILE, Object.assign(readJson(STATE_FILE, {}), state))
  cfgCache = { key: '', merged: null }
}

// apps.json 很小但被 resolveApp 高频读取：按 mtime 缓存，文件一改就失效
let appsCache = { at: -1, map: {} }
function readApps() {
  let mtime = 0
  try {
    mtime = fs.statSync(APPS_FILE).mtimeMs
  } catch (e) {
    /* 还没生成 */
  }
  if (appsCache.at !== mtime) appsCache = { at: mtime, map: readJson(APPS_FILE, {}) }
  return appsCache.map
}

function getAppConfig(aumid) {
  return readApps()[aumid] || null
}

function setAppConfig(aumid, patch) {
  ensureDataDir()
  const map = readJson(APPS_FILE, {})
  const cur = map[aumid] || {}
  map[aumid] = {
    name: patch.name !== undefined ? patch.name : cur.name || null,
    color: patch.color !== undefined ? patch.color : cur.color || null,
    mode: patch.mode !== undefined ? patch.mode : cur.mode || null,
    muted: patch.muted !== undefined ? (patch.muted ? 1 : 0) : cur.muted || 0,
    suppress_banner:
      patch.suppressBanner !== undefined ? (patch.suppressBanner ? 1 : 0) : cur.suppress_banner || 0
  }
  writeJson(APPS_FILE, map)
}

// 历史记录存 JSONL：新通知只追加一行，只有裁剪/清空时才整体重写
let histRows = []
let histIds = new Set()
let histMtime = -1

function loadHistory() {
  let mtime = 0
  try {
    mtime = fs.statSync(HISTORY_FILE).mtimeMs
  } catch (e) {
    /* 还没生成 */
  }
  if (mtime === histMtime) return
  const rows = []
  const ids = new Set()
  let text = ''
  if (mtime) {
    try {
      text = fs.readFileSync(HISTORY_FILE, 'utf-8')
    } catch (e) {
      text = ''
    }
  }
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const row = JSON.parse(line)
      if (row && row.id != null) {
        rows.push(row)
        ids.add(Number(row.id))
      }
    } catch (e) {
      /* 跳过损坏行 */
    }
  }
  histRows = rows
  histIds = ids
  histMtime = mtime
}

function saveHistory() {
  ensureDataDir()
  try {
    const text = histRows.map((row) => JSON.stringify(row)).join('\n')
    fs.writeFileSync(HISTORY_FILE + '.tmp', histRows.length ? text + '\n' : '', 'utf-8')
    fs.renameSync(HISTORY_FILE + '.tmp', HISTORY_FILE)
    histMtime = fs.statSync(HISTORY_FILE).mtimeMs
  } catch (e) {
    /* 磁盘异常时只保留内存态 */
  }
}

function appendHistory(row) {
  ensureDataDir()
  try {
    fs.appendFileSync(HISTORY_FILE, JSON.stringify(row) + '\n', 'utf-8')
  } catch (e) {
    return false
  }
  histRows.push(row)
  histIds.add(Number(row.id))
  try {
    histMtime = fs.statSync(HISTORY_FILE).mtimeMs
  } catch (e) {
    histMtime = -1
  }
  return true
}

/**
 * 旧版把数据存在 history.db（node:sqlite）。宿主若能加载 node:sqlite，
 * 就把旧配置/应用设置/历史并进新存储（只补缺失项），并落标记避免重复迁移。
 * 当前 ZTools 3.3.0 的 Electron 35 没有该模块，这里会直接跳过。
 */
function importLegacyStore() {
  if (fs.existsSync(LEGACY_FLAG) || !fs.existsSync(LEGACY_DB)) return
  // 用自带的只读实现，不依赖宿主是否有 node:sqlite，
  // 这样升级到 Electron 35 的宿主也能把旧 history.db 迁进新存储
  const db = sqliteLite.open(LEGACY_DB)
  if (!db) return
  try {
    const index = (table, name) =>
      table ? table.columns.findIndex((c) => c.toLowerCase() === name.toLowerCase()) : -1

    const configTable = db.table('config')
    if (configTable) {
      const iKey = index(configTable, 'key')
      const iValue = index(configTable, 'value')
      const known = Object.assign({}, readJson(CONFIG_FILE, {}), readJson(STATE_FILE, {}))
      if (iKey >= 0 && iValue >= 0) {
        for (const row of configTable.rows) {
          const key = String(row[iKey])
          if (known[key] === undefined && row[iValue] != null) setConfig({ [key]: String(row[iValue]) })
        }
      }
    }

    const appsTable = db.table('app_config')
    if (appsTable) {
      const map = readJson(APPS_FILE, {})
      const iAumid = index(appsTable, 'aumid')
      const iName = index(appsTable, 'name')
      const iColor = index(appsTable, 'color')
      const iMode = index(appsTable, 'mode')
      const iMuted = index(appsTable, 'muted')
      const iBanner = index(appsTable, 'suppress_banner')
      for (const row of appsTable.rows) {
        const aumid = String(row[iAumid])
        if (!aumid || map[aumid]) continue
        map[aumid] = {
          name: (iName >= 0 && row[iName]) || null,
          color: (iColor >= 0 && row[iColor]) || null,
          mode: (iMode >= 0 && row[iMode]) || null,
          muted: (iMuted >= 0 && Number(row[iMuted])) || 0,
          suppress_banner: (iBanner >= 0 && Number(row[iBanner])) || 0
        }
      }
      writeJson(APPS_FILE, map)
    }

    const noticeTable = db.table('notice')
    if (noticeTable) {
      const iId = index(noticeTable, 'id')
      const iAumid = index(noticeTable, 'aumid')
      const iTitle = index(noticeTable, 'title')
      const iBody = index(noticeTable, 'body')
      const iLogo = index(noticeTable, 'logo')
      const iAt = index(noticeTable, 'arrived_at')
      loadHistory()
      const legacy = noticeTable.rows
        .map((row) => ({
          id: Number(row[iId]),
          aumid: String(row[iAumid] || ''),
          title: String(row[iTitle] || ''),
          body: String(row[iBody] || ''),
          logo: String(row[iLogo] || ''),
          arrived_at: Number(row[iAt])
        }))
        .filter((row) => Number.isFinite(row.id) && Number.isFinite(row.arrived_at))
        .sort((a, b) => a.arrived_at - b.arrived_at)
      for (const row of legacy) {
        if (histIds.has(row.id)) continue
        appendHistory(row)
      }
    }

    ensureDataDir()
    fs.writeFileSync(LEGACY_FLAG, new Date().toISOString(), 'utf-8')
  } catch (e) {
    /* 迁移失败不影响新存储，下次启动再试 */
  }
}

function hashText(text) {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0
  return Math.abs(h)
}

function deriveName(aumid) {
  const s = String(aumid)
  if (/^NotifyIconGeneratedAumid_/i.test(s) || /^\{[0-9a-f-]+\}$/i.test(s)) return '未知应用'
  const seg = s
    .split('!')[0]
    .split('.')
    .filter((x) => x && !/^(com|org|net|cn|io|app|electron)$/i.test(x))
  let base = seg[1] || seg[0] || s
  if (/^(windows|microsoft|system)$/i.test(base) && seg[2]) base = seg[2]
  base = base.replace(/_.*$/, '')
  const PRETTY = {
    SystemToast: '系统通知',
    ActionCenter: '通知中心',
    SecurityCenter: 'Windows 安全中心',
    Defender: 'Windows 安全中心',
    immersivecontrolpanel: '设置',
    MicrosoftOfficeHub: 'Office',
    SkyDrive: 'OneDrive',
    windowscommunicationsapps: '邮件/日历',
    YourPhone: '手机连接',
    InputSwitch: '输入法',
    AutoPlay: '自动播放'
  }
  for (const key of Object.keys(PRETTY)) {
    if (base.toLowerCase().startsWith(key.toLowerCase())) return PRETTY[key]
  }
  return base
}

// 外部进程一律异步：spawnSync 会阻塞渲染进程主线程，造成切页/发通知卡顿
const { execFile } = require('node:child_process')
function run(file, args) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { windowsHide: true, timeout: 25000, encoding: 'buffer' }, (err, stdout, stderr) => {
        const buf = stdout || Buffer.alloc(0)
        resolve({ err, text: new TextDecoder('gbk').decode(buf), stderr: String(stderr || '') })
      })
    } catch (e) {
      // 沙箱/策略拦截时 execFile 会同步抛 EPERM，按「命令失败」处理，别让调用方拿到 rejected promise
      resolve({ err: e, text: '', stderr: String((e && e.message) || e) })
    }
  })
}

// 非打包应用（IDEA 等）用生成 AUMID，真实显示名在 AppUserModelId 键的 DisplayName
const AUMID_KEY = 'HKCU\\Software\\Classes\\AppUserModelId\\'
const nameValue = new Map()
const namePending = new Map()
function warmName(aumid) {
  if (nameValue.has(aumid)) return Promise.resolve(nameValue.get(aumid))
  if (namePending.has(aumid)) return namePending.get(aumid)
  const p = run('reg.exe', ['query', AUMID_KEY + aumid, '/v', 'DisplayName']).then((r) => {
    let name = null
    if (!r.err) {
      const m = /DisplayName\s+REG_SZ\s+(.+)/.exec(r.text)
      if (m) name = m[1].trim()
    }
    nameValue.set(aumid, name)
    namePending.delete(aumid)
    return name
  })
  namePending.set(aumid, p)
  return p
}
function warmNames(aumids) {
  return Promise.all(Array.from(new Set(aumids)).map(warmName))
}

function resolveApp(aumid) {
  const cfg = getAppConfig(aumid)
  return {
    aumid,
    name: (cfg && cfg.name) || KNOWN_APPS[aumid] || nameValue.get(aumid) || deriveName(aumid),
    color: (cfg && cfg.color) || PALETTE[hashText(aumid) % PALETTE.length],
    mode: (cfg && cfg.mode) || 'both',
    muted: !!(cfg && cfg.muted),
    suppressBanner: !!(cfg && cfg.suppress_banner)
  }
}

const BANNER_BASE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings'
const BANNER_KEY = BANNER_BASE + '\\'

let appListCache = { at: 0, list: [] }
async function registryAppList() {
  if (Date.now() - appListCache.at < 60000) return appListCache.list
  const r = await run('reg.exe', ['query', BANNER_BASE])
  const list = []
  if (!r.err) {
    for (const line of r.text.split(/\r?\n/)) {
      const t = line.trim()
      if (!t.startsWith('HKEY_')) continue
      const aumid = t.slice(t.lastIndexOf('\\') + 1)
      if (aumid) list.push(aumid)
    }
  }
  appListCache = { at: Date.now(), list }
  return list
}

async function readBanner(aumid) {
  const r = await run('reg.exe', ['query', BANNER_KEY + aumid, '/v', 'ShowBanner'])
  if (r.err) return null
  const m = /ShowBanner\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(r.text)
  return m ? parseInt(m[1], 16) : null
}

async function writeBanner(aumid, value) {
  const args =
    value === null
      ? ['delete', BANNER_KEY + aumid, '/v', 'ShowBanner', '/f']
      : ['add', BANNER_KEY + aumid, '/v', 'ShowBanner', '/t', 'REG_DWORD', '/d', String(value), '/f']
  const r = await run('reg.exe', args)
  return !r.err
}

const TEST_AUMID = 'cafe.notice.test'
let testIdentityReady = false

async function ensureTestIdentity() {
  if (testIdentityReady) return
  testIdentityReady = true
  await run('reg.exe', ['add', AUMID_KEY + TEST_AUMID, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', 'cafe-notice 测试', '/f'])
  await writeBanner(TEST_AUMID, 0)
}

/** 测试通知用自己的 AUMID 身份发 WinRT toast，不顶 ZTools 的名字 */
async function sendTestNotification() {
  if (process.platform !== 'win32') return false
  await ensureTestIdentity()
  const stamp = new Date().toLocaleTimeString('zh-CN')
  const xml =
    '<toast><visual><binding template="ToastGeneric"><text>测试通知</text><text>' +
    stamp +
    ' · 来自 cafe-notice</text></binding></visual></toast>'
  const ps = [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType=WindowsRuntime] | Out-Null',
    '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
    "$xml.LoadXml('" + xml.replace(/'/g, "''") + "')",
    '$toast = New-Object Windows.UI.Notifications.ToastNotification $xml',
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('" + TEST_AUMID + "').Show($toast)"
  ].join('\n')
  const r = await run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(ps, 'utf16le').toString('base64')
  ])
  return !r.err
}

/** 接管/恢复某应用的原生横幅；通知仍进通知中心与采集库 */
async function setSuppressBanner(aumid, on) {
  const origKey = 'bannerOrig:' + aumid
  if (on) {
    if (getConfig()[origKey] === undefined) {
      const cur = await readBanner(aumid)
      setConfig({ [origKey]: cur === null ? 'absent' : String(cur) })
    }
    await writeBanner(aumid, 0)
  } else {
    const orig = getConfig()[origKey]
    await writeBanner(aumid, orig === undefined || orig === 'absent' ? null : Number(orig))
  }
  setAppConfig(aumid, { suppressBanner: on ? 1 : 0 })
  return readBanner(aumid)
}

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function parseToast(payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  let xml = buf.toString('utf16le')
  if (xml.indexOf('<') < 0 || xml.indexOf('\u0000') >= 0) xml = buf.toString('utf8')
  const texts = []
  const re = /<text[^>]*>([\s\S]*?)<\/text>/g
  let m
  while ((m = re.exec(xml))) texts.push(decodeEntities(m[1]).trim())
  const logo = /<image[^>]*\ssrc="([^"]*)"/.exec(xml)
  return {
    title: texts[0] || '',
    body: texts.slice(1).filter(Boolean).join('\n'),
    logo: logo ? logo[1] : ''
  }
}

function nowFiletime() {
  return (BigInt(Date.now()) + 11644473600000n) * 10000n
}

function filetimeToMs(filetime) {
  return Number(BigInt(filetime) / 10000n - 11644473600000n)
}

const status = { lastPollAt: 0, lastError: null, pollCount: 0, collected: 0, overlayError: null }

const LIST_MAX_HEIGHT = 560
const overlays = { danmaku: null, list: null }
let listReady = false
const listBacklog = []
const overlayIdByMode = { danmaku: null, list: null }
const modeById = new Map()
const pingAt = { danmaku: 0, list: 0 }
const bornAt = { danmaku: 0, list: 0 }
const overlayIds = new Set()
const messageListeners = []
let hostId = null
let lastPong = Date.now()
// 卡片窗是否处于「可点」状态（指针在卡片上）；默认整窗穿透，避免透明区域挡住下方内容
let listHit = false

if (ipcRenderer) {
  ipcRenderer.on(CHANNEL, (event, msg) => {
    if (msg && msg.t === 'hello' && event && event.senderId) {
      overlayIds.add(event.senderId)
      if (msg.mode === 'list') {
        listReady = true
        for (const entry of listBacklog.splice(0, listBacklog.length)) {
          try {
            ipcRenderer.sendTo(event.senderId, CHANNEL, { t: 'notice', entry })
          } catch (e) {
            /* 窗已死 */
          }
        }
      }
      return
    }
    if (msg && msg.t === 'ping' && msg.mode) {
      pingAt[msg.mode] = Date.now()
      if (event && event.senderId && ipcRenderer) {
        try {
          ipcRenderer.sendTo(event.senderId, CHANNEL, { t: 'pong' })
        } catch (e) {
          /* 浮层已死 */
        }
      }
      return
    }
    if (msg && msg.t === 'pong') {
      lastPong = Date.now()
      return
    }
    if (msg && msg.t === 'notice') {
      if (event && event.senderId) hostId = event.senderId
      for (const fn of messageListeners.slice()) {
        try {
          fn(msg.entry)
        } catch (e) {
          /* 单个监听器异常不影响其他 */
        }
      }
      return
    }
    if (msg && msg.t === 'listHeight') applyListHeight(msg.h)
    if (msg && msg.t === 'listHit') applyListHit(!!msg.on)
  })
}


function allDisplays() {
  try {
    const ds = window.ztools.getAllDisplays()
    if (ds && ds.length) return ds
  } catch (e) {
    /* 回退主屏 */
  }
  return [window.ztools.getPrimaryDisplay()]
}

function unionWorkArea() {
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const d of allDisplays()) {
    const w = d.workArea
    x1 = Math.min(x1, w.x)
    y1 = Math.min(y1, w.y)
    x2 = Math.max(x2, w.x + w.width)
    y2 = Math.max(y2, w.y + w.height)
  }
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
}

function geometryFor(mode, cfg, currentHeight) {
  if (mode === 'danmaku') {
    const lanes = Math.max(1, Number(cfg.dmLanes) || 3)
    const height = lanes * 48 + 8
    const area = cfg.dmSpan === 'primary' ? window.ztools.getPrimaryDisplay().workArea : unionWorkArea()
    const y =
      cfg.dmPosition === 'bottom'
        ? area.y + area.height - height
        : cfg.dmPosition === 'middle'
          ? area.y + Math.round((area.height - height) / 2)
          : area.y
    return { x: area.x, y, width: area.width, height }
  }
  const ds = allDisplays()
  const d =
    cfg.listDisplay === 'primary'
      ? window.ztools.getPrimaryDisplay()
      : ds.find((x) => String(x.id) === String(cfg.listDisplay)) || window.ztools.getPrimaryDisplay()
  const width = Number(cfg.listWidth) || 380
  const height = Math.max(1, Math.round(currentHeight || 1))
  const wa = d.workArea
  const m = 16
  const corner = cfg.listCorner || 'tr'
  let x
  let y
  if (corner === 'center') {
    x = wa.x + Math.round((wa.width - width) / 2)
    y = wa.y + Math.round((wa.height - height) / 2)
  } else {
    x = corner.includes('l') ? wa.x + m : wa.x + wa.width - width - m
    y = corner.includes('t') ? wa.y + m : wa.y + wa.height - height - m
  }
  return { x, y, width, height }
}

function overlayOptions(mode) {
  const base = {
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    backgroundColor: '#00000000',
    webPreferences: { preload: 'preload/services.js', zoomFactor: 1 }
  }
  return Object.assign(base, geometryFor(mode, getConfig(), 1), {
    show: true,
    title: 'cafe-notice-' + mode
  })
}

/** 进入插件会新建 preload 实例而后台旧实例仍活着：用带心跳的锁选主，避免双采集器抢库 */
function isLeader() {
  // 浮层实例没有插件上下文（createBrowserWindow 会报 plugin not found），不能当 leader
  if (window.ztools.getWindowType() !== 'main') return false
  const now = Date.now()
  const raw = getConfig().collectorLock
  if (raw) {
    try {
      const lock = JSON.parse(raw)
      if (lock.instance !== INSTANCE && now - lock.at < 2500) return false
    } catch (e) {
      /* 坏锁当无锁 */
    }
  }
  setConfig({ collectorLock: JSON.stringify({ instance: INSTANCE, at: now }) })
  return true
}

function syncVisibility() {
  const cfg = getConfig()
  const dm = overlays.danmaku
  if (dm && !dm.isDestroyed()) {
    if (cfg.danmaku === '1') dm.show()
    else dm.hide()
  }
  const ls = overlays.list
  if (ls && cfg.list !== '1') destroyListWindow()
}

function createOverlay(mode) {
  const win = window.ztools.createBrowserWindow('dist/overlay.html?mode=' + mode, overlayOptions(mode))
  overlays[mode] = win
  overlayIdByMode[mode] = win.webContents.id
  modeById.set(win.webContents.id, mode)
  bornAt[mode] = Date.now()
  pingAt[mode] = Date.now()
  overlayIds.add(win.webContents.id)
  if (mode === 'danmaku') {
    win.setIgnoreMouseEvents(true)
  } else {
    // 卡片窗整窗默认穿透，只有指针位于卡片上时才接收鼠标：
    // 卡片间隙、内边距、圆角与阴影外都属于窗口矩形，不能挡住下方内容
    listHit = false
    win.setIgnoreMouseEvents(true, { forward: true })
    listReady = false
  }
  return win
}

function destroyListWindow() {
  const win = overlays.list
  if (!win) return
  try {
    if (!win.isDestroyed()) win.destroy()
  } catch (e) {
    /* 已死 */
  }
  if (overlayIdByMode.list) {
    overlayIds.delete(overlayIdByMode.list)
    modeById.delete(overlayIdByMode.list)
  }
  overlayIdByMode.list = null
  overlays.list = null
  listReady = false
  listHit = false
}

// 卡片窗按需创建、空闲销毁：省一个常驻渲染进程（约 60MB）
function ensureListWindow() {
  if (overlays.list && !overlays.list.isDestroyed()) return overlays.list
  try {
    return createOverlay('list')
  } catch (e) {
    status.overlayError = String((e && e.message) || e)
    return null
  }
}

function ensureOverlays() {
  if (!isLeader()) return
  const cfg = getConfig()
  const want = { danmaku: cfg.danmaku === '1', list: cfg.list === '1' }
  for (const mode of ['danmaku', 'list']) {
    let win = overlays[mode]
    // isDestroyed 有时不报真：渲染器心跳超 8s 也判死
    const stale =
      win && bornAt[mode] && Date.now() - bornAt[mode] > 8000 && Date.now() - (pingAt[mode] || 0) > 8000
    if (win && ((win.isDestroyed && win.isDestroyed()) || stale)) {
      if (overlayIdByMode[mode]) {
        overlayIds.delete(overlayIdByMode[mode])
        modeById.delete(overlayIdByMode[mode])
      }
      overlayIdByMode[mode] = null
      win = overlays[mode] = null
      if (mode === 'list') listReady = false
    }
    if (mode === 'danmaku' && want.danmaku && !win) {
      try {
        win = createOverlay('danmaku')
      } catch (e) {
        status.overlayError = String((e && e.message) || e)
      }
    }
    if (mode === 'list' && !want.list && win) {
      destroyListWindow()
      continue
    }
    if (win && !win.isDestroyed()) {
      if (mode === 'danmaku') {
        if (want.danmaku) win.show()
        else win.hide()
      }
      const cur = win.getBounds()
      const target = geometryFor(mode, cfg, cur.height)
      if (cur.x !== target.x || cur.y !== target.y || cur.width !== target.width || cur.height !== target.height) {
        win.setBounds(target)
      }
      // 置顶窗之间按激活顺序排：主窗一聚焦就会盖住浮层，每 tick 抬一次
      if (win.isVisible()) win.moveTop()
    }
  }
}

function applyListHeight(h) {
  const height = Math.round(Number(h) || 0)
  if (height > 0) {
    const win = ensureListWindow()
    if (!win) return
    win.setBounds(geometryFor('list', getConfig(), Math.min(height, LIST_MAX_HEIGHT)))
    win.show()
  } else {
    destroyListWindow()
  }
}

/**
 * 开关卡片窗的点击接收：on=true 时整窗可点（指针在卡片上）；
 * on=false 时整窗穿透，且 forward:true 让窗口继续收到 mousemove，渲染器才能判断指针何时移回卡片。
 */
function applyListHit(on) {
  const win = overlays.list
  if (!win) return
  try {
    if (win.isDestroyed()) return
  } catch (e) {
    return
  }
  if (on === listHit) return
  listHit = on
  try {
    if (on) win.setIgnoreMouseEvents(false)
    else win.setIgnoreMouseEvents(true, { forward: true })
  } catch (e) {
    /* 窗已销毁 */
  }
}

/** 同应用 mergeWindowMs 内第 mergeAfter+1 条起合并成「+N 条」；mergeAfter=0 关闭 */
const recentByApp = new Map()
function throttled(entry) {
  const cfg = getConfig()
  const after = Number(cfg.mergeAfter)
  if (!(after > 0)) return entry
  const windowMs = Number(cfg.mergeWindowMs) || 5000
  const now = Date.now()
  const rec = recentByApp.get(entry.aumid) || { times: [], extra: 0 }
  rec.times = rec.times.filter((t) => now - t < windowMs)
  if (rec.times.length === 0) rec.extra = 0
  rec.times.push(now)
  recentByApp.set(entry.aumid, rec)
  if (rec.times.length <= after) return entry
  rec.extra += 1
  return Object.assign({}, entry, { title: entry.name, body: '+' + rec.extra + ' 条', merged: rec.extra })
}

function broadcast(entry) {
  if (!ipcRenderer) return
  if (overlayIds.size === 0) ensureOverlays()
  const payload = throttled(entry)
  // 卡片窗按需重建期间渲染器还没挂载：先积压，hello 时补发
  if (payload.modes.includes('list') && !listReady) {
    listBacklog.push(payload)
    if (listBacklog.length > 4) listBacklog.shift()
    ensureListWindow()
  }
  for (const id of Array.from(overlayIds)) {
    // 卡片窗还没 hello 时不再直发：该条已在 backlog 里，由 hello 补发，避免直发与补发各一次
    if (modeById.get(id) === 'list' && !listReady) continue
    try {
      ipcRenderer.sendTo(id, CHANNEL, { t: 'notice', entry: payload })
    } catch (e) {
      overlayIds.delete(id)
      const dead = modeById.get(id)
      if (dead) {
        modeById.delete(id)
        overlayIdByMode[dead] = null
        overlays[dead] = null
      }
    }
  }
}

function modesOf(app) {
  const cfg = getConfig()
  const global = []
  if (cfg.danmaku === '1') global.push('danmaku')
  if (cfg.list === '1') global.push('list')
  if (app.muted) return []
  if (app.mode === 'both') return global
  return global.filter((m) => m === app.mode)
}

function toView(row) {
  const app = resolveApp(row.aumid || '')
  return Object.assign({}, app, {
    id: Number(row.id),
    title: row.title || '',
    body: row.body || '',
    logo: row.logo || '',
    at: Number(row.arrived_at),
    modes: modesOf(app)
  })
}

const WPN_QUERY = `select n.Id as id, cast(n.ArrivalTime as TEXT) as arrival, n.Payload as payload,
                h.PrimaryId as aumid
         from Notification n left join NotificationHandler h on h.RecordId = n.HandlerId
         where printf('%020d', n.ArrivalTime) > ?
         order by n.ArrivalTime`

/**
 * 读出 ArrivalTime 大于 since 的通知。
 *
 * 读取引擎双轨，兼容各版本 ZTools：
 *   · 'native' —— 宿主带 node:sqlite（Electron 36.7.3+，即 ZTools 3.2.x 及更早那批 Electron 41）；
 *   · 'lite'   —— 宿主没有该模块（ZTools 3.3.0 锁的 Electron 35.0.0-alpha.2），用自带的纯 JS 只读实现，
 *                 自己拼出同样的结果集（左连接 + 过滤 + 按到达时间升序）。
 * native 只有在真正打开失败时才降级（比如某个 Electron 版本的 DatabaseSync 不接受 readOnly），
 * 降级是一次性的，不会每 1.5s 重复抛错。
 */
let dbEngine = null

function pickEngine() {
  if (!dbEngine) dbEngine = DatabaseSync ? 'native' : 'lite'
  return dbEngine
}

function readNotifications(file, since) {
  if (pickEngine() === 'native') {
    try {
      const snap = new DatabaseSync(file, { readOnly: true })
      try {
        return snap.prepare(WPN_QUERY).all(since)
      } finally {
        snap.close()
      }
    } catch (e) {
      dbEngine = 'lite'
    }
  }

  const db = sqliteLite.open(file)
  if (!db) throw new Error('无法打开通知库：' + file)
  const notification = db.table('Notification')
  if (!notification) throw new Error('通知库缺少 Notification 表')
  const column = (t, name) => (t ? t.columns.findIndex((c) => c.toLowerCase() === name.toLowerCase()) : -1)
  const iId = column(notification, 'Id')
  const iArrival = column(notification, 'ArrivalTime')
  const iPayload = column(notification, 'Payload')
  const iHandler = column(notification, 'HandlerId')
  const handlers = db.table('NotificationHandler')
  const iRecord = column(handlers, 'RecordId')
  const iPrimary = column(handlers, 'PrimaryId')
  const handlerNames = new Map()
  if (handlers && iRecord >= 0 && iPrimary >= 0) {
    for (const row of handlers.rows) handlerNames.set(String(row[iRecord]), row[iPrimary])
  }

  const floor = BigInt(since || '0')
  const rows = []
  for (const row of notification.rows) {
    const arrival = BigInt(String(row[iArrival] == null ? 0 : row[iArrival]))
    if (arrival <= floor) continue
    rows.push({
      id: row[iId],
      arrival: arrival.toString(),
      payload: row[iPayload],
      aumid: handlerNames.get(String(row[iHandler])) || null
    })
  }
  rows.sort((a, b) => (BigInt(a.arrival) < BigInt(b.arrival) ? -1 : BigInt(a.arrival) > BigInt(b.arrival) ? 1 : 0))
  return rows
}

// 源库三件套没变化的 tick（大多数空闲时刻）整轮跳过：
// 否则每 1.5s 都要把整库复制到临时目录、全文读入内存再解析全表，
// 这是采集循环内存与 CPU 占用的最大来源
const WPN_FILES = ['wpndatabase.db', 'wpndatabase.db-wal', 'wpndatabase.db-shm']
let lastWpnStamp = ''

async function pollOnce() {
  const out = { rows: 0, entries: [], error: null }
  const stamp = WPN_FILES.map((f) => f + '=' + fileStamp(path.join(WPN_DIR, f))).join('|')
  if (stamp === lastWpnStamp) return out
  fs.mkdirSync(WPN_COPY_DIR, { recursive: true })
  for (const file of WPN_FILES) {
    try {
      fs.copyFileSync(path.join(WPN_DIR, file), path.join(WPN_COPY_DIR, file))
    } catch (e) {
      /* wal/shm 并非时刻存在 */
    }
  }

  let rows
  try {
    const since = String(getConfig().lastFiletime || '0').padStart(20, '0')
    rows = readNotifications(path.join(WPN_COPY_DIR, 'wpndatabase.db'), since)
  } catch (e) {
    out.error = String((e && e.message) || e)
    return out
  }
  // 读成功才推进摘要，失败时下一 tick 原样重试
  lastWpnStamp = stamp

  await warmNames(rows.map((r) => r.aumid || ''))

  loadHistory()
  let maxFiletime = 0n
  for (const row of rows) {
    const filetime = BigInt(row.arrival || '0')
    if (filetime > maxFiletime) maxFiletime = filetime
    const id = Number(row.id)
    if (histIds.has(id)) continue
    const parsed = parseToast(row.payload || new Uint8Array(0))
    const notice = {
      id,
      aumid: row.aumid || '',
      title: parsed.title,
      body: parsed.body,
      logo: parsed.logo,
      arrived_at: filetimeToMs(row.arrival)
    }
    if (!appendHistory(notice)) continue
    const entry = toView(notice)
    out.entries.push(entry)
    broadcast(entry)
  }
  out.rows = rows.length
  if (maxFiletime > 0n) setConfig({ lastFiletime: String(maxFiletime) })
  return out
}

function prune() {
  loadHistory()
  const cfg = getConfig()
  const cutoff = Date.now() - Number(cfg.keepDays || 30) * 86400000
  const keepMax = Math.max(1, Number(cfg.keepMax || 5000))
  const kept = histRows
    .filter((row) => Number(row.arrived_at) >= cutoff)
    .sort((a, b) => Number(b.arrived_at) - Number(a.arrived_at))
    .slice(0, keepMax)
    .sort((a, b) => Number(a.arrived_at) - Number(b.arrived_at))
  if (kept.length === histRows.length) return
  histRows = kept
  histIds = new Set(kept.map((row) => Number(row.id)))
  saveHistory()
}

let timer = null
function startCollector() {
  if (timer) return
  timer = setInterval(() => {
    if (getConfig().enabled !== '1') return
    if (!isLeader()) return
    ensureOverlays()
    pollOnce().then((res) => {
      status.lastPollAt = Date.now()
      status.pollCount += 1
      status.lastError = res.error
      status.collected += res.entries.length
      // 统计只是给状态页看的，每 4 个 tick（6s）写一次盘就够
      if (status.pollCount % 4 === 0) {
        setConfig({
          stats: JSON.stringify({
            pollCount: status.pollCount,
            collected: status.collected,
            lastPollAt: status.lastPollAt,
            lastError: status.lastError,
            overlayCount: overlayIds.size,
            leader: INSTANCE
          })
        })
      }
      if (status.pollCount % 120 === 0) prune()
    })
  }, POLL_MS)
}

// 采集依赖 wpndatabase / 注册表 / WinRT，仅 Windows 有意义；被侧载到其他平台时静默待命
const IS_WIN = process.platform === 'win32'

/**
 * 启动副作用统一挪到这里、等 window.services 赋值之后再执行：
 * 任何一步抛错都只是功能降级，不会再像过去那样让渲染层拿到 undefined services。
 */
function init() {
  try {
    if (IS_WIN && window.ztools.getWindowType() === 'main') importLegacyStore()
    if (!getConfig().lastFiletime) setConfig({ lastFiletime: String(nowFiletime()) })
    if (IS_WIN) {
      ensureTestIdentity()
      startCollector()
      const apps = readJson(APPS_FILE, {})
      for (const [aumid, cfg] of Object.entries(apps)) {
        if (cfg && cfg.suppress_banner) writeBanner(aumid, 0)
      }
    }
    // 僵尸浮层自检：leader 死后无人回 pong，8s 自关，避免孤儿窗越积越多
    if (ipcRenderer && window.ztools.getWindowType() === 'browser') {
      setInterval(() => {
        if (Date.now() - lastPong > 8000) window.close()
      }, 2000)
    }
    if (IS_WIN) setTimeout(ensureOverlays, 300)
  } catch (e) {
    console.error('[cafe-notice] init failed', e)
  }
}

window.services = {
  notice: {
    getStatus() {
      let shared = {}
      try {
        shared = JSON.parse(getConfig().stats || '{}')
      } catch (e) {
        /* 无统计 */
      }
      loadHistory()
      return Object.assign({}, status, shared, {
        enabled: getConfig().enabled === '1',
        overlayCount: shared.overlayCount || overlayIds.size,
        historyCount: histRows.length,
        dbEngine: pickEngine()
      })
    },
    setEnabled(on) {
      setConfig({ enabled: on ? '1' : '0' })
      if (on) startCollector()
      ensureOverlays()
    },
    getConfig,
    getDisplays() {
      return allDisplays().map((d) => ({
        id: String(d.id),
        label: (d.label || '显示器 ' + d.id) + ' · ' + d.size.width + '×' + d.size.height,
        primary: d.id === window.ztools.getPrimaryDisplay().id
      }))
    },
    setConfig(patch) {
      setConfig(patch)
      if (isLeader()) syncVisibility()
    },
    helloOverlay(mode) {
      try {
        window.ztools.sendToParent(CHANNEL, { t: 'hello', mode })
      } catch (e) {
        /* preload 建窗路径已登记，主窗缺席时不影响 */
      }
    },
    onMessage(fn) {
      if (typeof fn === 'function') messageListeners.push(fn)
    },
    pingOverlay(mode) {
      try {
        if (hostId && ipcRenderer) ipcRenderer.sendTo(hostId, CHANNEL, { t: 'ping', mode })
        else window.ztools.sendToParent(CHANNEL, { t: 'ping', mode })
      } catch (e) {
        /* 心跳失败下一轮再试 */
      }
    },
    bumpOverlays() {
      if (!isLeader()) return
      for (const mode of ['danmaku', 'list']) {
        const win = overlays[mode]
        if (win && !win.isDestroyed() && win.isVisible()) win.moveTop()
      }
    },
    reportListHeight(h) {
      // 窗口句柄只在主窗的 preload 实例里；子窗调用必须转回主窗
      if (window.ztools.getWindowType() !== 'main') {
        try {
          if (hostId && ipcRenderer) ipcRenderer.sendTo(hostId, CHANNEL, { t: 'listHeight', h })
          else window.ztools.sendToParent(CHANNEL, { t: 'listHeight', h })
        } catch (e) {
        }
        return
      }
      applyListHeight(h)
    },
    setListClickable(on) {
      // 同上：窗口句柄只在主窗的 preload 实例里
      if (window.ztools.getWindowType() !== 'main') {
        try {
          if (hostId && ipcRenderer) ipcRenderer.sendTo(hostId, CHANNEL, { t: 'listHit', on: !!on })
          else window.ztools.sendToParent(CHANNEL, { t: 'listHit', on: !!on })
        } catch (e) {
          /* 主窗缺席时保持整窗穿透，不挡下方内容 */
        }
        return
      }
      applyListHit(!!on)
    },
    setSuppressBanner,
    ensureOverlays,
    collectOnce: pollOnce,
    getRecent(limit) {
      loadHistory()
      return histRows
        .slice()
        .sort((a, b) => Number(b.arrived_at) - Number(a.arrived_at))
        .slice(0, Number(limit) || 60)
        .map(toView)
    },
    search(keyword, limit) {
      loadHistory()
      const k = String(keyword || '').toLowerCase()
      return histRows
        .filter((row) => (String(row.title || '') + String(row.body || '')).toLowerCase().includes(k))
        .sort((a, b) => Number(b.arrived_at) - Number(a.arrived_at))
        .slice(0, Number(limit) || 200)
        .map(toView)
    },
    async getApps() {
      loadHistory()
      const map = new Map()
      for (const row of histRows) {
        const cur = map.get(row.aumid) || { count: 0, lastAt: 0 }
        cur.count += 1
        if (Number(row.arrived_at) > cur.lastAt) cur.lastAt = Number(row.arrived_at)
        map.set(row.aumid, cur)
      }
      // 系统通知设置里登记过的应用 ⊇ 已采集应用，含从未被我们采到的
      for (const aumid of await registryAppList()) {
        if (!map.has(aumid)) map.set(aumid, { count: 0, lastAt: 0 })
      }
      await warmNames(Array.from(map.keys()))
      return Array.from(map.entries())
        .map(([aumid, v]) => Object.assign(resolveApp(aumid), v))
        .sort((a, b) => b.count - a.count)
    },
    setAppConfig,
    sendTestNotification,
    exportHistory(format, keyword, aumid) {
      loadHistory()
      let rows = histRows.slice().sort((a, b) => Number(b.arrived_at) - Number(a.arrived_at))
      if (aumid) rows = rows.filter((r) => r.aumid === aumid)
      if (keyword) {
        const k = String(keyword).toLowerCase()
        rows = rows.filter((r) => (r.title + r.body).toLowerCase().includes(k))
      }
      const views = rows.map(toView)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const file = path.join(
        window.ztools.getPath('downloads'),
        'cafe-notice-' + stamp + '.' + (format === 'csv' ? 'csv' : 'json')
      )
      if (format === 'csv') {
        const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'
        const lines = ['时间,应用,AUMID,标题,正文'].concat(
          views.map((v) => [new Date(v.at).toLocaleString('zh-CN'), v.name, v.aumid, v.title, v.body].map(esc).join(','))
        )
        fs.writeFileSync(file, '﻿' + lines.join('\r\n'), 'utf-8')
      } else {
        fs.writeFileSync(file, JSON.stringify(views, null, 2), 'utf-8')
      }
      return file
    },
    clearHistory() {
      histRows = []
      histIds = new Set()
      saveHistory()
    }
  }
}

// services 先就位，再做采集、迁移等副作用
init()
