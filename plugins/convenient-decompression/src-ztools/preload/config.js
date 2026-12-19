'use strict'
/**
 * 本地配置中心：%LOCALAPPDATA%\convenient-decompression\config.json
 *
 * 为什么不用 dbStorage：
 *   - 配置文件在磁盘上可见、可备份、可随插件卸载后保留；
 *   - 密码密文与普通设置放在同一个文件里，读写逻辑集中，便于做「导入/导出」。
 *
 * 可靠性设计：
 *   - 写入原子化：先写同目录临时文件，再 rename 覆盖，避免断电/崩溃留下半个 JSON；
 *   - 文件损坏：把坏文件改名留证（config.json.corrupt-<时间戳>），本次回退默认值，绝不静默丢数据；
 *   - 首次运行：把 dbStorage 里的旧设置迁移过来，迁移成功后删除旧键，避免重复迁移；
 *   - 进程内缓存：load() 只读一次盘，写操作同步更新缓存。
 *
 * 安全设计：
 *   - 密码只以 DPAPI（CurrentUser）密文落盘，明文只在 preload 内存中短暂出现；
 *   - 解密通过 revealPassword(id) 按需进行，渲染进程拿到的列表不含密文与明文。
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const secrets = require('./secrets')

const APP_DIR = 'convenient-decompression'
const CONFIG_NAME = 'config.json'
/** 旧版本存在 ZTools dbStorage 里的设置键 */
const LEGACY_KEY = 'convenient-decompression.settings'
const CONFIG_VERSION = 1
/** 密码条数上限，避免配置文件无限膨胀 */
const MAX_PASSWORDS = 50

const COMPRESS_FORMATS = ['zip', '7z', 'tar', 'tgz', 'gz']
const COMPRESS_LEVELS = [0, 1, 5, 7, 9]
/** 引擎标识：native=原生 7-Zip（默认），zip-stream=ZIP 流式通道，7z=7z-wasm，zip=fflate 极速 */
const ENGINES = ['native', 'zip-stream', '7z', 'zip']
/** 默认解压方式：smart=智能（单顶层目录不套壳），here=解压到当前目录，folder=解压到包名文件夹 */
const EXTRACT_MODES = ['smart', 'here', 'folder']
/**
 * 资源管理器右键菜单可选项（与 preload/context-menu.js 的 ITEMS 一一对应）。
 * 默认勾选：智能解压 / 解压到此处 / 解压到「包名」文件夹 / 智能解压并删除源包 / 压缩为 ZIP / 压缩为 7Z
 */
const MENU_ITEMS = [
  'smart',
  'here',
  'folder',
  'smart-delete',
  'compress-zip',
  'compress-7z',
  'compress-zip-each',
  'compress-7z-each',
  'compress-zip-delete',
  'compress-7z-delete'
]
const DEFAULT_MENU_ITEMS = ['smart', 'here', 'folder', 'smart-delete', 'compress-zip', 'compress-7z']
/** 并发任务数：默认 2，最大 3（再多会把磁盘和 CPU 拖死） */
const CONCURRENCY_DEFAULT = 2
const CONCURRENCY_MAX = 8
/** 历史保留条数可选项（最近解压 + 已完成任务共用） */
const HISTORY_LIMITS = [20, 50, 100]

