'use strict'

/**
 * 解压引擎：对 7z-wasm（7-Zip 24.09 的 WASM 构建）的封装。
 *
 * 设计要点：
 * 1. 引擎随插件打包（preload/vendor/7z-wasm），不依赖本机安装的 7-Zip / WinRAR 等程序。
 * 2. 通过 Emscripten 的 NODEFS 把真实磁盘目录挂载进 WASM 的文件系统，
 *    压缩包与解压产物都直接在磁盘上读/写，不会整体读入内存，因此大文件也不会撑爆内存。
 * 3. 7zz 的 callMain 是同步阻塞调用，所以本模块只在子进程（decompress/worker.js）里使用，
 *    避免阻塞渲染进程造成界面卡死。
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
/** 取消/失败时的清理记录（与各引擎共用） */
const journal = require('./journal')

const VENDOR_DIR = path.join(__dirname, '..', 'vendor', '7z-wasm')
const GLUE_PATH = path.join(VENDOR_DIR, '7zz.umd.js')
const WASM_PATH = path.join(VENDOR_DIR, '7zz.wasm')

/** 传给渲染进程的条目上限，避免几万条数据把 IPC 与界面拖慢 */
const MAX_ENTRIES = 500

/** 7-Zip 退出码：0 成功，1 警告（视为成功），其余为失败 */
const SUCCESS_CODES = new Set([0, 1])

/** 这些格式在 7-Zip 里属于“单文件容器”，需要先解出内层文件再判断 */
const TAR_CONTAINERS = new Set(['gzip', 'bzip2', 'xz', 'zstd', 'lzma', 'lzma86', 'Z'])

/** 常见错误文本 -> 友好的错误码与提示 */
const ERROR_PATTERNS = [
  [/wrong password|cannot open encrypted archive|enter password/i, 'PASSWORD_ERROR', '密码错误，或该压缩包需要密码'],
  [/sub items errors/i, 'PARTIAL_FAILED', '部分条目解压失败（常见原因：符号链接、权限不足或文件名非法）'],
  [/is not archive|cannot open the file as archive|can not open the file as archive/i, 'NOT_ARCHIVE', '无法识别该文件，可能不是压缩包或已损坏'],
  [/unsupported method/i, 'UNSUPPORTED', '压缩包使用了当前引擎不支持的压缩算法'],
  [/headers error|data error|crc failed|unexpected end of archive/i, 'CORRUPT', '压缩包已损坏或数据不完整'],
  [/not enough memory|out of memory|memory access out of bounds/i, 'OUT_OF_MEMORY', '内存不足，建议分批解压或换个小一点的压缩包'],
  [/cannot open output file|can not open output file|access is denied|permission denied|read-only file system/i, 'PERMISSION_DENIED', '无法写入目标目录，请检查权限或文件是否被占用']
]

let factoryCache = null
let wasmBinaryCache = null

function loadFactory() {
  if (!factoryCache) {
    // 首次 require 会解析并编译 UMD 胶水代码
    factoryCache = require(GLUE_PATH)
  }
  return factoryCache
}

function loadWasmBinary() {
  if (!wasmBinaryCache) wasmBinaryCache = fs.readFileSync(WASM_PATH)
  return wasmBinaryCache
}

function createError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** 从 7-Zip 的输出里识别失败原因 */
function classifyFailure(text, exitCode) {
  const plain = String(text || '')
  for (const [re, code, message] of ERROR_PATTERNS) {
    if (re.test(plain)) return createError(code, message)
  }
  const tail = plain
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/%/.test(line))
    .slice(-3)
    .join(' ')
  return createError('EXTRACT_FAILED', tail || `解压引擎返回错误码 ${exitCode}`)
}

/** emscripten 以抛出异常的方式结束进程，这里统一还原成数字退出码 */
function exitCodeOf(err) {
  if (typeof err === 'number') return err
  if (err && typeof err.status === 'number') return err.status
  return 1
}

