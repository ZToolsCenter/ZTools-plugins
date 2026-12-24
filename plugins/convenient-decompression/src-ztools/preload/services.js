const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

/**
 * 通过 window 对象向渲染进程注入 nodejs 能力。
 *
 *  - decompress / compress：具体解压、压缩工作都在独立子进程（decompress/worker.js）里执行，
 *    避免阻塞渲染进程；引擎见 engines/（原生 7-Zip → ZIP 流式通道 → 7z-wasm → fflate）。
 *  - tasks：任务队列（解压与压缩共用，并发 1–8 或智能模式）、暂停/继续/取消、进度与结果。
 *  - app：窗口内拖拽取路径、回收站删除、便捷选项持久化等辅助能力。
 */

const WORKER_PATH = path.join(__dirname, 'decompress', 'worker.js')
/** 资源管理器右键菜单：安装/卸载/队列读取 */
const contextMenu = require('./context-menu')
/** 本地配置（%LOCALAPPDATA%\convenient-decompression\config.json），替代旧版 dbStorage */
const config = require('./config')
/** DPAPI 密码加解密：只在 preload 内使用，明文不落盘 */
const secrets = require('./secrets')
const backup = require('./backup')
const engines = require('./engines')
const updater = require('./update')
/** 解压清理记录：取消/失败时只删本次产生的文件与目录 */
const journal = require('./decompress/journal')

/** 解压/压缩过程中会持续推送的事件 */
const eventListeners = new Set()

/**
 * 接口版本号：界面启动时用它和 capabilities 判断 preload 是否需要一起升级。
 * 只覆盖 dist 而没覆盖 preload 时，界面会看到旧版本号并给出中文提示，而不是抛 TypeError。
 */
const API_VERSION = 3

let jobSequence = 0
/** jobId -> task，任务结束后保留一小段时间供界面展示结果 */
const tasks = new Map()
/** 排队中的 jobId（FIFO），只放 status === 'queued' 的任务 */
const pendingQueue = []
/** 已完成任务保留条数上限（读取设置 historyLimit） */
const DEFAULT_HISTORY_LIMIT = 20
/** 并发硬上限：解压与压缩共用这个上限，再多会把磁盘和 CPU 拖死 */
const MAX_CONCURRENCY = 8

function emit(type, task, extra) {
  const event = { type, jobId: task.jobId, kind: task.kind, label: task.label, ...extra }
  for (const listener of eventListeners) {
    try {
      listener(event)
    } catch {
      // 渲染进程的回调异常不应影响任务流程
    }
  }
}

/** 任务列表发生变化（删除历史/清空历史）时通知界面刷新，不携带具体任务 */
function broadcast(type) {
  for (const listener of eventListeners) {
    try {
      listener({ type, jobId: 0 })
    } catch {
      // 同上
    }
  }
}

