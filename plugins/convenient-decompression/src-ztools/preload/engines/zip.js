'use strict'
/**
 * fflate ZIP 极速引擎（纯 JS，无 WASM）。
 *
 * 适用场景：中小体积的普通 ZIP（store / deflate），压缩与解压都比 WASM 引擎启动更快。
 * 明确不支持（由上层调度器自动回退到 7-Zip 引擎，并给出提示）：
 *   - 非 zip 格式；
 *   - 加密 ZIP（fflate 不解密）；
 *   - ZIP64、bzip2/lzma 等非常规压缩方法；
 *   - 分卷、密码输出；
 *   - 大于内存阈值的压缩包（会把整包读入内存，避免拖垮系统）。
 */

const fs = require('node:fs')
const path = require('node:path')
const { unzipSync, zipSync } = require('../vendor/fflate/fflate.js')
/** 选择性解压与清理记录复用 WASM 引擎的公共工具 */
const base = require('../decompress/engine')
const journal = require('../decompress/journal')

/** 极速引擎的内存闸门：超过就回退 7-Zip（NODEFS 直接在磁盘上读写） */
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
const MAX_TOTAL_BYTES = 512 * 1024 * 1024
/** 传给界面的条目上限，与 7-Zip 引擎保持一致 */
const MAX_ENTRIES = 500

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const ZIP64_LIMIT = 0xffffffff

function createError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** 触发「改用 7-Zip 引擎」的统一错误（调度器会捕获并重试） */
function unsupported(reason) {
  return createError('ENGINE_UNSUPPORTED', reason)
}

function describeSize(bytes) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${index === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)} ${units[index]}`
}

function formatDosTime(date, time) {
  const pad = (value) => String(value).padStart(2, '0')
  const year = 1980 + ((date >> 9) & 0x7f)
  const month = (date >> 5) & 0x0f
  const day = date & 0x1f
  const hour = (time >> 11) & 0x1f
  const minute = (time >> 5) & 0x3f
  const second = (time & 0x1f) * 2
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`
}

/** 只有 UTF-8 或纯 ASCII 文件名能可靠解码，其他（如 GBK）交给 7-Zip 处理 */
function decodeName(buffer, utf8Flag) {
  if (utf8Flag) return buffer.toString('utf8')
  for (const byte of buffer) {
    if (byte > 0x7f) throw unsupported('压缩包内文件名不是 UTF-8 编码，已改用 7-Zip 引擎')
  }
  return buffer.toString('ascii')
}

/**
 * 只读取 ZIP 尾部与中央目录，不把整包读进内存。
 * 返回 { entries, encrypted, unsupportedMethod, totalSize, fileCount, folderCount }
 */
function readCentralDirectory(filePath) {
  const fd = fs.openSync(filePath, 'r')
  try {
    const size = fs.fstatSync(fd).size
    if (size < 22) throw createError('NOT_ARCHIVE', '文件太小，不是有效的 ZIP 压缩包')

    const tailLength = Math.min(size, 22 + 0xffff)
    const tail = Buffer.alloc(tailLength)
    fs.readSync(fd, tail, 0, tailLength, size - tailLength)

    let eocd = -1
    for (let i = tailLength - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIGNATURE) {
        eocd = i
        break
      }
    }
    if (eocd < 0) throw unsupported('未找到 ZIP 目录结构，已改用 7-Zip 引擎')

    const entryCount = tail.readUInt16LE(eocd + 10)
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    if (entryCount === 0xffff || cdSize === ZIP64_LIMIT || cdOffset === ZIP64_LIMIT) {
      throw unsupported('ZIP64 压缩包，已改用 7-Zip 引擎')
    }
    if (cdOffset + cdSize > size) throw createError('CORRUPT', 'ZIP 目录区越界，压缩包可能已损坏')

    const cd = Buffer.alloc(cdSize)
    fs.readSync(fd, cd, 0, cdSize, cdOffset)

    const entries = []
    let offset = 0
    let encrypted = false
    let unsupportedMethod = false
    let totalSize = 0
    let fileCount = 0
    let folderCount = 0

    for (let index = 0; index < entryCount; index++) {
      if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== CENTRAL_SIGNATURE) break
      const flags = cd.readUInt16LE(offset + 8)
      const method = cd.readUInt16LE(offset + 10)
      const time = cd.readUInt16LE(offset + 12)
      const date = cd.readUInt16LE(offset + 14)
      const compressed = cd.readUInt32LE(offset + 20)
      const uncompressed = cd.readUInt32LE(offset + 24)
      const nameLength = cd.readUInt16LE(offset + 28)
      const extraLength = cd.readUInt16LE(offset + 30)
      const commentLength = cd.readUInt16LE(offset + 32)
      const nameBuffer = cd.subarray(offset + 46, offset + 46 + nameLength)
      const name = decodeName(nameBuffer, (flags & 0x0800) !== 0)
      const entryPath = name.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '')

      if (compressed === ZIP64_LIMIT || uncompressed === ZIP64_LIMIT) {
        throw unsupported('ZIP64 压缩包，已改用 7-Zip 引擎')
      }
      if (method !== 0 && method !== 8) unsupportedMethod = true
      if (flags & 0x1) encrypted = true

      if (entryPath) {
        const isFolder = name.endsWith('/') || name.endsWith('\\')
        const segments = entryPath.split('/')
        entries.push({
          path: entryPath,
          name: segments[segments.length - 1] || entryPath,
          isFolder,
          size: isFolder ? 0 : uncompressed,
          packedSize: compressed,
          modified: formatDosTime(date, time),
          encrypted: (flags & 0x1) !== 0,
          mode: ''
        })
        if (isFolder) folderCount += 1
        else {
          fileCount += 1
          totalSize += uncompressed
        }
      }
      offset += 46 + nameLength + extraLength + commentLength
    }

    return { entries, encrypted, unsupportedMethod, totalSize, fileCount, folderCount }
  } finally {
    fs.closeSync(fd)
  }
}