/**
 * 解析 7-Zip 的进度输出（形如 "  45% 12 - dir/file.txt"）。
 * 7-Zip 用 \r 和退格符原地刷新进度行，这里先清掉控制字符再取最后一条。
 */
function parseProgress(chunk) {
  const lines = String(chunk)
    .replace(/[\r\b]/g, ' ')
    .split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    const match = /(\d{1,3})%/.exec(line)
    if (!match) continue
    const percent = Math.max(0, Math.min(100, Number(match[1])))
    const rest = line
      .slice(match.index + match[0].length)
      .replace(/^\s*\d*\s*[+\-]?\s*/, '')
      .trim()
    return { percent, name: rest }
  }
  return null
}

/**
 * 解析 `7zz l -slt` 的输出。
 * 输出由若干 “Key = Value” 块组成，第一个块是压缩包信息，其余每块是一个条目。
 */
function parseListing(text) {
  const archive = {}
  const entries = []
  let block = null
  let started = false

  const flush = () => {
    if (block && Object.keys(block).length) {
      if (archive.Type === undefined && block.Type) {
        Object.assign(archive, block)
      } else if (block.Path !== undefined) {
        entries.push(block)
      }
    }
    block = null
  }

  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (!started) {
      if (line === '--') started = true
      continue
    }
    if (line === '' || line.startsWith('----------')) {
      flush()
      continue
    }
    const sep = line.indexOf(' = ')
    if (sep > 0) {
      const key = line.slice(0, sep)
      if (/^[A-Za-z][A-Za-z0-9 ]*$/.test(key)) {
        if (!block) block = {}
        block[key] = line.slice(sep + 3)
        continue
      }
    }
  }
  flush()

  return { archive, entries }
}

function normalizeEntryPath(rawPath) {
  const normalized = String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
  // 压缩包里表示“当前目录”的条目直接丢弃
  return normalized === '.' ? '' : normalized
}

function mapEntry(block) {
  const entryPath = normalizeEntryPath(block.Path)
  /**
   * 目录判定：不同版本/格式的 -slt 输出不一样
   *   - 7-Zip 25.01 的 7z/zip 条目用 `Attributes = D`，不再输出 `Folder = +`；
   *   - tar 系用 `Mode = drwxr-xr-x`。
   * 三个条件都认，避免把目录当文件（会同时算错文件数与选择性解压的目录级联）。
   */
  const isFolder =
    block.Folder === '+' || /D/.test(String(block.Attributes || '')) || /^d/i.test(String(block.Mode || ''))
  const segments = entryPath.split('/').filter(Boolean)
  return {
    path: entryPath,
    name: segments[segments.length - 1] || entryPath,
    isFolder,
    size: Number(block.Size || 0) || 0,
    packedSize: Number(block['Packed Size'] || 0) || 0,
    modified: block.Modified || '',
    encrypted: block.Encrypted === '+',
    mode: block.Mode || block.Attributes || ''
  }
}

/**
 * 把界面勾选的条目展开成「实际要处理的条目」。
 * - selected 为空（null/[]）表示全部：返回 null，引擎走原来的全量解压路径；
 * - 勾选文件夹时自动包含其下全部条目（按路径前缀判断，不依赖压缩包是否写了目录条目）；
 * - 只勾选文件时，不会把同目录的其它文件带进来。
 * @returns {{entries:Array, set:Set<string>, fileCount:number, totalSize:number}|null}
 */