function createError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function formatSize(bytes) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${index === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)} ${units[index]}`
}

/** 启动引擎子进程（Electron 需要 ELECTRON_RUN_AS_NODE 才能把自身当作 node 运行） */
function forkWorker() {
  const { fork } = require('node:child_process')
  return fork(WORKER_PATH, [], {
    execArgv: [],
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
}

/**
 * 结束子进程树。
 * Windows 上 child.kill() 只结束 worker 自身，7z.exe 这类孙进程会残留并继续吃磁盘，
 * 所以用 taskkill /T 整棵树一起回收；失败时退回 child.kill()。
 */
function killTree(task) {
  const child = task && task.child
  if (!child || task.killed) return
  task.killed = true
  try {
    if (process.platform === 'win32' && child.pid) {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      killer.on('error', () => {
        try {
          child.kill()
        } catch {
          // 进程已退出
        }
      })
    } else {
      child.kill()
    }
  } catch {
    try {
      child.kill()
    } catch {
      // 进程已退出
    }
  }
}

/** 尽力删除目录（任务被取消时清理自动创建的目标，文件可能短暂被占用，做几次重试） */
async function removePathQuietly(target) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.rmSync(target, { recursive: true, force: true })
      return true
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }
  return false
}

/**
 * 取消压缩时清理半成品：本体 + 同名的分卷（foo.7z.001 / foo.zip.001 …）。
 * 只在这个输出文件是本次任务新建时调用，避免误删用户原有的压缩包。
 */
async function removeCompressOutput(archivePath) {
  await removePathQuietly(archivePath)
  const dir = path.dirname(archivePath)
  const base = path.basename(archivePath)
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(`${base}.`) || !/^\d{3,}$/.test(name.slice(base.length + 1))) continue
    await removePathQuietly(path.join(dir, name))
  }
}

/**
 * 取消/失败后的解压残留清理。
 * 优先按 journal 记录只删本次产生的文件与目录；没有记录（引擎还没开始写盘）时，
 * 只有目标目录是本任务新建的才整体删除，已有目录一律不动。
 */
async function cleanupExtracted(task) {
  const plan = journal.cleanup(task.jobId, task.targetDir)
  if (plan) {
    // 目标是本任务新建的：清理后若已经空了，顺手把空目录删掉（非空说明还有用户文件，保留）
    if (task.createdTarget) {
      try {
        fs.rmdirSync(task.targetDir)
      } catch {
        // 目录非空或已被移除
      }
    }
    return
  }
  if (task.createdTarget) await removePathQuietly(task.targetDir)
}

/** 移到系统回收站（比直接删除安全），失败时返回错误信息 */
async function trashPaths(targets) {
  const list = (targets || []).filter(Boolean)
  if (!list.length) return { deleted: [], error: null }
  try {
    if (window.ztools && typeof window.ztools.shellTrashItem === 'function') {
      // shellTrashItem 只接受单个路径字符串；分卷等多项必须逐条调用，否则会因参数类型转换失败
      for (const item of list) {
        await window.ztools.shellTrashItem(item)
      }
    } else {
      for (const item of list) fs.rmSync(item, { recursive: true, force: true })
    }
    return { deleted: list, error: null }
  } catch (err) {
    return { deleted: [], error: err && err.message ? err.message : String(err) }
  }
}

/** 便捷选项：存在本地 config.json（含损坏回退与旧 dbStorage 迁移） */
function loadSettings() {
  return config.getSettings()
}

function saveSettings(partial) {
  const patch = partial || {}
  const next = config.updateSettings(patch)
  // 并发上限变化立即生效：放宽名额时立刻启动排队中的任务
  if ('concurrency' in patch) pump()
  // 历史保留条数调小后立即淘汰旧记录
  if ('historyLimit' in patch) {
    pruneFinished()
    broadcast('tasks-changed')
  }
  return next
}

/** 后缀看起来是压缩包的扩展名集合（仅用于「伪装」提示，判定真伪靠魔数） */
const ARCHIVE_EXT_SET = new Set([
  'zip', 'zipx', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'tbz2', 'xz', 'txz',
  'zst', 'zstd', 'cab', 'iso', 'jar', 'apk', 'lzma', '001', 'r00'
])

/**
 * 读取文件头魔数，返回真实归档格式（不依赖扩展名）。
 * 命中已知压缩格式返回格式标识（zip/7z/rar/gz/bz2/xz/zst/cab/tar/iso），否则返回空串。
 * 这样才能识别「把 a.zip 改成 a.txt」这类伪装压缩包。
 */
function sniffArchiveFormat(filePath) {
  let fd
  try {
    fd = fs.openSync(filePath, 'r')
    const head = Buffer.alloc(512)
    const read = fs.readSync(fd, head, 0, 512, 0)
    if (read < 2) return ''
    const b = head
    // ZIP: PK\x03\x04 / PK\x05\x06（空包）/ PK\x07\x08（分卷）
    if (b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07)) return 'zip'
    // 7Z: 37 7A BC AF 27 1C
    if (b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf && b[4] === 0x27 && b[5] === 0x1c) return '7z'
    // RAR: 52 61 72 21 1A 07（v4/v5 共用前 6 字节）
    if (b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21 && b[4] === 0x1a && b[5] === 0x07) return 'rar'
    // GZ: 1F 8B
    if (b[0] === 0x1f && b[1] === 0x8b) return 'gz'
    // BZ2: 42 5A 68 ("BZh")
    if (b[0] === 0x42 && b[1] === 0x5a && b[2] === 0x68) return 'bz2'
    // XZ: FD 37 7A 58 5A 00
    if (b[0] === 0xfd && b[1] === 0x37 && b[2] === 0x7a && b[3] === 0x58 && b[4] === 0x5a && b[5] === 0x00) return 'xz'
    // ZSTD: 28 B5 2F FD
    if (b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd) return 'zst'
    // CAB: 4D 53 43 46 ("MSCF")
    if (b[0] === 0x4d && b[1] === 0x53 && b[2] === 0x43 && b[3] === 0x46) return 'cab'
    // TAR: 偏移 257 起 "ustar"
    if (read >= 262 && head.subarray(257, 262).toString('latin1') === 'ustar') return 'tar'
    // ISO 9660: 偏移 32769 起 "CD001"（需要额外读一次）
    const iso = Buffer.alloc(5)
    if (fs.readSync(fd, iso, 0, 5, 32769) === 5 && iso.toString('latin1') === 'CD001') return 'iso'
    return ''
  } catch {
    return ''
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* 关闭失败忽略 */ }
    }
  }
}

/**
 * 找到同目录下同前缀的全部分卷绝对路径（按序号升序，首卷 = [0]）。
 * 用户只选一个分卷时，据此自动补全整组；解压入口取首卷（7-Zip 会自行顺序读取后续分卷）。
 */
function listVolumeParts(filePath) {
  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  let names = []
  try { names = fs.readdirSync(dir) } catch { return null }
  const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  // 数字分卷：base.zip.001 → 匹配 base.zip.NNN
  let m = /^(.*)\.(\d{3,})$/i.exec(base)
  if (m) {
    const pattern = new RegExp(`^${esc(m[1])}\\.(\\d{3,})$`, 'i')
    const items = []
    for (const name of names) {
      const mm = pattern.exec(name)
      if (mm) items.push({ name, index: Number(mm[1]) })
    }
    if (!items.length) return null
    items.sort((a, b) => a.index - b.index)
    return items.map((it) => path.join(dir, it.name))
  }

  // part 分卷：base.part1.rar → 匹配 base.partN.rar
  m = /^(.*)\.part(\d+)\.rar$/i.exec(base)
  if (m) {
    const pattern = new RegExp(`^${esc(m[1])}\\.part(\\d+)\\.rar$`, 'i')
    const items = []
    for (const name of names) {
      const mm = pattern.exec(name)
      if (mm) items.push({ name, index: Number(mm[1]) })
    }
    if (!items.length) return null
    items.sort((a, b) => a.index - b.index)
    return items.map((it) => path.join(dir, it.name))
  }
  return null
}

/** 从分卷文件名推断格式（分卷首卷的魔数可能不标准，用名字兜底） */
function volumeFormatFromName(name) {
  const base = path.basename(name)
  const m = /\.(zip|7z|rar|tar|gz|bz2|xz|zst|cab|iso)\.\d+$/i.exec(base)
  if (m) return m[1].toLowerCase()
  if (/\.part\d+\.rar$/i.test(base)) return 'rar'
  if (/\.r\d{2}$/i.test(base)) return 'rar'
  return ''
}

/**
 * 判定单个路径的真实类型：文件夹 / 压缩包（含伪装）/ 普通文件，以及分卷关系。
 * 返回结构：
 *   { path, isDir, isArchive, format, disguised, isVolume, volumeFirst, volumeParts }
 *   - isArchive：是否能解压（魔数命中，或分卷组）
 *   - disguised：后缀不像压缩包但内容其实是压缩包（例如 a.txt 实际是 zip）
 *   - isVolume/volumeFirst/volumeParts：分卷信息，用于「选一个分卷自动补全整组」
 */
function detectEntry(target) {
  const resolved = path.resolve(target)
  let stat
  try {
    stat = fs.statSync(resolved)
  } catch {
    return { path: resolved, isDir: false, isArchive: false, format: '', disguised: false, isVolume: false, volumeFirst: '', volumeParts: [], error: 'NOT_FOUND' }
  }
  if (stat.isDirectory()) {
    return { path: resolved, isDir: true, isArchive: false, format: '', disguised: false, isVolume: false, volumeFirst: '', volumeParts: [] }
  }
  const ext = path.extname(resolved).replace(/^\./, '').toLowerCase()
  const extArchive = ARCHIVE_EXT_SET.has(ext)

  // 先判分卷：命中则用首卷魔数/文件名确认格式，并补齐整组
  const parts = listVolumeParts(resolved)
  if (parts && parts.length) {
    const first = parts[0]
    const fmt = sniffArchiveFormat(first) || volumeFormatFromName(first)
    return {
      path: resolved,
      isDir: false,
      isArchive: true,
      format: fmt,
      disguised: false,
      isVolume: true,
      volumeFirst: first,
      volumeParts: parts
    }
  }

  const fmt = sniffArchiveFormat(resolved)
  if (fmt) {
    // 魔数命中：是压缩包。后缀不是压缩包时标记「伪装」
    return { path: resolved, isDir: false, isArchive: true, format: fmt, disguised: !extArchive, isVolume: false, volumeFirst: '', volumeParts: [] }
  }
  // 魔数不符：不是可解压的压缩包（即便后缀像，也按普通文件处理，避免解压时报错）
  return { path: resolved, isDir: false, isArchive: false, format: '', disguised: false, isVolume: false, volumeFirst: '', volumeParts: [] }
}

/** 批量判定（一次 IPC 传多个路径，避免往返开销） */
function detectEntries(paths) {
  return (paths || []).filter(Boolean).map((p) => detectEntry(p))
}

/** 解析压缩包的基础信息与默认解压目录 */
function describeArchive(archivePath) {
  const resolved = path.resolve(archivePath)
  const parsed = path.parse(resolved)
  let baseName = parsed.name
  // 分卷：foo.7z.001 / foo.zip.001 / foo.part1.rar -> 用内层包名做目录名
  const volume = /^(.*)\.(00[1-9]|0[1-9]\d|[1-9]\d{2,})$/i.exec(parsed.base)
  if (volume) baseName = path.parse(volume[1]).name || volume[1]
  // foo.tar.gz -> foo
  else if (/^\.(tar)$/i.test(path.extname(baseName))) baseName = path.parse(baseName).name
  return {
    archivePath: resolved,
    fileName: parsed.base,
    baseName,
    extension: parsed.ext.replace(/^\./, '').toLowerCase(),
    size: (() => {
      try {
        return fs.statSync(resolved).size
      } catch {
        return 0
      }
    })(),
    defaultTargetDir: path.join(parsed.dir, baseName)
  }
}

/**
 * 压缩包输出路径：默认 源所在目录/源名.zip
 * 重新压缩压缩包（例如 a.zip → zip）时输出会与源文件同名，这里自动加 (1)、(2)… 后缀，
 * 保证永远不会原地覆盖源文件。
 */
function describeCompressTarget(sources, format = 'zip') {
  const list = (sources || []).filter(Boolean)
  const suffix = format === 'tgz' ? 'tar.gz' : format
  const first = list[0] ? path.resolve(list[0]) : path.join(window.ztools.getPath('downloads'), 'archive')
  const parsed = path.parse(first)
  const baseName = parsed.ext ? parsed.name : parsed.base
  const dir = list.length === 1 ? parsed.dir : path.dirname(first)
  const sourcesLower = new Set(list.map((item) => path.resolve(item).toLowerCase()))
  const stem = baseName || 'archive'
  let fileName = `${stem}.${suffix}`
  let index = 1
  while (sourcesLower.has(path.join(dir, fileName).toLowerCase()) && index < 1000) {
    fileName = `${stem} (${index}).${suffix}`
    index += 1
  }
  return {
    targetDir: dir,
    fileName,
    archivePath: path.join(dir, fileName)
  }
}

/** 拿到拖入文件的真实路径（Electron 新版需要 webUtils，旧版直接用 file.path） */
function getDroppedFilePath(file) {
  if (!file) return ''
  try {
    const { webUtils } = require('electron')
    if (webUtils && typeof webUtils.getPathForFile === 'function') {
      const resolved = webUtils.getPathForFile(file)
      if (resolved) return resolved
    }
  } catch {
    // 非 electron 环境（例如纯 node 调试）走下面的兜底
  }
  return file.path || ''
}

/**
 * 递归统计文件夹大小。
 * preload 与界面同进程，为避免大目录卡住 UI，这里用 160ms 时间预算 + 迭代遍历，
 * 超出预算时返回 partial=true，由界面显示「≈」。
 */
function measureDir(root, budgetMs = 160) {
  const deadline = Date.now() + budgetMs
  let size = 0
  let partial = false
  const stack = [root]
  while (stack.length) {
    if (Date.now() > deadline) {
      partial = true
      break
    }
    const current = stack.pop()
    let entries = []
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        try {
          size += fs.statSync(full).size
        } catch {
          // 单个文件统计失败不影响整体
        }
      }
    }
  }
  return { size, partial: partial || stack.length > 0 }
}

/** ---------------- 任务队列 ---------------- */

/** 智能并发：优先根据 CPU 核心数、内存容量估算，机械硬盘再收紧 */
let diskKind = ''
let diskProbed = false

/**
 * 后台探测系统盘类型（只探测一次，失败就当未知，不影响并发计算）。
 * 这里不阻塞任何调用：先用 CPU/内存估值，探测结果出来后后续取值会更保守。
 */
function probeDisk() {
  if (diskProbed || process.platform !== 'win32') return
  diskProbed = true
  try {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-PhysicalDisk -ErrorAction SilentlyContinue | Select-Object -First 1).MediaType'
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    )
    let output = ''
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 已退出
      }
    }, 2500)
    if (child.stdout) child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk))
    child.on('error', () => clearTimeout(timer))
    child.on('close', () => {
      clearTimeout(timer)
      const text = output.trim().toLowerCase()
      diskKind = text.includes('ssd') ? 'SSD' : text.includes('hdd') ? 'HDD' : ''
      // 探测结果可能让智能并发变高：立刻尝试启动排队中的任务
      try {
        pump()
      } catch {
        // 队列尚未使用，忽略
      }
    })
  } catch {
    // 探测失败保持未知
  }
}

/** 计算智能并发：核心数与内存取较小值，机械硬盘最多 2 个（避免随机 IO 互相拖慢） */
function smartConcurrency() {
  probeDisk()
  const cores = (os.cpus() || []).length || 2
  const memoryGB = Math.max(1, Math.round(os.totalmem() / 1024 ** 3))
  const freeGB = Math.round(os.freemem() / 1024 ** 3)
  const byCpu = cores >= 16 ? 4 : cores >= 8 ? 3 : cores >= 4 ? 2 : 1
  const byMemory = memoryGB >= 32 ? 4 : memoryGB >= 16 ? 3 : memoryGB >= 8 ? 2 : 1
  let value = Math.min(byCpu, byMemory)
  // 当前可用内存太少时再收紧，避免同时解压把系统拖进交换
  if (freeGB < 2) value = Math.min(value, 1)
  else if (freeGB < 4) value = Math.min(value, 2)
  if (diskKind === 'HDD') value = Math.min(value, 2)
  value = Math.max(1, Math.min(MAX_CONCURRENCY, value))
  const diskLabel = diskKind || '磁盘未知'
  return {
    mode: 'smart',
    value,
    cores,
    memoryGB,
    disk: diskKind ? diskKind.toLowerCase() : 'unknown',
    rationale: `${cores} 核 / ${memoryGB} GB / ${diskLabel} → ${value}`
  }
}

/** 当前并发上限（固定 1–8，或智能模式计算值） */
function concurrencyLimit() {
  const raw = loadSettings().concurrency
  if (raw === 'smart') return smartConcurrency().value
  const value = Number(raw)
  if (!Number.isFinite(value)) return 2
  return Math.min(MAX_CONCURRENCY, Math.max(1, Math.floor(value)))
}

/** 并发配置信息：界面用来展示「智能并发」依据 */
function concurrencyInfo() {
  const raw = loadSettings().concurrency
  const smart = smartConcurrency()
  if (raw === 'smart') return smart
  const value = concurrencyLimit()
  return {
    mode: 'fixed',
    value,
    cores: smart.cores,
    memoryGB: smart.memoryGB,
    disk: smart.disk,
    rationale: `固定 ${value} 个`
  }
}

/** 历史保留条数（20/50/100，默认 20） */
function historyLimit() {
  const value = Number(loadSettings().historyLimit)
  if (!Number.isFinite(value)) return DEFAULT_HISTORY_LIMIT
  return Math.min(100, Math.max(1, Math.floor(value)))
}

/**
 * 占用并发名额的任务数。
 * 暂停中的任务不占名额：原生进程处于挂起态、流式通道关闭闸门，既不读盘也不占 CPU，
 * 释放名额可以让排队中的任务先跑；继续时若名额已满，会重新按排队处理。
 * 正在暂停/继续/取消的任务仍占名额（进程还在动，避免瞬时超额）。
 */
function runningCount() {
  let count = 0
  for (const task of tasks.values()) {
    if (task.status === 'running' || task.status === 'pausing' || task.status === 'resuming' || task.status === 'cancelling') {
      count += 1
    }
  }
  return count
}

function isTerminal(status) {
  return status === 'done' || status === 'failed' || status === 'cancelled'
}

function snapshot(task) {
  return {
    jobId: task.jobId,
    kind: task.kind,
    label: task.label,
    status: task.status,
    percent: task.percent,
    phase: task.phase,
    name: task.name,
    targetDir: task.targetDir,
    archivePath: task.archivePath,
    engine: task.engine,
    pausable: !!task.pausable,
    pauseReason: task.pauseReason || '',
    /** 已恢复但因并发已满在重新排队（界面显示「排队中」） */
    suspended: !!task.suspended,
    queuedAt: task.queuedAt,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
    error: task.error ? { code: task.error.code, message: task.error.message } : null
  }
}

/** 已完成任务只保留设置里的条数，超出按完成时间淘汰 */
function pruneFinished() {
  const limit = historyLimit()
  const finished = [...tasks.values()]
    .filter((task) => isTerminal(task.status))
    .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
  finished.slice(limit).forEach((task) => tasks.delete(task.jobId))
}

/** 删除单条历史记录（只允许终态，运行/暂停中的任务不受影响） */
function removeFinished(jobId) {
  const task = tasks.get(jobId)
  if (!task || !isTerminal(task.status)) return false
  tasks.delete(jobId)
  broadcast('tasks-changed')
  return true
}

/** 清空历史记录（保留运行中、排队中、暂停中的任务） */
function clearFinished() {
  let count = 0
  for (const task of [...tasks.values()]) {
    if (!isTerminal(task.status)) continue
    tasks.delete(task.jobId)
    count += 1
  }
  if (count) broadcast('tasks-changed')
  return count
}

function pump() {
  const limit = concurrencyLimit()
  if (!pendingQueue.length) return
  // 取快照遍历：同一目标目录已有任务在跑时，跳过该任务（留队），避免并发写同名文件互相破坏
  for (const jobId of [...pendingQueue]) {
    if (runningCount() >= limit) break
    const task = tasks.get(jobId)
    if (!task || task.status !== 'queued') {
      const at = pendingQueue.indexOf(jobId)
      if (at >= 0) pendingQueue.splice(at, 1)
      continue
    }
    if (task.kind === 'extract' && hasRunningExtractInDir(task.targetDir)) continue
    const at = pendingQueue.indexOf(jobId)
    if (at >= 0) pendingQueue.splice(at, 1)
    startTask(task)
  }
}

/**
 * 是否已有「解压任务」正在写同一个目标目录（大小写不敏感）。
 * 两个包并发解到同一目录写同名文件会互相破坏（表现为「部分条目解压失败」），故同目录的解压串行执行。
 */
function hasRunningExtractInDir(dir) {
  if (!dir) return false
  const norm = String(dir).toLowerCase()
  for (const task of tasks.values()) {
    if (task.kind !== 'extract') continue
    if (task.status === 'running' || task.status === 'pausing' || task.status === 'resuming' || task.status === 'cancelling') {
      if (task.targetDir && String(task.targetDir).toLowerCase() === norm) return true
    }
  }
  return false
}

/** 真正启动一个任务：fork worker 并把 payload 发过去 */
function startTask(task) {
  const suspended = !!task.suspended
  task.suspended = false
  task.status = 'running'
  if (!task.startedAt) task.startedAt = Date.now()
  emit('job-start', task, { targetDir: task.targetDir, resumed: suspended })

  // 已启动过、只是被暂停的任务：进程还在（挂起态），直接恢复即可从断点续跑
  if (suspended && task.child) {
    requestTransition(task, 'resume').then((result) => {
      if (isTerminal(task.status)) return
      if (result.ok) {
        emit('job-resumed', task, {})
        return
      }
      settleTask(task, 'failed', null, createError('ENGINE_EXIT', result.message || '恢复失败，引擎进程可能已退出'))
    })
    return
  }

  let child
  try {
    child = forkWorker()
  } catch (err) {
    settleTask(task, 'failed', null, createError('ENGINE_UNAVAILABLE', `压缩引擎启动失败：${err.message}`))
    return
  }
  task.child = child

  // 先排空管道，避免子进程写满 stdout 阻塞
  if (child.stdout) child.stdout.resume()
  if (child.stderr) child.stderr.resume()

  child.on('message', (message) => handleWorkerMessage(task, message))
  child.on('error', (err) => {
    settleTask(task, 'failed', null, createError('ENGINE_UNAVAILABLE', `压缩引擎异常：${err.message}`))
  })
  child.on('exit', (code, signal) => {
    if (isTerminal(task.status) || !task.child) return
    if (task.cancelled) {
      settleTask(task, 'cancelled', null, createError('CANCELLED', '已取消'))
      return
    }
    if (task.pendingTransition) {
      task.pendingTransition({ ok: false, message: '引擎进程已退出' })
      task.pendingTransition = null
    }
    settleTask(
      task,
      'failed',
      null,
      createError('ENGINE_EXIT', `压缩引擎异常退出（${code === null ? signal : code}）`)
    )
  })

  try {
    child.send({ type: 'job', jobId: task.jobId, action: task.action, payload: task.payload })
  } catch (err) {
    settleTask(task, 'failed', null, createError('ENGINE_UNAVAILABLE', `无法与引擎通信：${err.message}`))
  }
}

function handleWorkerMessage(task, message) {
  if (!message || (message.jobId && message.jobId !== task.jobId)) return

  if (message.type === 'job-ready') {
    task.engine = message.engine || ''
    task.pausable = !!message.pausable
    task.pauseReason = message.reason || ''
    task.ready = true
    emit('job-ready', task, { engine: task.engine, pausable: task.pausable, reason: task.pauseReason })
    // 用户可能在引擎就绪前就点了暂停：等能力确认后再补发一次
    if (task.pendingPauseRequest) {
      task.pendingPauseRequest = false
      pauseTask(task.jobId)
    }
    return
  }

  if (message.type === 'progress') {
    const progress = message.progress || {}
    task.percent = Math.max(0, Math.min(100, Number(progress.percent) || 0))
    task.phase = progress.phase || task.phase
    task.name = progress.name || ''
    emit('progress', task, {
      percent: task.percent,
      phase: task.phase,
      name: task.name
    })
    return
  }

  if (message.type === 'pause-state') {
    if (task.pendingTransition) {
      task.pendingTransition({ ok: !!message.ok, paused: !!message.paused, message: message.message || '' })
      task.pendingTransition = null
    }
    return
  }

  if (message.type === 'done') {
    if (task.status === 'cancelling' || task.cancelled) {
      settleTask(task, 'cancelled', null, createError('CANCELLED', '已取消'))
      return
    }
    settleTask(task, 'done', message.result, null)
    return
  }

  if (message.type === 'error') {
    const error = message.error || {}
    if (task.cancelled) {
      settleTask(task, 'cancelled', null, createError('CANCELLED', '已取消'))
      return
    }
    settleTask(task, 'failed', null, createError(error.code || 'UNKNOWN', error.message || '任务失败'))
  }
}

/** 任务收尾：结果回调、清理、事件、Promise 决议 */
async function settleTask(task, status, result, error) {
  if (isTerminal(task.status)) return
  task.status = status
  task.finishedAt = Date.now()
  if (status === 'done') task.percent = 100
  if (task.pendingTransition) {
    task.pendingTransition({ ok: false, message: '任务已结束' })
    task.pendingTransition = null
  }

  killTree(task)

  if (status === 'done' && task.onSuccess) {
    try {
      result = (await task.onSuccess(result)) || result
    } catch {
      // 后置动作（如删除源文件）失败不应把成功的任务判成失败
    }
  }

  if (status !== 'done') {
    if (status === 'cancelled' && task.keepExtracted) {
      // 用户在取消确认里选择「保留已解压文件」：不做任何清理
    } else if (task.kind === 'extract') {
      // 取消/失败：按记录只删本次产生的条目，保留目标目录里原有的文件
      await cleanupExtracted(task)
    } else if (status === 'cancelled' && task.kind === 'compress' && !task.archiveExisted) {
      // 压缩取消：删掉半成品包（分卷时本体不存在，.001/.002… 一并清理）
      await removeCompressOutput(task.archivePath)
    }
    task.error = error || createError('UNKNOWN', '任务失败')
  }

  task.result = result || null

  if (status === 'done') {
    emit('job-done', task, { result })
    task.resolve(result)
  } else if (status === 'cancelled') {
    emit('job-cancelled', task, {})
    task.reject(createError('CANCELLED', '已取消'))
  } else {
    emit('job-error', task, { error: task.error })
    task.reject(task.error)
  }

  pruneFinished()
  pump()
}

/** 检查目标磁盘剩余空间：不够就直接拦下，避免解到一半写满系统盘 */
function checkFreeSpace(targetDir, neededBytes) {
  const needed = Number(neededBytes) || 0
  if (needed <= 0) return
  let stat = null
  try {
    if (typeof fs.statfsSync === 'function') stat = fs.statfsSync(targetDir)
  } catch {
    stat = null
  }
  if (!stat) return
  const free = Number(stat.bavail) * Number(stat.bsize)
  if (!Number.isFinite(free) || free <= 0) return
  // 预留 2% + 512 MB，避免刚好写满导致系统异常
  const reserve = Math.max(512 * 1024 * 1024, Math.floor(needed * 0.02))
  if (needed + reserve <= free) return
  throw createError(
    'DISK_FULL',
    `目标磁盘剩余 ${formatSize(free)}，本次预计需要 ${formatSize(needed)}（另需预留 ${formatSize(reserve)}），` +
      '空间不足。请换一个磁盘或清理空间后重试'
  )
}

/**
 * 创建任务并入队，返回 { jobId, label, done }。
 * done 是 Promise：成功拿结果，失败/取消抛错（错误码 BUSY 已不再出现，多个任务可并存）。
 */
function createTask(options) {
  const jobId = ++jobSequence
  let resolve
  let reject
  const done = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })

  const task = {
    jobId,
    kind: options.kind,
    action: options.action,
    payload: options.payload,
    label: options.label || '',
    targetDir: options.targetDir || '',
    archivePath: options.archivePath || '',
    status: 'queued',
    percent: 0,
    phase: '',
    name: '',
    engine: '',
    pausable: false,
    pauseReason: '',
    cancelled: false,
    killed: false,
    ready: false,
    /** 恢复后因并发已满在重新排队（进程处于挂起态） */
    suspended: false,
    /** 解压取消时保留已写出的文件 */
    keepExtracted: false,
    pendingPauseRequest: false,
    child: null,
    createdAt: Date.now(),
    queuedAt: Date.now(),
    startedAt: 0,
    finishedAt: 0,
    createdTarget: !!options.createdTarget,
    archiveExisted: !!options.archiveExisted,
    onSuccess: options.onSuccess || null,
    pendingTransition: null,
    result: null,
    error: null,
    resolve,
    reject,
    done
  }

  tasks.set(jobId, task)
  pendingQueue.push(jobId)
  // 界面可能已经离开该任务（例如任务条里取消），这里标记已处理，避免未捕获的 Promise 报错
  done.catch(() => {})
  emit('job-queued', task, { targetDir: task.targetDir })
  pump()
  return { jobId, label: task.label, done }
}

/** 等待 worker 回执的暂停/继续，统一加超时，避免界面一直转圈 */
function requestTransition(task, type, timeoutMs = 20000) {
  return new Promise((resolve) => {
    task.pendingTransition = (payload) => {
      clearTimeout(timer)
      resolve(payload)
    }
    const timer = setTimeout(() => {
      if (!task.pendingTransition) return
      task.pendingTransition = null
      resolve({ ok: false, message: type === 'pause' ? '暂停超时，引擎没有响应' : '继续超时，引擎没有响应' })
    }, timeoutMs)
    try {
      task.child.send({ type })
    } catch (err) {
      clearTimeout(timer)
      task.pendingTransition = null
      resolve({ ok: false, message: `与引擎通信失败：${err.message}` })
    }
  })
}

function pauseTask(jobId) {
  const task = tasks.get(jobId)
  if (!task) return { ok: false, message: '任务不存在' }
  if (task.status === 'paused') return { ok: true, status: task.status }
  if (task.status === 'queued') {
    // 排队中的任务：移出队列，轮到它时不会被启动（已挂起过的任务保留进程，继续时再排队）
    const index = pendingQueue.indexOf(jobId)
    if (index >= 0) pendingQueue.splice(index, 1)
    const suspended = !!task.suspended
    task.suspended = false
    task.status = 'paused'
    emit('job-paused', task, { queued: true, suspended })
    return { ok: true, status: task.status }
  }
  if (task.status !== 'running') return { ok: false, message: '当前任务不可暂停' }
  // 引擎还没上报能力（job-ready 未到）时先记下请求，等能力确认后自动补发
  if (!task.ready) {
    task.pendingPauseRequest = true
    return { ok: true, pending: true }
  }
  if (!task.pausable) return { ok: false, message: task.pauseReason || '当前引擎不支持暂停' }

  task.status = 'pausing'
  emit('job-pausing', task, {})
  requestTransition(task, 'pause').then((result) => {
    if (result.ok) {
      task.status = 'paused'
      emit('job-paused', task, {})
      // 暂停后进程挂起/闸门关闭，不再占用并发名额：让排队中的任务先跑
      pump()
    } else {
      task.status = isTerminal(task.status) ? task.status : 'running'
      emit('job-pause-failed', task, { message: result.message })
    }
  })
  return { ok: true, pending: true }
}

function resumeTask(jobId) {
  const task = tasks.get(jobId)
  if (!task) return { ok: false, message: '任务不存在' }
  if (task.status === 'running') return { ok: true, status: task.status }
  if (task.status === 'paused' && !task.startedAt) {
    // 排队阶段被暂停：重新回到队列
    task.status = 'queued'
    if (!pendingQueue.includes(task.jobId)) pendingQueue.unshift(task.jobId)
    emit('job-resumed', task, { queued: true })
    pump()
    return { ok: true, status: task.status }
  }
  if (task.status !== 'paused') return { ok: false, message: '当前任务不可继续' }

  // 已运行过的任务：并发名额已满就重新排队（插到队首，优先恢复），界面显示「排队中」
  if (runningCount() >= concurrencyLimit()) {
    task.status = 'queued'
    task.suspended = true
    if (!pendingQueue.includes(task.jobId)) pendingQueue.unshift(task.jobId)
    emit('job-queued', task, { targetDir: task.targetDir, suspended: true })
    return { ok: true, status: task.status, queued: true }
  }

  task.status = 'resuming'
  emit('job-resuming', task, {})
  requestTransition(task, 'resume').then((result) => {
    if (result.ok) {
      task.status = 'running'
      emit('job-resumed', task, {})
    } else {
      task.status = isTerminal(task.status) ? task.status : 'paused'
      emit('job-resume-failed', task, { message: result.message })
    }
  })
  return { ok: true, pending: true }
}

/**
 * 取消任务。
 * @param {number} jobId
 * @param {{keepExtracted?: boolean}} [options] keepExtracted：解压取消时保留已写出的文件（默认清理本次产生的条目）
 */
function cancelTask(jobId, options) {
  const task = tasks.get(jobId)
  if (!task || isTerminal(task.status)) return false
  task.cancelled = true
  task.keepExtracted = !!(options && options.keepExtracted) && task.kind === 'extract'

  // 还没启动过、也没留下挂起进程：直接从队列移除并收尾
  if ((task.status === 'queued' || (task.status === 'paused' && !task.startedAt)) && !task.child) {
    const index = pendingQueue.indexOf(jobId)
    if (index >= 0) pendingQueue.splice(index, 1)
    task.suspended = false
    settleTask(task, 'cancelled', null, createError('CANCELLED', '已取消'))
    return true
  }

  const wasPaused = (task.status === 'paused' || task.status === 'queued') && !!task.startedAt
  const index = pendingQueue.indexOf(jobId)
  if (index >= 0) pendingQueue.splice(index, 1)
  task.suspended = false
  task.status = 'cancelling'
  emit('job-cancelling', task, {})
  // 暂停/挂起中的原生进程可能处于挂起态，先恢复再结束，避免挂起态被强杀导致句柄清理不完整
  if (wasPaused && task.child) {
    try {
      task.child.send({ type: 'resume' })
    } catch {
      // 进程可能已退出
    }
  }
  killTree(task)
  // 兜底：5 秒内没收到 exit 也要收尾
  setTimeout(() => {
    if (!isTerminal(task.status)) settleTask(task, 'cancelled', null, createError('CANCELLED', '已取消'))
  }, 5000)
  return true
}

window.services = {
  /** 接口版本：与 dist 一起发布；界面据此提示「preload 过旧」 */
  apiVersion: API_VERSION,
  /** 能力清单：界面按能力启用功能，缺失时降级或提示，不直接调用不存在的函数 */
  capabilities: ['update.prepare', 'vault.update', 'tasks.clearFinished', 'compress.repack', 'app.detectEntries'],
  app: {
    /** 拖拽文件的绝对路径 */
    getDroppedFilePath,
    /** 删除到回收站 */
    trash: trashPaths,
    /** 便捷选项（持久化在 %LOCALAPPDATA%\convenient-decompression\config.json） */
    getSettings: loadSettings,
    saveSettings,
    /** 并发配置与智能依据（智能模式会按 CPU/内存/磁盘类型计算） */
    getConcurrencyInfo: concurrencyInfo,
    /** 引擎清单与当前选择，用于设置页展示支持格式、限制与可用状态 */
    getEngineInfo: engines.describeEngines,
    /** 批量探测真实类型（魔数 + 分卷），供界面判断「允许解压还是只能压缩」 */
    detectEntries,
    /** 读取文件/文件夹基础信息，供压缩列表展示 */
    describePath(target) {
      const resolved = path.resolve(target)
      const stat = fs.statSync(resolved)
      const info = {
        path: resolved,
        name: path.basename(resolved) || resolved,
        size: stat.isDirectory() ? 0 : stat.size,
        isDir: stat.isDirectory(),
        sizePartial: false
      }
      if (info.isDir) {
        const measured = measureDir(resolved)
        info.size = measured.size
        info.sizePartial = measured.partial
      }
      return info
    },
    /** 拼接路径（渲染进程没有 node:path） */
    joinPath(dir, name) {
      return path.join(dir, name)
    },
    /** 目标磁盘剩余空间（用于界面提示「空间不足」） */
    getFreeSpace(target) {
      try {
        if (typeof fs.statfsSync !== 'function') return null
        const stat = fs.statfsSync(target)
        return { free: Number(stat.bavail) * Number(stat.bsize) }
      } catch {
        return null
      }
    },
    /** 资源管理器右键菜单的安装状态（含 key、启动器、队列目录） */
    getContextMenuStatus: contextMenu.getStatus,
    /**
     * 安装右键菜单，只写 HKCU
     * @param {boolean} [dryRun] 只返回将写入的内容，不落盘、不改注册表
     */
    installContextMenu(dryRun) {
      return contextMenu.install({ dryRun: !!dryRun })
    },
    /** 卸载右键菜单并清理启动器与队列 */
    uninstallContextMenu: contextMenu.uninstall,
    /** 取出右键菜单落下的待处理文件（取出即删除，已去重、已过滤残留） */
    popQueuedPaths: contextMenu.popQueue,
    /** 导出当前菜单注册表结构（文本），用于诊断「父项可见但不展开」 */
    exportContextMenuStructure: contextMenu.exportStructure,
    /** 重启资源管理器刷新菜单缓存（异步、detached，不阻塞界面） */
    restartExplorer: contextMenu.restartExplorer,
    /** 测试启动器：执行同一份 launch.vbs/ps1，回读 launch.log 与队列内容 */
    testLauncher: contextMenu.testLauncher
  },

  /** 密码保险箱：密文（DPAPI CurrentUser）保存在 config.json，明文只在 preload 内解密 */
  vault: {
    /** 系统加密组件是否可用；不可用时拒绝保存密码 */
    available: () => secrets.available(),
    list: config.listPasswords,
    save: config.savePassword,
    /** 按需解密单条密码，用于点选填充 */
    reveal: config.revealPassword,
    rename: config.renamePassword,
    /** 编辑记录：可同时改别名与密码，password 留空表示只改别名 */
    update: config.updatePassword,
    remove: config.deletePassword,
    clear: config.clearPasswords
  },

  /** 设置与密码的加密导入/导出 */
  backup: {
    export: backup.exportBackup,
    inspect: backup.inspectBackup,
    apply: backup.applyBackup
  },

  decompress: {
    describeArchive,

    /** 列出压缩包内容，password 可为空；engine 为空时用设置里的默认引擎 */
    listArchive(archivePath, password = '', engine = '') {
      return new Promise((resolve, reject) => {
        let child
        try {
          child = forkWorker()
        } catch (err) {
          reject(createError('ENGINE_UNAVAILABLE', `压缩引擎启动失败：${err.message}`))
          return
        }
        if (child.stdout) child.stdout.resume()
        if (child.stderr) child.stderr.resume()
        const jobId = -Date.now()
        let settled = false
        child.on('message', (message) => {
          if (!message) return
          if (message.type === 'done') {
            settled = true
            resolve(message.result)
            child.kill()
          } else if (message.type === 'error') {
            settled = true
            reject(createError(message.error.code, message.error.message))
            child.kill()
          }
        })
        child.on('error', (err) => {
          if (!settled) reject(createError('ENGINE_UNAVAILABLE', `压缩引擎异常：${err.message}`))
        })
        child.on('exit', (code) => {
          if (!settled) reject(createError('ENGINE_EXIT', `压缩引擎异常退出（${code}）`))
        })
        child.send({
          type: 'job',
          jobId,
          action: 'list',
          payload: {
            archivePath: path.resolve(archivePath),
            password,
            engine: engine || loadSettings().engine
          }
        })
      })
    },

    /**
     * 解压到目标目录（进入任务队列，返回 { jobId, label, done }）。
     * options: { archivePath, targetDir, password, overwrite, deleteSource, engine, expectedBytes, selected }
     * selected：勾选的条目相对路径数组，空数组/不传表示全部解压
     */
    startExtract(options) {
      const archivePath = path.resolve(options.archivePath)
      const targetDir = path.resolve(options.targetDir)
      let createdTarget = false
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true })
        createdTarget = true
      }
      // 目标盘空间预检：几百 GB 的包必须在开工前拦住
      checkFreeSpace(targetDir, options.expectedBytes)
      // 选择性解压的路径统一成 '/' 分隔，避免 Windows/Linux 写法差异导致匹配失败
      const selected = Array.isArray(options.selected)
        ? [...new Set(options.selected.map((item) => String(item || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')).filter(Boolean))]
        : []

      const meta = describeArchive(archivePath)
      return createTask({
        kind: 'extract',
        action: 'extract',
        label: meta.fileName,
        targetDir,
        archivePath,
        createdTarget,
        payload: {
          archivePath,
          targetDir,
          password: options.password || '',
          overwrite: options.overwrite || 'overwrite',
          engine: options.engine || loadSettings().engine,
          expectedBytes: Number(options.expectedBytes) || 0,
          selected
        },
        onSuccess: async (result) => {
          if (!options.deleteSource) return result
          // 分卷包：源是一组 .001/.002/…，需要连同所有分卷一起删除，否则只删首卷会残留
          const parts = listVolumeParts(archivePath)
          const targets = parts && parts.length ? parts : [archivePath]
          const trashResult = await trashPaths(targets)
          return { ...result, sourceDeleted: trashResult.deleted.length > 0, deleteError: trashResult.error }
        }
      })
    },

    cancel(jobId, options) {
      return cancelTask(jobId, options)
    }
  },

  compress: {
    describeTarget: describeCompressTarget,

    /**
     * 压缩选中的文件/文件夹（进入任务队列，返回 { jobId, label, done }）。
     * options: { sources, archivePath, format, level, password, volumeSize, deleteSources, engine, expectedBytes }
     */
    startCompress(options) {
      const sources = (options.sources || []).map((item) => path.resolve(item))
      if (!sources.length) throw createError('NO_SOURCE', '请先选择要压缩的文件或文件夹')

      const archivePath = path.resolve(options.archivePath)
      const archiveDir = path.dirname(archivePath)
      // 目录不存在/不可写由引擎统一预检并给出明确原因（自动创建或报具体路径）
      if (!fs.existsSync(archiveDir)) {
        try {
          fs.mkdirSync(archiveDir, { recursive: true })
        } catch (err) {
          throw createError('TARGET_DIR', `输出目录不存在且无法创建：${archiveDir}（${(err && err.code) || '未知错误'}）`)
        }
      }
      const archiveExisted = fs.existsSync(archivePath)
      const first = path.parse(sources[0])

      return createTask({
        kind: 'compress',
        action: 'compress',
        label: `${first.base || first.name}${sources.length > 1 ? ` 等 ${sources.length} 项` : ''}`,
        targetDir: archiveDir,
        archivePath,
        archiveExisted,
        payload: {
          sources,
          archivePath,
          format: options.format || 'zip',
          level: typeof options.level === 'number' ? options.level : 5,
          password: options.password || '',
          volumeSize: Math.max(0, Math.floor(Number(options.volumeSize) || 0)),
          engine: options.engine || loadSettings().engine,
          expectedBytes: Number(options.expectedBytes) || 0
        },
        onSuccess: async (result) => {
          if (!options.deleteSources) return result
          const trashResult = await trashPaths(sources)
          return { ...result, sourcesDeleted: trashResult.deleted.length, deleteError: trashResult.error }
        }
      })
    },

    cancel(jobId) {
      return cancelTask(jobId)
    }
  },

  /** 任务队列：并发执行多个解压/压缩，暂停/继续/取消互不影响 */
  tasks: {
    list() {
      // 读取前按设置淘汰过期历史，保证界面不会无限增长
      pruneFinished()
      return [...tasks.values()]
        .sort((a, b) => b.jobId - a.jobId)
        .map(snapshot)
    },
    pause(jobId) {
      return pauseTask(Number(jobId))
    },
    resume(jobId) {
      return resumeTask(Number(jobId))
    },
    cancel(jobId, options) {
      return cancelTask(Number(jobId), options)
    },
    /** 删除一条已完成/失败/取消的记录（运行中的任务不受影响） */
    remove(jobId) {
      return removeFinished(Number(jobId))
    },
    /** 清空历史记录，保留运行中/排队中/暂停中的任务 */
    clearFinished() {
      return clearFinished()
    },
    /** 退出/关闭窗口时回收所有任务，避免残留 7z.exe 占着磁盘 */
    cancelAll() {
      let count = 0
      for (const task of [...tasks.values()]) {
        if (isTerminal(task.status)) continue
        if (cancelTask(task.jobId)) count += 1
      }
      return count
    },
    /** 当前生效的并发上限（1–8 或智能计算值），界面用于提示 */
    concurrency: concurrencyLimit,
    running: runningCount
  },

  /** 原生 7-Zip 引擎更新：检测 / 用户确认后更新 / 回滚（关闭检测后不再发起任何请求） */
  update: {
    status: updater.status,
    check: updater.checkNow,
    /** 下载安装包并做 SHA-256 / 数字签名校验，返回确认弹窗需要的信息 */
    prepare: updater.prepare,
    apply: updater.apply,
    rollback: updater.rollback
  },

  /** 订阅引擎事件，返回取消订阅函数 */
  onEngineEvent(callback) {
    if (typeof callback !== 'function') return () => {}
    eventListeners.add(callback)
    return () => eventListeners.delete(callback)
  }
}

// 启动后延迟做一次静默的引擎更新检查（受设置里的开关与频率控制，失败不打扰用户）
setTimeout(() => {
  try {
    updater.autoCheck().catch(() => {})
  } catch {
    // 网络/权限异常都不应影响插件启动
  }
}, 4000)

/**
 * 首次运行自动准备引擎：新装用户不用先点「一键更新」。
 * 进度与结果通过 window 事件给界面（preload 与界面同一渲染上下文）；
 * 失败只记录在设置页，不弹错误打断解压/压缩。
 */
updater.onProgress((info) => {
  try {
    window.dispatchEvent(new CustomEvent('zd-engine-progress', { detail: info || {} }))
  } catch {
    // 事件派发失败不影响更新
  }
})

setTimeout(() => {
  try {
    updater
      .firstRunAutoPrepare()
      .then((result) => {
        try {
          window.dispatchEvent(new CustomEvent('zd-engine-ready', { detail: result || {} }))
        } catch {
          // 忽略
        }
      })
      .catch(() => {})
  } catch {
    // 首次准备失败不影响插件启动
  }
}, 3000)
