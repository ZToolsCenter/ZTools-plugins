'use strict'
/**
 * ZIP 流式通道（基于随插件打包的 @zip.js/zip.js）。
 *
 * 解决的问题：
 *   - 用户的压缩包可能是几百 GB 的单个 ZIP（甚至 ZIP64），
 *     fflate 那种「整包读进内存」的做法会直接失败，7z-wasm 也受 4 GB 地址空间限制；
 *   - 本通道只读取当前需要的块、逐条写入磁盘，内存占用与压缩包体积无关；
 *   - 进度按「字节」计算（已写字节 / 总解压字节），单个大文件也能看到进度条在走；
 *   - 暂停用闸门实现：暂停后读/写回调停在闸门前，形成背压，既不继续占磁盘 IO，也不堆积内存。
 *
 * 能力边界：
 *   - 只处理 ZIP（含 ZIP64、AES 加密）；
 *   - 不支持分卷压缩输出（交给原生 7-Zip），不支持 7z/rar 等其他格式。
 */

const fs = require('node:fs')
const path = require('node:path')
const zipjs = require('../vendor/zipjs/zip.cjs')
const base = require('../decompress/engine')
/** 取消/失败时的清理记录 */
const journal = require('../decompress/journal')

// 子进程里没有 Worker，显式关掉，避免 zip.js 尝试起 worker 线程而失败
zipjs.configure({ useWebWorkers: false })

/** 多条目时给界面的上限（与其它引擎一致） */
const MAX_ENTRIES = base.MAX_ENTRIES
/** 单次读取块大小：1 MB 在吞吐与内存之间比较平衡 */
const CHUNK_SIZE = 1024 * 1024

/**
 * 让出一次事件循环（宏任务）。
 * zip.js 的读/写链路几乎全是微任务，长时间只 await 不 yield 会让 worker 收不到
 * 「暂停/取消」这类 IPC 消息（表现为点了暂停一直停在「正在暂停」）。
 * 每读写一个 1 MB 块让出一次，开销可忽略，但暂停响应变成即时。
 */
function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve))
}

function createError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function unsupported(reason) {
  return createError('ENGINE_UNSUPPORTED', reason)
}