const DEFAULT_SETTINGS = {
  deleteSourceAfterExtract: false,
  deleteSourcesAfterCompress: false,
  openWhenDone: true,
  /** 默认解压方式（右键菜单的各个模式会覆盖它） */
  extractMode: 'smart',
  /** 压缩工作区的默认格式 / 级别 / 分卷（字节，0=不分卷） */
  compressFormat: 'zip',
  compressLevel: 5,
  volumePreset: 0,
  /** 记住密码：解压/压缩成功后自动把本次密码存入密码列表 */
  rememberPassword: false,
  /** 引擎：native=原生 7-Zip（默认），zip-stream=ZIP 流式，7z=WASM 全格式兜底，zip=fflate 极速 */
  engine: 'native',
  /** 同时执行的任务数（1–8），或 'smart' 表示按 CPU/内存/磁盘自动计算 */
  concurrency: CONCURRENCY_DEFAULT,
  /** 历史保留条数：最近解压记录、已完成任务共用，超出自动淘汰 */
  historyLimit: 20,
  /** 资源管理器右键菜单显示哪些操作（安装/更新菜单时生效） */
  contextMenuItems: [...DEFAULT_MENU_ITEMS],
  /** 右键菜单样式：flat=一级平铺（默认，兼容性最好），submenu=父键级联（部分系统不展开） */
  contextMenuStyle: 'flat',
  /** 上次从右键菜单队列里真正消费到任务的时间：用于提示「级联菜单从未生效，建议切平铺」 */
  lastMenuConsumedAt: 0,
  /** 引擎更新检测：默认开启；关闭后连版本检查请求都不发起 */
  updateCheckEnabled: true,
  /** 自动检查频率：startup=每次启动，weekly=每周一次，manual=只手动检查 */
  updateCheckFrequency: 'weekly',
  /** 自定义更新清单地址（内网/本地模拟源，留空用随插件的 manifest.json） */
  updateManifestUrl: '',
  /** 上次检查时间与结果版本（用于每周一次的判断） */
  lastUpdateCheckAt: 0,
  lastUpdateVersion: '',
  /** 首次运行自动准备引擎：只尝试一次，记录时间/结果/版本 */
  firstRunEngineAttemptAt: 0,
  firstRunEngineResult: '',
  firstRunEngineVersion: '',
  recentArchives: []
}

/** 插件数据目录（右键菜单的启动器、队列、图标也放在这里） */
function baseDir() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(local, APP_DIR)
}