function expandSelection(entries, selected) {
  const picked = (Array.isArray(selected) ? selected : [])
    .map((item) => normalizeEntryPath(item))
    .filter(Boolean)
  if (!picked.length) return null

  const byPath = new Map()
  for (const entry of entries || []) byPath.set(entry.path, entry)
  const pickedSet = new Set(picked)
  /**
   * 选中的路径按目录处理的条件：压缩包里它就是目录条目，或者根本没有同名文件条目
   * （很多 ZIP 不写目录条目，界面上的目录也可能是由路径推导出来的）。
   * 同名文件条目存在时只按文件处理，避免把同目录其它文件带进来。
   */
  const folderSet = new Set(picked.filter((rel) => {
    const entry = byPath.get(rel)
    return !entry || entry.isFolder
  }))

  const matched = []
  for (const entry of entries || []) {
    let hit = pickedSet.has(entry.path)
    if (!hit && folderSet.size) {
      let rel = entry.path
      while (true) {
        const index = rel.lastIndexOf('/')
        if (index < 0) break
        rel = rel.slice(0, index)
        if (folderSet.has(rel)) {
          hit = true
          break
        }
      }
    }
    if (hit) matched.push(entry)
  }

  const files = matched.filter((entry) => !entry.isFolder)
  return {
    entries: matched,
    set: new Set(matched.map((entry) => entry.path)),
    fileCount: files.length,
    totalSize: files.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0)
  }
}

/**
 * 写 7-Zip 的列表文件（@list）。
 * 用 UTF-8 + BOM，并在命令行配合 -scsUTF-8 声明列表文件编码：
 * 中文、空格、@、逗号等字符都不需要转义，7-Zip 原生版与 WASM 版都认。
 * @param {Array<{path:string}>} entries
 * @param {string} separator 路径分隔符：原生 Windows 版用 '\'，WASM（POSIX）版用 '/'
 */