function describeSize(bytes) {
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

/** zip.js 的错误是字符串或 Error（message 为错误码），统一翻译成界面能看懂的提示 */
function mapError(err) {
  const text = String((err && err.message) || err || '')
  if (/ERR_INVALID_PASSWORD|invalid password|wrong password/i.test(text)) {
    return createError('PASSWORD_ERROR', '密码错误，或该压缩包需要密码')
  }
  if (/ERR_ENCRYPTED|encrypted/i.test(text)) {
    return createError('PASSWORD_ERROR', '压缩包已加密，请输入正确密码')
  }
  if (/ERR_BAD_FORMAT|ERR_CENTRAL_DIRECTORY_NOT_FOUND|ERR_EOCDR_NOT_FOUND|invalid signature/i.test(text)) {
    return createError('NOT_ARCHIVE', '无法识别该文件，可能不是 ZIP 或已损坏')
  }
  if (/ERR_INVALID_CRC32|ERR_INVALID_COMPRESSED_DATA|corrupt/i.test(text)) {
    return createError('CORRUPT', '压缩包已损坏，数据校验失败')
  }
  if (/out of memory|ERR_CODEC_OUT_OF_MEMORY/i.test(text)) {
    return createError('OUT_OF_MEMORY', '内存不足，建议关闭其他程序或改用原生 7-Zip 引擎')
  }
  if (/EACCES|EPERM|permission|access is denied/i.test(text)) {
    return createError('PERMISSION_DENIED', '无法写入目标目录，请检查权限或文件是否被占用')
  }
  if (/ENOSPC|no space left/i.test(text)) {
    return createError('DISK_FULL', '目标磁盘空间不足')
  }
  return createError('EXTRACT_FAILED', text || 'ZIP 流式处理失败')
}

/**
 * 文件读取器：继承 zip.js 的 Reader（基类提供 createReadable 等流式适配），
 * 只实现 init / readUint8Array 两个约定方法。
 * 每次读取前都过一次暂停闸门，暂停期间不会继续读盘。
 */
class FileReader extends zipjs.Reader {
  constructor(fd, size, control, onRead) {
    super()
    this.fd = fd
    this.size = size
    this.control = control || null
    this.onRead = onRead || null
    this.read = 0
  }

  async init() {
    super.init()
    return { size: this.size }
  }

  async readUint8Array(offset, length) {
    if (this.control) await this.control.waitWhilePaused()
    // 定期让出事件循环，父进程的暂停/取消消息才能及时被处理
    await yieldToEventLoop()
    const buffer = Buffer.allocUnsafe(length)
    const bytes = fs.readSync(this.fd, buffer, 0, length, offset)
    this.read += bytes
    if (this.onRead) this.onRead(bytes, this.read)
    return new Uint8Array(buffer.buffer, buffer.byteOffset, bytes)
  }
}

/** 文件写入器：继承 zip.js 的 Writer，按条目内偏移落盘，同时累计字节数用于进度 */
class FileWriter extends zipjs.Writer {
  constructor(fd, baseOffset, control, onWrite) {
    super()
    this.fd = fd
    this.baseOffset = baseOffset || 0
    this.control = control || null
    this.onWrite = onWrite || null
    this.written = 0
  }

  async init(size) {
    // 基类 init 负责置 initialized 标记，写入前必须调用
    super.init()
    this.size = Number(size) || 0
  }

  async writeUint8Array(array, offset) {
    if (this.control) await this.control.waitWhilePaused()
    // 同上：让出事件循环，保证暂停/取消消息不被长时间阻塞
    await yieldToEventLoop()
    const buffer = Buffer.from(array.buffer, array.byteOffset, array.byteLength)
    fs.writeSync(this.fd, buffer, 0, buffer.length, this.baseOffset + offset)
    this.written += buffer.length
    if (this.onWrite) this.onWrite(buffer.length)
  }
}

/** 解压路径安全检查：拒绝 ../ 与绝对路径（zip-slip） */
function safeJoin(root, relative) {
  const normalized = String(relative).replace(/\\/g, '/').replace(/^\/+/, '')
  const target = path.resolve(root, normalized)
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  if (target !== root && !target.startsWith(prefix)) return ''
  return target
}

/** 同名文件重命名：name (1).ext */
function uniquePath(target) {
  const parsed = path.parse(target)
  for (let index = 1; index < 1000; index++) {
    const candidate = path.join(parsed.dir, `${parsed.name} (${index})${parsed.ext}`)
    if (!fs.existsSync(candidate)) return candidate
  }
  return target
}

/** 粗略判断是不是 ZIP：给「格式填错/改扩展名」的情况一个明确的回退理由 */
function looksLikeZip(fd) {
  const head = Buffer.alloc(4)
  try {
    fs.readSync(fd, head, 0, 4, 0)
  } catch {
    return false
  }
  return head[0] === 0x50 && head[1] === 0x4b
}

function toEntries(zipEntries) {
  const list = []
  let totalSize = 0
  let fileCount = 0
  let folderCount = 0
  let encrypted = false

  for (const entry of zipEntries) {
    const raw = String(entry.filename || '').replace(/\\/g, '/')
    const entryPath = raw.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '')
    if (!entryPath) continue
    const isFolder = !!entry.directory
    const segments = entryPath.split('/')
    if (entry.encrypted) encrypted = true
    list.push({
      path: entryPath,
      name: segments[segments.length - 1] || entryPath,
      isFolder,
      size: isFolder ? 0 : Number(entry.uncompressedSize) || 0,
      packedSize: Number(entry.compressedSize) || 0,
      modified: entry.lastModDate instanceof Date ? entry.lastModDate.toISOString().slice(0, 19).replace('T', ' ') : '',
      encrypted: !!entry.encrypted,
      mode: ''
    })
    if (isFolder) folderCount += 1
    else {
      fileCount += 1
      totalSize += Number(entry.uncompressedSize) || 0
    }
  }
  return { list, totalSize, fileCount, folderCount, encrypted }
}

/** 打开压缩包并返回 zip.js 的 Reader 与条目列表 */
async function open(filePath, password, control) {
  const stat = fs.statSync(filePath)
  if (!stat.isFile()) throw createError('NOT_ARCHIVE', '请选择一个压缩包文件')
  const fd = fs.openSync(filePath, 'r')
  if (!looksLikeZip(fd)) {
    fs.closeSync(fd)
    throw unsupported('该文件不是 ZIP 格式，流式通道只处理 ZIP，已改用其它引擎')
  }
  const reader = new zipjs.ZipReader(new FileReader(fd, stat.size, control), {
    password: password || undefined,
    checkSignature: true
  })
  try {
    const entries = await reader.getEntries()
    return { fd, reader, entries }
  } catch (err) {
    fs.closeSync(fd)
    throw mapError(err)
  }
}