function configPath() {
  return path.join(baseDir(), CONFIG_NAME)
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function defaults() {
  return { version: CONFIG_VERSION, settings: clone(DEFAULT_SETTINGS), passwords: [] }
}

function getZTools() {
  return typeof window !== 'undefined' ? window.ztools : null
}

/** 只保留已知字段并做类型收敛，避免外部文件塞入奇怪内容 */
function normalizeSettings(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const recent = Array.isArray(input.recentArchives) ? input.recentArchives : []
  const historyLimit = HISTORY_LIMITS.includes(Number(input.historyLimit)) ? Number(input.historyLimit) : 20
  return {
    deleteSourceAfterExtract: !!input.deleteSourceAfterExtract,
    deleteSourcesAfterCompress: !!input.deleteSourcesAfterCompress,
    openWhenDone: input.openWhenDone === undefined ? true : !!input.openWhenDone,
    extractMode: EXTRACT_MODES.includes(input.extractMode) ? input.extractMode : 'smart',
    compressFormat: COMPRESS_FORMATS.includes(input.compressFormat) ? input.compressFormat : 'zip',
    compressLevel: COMPRESS_LEVELS.includes(Number(input.compressLevel)) ? Number(input.compressLevel) : 5,
    volumePreset: Number(input.volumePreset) > 0 ? Math.floor(Number(input.volumePreset)) : 0,
    rememberPassword: !!input.rememberPassword,
    engine: ENGINES.includes(input.engine) ? input.engine : 'native',
    concurrency: (() => {
      // 智能并发：按机器参数动态计算，配置里只存模式
      if (input.concurrency === 'smart') return 'smart'
      const value = Number(input.concurrency)
      if (!Number.isFinite(value)) return CONCURRENCY_DEFAULT
      return Math.min(CONCURRENCY_MAX, Math.max(1, Math.floor(value)))
    })(),
    historyLimit,
    contextMenuItems: (() => {
      const list = Array.isArray(input.contextMenuItems) ? input.contextMenuItems : DEFAULT_MENU_ITEMS
      // 只保留已知项并去重；顺序统一按 MENU_ITEMS（注册表里的显示顺序也稳定）
      const picked = new Set(list.filter((item) => MENU_ITEMS.includes(item)))
      return MENU_ITEMS.filter((item) => picked.has(item))
    })(),
    contextMenuStyle: input.contextMenuStyle === 'submenu' ? 'submenu' : 'flat',
    lastMenuConsumedAt: Number(input.lastMenuConsumedAt) > 0 ? Number(input.lastMenuConsumedAt) : 0,
    updateCheckEnabled: input.updateCheckEnabled === undefined ? true : !!input.updateCheckEnabled,
    updateCheckFrequency: ['startup', 'weekly', 'manual'].includes(input.updateCheckFrequency)
      ? input.updateCheckFrequency
      : 'weekly',
    updateManifestUrl: typeof input.updateManifestUrl === 'string' ? input.updateManifestUrl.trim().slice(0, 400) : '',
    lastUpdateCheckAt: Number(input.lastUpdateCheckAt) > 0 ? Number(input.lastUpdateCheckAt) : 0,
    lastUpdateVersion: typeof input.lastUpdateVersion === 'string' ? input.lastUpdateVersion.slice(0, 20) : '',
    firstRunEngineAttemptAt: Number(input.firstRunEngineAttemptAt) > 0 ? Number(input.firstRunEngineAttemptAt) : 0,
    firstRunEngineResult: typeof input.firstRunEngineResult === 'string' ? input.firstRunEngineResult.slice(0, 200) : '',
    firstRunEngineVersion: typeof input.firstRunEngineVersion === 'string' ? input.firstRunEngineVersion.slice(0, 20) : '',
    recentArchives: recent
      .filter((item) => item && typeof item.path === 'string' && item.path)
      .map((item) => ({
        path: item.path,
        name: typeof item.name === 'string' && item.name ? item.name : item.path,
        time: Number(item.time) || 0
      }))
      .sort((a, b) => b.time - a.time)
      .slice(0, historyLimit)
  }
}

function normalizePassword(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.data !== 'string' || !raw.data) return null
  const createdAt = Number(raw.createdAt) || Date.now()
  return {
    id: raw.id,
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 60) : '未命名密码',
    data: raw.data,
    createdAt,
    updatedAt: Number(raw.updatedAt) || createdAt
  }
}

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const passwords = Array.isArray(input.passwords) ? input.passwords : []
  return {
    version: CONFIG_VERSION,
    settings: normalizeSettings(input.settings),
    passwords: passwords
      .map(normalizePassword)
      .filter(Boolean)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_PASSWORDS)
  }
}

/** 读取 dbStorage 里的旧设置（迁移用），没有就返回 null */
function readLegacySettings() {
  try {
    const ztools = getZTools()
    if (!ztools || !ztools.dbStorage || typeof ztools.dbStorage.getItem !== 'function') return null
    const legacy = ztools.dbStorage.getItem(LEGACY_KEY)
    return legacy && typeof legacy === 'object' ? legacy : null
  } catch {
    return null
  }
}

/** 迁移完成后删除旧键，避免用户清空配置后又被旧值复活 */
function dropLegacySettings() {
  try {
    const ztools = getZTools()
    if (!ztools || !ztools.dbStorage || typeof ztools.dbStorage.removeItem !== 'function') return
    ztools.dbStorage.removeItem(LEGACY_KEY)
  } catch {
    // 删除失败不影响迁移结果
  }
}

/** 原子写：临时文件 + rename，目标目录不存在时自动创建 */
function write(config) {
  const next = normalizeConfig(config)
  const dir = baseDir()
  fs.mkdirSync(dir, { recursive: true })
  const target = configPath()
  const temp = path.join(dir, `${CONFIG_NAME}.${process.pid}.${Date.now()}.tmp`)
  const text = JSON.stringify(next, null, 2)
  try {
    fs.writeFileSync(temp, text, 'utf8')
    fs.renameSync(temp, target)
  } catch (err) {
    try {
      fs.unlinkSync(temp)
    } catch {
      // 临时文件可能根本没创建成功
    }
    throw err
  }
  cache = next
  return next
}

let cache = null