/** 判断当前文件能否由本引擎处理；不能则抛出 ENGINE_UNSUPPORTED（由调度器回退） */
function assertSupported(archivePath, password, parsed) {
  if (password) throw unsupported('ZIP 极速引擎不支持加密压缩包，已改用 7-Zip 引擎')
  if (parsed.encrypted) throw unsupported('压缩包已加密，已改用 7-Zip 引擎')
  if (parsed.unsupportedMethod) throw unsupported('压缩包使用了极速引擎不支持的算法，已改用 7-Zip 引擎')
}

async function list({ archivePath, password = '', onProgress }) {
  const resolved = path.resolve(archivePath)
  const stat = fs.statSync(resolved)
  if (stat.size > MAX_ARCHIVE_BYTES) {
    throw unsupported(`压缩包 ${describeSize(stat.size)} 超过极速引擎处理上限，已改用 7-Zip 引擎`)
  }
  const parsed = readCentralDirectory(resolved)
  if (password && parsed.encrypted) {
    // 表头未加密的 ZIP 可以列出内容，加密的仍然交给 7-Zip 统一处理
    throw unsupported('压缩包已加密，已改用 7-Zip 引擎')
  }
  if (onProgress) onProgress({ phase: 'extract', percent: 100, name: '' })
  return {
    format: 'zip',
    formatLabel: 'ZIP',
    solid: false,
    headersEncrypted: false,
    encrypted: parsed.encrypted,
    fileCount: parsed.fileCount,
    folderCount: parsed.folderCount,
    totalSize: parsed.totalSize,
    entries: parsed.entries.slice(0, MAX_ENTRIES),
    truncated: parsed.entries.length > MAX_ENTRIES,
    entryCount: parsed.entries.length
  }
}