function writeListFile(entries, separator = '/') {
  const filePath = path.join(
    os.tmpdir(),
    `ztools-list-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`
  )
  const lines = entries.map((entry) => entry.path.replace(/\//g, separator))
  fs.writeFileSync(filePath, `\ufeff${lines.join('\r\n')}\r\n`, 'utf8')
  return {
    filePath,
    cleanup() {
      try {
        fs.rmSync(filePath, { force: true })
      } catch {
        // 临时文件清理失败不影响解压结果
      }
    }
  }
}

/** 7-Zip 的格式名 -> 界面上展示的名称 */
const FORMAT_LABELS = {
  '7z': '7z',
  zip: 'ZIP',
  zipx: 'ZIPX',
  rar: 'RAR',
  rar5: 'RAR5',
  tar: 'TAR',
  gzip: 'GZIP',
  bzip2: 'BZIP2',
  xz: 'XZ',
  zstd: 'ZSTD',
  lzma: 'LZMA',
  cab: 'CAB',
  iso: 'ISO',
  Z: 'Z'
}

/** emscripten 的 ENOENT（No such file or directory） */
const ERRNO_ENOENT = 44

function normalizeFsPath(target) {
  return typeof target === 'string' ? target.replace(/\\/g, '/') : target
}

/** 逐级补建缺失的父目录 */
function ensureParentDirs(FS, fsPath) {
  const index = fsPath.lastIndexOf('/')
  if (index <= 0) return
  let current = ''
  for (const segment of fsPath.slice(0, index).split('/')) {
    if (!segment) continue
    current += `/${segment}`
    try {
      FS.mkdir(current)
    } catch {
      // 目录已存在时 mkdir 会报错，这里忽略即可
    }
  }
}

/**
 * 修正 WASM 文件系统在解压场景下的几个坑：
 * 1. 部分 Windows 工具（如 PowerShell Compress-Archive）生成的 zip 用 "\" 作为路径分隔符，
 *    POSIX 版 7-Zip 不会转换，会把 "目录\文件" 当成一个文件名，这里统一归一化为 "/"。
 * 2. 这类 zip 往往也不写目录条目，7-Zip 打开文件时父目录并不存在，因此在 ENOENT 时自动补建父目录。
 * 3. 7-Zip 解 tar 时会把文件权限写成 000，导致后续子目录写不进去，这里忽略 0 权限。
 */
function patchFileSystem(FS) {
  const pathMethods = ['lookupPath', 'mkdir', 'stat', 'lstat', 'unlink', 'rmdir', 'readdir', 'utime', 'truncate']
  for (const method of pathMethods) {
    const original = FS[method]
    if (typeof original !== 'function') continue
    FS[method] = function (target, ...rest) {
      return original.call(FS, normalizeFsPath(target), ...rest)
    }
  }

  const rename = FS.rename
  FS.rename = function (oldPath, newPath) {
    return rename.call(FS, normalizeFsPath(oldPath), normalizeFsPath(newPath))
  }

  const chmod = FS.chmod
  FS.chmod = function (target, mode, dontFollow) {
    if (!mode) return
    return chmod.call(FS, normalizeFsPath(target), mode, dontFollow)
  }

  const open = FS.open
  FS.open = function (target, flags, mode) {
    const fsPath = normalizeFsPath(target)
    try {
      return open.call(FS, fsPath, flags, mode)
    } catch (err) {
      if (!err || err.errno !== ERRNO_ENOENT || typeof fsPath !== 'string') throw err
      ensureParentDirs(FS, fsPath)
      return open.call(FS, fsPath, flags, mode)
    }
  }

  /**
   * 目录节点强制补上「属主可写」。
   * Windows 上带 ReadOnly 属性的目录（例如被系统重定向的 Downloads、带 desktop.ini 的文件夹）
   * 经 Node 的 stat 会得到 0555，NODEFS 据此建出只读目录节点，7zz 就报「cannot open output file」。
   * 宿主侧其实可以正常写入，所以这里在虚拟文件系统层把写位补回来。
   */
  const createNode = FS.createNode
  FS.createNode = function (parent, name, mode, dev) {
    let next = mode
    if (typeof mode === 'number' && FS.isDir(mode)) next = mode | 0o200
    return createNode.call(FS, parent, name, next, dev)
  }
}

/** 一次 7zz 运行会话：负责模块实例化、路径挂载、输出与进度收集 */
class Session {
  constructor(options = {}) {
    this.onProgress = options.onProgress || null
    this.chunks = []
    this.progressEnabled = false
    this.mounts = new Map()
    this.lastPercent = -1
    this.lastName = ''
    this.lastEmitAt = 0
    this.phase = 'extract'
    this.mod = null
  }

  async init() {
    const factory = loadFactory()
    this.mod = await factory({
      wasmBinary: loadWasmBinary(),
      print: (line) => this.capture(line),
      printErr: (line) => this.capture(line),
      // 没有提供密码时直接读到 EOF，避免 7-Zip 阻塞等待输入
      stdin: () => null
    })

    patchFileSystem(this.mod.FS)
    this.mod.FS.mkdir('/mnt')
    return this
  }

  capture(chunk) {
    this.chunks.push(chunk)
    if (!this.progressEnabled || !this.onProgress) return
    const progress = parseProgress(chunk)
    if (!progress) return
    const now = Date.now()
    // 进度输出按文件刷新，非常密集，这里做节流，避免 IPC 被刷爆
    if (now - this.lastEmitAt < 120) return
    if (progress.percent === this.lastPercent && progress.name === this.lastName) return
    this.lastPercent = progress.percent
    this.lastName = progress.name
    this.lastEmitAt = now
    this.onProgress(progress)
  }

  /** 把宿主路径转换为 WASM 内的挂载路径（按磁盘根分区惰性挂载） */
  fsPathOf(hostPath) {
    const absolute = path.resolve(hostPath)
    const root = path.parse(absolute).root || path.sep
    let mount = this.mounts.get(root)
    if (!mount) {
      mount = `/mnt/${this.mounts.size}`
      this.mod.FS.mkdir(mount)
      this.mod.FS.mount(this.mod.NODEFS, { root }, mount)
      this.mounts.set(root, mount)
    }
    const relative = absolute.slice(root.length).replace(/\\/g, '/')
    return `${mount}/${relative}`
  }

  /** 执行一次 7zz 命令，返回退出码与文本输出 */
  run(args, options = {}) {
    this.chunks = []
    this.lastPercent = -1
    this.lastName = ''
    this.lastEmitAt = 0
    this.progressEnabled = Boolean(options.progress)
    let code = 0
    try {
      code = this.mod.callMain(args)
      if (typeof code !== 'number') code = 0
    } catch (err) {
      code = exitCodeOf(err)
    } finally {
      this.progressEnabled = false
    }
    return { code, text: this.chunks.join('\n') }
  }
}

function isSingleTarContainer(archiveType, entries) {
  if (!TAR_CONTAINERS.has(String(archiveType))) return false
  const files = entries.filter((entry) => entry.Folder !== '+')
  if (files.length !== 1) return false
  return /\.tar$/i.test(normalizeEntryPath(files[0].Path))
}

function summarize(archive, blocks) {
  const entries = blocks.map(mapEntry).filter((entry) => entry.path)
  const files = entries.filter((entry) => !entry.isFolder)
  const totalSize = files.reduce((sum, entry) => sum + entry.size, 0)
  const format = String(archive.Type || '').toLowerCase()
  return {
    format,
    formatLabel: FORMAT_LABELS[format] || format.toUpperCase() || '未知',
    solid: archive.Solid === '+',
    headersEncrypted: archive.Encrypted === '+',
    encrypted: archive.Encrypted === '+' || files.some((entry) => entry.encrypted),
    fileCount: files.length,
    folderCount: entries.length - files.length,
    totalSize,
    entries: entries.slice(0, MAX_ENTRIES),
    truncated: entries.length > MAX_ENTRIES,
    entryCount: entries.length
  }
}

/**
 * 打开压缩包（必要时先解出内层 tar），返回可直接用于解压的源文件与列表信息。
 * 调用方必须在结束后执行 cleanup。
 */
async function openArchive(session, { archivePath, password = '' }) {
  const sourceFs = session.fsPathOf(archivePath)
  const listArgs = ['l', '-slt', '-sccUTF-8', sourceFs, `-p${password}`]
  const first = session.run(listArgs)
  if (!SUCCESS_CODES.has(first.code)) throw classifyFailure(first.text, first.code)

  const firstListing = parseListing(first.text)
  if (!firstListing.archive.Type) throw createError('NOT_ARCHIVE', '无法识别该文件，可能不是压缩包')

  if (!isSingleTarContainer(firstListing.archive.Type, firstListing.entries)) {
    return {
      sourceFs,
      summary: summarize(firstListing.archive, firstListing.entries),
      entries: firstListing.entries.map(mapEntry).filter((entry) => entry.path),
      cleanup: null
    }
  }

  // 形如 .tar.gz / .tgz / .tar.bz2：先解出内层 tar，再按 tar 处理
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-decompress-'))
  const cleanup = () => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {
      // 临时目录清理失败不影响解压结果
    }
  }
  try {
    const unpackArgs = ['x', sourceFs, `-o${session.fsPathOf(tempDir)}`, '-y', `-bb1`, `-p${password}`]
    const unpacked = session.run(unpackArgs, { progress: true })
    if (!SUCCESS_CODES.has(unpacked.code)) throw classifyFailure(unpacked.text, unpacked.code)

    const innerHostPath = path.join(tempDir, normalizeEntryPath(firstListing.entries[0].Path))
    const innerFs = session.fsPathOf(innerHostPath)
    const second = session.run(['l', '-slt', '-sccUTF-8', innerFs, `-p${password}`])
    if (!SUCCESS_CODES.has(second.code)) throw classifyFailure(second.text, second.code)

    const secondListing = parseListing(second.text)
    return {
      sourceFs: innerFs,
      summary: summarize(secondListing.archive, secondListing.entries),
      entries: secondListing.entries.map(mapEntry).filter((entry) => entry.path),
      cleanup
    }
  } catch (err) {
    cleanup()
    throw err
  }
}

/** 列出压缩包内容（不落盘，除 .tar.gz 这类需要临时解一层的场景） */
async function listArchive({ archivePath, password = '', onProgress }) {
  const session = await new Session({
    onProgress: onProgress ? (p) => onProgress({ phase: 'unpack', ...p }) : null
  }).init()
  let opened = null
  try {
    opened = await openArchive(session, { archivePath, password })
    return opened.summary
  } finally {
    if (opened && opened.cleanup) opened.cleanup()
  }
}

const OVERWRITE_FLAGS = {
  overwrite: '-aoa',
  skip: '-aos',
  rename: '-aou'
}

/** 解压到目标目录 */
async function extractArchive({
  archivePath,
  targetDir,
  password = '',
  overwrite = 'overwrite',
  selected,
  jobId,
  onProgress
}) {
  const session = await new Session({
    onProgress: onProgress ? (p) => onProgress({ phase: session.phase || 'extract', ...p }) : null
  }).init()

  let opened = null
  let listFile = null
  try {
    session.phase = 'unpack'
    opened = await openArchive(session, { archivePath, password })
    session.phase = 'extract'

    // 选择性解压：先把勾选展开成条目集合，再写成 7-Zip 列表文件交给引擎过滤
    const entries = opened.entries || []
    const selection = expandSelection(entries, selected)
    if (selection && !selection.entries.length) {
      throw createError('NO_SELECTION', '勾选的条目在压缩包里已不存在，请刷新列表后重试')
    }
    // 清理记录：只记录本次真正要写的条目，取消时按它清理
    if (jobId) journal.writePlan(jobId, targetDir, selection ? selection.entries : entries)
    if (selection) {
      listFile = writeListFile(selection.entries, '/')
    }

    const args = [
      'x',
      opened.sourceFs,
      `-o${session.fsPathOf(targetDir)}`,
      ...(listFile ? [`@${session.fsPathOf(listFile.filePath)}`, '-spd', '-scsUTF-8'] : []),
      '-y',
      OVERWRITE_FLAGS[overwrite] || OVERWRITE_FLAGS.overwrite,
      // -bb1 输出正在处理的文件，7-Zip 会同时刷新百分比进度，便于前端展示
      '-bb1',
      '-bsp1',
      '-sccUTF-8',
      `-p${password}`
    ]
    const result = session.run(args, { progress: true })
    if (!SUCCESS_CODES.has(result.code)) throw classifyFailure(result.text, result.code)
    if (onProgress) onProgress({ phase: 'extract', percent: 100, name: '' })

    return {
      targetDir,
      format: opened.summary.format,
      formatLabel: opened.summary.formatLabel,
      fileCount: selection ? selection.fileCount : opened.summary.fileCount,
      totalSize: selection ? selection.totalSize : opened.summary.totalSize,
      warning: result.code === 1
    }
  } finally {
    if (listFile) listFile.cleanup()
    if (opened && opened.cleanup) opened.cleanup()
  }
}

/** 压缩格式配置：singleFileOnly 对应 gzip 只能打包单个文件；tar 系不支持加密 */
const COMPRESS_FORMATS = {
  zip: { type: 'zip', singleFileOnly: false, supportsPassword: true, supportsVolume: true },
  '7z': { type: '7z', singleFileOnly: false, supportsPassword: true, supportsVolume: true },
  tar: { type: 'tar', singleFileOnly: false, supportsPassword: false, supportsVolume: false },
  tgz: { type: 'tar.gz', singleFileOnly: false, supportsPassword: false, supportsVolume: false },
  gz: { type: 'gzip', singleFileOnly: true, supportsPassword: false, supportsVolume: false }
}

/** 把 Node 的 fs 错误码翻译成人话 */
function describeFsError(err) {
  const code = err && err.code
  if (code === 'EACCES' || code === 'EPERM') return '权限不足'
  if (code === 'ENOENT') return '路径不存在'
  if (code === 'ENOSPC') return '磁盘空间不足'
  if (code === 'EBUSY' || code === 'EPIPE') return '文件被占用'
  if (code === 'EROFS') return '磁盘为只读'
  return (err && err.message) || String(err)
}

/**
 * 输出前的预检：目录不存在就创建，目录不可写/目标被占用直接给出明确原因。
 * 避免只给用户一句「无法写入目标目录」而不说清是哪个路径、什么原因。
 */
function ensureWritableTarget(archivePath) {
  const dir = path.dirname(archivePath)
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch (err) {
      throw createError('TARGET_DIR', `输出目录不存在且无法创建：${dir}（${describeFsError(err)}）`)
    }
  }

  let stat = null
  try {
    stat = fs.statSync(archivePath)
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      throw createError('TARGET_DIR', `无法访问目标文件：${archivePath}（${describeFsError(err)}）`)
    }
  }
  if (stat && stat.isDirectory()) {
    throw createError('TARGET_DIR', `目标路径是一个文件夹：${archivePath}，请改一个文件名`)
  }

  const target = stat ? archivePath : dir
  try {
    fs.accessSync(target, fs.constants.W_OK)
  } catch (err) {
    throw createError('PERMISSION_DENIED', `没有写入权限：${target}（${describeFsError(err)}），请换一个输出目录`)
  }
}