/** 读取配置（带缓存）；文件缺失或损坏时回退默认值，并尝试从 dbStorage 迁移旧设置 */
function load() {
  if (cache) return cache

  const file = configPath()
  let raw = null
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim()
    raw = text ? JSON.parse(text) : null
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      // 损坏：改名留证，用户还能找回，同时让本次使用默认值
      try {
        fs.renameSync(file, `${file}.corrupt-${Date.now()}`)
      } catch {
        // 改名失败（被占用）时忽略，下次仍会尝试
      }
    }
    raw = null
  }

  if (raw === null) {
    const legacy = readLegacySettings()
    cache = defaults()
    if (legacy) {
      cache.settings = normalizeSettings({ ...DEFAULT_SETTINGS, ...legacy })
      try {
        write(cache)
        dropLegacySettings()
      } catch {
        // 迁移写入失败时本次仍使用迁移后的内存值，不阻断使用
      }
    }
    return cache
  }

  cache = normalizeConfig(raw)
  return cache
}

/** 仅供测试/排障：丢弃内存缓存，强制下次重新读盘 */
function resetCache() {
  cache = null
}

function getSettings() {
  return clone(load().settings)
}

/** 局部更新设置，返回合并后的完整设置 */
function updateSettings(patch) {
  const current = load()
  const next = {
    ...current,
    settings: normalizeSettings({ ...current.settings, ...(patch || {}) })
  }
  // 调小历史保留条数时立即截断，避免旧记录继续占位
  if (next.settings.recentArchives.length > next.settings.historyLimit) {
    next.settings.recentArchives = next.settings.recentArchives.slice(0, next.settings.historyLimit)
  }
  try {
    write(next)
  } catch {
    // 落盘失败（磁盘满/权限）不阻断本次操作，内存缓存仍需更新
    cache = next
  }
  return clone(next.settings)
}

/** ---------------- 密码列表（密文存储，列表不含密文） ---------------- */