/** 解压路径安全检查：拒绝 ../ 与绝对路径（zip-slip） */
function safeJoin(root, relative) {
  const normalized = relative.replace(/\\/g, '/').replace(/^\/+/, '')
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

function createProgress(onProgress, total) {
  let last = 0
  let index = 0
  return (name) => {
    index += 1
    if (!onProgress) return
    const now = Date.now()
    if (now - last < 120 && index < total) return
    last = now
    onProgress({ percent: total ? Math.round((index / total) * 100) : 0, name })
  }
}

async function extract({ archivePath, targetDir, password = '', overwrite = 'overwrite', selected, jobId, onProgress }) {
  const resolved = path.resolve(archivePath)
  const stat = fs.statSync(resolved)
  if (stat.size > MAX_ARCHIVE_BYTES) {
    throw unsupported(`压缩包 ${describeSize(stat.size)} 超过极速引擎处理上限，已改用 7-Zip 引擎`)
  }
  const parsed = readCentralDirectory(resolved)
  assertSupported(resolved, password, parsed)

  const root = path.resolve(targetDir)
  fs.mkdirSync(root, { recursive: true })

  // 选择性解压：fflate 本身仍会解出全部内容到内存，但只把勾选的条目写盘
  const selection = base.expandSelection(parsed.entries, selected)
  if (selection && !selection.entries.length) {
    throw createError('NO_SELECTION', '勾选的条目在压缩包里已不存在，请刷新列表后重试')
  }
  const included = (name) => {
    if (!selection) return true
    const rel = name.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
    return selection.set.has(rel)
  }
  if (jobId) journal.writePlan(jobId, root, selection ? selection.entries : parsed.entries)

  const buffer = fs.readFileSync(resolved)
  const data = unzipSync(new Uint8Array(buffer))
  const names = Object.keys(data)
  const tick = createProgress(onProgress, names.filter((name) => included(name)).length)

  let fileCount = 0
  let totalSize = 0
  let warning = false

  for (const name of names) {
    if (!included(name)) continue
    const content = data[name]
    const target = safeJoin(root, name)
    if (!target) {
      // 越界路径直接跳过并标记警告
      warning = true
      continue
    }
    if (name.replace(/\\/g, '/').endsWith('/')) {
      fs.mkdirSync(target, { recursive: true })
      tick(name)
      continue
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    let finalTarget = target
    if (fs.existsSync(target)) {
      if (overwrite === 'skip') {
        tick(name)
        continue
      }
      if (overwrite === 'rename') finalTarget = uniquePath(target)
      else {
        try {
          fs.rmSync(target, { force: true })
        } catch {
          // 目标是占用中的目录时写文件会失败，交给下面的 writeFileSync 报错
        }
      }
    }
    fs.writeFileSync(finalTarget, content)
    fileCount += 1
    totalSize += content.length
    tick(name)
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
}

/** 计算多个源文件的公共父目录，压缩时以它为相对路径基准（与 7-Zip 引擎一致） */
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

/** 迭代遍历（不用递归，避免深层目录爆栈），返回文件与空目录列表 */
function collectEntries(baseDir, sources) {
  const stack = sources.map((item) => ({
    abs: item,
    rel: path.relative(baseDir, item).split(path.sep).join('/')
  }))
  const files = []
  const emptyDirs = []
  let totalBytes = 0

  while (stack.length) {
    const current = stack.pop()
    const stat = fs.statSync(current.abs)
    if (stat.isDirectory()) {
      const children = fs.readdirSync(current.abs, { withFileTypes: true })
      if (!children.length) emptyDirs.push(current.rel)
      for (const child of children) {
        stack.push({ abs: path.join(current.abs, child.name), rel: `${current.rel}/${child.name}` })
      }
    } else if (stat.isFile()) {
      totalBytes += stat.size
      files.push({ abs: current.abs, rel: current.rel })
    }
  }
  return { files, emptyDirs, totalBytes }
}

async function compress({ sources = [], archivePath, format = 'zip', level = 5, password = '', volumeSize = 0, onProgress }) {
  if (format !== 'zip') throw unsupported(`${String(format).toUpperCase()} 不属于极速引擎支持的格式，已改用 7-Zip 引擎`)
  if (password) throw unsupported('极速引擎不支持加密输出，已改用 7-Zip 引擎')
  if (Math.floor(Number(volumeSize) || 0) > 0) throw unsupported('极速引擎不支持分卷，已改用 7-Zip 引擎')

  const list = sources.map((item) => path.resolve(item)).filter((item) => fs.existsSync(item))
  if (!list.length) throw createError('NO_SOURCE', '请先选择要压缩的文件或文件夹')

  const baseDir = commonParentDir(list)
  const collected = collectEntries(baseDir, list)
  if (collected.totalBytes > MAX_TOTAL_BYTES) {
    throw unsupported(`待压缩内容约 ${describeSize(collected.totalBytes)}，超过极速引擎上限，已改用 7-Zip 引擎`)
  }

  const entries = {}
  const tick = createProgress(onProgress, collected.files.length)
  for (const item of collected.files) {
    entries[item.rel] = new Uint8Array(fs.readFileSync(item.abs))
    tick(item.rel)
  }
  // 空目录也写进压缩包（以 / 结尾的 0 字节条目）
  for (const dir of collected.emptyDirs) entries[`${dir}/`] = new Uint8Array(0)

  const mappedLevel = Math.max(0, Math.min(9, Number.isFinite(Number(level)) ? Number(level) : 5))
  const output = zipSync(entries, { level: mappedLevel })

  const resolved = path.resolve(archivePath)
  fs.mkdirSync(path.dirname(resolved), { recursive: true })
  fs.writeFileSync(resolved, Buffer.from(output))
  if (onProgress) onProgress({ phase: 'compress', percent: 100, name: '' })

  return {
    archivePath: resolved,
    format: 'zip',
    formatLabel: 'ZIP',
    size: output.length,
    sourceCount: list.length,
    volumes: 0,
    volumeSize: 0
  }
}

module.exports = { list, extract, compress }