/** 执行一次 7z 命令，失败时把「路径」带上，便于用户定位 */
function runStep(session, args, archivePath) {
  const result = session.run(args, { progress: true })
  if (SUCCESS_CODES.has(result.code)) return result
  const err = classifyFailure(result.text, result.code)
  if (err.code === 'PERMISSION_DENIED') {
    err.message = `无法写入 ${archivePath}：目录不可写或文件被占用（7-Zip: ${err.message}）`
  }
  throw err
}

/** 计算多个源文件的公共父目录，压缩时以它为工作目录，避免把整条绝对路径写进压缩包 */
function commonParentDir(sources) {
  if (sources.length === 1) return path.dirname(sources[0])
  const root = path.parse(sources[0]).root
  const split = sources.map((item) => item.split(path.sep))
  const maxShared = Math.min(...split.map((parts) => parts.length))
  let shared = 0
  while (shared < maxShared && split.every((parts) => parts[shared] === split[0][shared])) shared++
  const joined = split[0].slice(0, shared).join(path.sep)
  return joined && joined.length >= root.length ? joined : root
}

/**
 * 压缩：把选中的文件/文件夹打成压缩包。
 * format 支持 zip / 7z / tar / tgz / gz，level 为 0-9（0=仅存储，9=极限压缩）。
 */