function listPasswords() {
  return load()
    .passwords.map((item) => ({
      id: item.id,
      label: item.label,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * 未填显示名时的默认值：密码 1、密码 2…
 * 跳过已存在的名字，避免自动命名把已有记录当成「同名」覆盖掉。
 */
function nextDefaultLabel(config) {
  const list = (config && config.passwords) || []
  const used = new Set(list.map((item) => item.label))
  let index = list.length + 1
  while (used.has(`密码 ${index}`)) index += 1
  return `密码 ${index}`
}

/**
 * 保存密码：DPAPI 不可用时直接拒绝，绝不降级成明文存储。
 * 同名备注视为同一条记录，重复保存只更新密文，避免列表堆积重复项。
 */
function savePassword(input) {
  const password = String((input && input.password) || '')
  if (!password) return { ok: false, reason: 'EMPTY', message: '密码为空，未保存' }

  const available = secrets.available()
  if (!available) {
    return {
      ok: false,
      reason: 'DPAPI_UNAVAILABLE',
      message: '系统加密组件（DPAPI）不可用，出于安全考虑不会保存密码'
    }
  }

  const encrypted = secrets.protect(password)
  if (!encrypted.ok) {
    return { ok: false, reason: 'ENCRYPT_FAILED', message: '密码加密失败，未保存' }
  }

  const config = load()
  // 显示名可选：留空时自动用「密码 N」，保证列表与下拉里永远有可读的名字
  const label = String((input && input.label) || '').trim().slice(0, 60) || nextDefaultLabel(config)
  const now = Date.now()
  const existing = config.passwords.find((item) => item.label === label)
  let saved

  if (existing) {
    existing.data = encrypted.data
    existing.updatedAt = now
    saved = existing
  } else {
    saved = {
      id: `p_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      label,
      data: encrypted.data,
      createdAt: now,
      updatedAt: now
    }
    config.passwords.unshift(saved)
    if (config.passwords.length > MAX_PASSWORDS) config.passwords.length = MAX_PASSWORDS
  }

  try {
    write(config)
  } catch (err) {
    return { ok: false, reason: 'WRITE_FAILED', message: `写入配置失败：${err.message}` }
  }
  return { ok: true, id: saved.id, label: saved.label }
}

/** 解密单条密码（只在用户点选/查看时调用，明文不回写任何地方） */
function revealPassword(id) {
  const entry = load().passwords.find((item) => item.id === id)
  if (!entry) return { ok: false, reason: 'NOT_FOUND', message: '该密码记录不存在' }
  if (!secrets.available()) {
    return { ok: false, reason: 'DPAPI_UNAVAILABLE', message: '系统加密组件不可用，无法解密密码' }
  }
  const decrypted = secrets.unprotect(entry.data)
  if (!decrypted.ok) {
    return { ok: false, reason: 'DECRYPT_FAILED', message: '解密失败，该记录可能来自其他电脑或已损坏' }
  }
  return { ok: true, password: decrypted.text }
}

function renamePassword(id, label) {
  const name = String(label || '').trim().slice(0, 60)
  if (!name) return { ok: false, message: '备注名不能为空' }
  const config = load()
  const entry = config.passwords.find((item) => item.id === id)
  if (!entry) return { ok: false, message: '该密码记录不存在' }
  entry.label = name
  entry.updatedAt = Date.now()
  try {
    write(config)
  } catch (err) {
    return { ok: false, message: `写入配置失败：${err.message}` }
  }
  return { ok: true }
}

/**
 * 编辑密码记录：别名必填；password 为空（未传/空串）表示保持原密文不变。
 * 只有传入非空密码时才重新走 DPAPI 加密，明文不落盘。
 */
function updatePassword(id, patch) {
  const config = load()
  const entry = config.passwords.find((item) => item.id === id)
  if (!entry) return { ok: false, message: '该密码记录不存在' }

  // 显示名可留空：留空表示沿用原显示名（不会把已有记录改成空名字）
  const nextLabel =
    String((patch && patch.label) != null ? patch.label : entry.label)
      .trim()
      .slice(0, 60) || entry.label

  const password = patch && typeof patch.password === 'string' ? patch.password : ''
  let data = entry.data
  if (password) {
    if (!secrets.available()) {
      return {
        ok: false,
        reason: 'DPAPI_UNAVAILABLE',
        message: '系统加密组件（DPAPI）不可用，出于安全考虑不会保存密码'
      }
    }
    const encrypted = secrets.protect(password)
    if (!encrypted.ok) return { ok: false, reason: 'ENCRYPT_FAILED', message: '密码加密失败，未保存' }
    data = encrypted.data
  }

  entry.label = nextLabel
  entry.data = data
  entry.updatedAt = Date.now()
  try {
    write(config)
  } catch (err) {
    return { ok: false, message: `写入配置失败：${err.message}` }
  }
  return { ok: true, id, label: nextLabel, passwordChanged: !!password }
}

function deletePassword(id) {
  const config = load()
  const before = config.passwords.length
  config.passwords = config.passwords.filter((item) => item.id !== id)
  if (config.passwords.length === before) return { ok: false, message: '该密码记录不存在' }
  try {
    write(config)
  } catch (err) {
    return { ok: false, message: `写入配置失败：${err.message}` }
  }
  return { ok: true }
}

function clearPasswords() {
  const config = load()
  const count = config.passwords.length
  config.passwords = []
  try {
    write(config)
  } catch (err) {
    return { ok: false, message: `写入配置失败：${err.message}` }
  }
  return { ok: true, count }
}

module.exports = {
  APP_DIR,
  CONFIG_NAME,
  MAX_PASSWORDS,
  DEFAULT_SETTINGS,
  EXTRACT_MODES,
  MENU_ITEMS,
  DEFAULT_MENU_ITEMS,
  baseDir,
  configPath,
  resetCache,
  getSettings,
  updateSettings,
  listPasswords,
  savePassword,
  revealPassword,
  renamePassword,
  updatePassword,
  deletePassword,
  clearPasswords
}