function closeQuietly({ fd, reader }) {
  try {
    if (reader) reader.close()
  } catch {
    // 关闭失败不影响结果
  }
  try {
    if (fd) fs.closeSync(fd)
  } catch {
    // 可能已经关闭
  }
}

async function list({ archivePath, password = '', onProgress, control }) {
  const resolved = path.resolve(archivePath)
  if (control) control.enablePause()
  const opened = await open(resolved, password, control)
  try {
    const { list: entries, totalSize, fileCount, folderCount, encrypted } = toEntries(opened.entries)
    if (onProgress) onProgress({ phase: 'extract', percent: 100, name: '' })
    return {
      format: 'zip',
      formatLabel: 'ZIP',
      solid: false,
      headersEncrypted: false,
      encrypted,
      fileCount,
      folderCount,
      totalSize,
      entries: entries.slice(0, MAX_ENTRIES),
      truncated: entries.length > MAX_ENTRIES,
      entryCount: entries.length
    }
  } finally {
    closeQuietly(opened)
  }
}

/**
 * 流式解压：逐条读取、逐条落盘，内存只占一个 1 MB 块。
 * 进度 = 已写字节 / 总解压字节，单个超大文件也能持续变化。
 */
async function extract({ archivePath, targetDir, password = '', overwrite = 'overwrite', selected, jobId, onProgress, control }) {
  const resolved = path.resolve(archivePath)
  if (control) control.enablePause()

  const root = path.resolve(targetDir)
  fs.mkdirSync(root, { recursive: true })

  const opened = await open(resolved, password, control)
  let written = 0
  let fileCount = 0
  let warning = false
  let lastEmit = 0

  try {
    const { list: entries, totalSize } = toEntries(opened.entries)
    // 选择性解压：勾选文件夹时包含其下全部条目；selected 为空表示全部
    const selection = base.expandSelection(entries, selected)
    if (selection && !selection.entries.length) {
      throw createError('NO_SELECTION', '勾选的条目在压缩包里已不存在，请刷新列表后重试')
    }
    const included = (entry) => !selection || selection.set.has(entry.path)
    const total = selection ? selection.totalSize : totalSize || 0
    // 清理记录：只记录本次要写的条目，取消时按它清理
    if (jobId) journal.writePlan(jobId, root, selection ? selection.entries : entries)

    const report = (name, force) => {
      if (!onProgress) return
      const now = Date.now()
      if (!force && now - lastEmit < 150) return
      lastEmit = now
      const percent = total > 0 ? Math.min(99, Math.floor((written / total) * 100)) : 0
      onProgress({ phase: 'extract', percent, name })
    }

    const byPath = new Map()
    for (const entry of opened.entries) {
      byPath.set(String(entry.filename || '').replace(/\\/g, '/').replace(/\/+$/, ''), entry)
    }

    // 先建目录，避免后续写文件时父目录不存在（很多 ZIP 不写目录条目）
    for (const item of entries) {
      if (!item.isFolder || !included(item)) continue
      const target = safeJoin(root, item.path)
      if (!target) {
        warning = true
        continue
      }
      fs.mkdirSync(target, { recursive: true })
    }

    for (const item of entries) {
      if (item.isFolder) continue
      if (!included(item)) continue
      if (control) await control.waitWhilePaused()

      const target = safeJoin(root, item.path)
      if (!target) {
        // 越界路径（zip-slip）直接跳过并标记警告
        warning = true
        continue
      }
      fs.mkdirSync(path.dirname(target), { recursive: true })

      let finalTarget = target
      if (fs.existsSync(target)) {
        if (overwrite === 'skip') {
          written += item.size
          report(item.path)
          continue
        }
        if (overwrite === 'rename') finalTarget = uniquePath(target)
        else {
          try {
            fs.rmSync(target, { force: true })
          } catch {
            // 被占用的文件交给写盘时报错
          }
        }
      }

      const zipEntry = byPath.get(item.path)
      if (!zipEntry) continue

      const outFd = fs.openSync(finalTarget, 'w')
      try {
        const writer = new FileWriter(outFd, 0, control, (bytes) => {
          written += bytes
          report(item.path)
        })
        await zipEntry.getData(writer, { password: password || undefined })
      } catch (err) {
        throw mapError(err)
      } finally {
        try {
          fs.closeSync(outFd)
        } catch {
          // 已关闭
        }
      }

      // 还原修改时间（失败不影响结果）
      const stamp = zipEntry.lastModDate
      if (stamp instanceof Date && !Number.isNaN(stamp.getTime())) {
        try {
          fs.utimesSync(finalTarget, stamp, stamp)
        } catch {
          // 某些文件系统不支持设置时间
        }
      }
      fileCount += 1
      report(item.path, true)
    }

    if (onProgress) onProgress({ phase: 'extract', percent: 100, name: '' })
    return {
      targetDir: root,
      format: 'zip',
      formatLabel: 'ZIP',
      fileCount,
      totalSize: selection ? selection.totalSize : totalSize,
      warning
    }
  } finally {
    closeQuietly(opened)
  }
}