async function compressArchive({
  sources = [],
  archivePath,
  format = 'zip',
  level = 5,
  password = '',
  volumeSize = 0,
  onProgress
}) {
  const list = sources.map((item) => path.resolve(item)).filter((item) => fs.existsSync(item))
  if (!list.length) throw createError('NO_SOURCE', '请先选择要压缩的文件或文件夹')

  const spec = COMPRESS_FORMATS[format] || COMPRESS_FORMATS.zip
  if (spec.singleFileOnly) {
    if (list.length > 1) throw createError('FORMAT_LIMIT', 'gzip 只能压缩单个文件，请改用 zip / 7z / tar')
    if (fs.statSync(list[0]).isDirectory()) throw createError('FORMAT_LIMIT', 'gzip 只能压缩单个文件，不能压缩文件夹')
  }
  if (!spec.supportsPassword && password) {
    throw createError('FORMAT_LIMIT', `${format.toUpperCase()} 格式不支持密码，请改用 zip 或 7z`)
  }
  // 7-Zip(WASM 24.09) 同样无法用非 ASCII 密码创建 ZIP（实测直接失败）；
  // 解压方向它能读 UTF-8 密码的 ZIP，所以只在压缩时拦截，由调度器改走 ZIP 流式通道
  if (spec.type === 'zip' && password && /[^\x20-\x7e]/.test(password)) {
    throw createError('ENGINE_UNSUPPORTED', '内置 7-Zip(WASM) 无法用中文等非 ASCII 密码创建 ZIP，已改用 ZIP 流式通道（UTF-8 密码）')
  }

  const volumeBytes = Math.max(0, Math.floor(Number(volumeSize) || 0))
  if (volumeBytes > 0 && !spec.supportsVolume) {
    throw createError('FORMAT_LIMIT', `${format.toUpperCase()} 不支持分卷，请改用 7z 或 zip`)
  }
  // 输出目录不存在就创建；不可写/被占用在开跑前就报清楚
  ensureWritableTarget(archivePath)

  const session = await new Session({
    onProgress: onProgress ? (p) => onProgress({ phase: session.phase || 'compress', ...p }) : null
  }).init()

  const tempDirs = []
  try {
    const targetFs = session.fsPathOf(archivePath)
    const baseDir = commonParentDir(list)
    const names = list.map((item) => path.relative(baseDir, item).split(path.sep).join('/'))
    session.mod.FS.chdir(session.fsPathOf(baseDir))

    const maxLevel = Math.max(0, Math.min(9, Number.isFinite(Number(level)) ? Number(level) : 5))
    const args = ['-y', '-bb1', '-bsp1', '-sccUTF-8', `-mx=${maxLevel}`]
    if (volumeBytes > 0) args.push(`-v${volumeBytes}b`)
    if (password) {
      args.push(`-p${password}`)
      if (spec.type === 'zip') args.push('-mem=AES256')
      if (spec.type === '7z') args.push('-mhe=on')
    }

    if (spec.type === 'tar.gz') {
      // 两段式：先打内层 tar，再用 gzip 包一层
      session.phase = 'tar'
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-compress-'))
      tempDirs.push(tempDir)
      const tempTar = path.join(tempDir, `${path.parse(archivePath).name}.tar`)
      runStep(session, ['a', session.fsPathOf(tempTar), ...names, '-ttar', ...args], tempTar)

      session.phase = 'gzip'
      runStep(session, ['a', targetFs, session.fsPathOf(tempTar), '-tgzip', '-y', '-bb1', '-bsp1'], archivePath)
    } else {
      session.phase = 'compress'
      runStep(session, ['a', targetFs, ...names, `-t${spec.type}`, ...args], archivePath)
    }

    if (onProgress) onProgress({ phase: 'compress', percent: 100, name: '' })

    // 分卷时不会生成 archivePath 本体，体积与卷数从 .001/.002… 统计
    let size = 0
    let volumes = 0
    if (volumeBytes > 0) {
      const dir = path.dirname(archivePath)
      const base = path.basename(archivePath)
      try {
        for (const name of fs.readdirSync(dir)) {
          if (!name.startsWith(`${base}.`) || !/^\d{3,}$/.test(name.slice(base.length + 1))) continue
          volumes += 1
          try {
            size += fs.statSync(path.join(dir, name)).size
          } catch {
            // 统计失败不影响结果
          }
        }
      } catch {
        volumes = 0
      }
      if (!volumes) throw createError('NO_OUTPUT', '分卷压缩没有生成任何分卷文件，请调整分卷大小后重试')
    } else {
      try {
        size = fs.statSync(archivePath).size
      } catch {
        size = 0
      }
    }

    return {
      archivePath,
      format,
      formatLabel: FORMAT_LABELS[spec.type.split('.')[0]] || format,
      size,
      sourceCount: list.length,
      volumes,
      volumeSize: volumeBytes
    }
  } finally {
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // 临时目录清理失败不影响压缩结果
      }
    }
  }
}

module.exports = {
  MAX_ENTRIES,
  COMPRESS_FORMATS,
  /** 以下工具函数同时被原生引擎（engines/native.js）复用，保证两种引擎的解析与报错口径一致 */
  SUCCESS_CODES,
  FORMAT_LABELS,
  OVERWRITE_FLAGS,
  parseListing,
  parseProgress,
  summarize,
  mapEntry,
  normalizeEntryPath,
  isSingleTarContainer,
  classifyFailure,
  commonParentDir,
  ensureWritableTarget,
  expandSelection,
  writeListFile,
  listArchive,
  extractArchive,
  compressArchive
}