/** 迭代遍历（不用递归，避免深层目录爆栈），返回文件与空目录列表 */
function collectEntries(baseDir, sources) {
  const stack = sources.map((item) => ({
    abs: item,
    rel: path.relative(baseDir, item).split(path.sep).join('/')
  }))
  const files = []
  const dirs = []
  let total = 0
  while (stack.length) {
    const current = stack.pop()
    let stat
    try {
      stat = fs.statSync(current.abs)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      dirs.push(current.rel)
      let children = []
      try {
        children = fs.readdirSync(current.abs, { withFileTypes: true })
      } catch {
        continue
      }
      for (const child of children) {
        stack.push({ abs: path.join(current.abs, child.name), rel: `${current.rel}/${child.name}` })
      }
    } else if (stat.isFile()) {
      files.push({ abs: current.abs, rel: current.rel, size: stat.size })
      total += stat.size
    }
  }
  return { files, dirs, total }
}

/** 流式压缩（仅 ZIP）：逐条读取源文件写入压缩包，内存占用与体积无关 */
async function compress({
  sources = [],
  archivePath,
  format = 'zip',
  level = 5,
  password = '',
  volumeSize = 0,
  onProgress,
  control
}) {
  if (String(format).toLowerCase() !== 'zip') {
    throw unsupported('流式通道只支持 ZIP 格式，已改用其它引擎')
  }
  if (Number(volumeSize) > 0) {
    throw unsupported('流式通道不支持分卷，已改用原生 7-Zip 引擎')
  }
  const list = (sources || []).map((item) => path.resolve(item)).filter((item) => fs.existsSync(item))
  if (!list.length) throw createError('NO_SOURCE', '请先选择要压缩的文件或文件夹')
  base.ensureWritableTarget(archivePath)

  if (control) control.enablePause()

  const baseDir = base.commonParentDir(list)
  const { files, dirs, total } = collectEntries(baseDir, list)
  const resolved = path.resolve(archivePath)
  const fd = fs.openSync(resolved, 'w')
  const zipWriter = new zipjs.ZipWriter(new FileWriter(fd, 0, control), {
    level: Math.max(0, Math.min(9, Number(level) || 5)),
    password: password || undefined
  })

  let processed = 0
  let lastEmit = 0
  const report = (name, force) => {
    if (!onProgress) return
    const now = Date.now()
    if (!force && now - lastEmit < 150) return
    lastEmit = now
    const percent = total > 0 ? Math.min(99, Math.floor((processed / total) * 100)) : 0
    onProgress({ phase: 'compress', percent, name })
  }

  try {
    for (const dir of dirs) {
      if (control) await control.waitWhilePaused()
      await zipWriter.add(`${dir}/`, undefined, { directory: true })
    }
    for (const file of files) {
      if (control) await control.waitWhilePaused()
      const fileFd = fs.openSync(file.abs, 'r')
      try {
        const reader = new FileReader(fileFd, file.size, control, (bytes) => {
          processed += bytes
          report(file.rel)
        })
        await zipWriter.add(file.rel, reader, { password: password || undefined })
      } finally {
        try {
          fs.closeSync(fileFd)
        } catch {
          // 已关闭
        }
      }
      report(file.rel, true)
    }
    await zipWriter.close()
  } catch (err) {
    throw mapError(err)
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      // 已关闭
    }
  }

  if (onProgress) onProgress({ phase: 'compress', percent: 100, name: '' })
  let size = 0
  try {
    size = fs.statSync(resolved).size
  } catch {
    size = 0
  }
  return {
    archivePath: resolved,
    format: 'zip',
    formatLabel: 'ZIP',
    size,
    sourceCount: list.length,
    volumes: 0,
    volumeSize: 0
  }
}

module.exports = { list, extract, compress, describeSize }
