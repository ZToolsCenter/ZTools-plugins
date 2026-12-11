'use strict'

/**
 * 速贴备忘 preload：向渲染层暴露受约束的文件读写、剪贴板读取与字体缓存（window.snapMemoFs，
 * 见 src/env.d.ts）。约束内容：
 * - 路径必须是非空绝对路径、不含 NUL、不经过隐藏目录/隐藏文件（防 dotfile 与配置文件读写）；
 * - 读写均走扩展名白名单（json/txt/md/csv/yml/yaml），写入为同目录临时文件 + 原子重命名；
 * - 文本读取上限 16MB（防误选大文件阻塞渲染进程）；
 * - 图片读写扩展名白名单 + 8MB 上限；临时图片自动清理（24h 之前或超量）；
 * - 备忘图片存储（内容寻址）：像素按内容 SHA-256 命名写入渲染层传入的数据目录
 *   （宿主 pluginData 下的 snap-memo/images），文件名完全由本模块生成、不接受外部文件名，
 *   读写删列都只认「64 位十六进制哈希 + 白名单扩展名」这一个形状（见下方图片文件存储段）；
 * - 字体缓存：扩展名白名单（woff2/woff/ttf/otf），下载内容校验字体魔数，网络仅访问
 *   渲染层传入的 npmmirror / jsDelivr 字体源（见 src/core/fonts.ts 清单）；
 * - 地址识别模型（addr_extractor.node）：下载地址与版本来自 plugin.json 的 nativeAddr，
 *   下载前对 github.com 走镜像竞速加速，落盘在渲染层传入的 pluginData 目录；
 *   下载产物按「临时文件 → 校验 → rename」安装，加载走 require（N-API，ABI 稳定）；
 * - 跨插件数据提取：只读打开宿主本地 LMDB（复用宿主自带 lmdb 模块），读取范围限定
 *   指定插件的命名空间前缀，绝不写入（见下方 readHostPluginData）。
 * 注意：本 preload 不提供「任意文件」能力的承诺边界如上；渲染层被注入脚本攻击时的
 * 纵深防御依赖宿主沙箱（无 nodeIntegration）+ 上述约束。
 */

const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const nodeCrypto = require('node:crypto')

/** electron 剪贴板在宿主沙箱中不可用时保持 null，readClipboardText 返回 null。 */
let clipboard = null
try {
  clipboard = require('electron').clipboard
} catch (e) {
  clipboard = null
}

/** 允许读写的文本扩展名（导入导出全部在此范围内）。 */
const TEXT_EXT_WHITELIST = new Set(['json', 'txt', 'md', 'csv', 'yml', 'yaml'])

/** 文本文件大小上限：误选超大文件时快速失败，而不是同步读完拖死渲染进程。 */
const TEXT_MAX_BYTES = 16 * 1024 * 1024

/**
 * 校验路径：非空绝对路径字符串、无 NUL、无隐藏段（.开头目录/文件，如 ~/.ssh/id_rsa）。
 * 防相对路径（会在 preload 进程 cwd 下解析）、穿越与敏感文件读写。
 */
function assertValidPath(p) {
  if (typeof p !== 'string' || !p.trim()) {
    throw new Error('文件路径不能为空')
  }
  if (p.includes('\0')) {
    throw new Error('文件路径包含非法字符')
  }
  if (!path.isAbsolute(p)) {
    throw new Error('文件路径必须是绝对路径')
  }
  const segments = p.split(/[\\/]+/).filter(Boolean)
  if (segments.some((seg) => seg.startsWith('.') && seg !== '.' && seg !== '..')) {
    throw new Error('不允许访问隐藏文件或隐藏目录')
  }
}

/** 校验扩展名在白名单内。 */
function assertTextExt(p) {
  const ext = path.extname(p).slice(1).toLowerCase()
  if (!TEXT_EXT_WHITELIST.has(ext)) {
    throw new Error(`不支持的文件类型：${ext || '(无扩展名)'}（仅支持 ${[...TEXT_EXT_WHITELIST].join('/')}）`)
  }
}

/** 读取 UTF-8 文本文件；大小超限或读取失败抛带中文信息的 Error。 */
function readTextFile(filePath) {
  assertValidPath(filePath)
  assertTextExt(filePath)
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch (e) {
    throw new Error(`读取文件失败：${e.message}`)
  }
  if (!stat.isFile()) {
    throw new Error('路径不是文件')
  }
  if (stat.size > TEXT_MAX_BYTES) {
    throw new Error('文件超过 16MB，无法读取')
  }
  try {
    return fs.readFileSync(filePath, 'utf8')
  } catch (e) {
    throw new Error(`读取文件失败：${e.message}`)
  }
}

/** 覆盖写入 UTF-8 文本文件（同目录临时文件 + rename 原子替换）；失败抛带中文信息的 Error。 */
function writeTextFile(filePath, content) {
  assertValidPath(filePath)
  assertTextExt(filePath)
  if (typeof content !== 'string') {
    throw new Error('文件内容必须是字符串')
  }
  const tmp = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}`
  )
  try {
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, filePath)
  } catch (e) {
    try {
      fs.unlinkSync(tmp)
    } catch (_) {
      /* 清理失败忽略 */
    }
    throw new Error(`写入文件失败：${e.message}`)
  }
}

/**
 * 读取当前剪贴板纯文本。
 * 返回 null 表示剪贴板能力不可用；返回字符串（可能是空串）表示可用。
 */
function readClipboardText() {
  try {
    return clipboard ? clipboard.readText() : null
  } catch (e) {
    return null
  }
}

/** 允许读取的图片扩展名 → MIME 白名单；其余扩展名直接拒绝。 */
const IMAGE_EXT_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp'
}

/** 与渲染层 IMAGE_MAX_BYTES 一致的图片字节上限（渲染层定义为 8MB）。 */
const IMAGE_MAX_BYTES = 8 * 1024 * 1024

/**
 * 读取当前剪贴板图片，返回 PNG dataURL；
 * 无图片或剪贴板不可用返回空字符串（渲染层把空串视为 null）。
 */
function readClipboardImage() {
  try {
    if (!clipboard) return ''
    const img = clipboard.readImage()
    if (!img || img.isEmpty()) return ''
    const png = img.toPNG()
    return 'data:image/png;base64,' + Buffer.from(png).toString('base64')
  } catch (e) {
    return ''
  }
}

/**
 * 读取本地图片文件为 dataURL。
 * 扩展名走白名单，大小上限 8MB；路径校验与文本读取一致，失败抛带中文信息的 Error。
 */
function readImageFile(filePath) {
  assertValidPath(filePath)
  const ext = path.extname(filePath).slice(1).toLowerCase()
  const mime = IMAGE_EXT_MIME[ext]
  if (!mime) {
    throw new Error(`不支持的图片格式：${ext}（仅支持 png/jpg/jpeg/gif/webp/bmp）`)
  }
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch (e) {
    throw new Error(`读取图片失败：${e.message}`)
  }
  if (stat.size > IMAGE_MAX_BYTES) {
    throw new Error('图片超过 8MB，无法保存')
  }
  try {
    const buf = fs.readFileSync(filePath)
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch (e) {
    throw new Error(`读取图片失败：${e.message}`)
  }
}

/** 临时图片目录的保留策略：超过该数量或早于该时限（24h）的文件在写入前清理。 */
const TEMP_MAX_FILES = 60
const TEMP_MAX_AGE_MS = 24 * 3600 * 1000

/** 尽力清理临时目录：失败静默（不影响主流程）。 */
function cleanupTempDir(dir) {
  try {
    const entries = fs.readdirSync(dir)
    const files = []
    const now = Date.now()
    for (const name of entries) {
      const full = path.join(dir, name)
      try {
        const st = fs.statSync(full)
        if (st.isFile()) files.push({ full, mtime: st.mtimeMs })
      } catch (_) {
        /* 单个文件 stat 失败忽略 */
      }
    }
    files.sort((a, b) => a.mtime - b.mtime)
    const expired = (f) => now - f.mtime > TEMP_MAX_AGE_MS
    let excess = files.length - TEMP_MAX_FILES
    for (const f of files) {
      if (expired(f) || excess > 0) {
        try {
          fs.unlinkSync(f.full)
        } catch (_) {
          /* 删除失败忽略 */
        }
        excess -= 1
      }
    }
  } catch (_) {
    /* 目录不存在等情况忽略 */
  }
}

/**
 * 把 dataURL 图片写入系统临时目录的 snap-memo 子目录，返回绝对路径；
 * 供渲染层调用宿主 shellOpenPath 交给系统默认看图软件打开。
 * MIME 走 IMAGE_EXT_MIME 白名单（与 readImageFile 一致），上限 8MB；
 * 文件名完全由本函数生成（时间戳 + 随机数），不接受外部路径输入；
 * 写入前清理过期/超量的历史临时文件。
 */
function writeTempImage(dataUrl) {
  if (typeof dataUrl !== 'string') {
    throw new Error('图片数据无效')
  }
  const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(dataUrl.trim())
  if (!match) {
    throw new Error('图片数据无效')
  }
  const mime = match[1].toLowerCase()
  const ext = Object.keys(IMAGE_EXT_MIME).find((key) => IMAGE_EXT_MIME[key] === mime)
  if (!ext) {
    throw new Error(`不支持的图片格式：${mime}（仅支持 png/jpg/jpeg/gif/webp/bmp）`)
  }
  const buf = Buffer.from(match[2], 'base64')
  if (buf.length === 0) {
    throw new Error('图片数据无效')
  }
  if (buf.length > IMAGE_MAX_BYTES) {
    throw new Error('图片超过 8MB，无法打开')
  }
  const dir = path.join(os.tmpdir(), 'snap-memo')
  fs.mkdirSync(dir, { recursive: true })
  cleanupTempDir(dir)
  const file = path.join(dir, `img-${Date.now()}-${Math.floor(Math.random() * 1e6)}.${ext}`)
  fs.writeFileSync(file, buf)
  return file
}

// ---- 备忘图片文件存储（内容寻址，不进数据库）----
// 备忘内嵌图片的像素按内容哈希落盘：同一张图只存一份，数据库文档里只留哈希等元数据。
// 目录由渲染层传入（宿主 getPath('pluginData') 拼出，见 src/platform/ztoolsHost.ts）：
// 宿主的 pluginData 可能位于点开头的目录下（如 ~/.ztools），所以这里不套用 assertValidPath
// 的「禁止隐藏段」规则——敏感文件风险来自任意路径 + 任意文件名的读写，而本模块的文件名
// 恒为「SHA-256 + 图片扩展名」且由本模块生成，读写删列都只匹配这一个形状。

/** 图片文件名：64 位小写十六进制哈希 + 白名单扩展名。 */
const IMAGE_FILE_RE = /^([0-9a-f]{64})\.(png|jpg|gif|webp|bmp)$/
/** 按此顺序探测已存文件的扩展名（读取时不知道当初的 MIME）。 */
const IMAGE_FILE_EXTS = ['png', 'jpg', 'gif', 'webp', 'bmp']
/** MIME → 扩展名（与 IMAGE_EXT_MIME 反向；jpeg 归一为 jpg）。 */
const IMAGE_MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp'
}

/** 校验图片目录：非空绝对路径、无 NUL。 */
function assertImageDir(dir) {
  if (typeof dir !== 'string' || !dir.trim()) {
    throw new Error('图片目录不能为空')
  }
  if (dir.includes('\0')) {
    throw new Error('图片目录包含非法字符')
  }
  if (!path.isAbsolute(dir)) {
    throw new Error('图片目录必须是绝对路径')
  }
}

/** 校验图片哈希（文件名主体）：仅接受 64 位小写十六进制。 */
function assertImageHash(hash) {
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error('图片哈希无效')
  }
}

/** 按文件头魔数推断扩展名；未识别返回空串（调用方回退 MIME 映射）。 */
function sniffImageExt(buf) {
  if (!buf || buf.length < 12) return ''
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png'
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg'
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'gif'
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp'
  return ''
}

/** 渲染层传来的字节（经 contextBridge 可能是 Uint8Array 或等价的数组视图）→ Node Buffer。 */
function toBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (ArrayBuffer.isView(bytes)) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  throw new Error('图片数据无效')
}

/**
 * 写入一张图片并返回其内容哈希。
 * 文件名为 `<sha256>.<ext>`：哈希由本模块对字节计算，扩展名优先按文件头魔数推断
 * （附件 MIME 元数据不可信），其次按传入 MIME 映射，都不行回退 png。
 * 同哈希文件已存在且大小一致时跳过写入（内容寻址天然去重）；写入为临时文件 + 原子重命名。
 * 失败抛带中文信息的 Error；返回 { hash, mime, bytes }。
 */
function writeStoredImage(dir, bytes, mime) {
  assertImageDir(dir)
  let buf
  try {
    buf = toBuffer(bytes)
  } catch (e) {
    throw new Error('图片数据无效')
  }
  if (buf.length === 0) {
    throw new Error('图片数据无效')
  }
  if (buf.length > IMAGE_MAX_BYTES) {
    throw new Error('图片超过 8MB，无法保存')
  }
  const ext = sniffImageExt(buf) || IMAGE_MIME_EXT[String(mime || '').toLowerCase()] || 'png'
  const hash = nodeCrypto.createHash('sha256').update(buf).digest('hex')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${hash}.${ext}`)
  let exists = false
  try {
    exists = fs.statSync(file).size === buf.length
  } catch (_) {
    exists = false
  }
  if (!exists) {
    const tmp = path.join(dir, `.${hash}.tmp-${process.pid}-${Date.now()}`)
    try {
      fs.writeFileSync(tmp, buf)
      fs.renameSync(tmp, file)
    } catch (e) {
      try {
        fs.unlinkSync(tmp)
      } catch (_) {
        /* 清理失败忽略 */
      }
      throw new Error(`写入图片文件失败：${e.message}`)
    }
  }
  return { hash, mime: IMAGE_EXT_MIME[ext], bytes: buf.length }
}

/**
 * 按哈希读取图片（依次探测白名单扩展名），返回 { bytes, mime }；不存在或读取失败返回 null。
 * MIME 取自实际命中的扩展名，与当初写入时的魔数推断一致。
 */
function readStoredImage(dir, hash) {
  assertImageDir(dir)
  assertImageHash(hash)
  for (const ext of IMAGE_FILE_EXTS) {
    const file = path.join(dir, `${hash}.${ext}`)
    let buf
    try {
      buf = fs.readFileSync(file)
    } catch (_) {
      continue
    }
    if (buf.length === 0 || buf.length > IMAGE_MAX_BYTES) return null
    return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), mime: IMAGE_EXT_MIME[ext] }
  }
  return null
}

/** 删除哈希对应的图片文件（探测全部白名单扩展名）；返回是否确实删除了文件。 */
function removeStoredImage(dir, hash) {
  assertImageDir(dir)
  assertImageHash(hash)
  let removed = false
  for (const ext of IMAGE_FILE_EXTS) {
    try {
      fs.unlinkSync(path.join(dir, `${hash}.${ext}`))
      removed = true
    } catch (_) {
      /* 该扩展名不存在属正常情况 */
    }
  }
  return removed
}

/** 列出目录内全部图片文件的哈希（目录不存在返回空数组；非图片形状的文件一律忽略）。 */
function listStoredImages(dir) {
  try {
    assertImageDir(dir)
    const hashes = []
    for (const name of fs.readdirSync(dir)) {
      const m = IMAGE_FILE_RE.exec(name)
      if (m) hashes.push(m[1])
    }
    return hashes.sort()
  } catch (_) {
    return []
  }
}

// ---- 字体缓存与下载（中文普体 3.0 + 英文 Maple Mono，清单见 src/core/fonts.ts）----
// 字体不打进安装包：首次启动由渲染层下发清单，这里在 Node 侧下载（无 CORS）到
// 宿主 pluginData 缓存，之后每次启动直接读缓存。全部能力只在白名单约束内开放。

/** 允许缓存的字体扩展名。 */
const FONT_EXT_WHITELIST = new Set(['woff2', 'woff', 'ttf', 'otf'])
/** 单个字体文件上限：普体整字重 TTF 约 8.5MB，留足余量；同时拦截超大内容。 */
const FONT_FILE_MAX_BYTES = 32 * 1024 * 1024
/** 字体包 tarball 上限：普体 tgz 约 57MB（整包含全部字重，按需提取其中两个）。 */
const FONT_TARBALL_MAX_BYTES = 96 * 1024 * 1024
/** 下载空闲超时：60 秒无数据判定失败（慢速网络下载大文件靠"有数据就不算超时"续命）。 */
const DOWNLOAD_IDLE_TIMEOUT_MS = 60 * 1000

/** 校验字体魔数（woff2/wOFF/OTTO/TrueType）：拦截把 HTML 错误页、CDN JSON 404 当字体写入缓存。 */
function isValidFontBuffer(buf) {
  if (!buf || buf.length < 4) return false
  const head = buf.subarray(0, 4)
  return (
    head.equals(Buffer.from([0x77, 0x4f, 0x46, 0x32])) ||
    head.equals(Buffer.from([0x77, 0x4f, 0x46, 0x46])) ||
    head.equals(Buffer.from([0x4f, 0x54, 0x54, 0x4f])) ||
    head.equals(Buffer.from([0x00, 0x01, 0x00, 0x00]))
  )
}

/** 字体扩展名白名单校验（与 assertTextExt 同风格）。 */
function assertFontExt(p) {
  const ext = path.extname(p).slice(1).toLowerCase()
  if (!FONT_EXT_WHITELIST.has(ext)) {
    throw new Error(`不支持的字体类型：${ext || '(无扩展名)'}（仅支持 ${[...FONT_EXT_WHITELIST].join('/')}）`)
  }
}

/**
 * 下载 URL 内容为 Buffer：跟随 ≤5 次重定向（npmmirror tarball 会 302 到 CDN），
 * 超过 maxBytes 立即中断，60 秒无数据视为失败；非 2xx 抛带状态码的 Error。
 */
function fetchBuffer(url, maxBytes, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let u
    try {
      u = new URL(url)
    } catch (e) {
      reject(new Error(`无效 URL：${url}`))
      return
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      reject(new Error(`不支持的协议：${u.protocol}`))
      return
    }
    if (redirectsLeft < 0) {
      reject(new Error('重定向次数过多'))
      return
    }
    const req = (u.protocol === 'https:' ? https : http).get(
      u,
      { headers: { 'user-agent': 'snap-memo-font-loader' } },
      (res) => {
        const status = res.statusCode || 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          fetchBuffer(new URL(res.headers.location, u).toString(), maxBytes, redirectsLeft - 1).then(resolve, reject)
          return
        }
        if (status < 200 || status >= 300) {
          res.resume()
          reject(new Error(`HTTP ${status}`))
          return
        }
        const chunks = []
        let total = 0
        res.on('data', (chunk) => {
          total += chunk.length
          if (total > maxBytes) {
            req.destroy()
            reject(new Error(`下载内容超过 ${(maxBytes / 1048576) | 0}MB 上限`))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => resolve(Buffer.concat(chunks)))
        res.on('error', reject)
      }
    )
    req.setTimeout(DOWNLOAD_IDLE_TIMEOUT_MS, () => {
      req.destroy(new Error('下载超时（60 秒无数据）'))
    })
    req.on('error', reject)
  })
}

/** 读取本地字体缓存：不存在 / 损坏（魔数不符）/ 超限都返回 null，由调用方转下载重建。 */
function readValidFontFile(filePath) {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size < 4 || stat.size > FONT_FILE_MAX_BYTES) return null
    const buf = fs.readFileSync(filePath)
    return isValidFontBuffer(buf) ? buf : null
  } catch (e) {
    return null
  }
}

/** 原子写入字体文件（同目录临时文件 + rename，与 writeTextFile 同策略）。 */
function writeFontFileAtomic(filePath, buf) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}`)
  try {
    fs.writeFileSync(tmp, buf)
    fs.renameSync(tmp, filePath)
  } catch (e) {
    try {
      fs.unlinkSync(tmp)
    } catch (_) {
      /* 清理失败忽略 */
    }
    throw new Error(`写入字体缓存失败：${e.message}`)
  }
}

/** 读取 tar 头的定长字符串字段（NUL 截断、去尾部填充空格）。 */
function tarString(buf, start, len) {
  const end = buf.subarray(start, start + len).indexOf(0)
  return buf.toString('utf8', start, end === -1 ? start + len : end).replace(/ +$/, '')
}

/**
 * 从已解压的 tar 缓冲中按 basename 提取成员。npm tarball 成员固定带 package/ 前缀，
 * 但按 basename 匹配可同时兼容前缀差异与 ustar prefix 字段；仅取普通文件，同 basename 取第一个。
 */
function extractTarMembers(tarBuf, wantedBasenames) {
  const out = new Map()
  let offset = 0
  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512)
    if (header.every((b) => b === 0)) break
    let name = tarString(tarBuf, offset, 100)
    const prefix = tarString(tarBuf, offset + 345, 155)
    if (prefix) name = `${prefix}/${name}`
    const size = parseInt(tarString(tarBuf, offset + 124, 12), 8) || 0
    const type = String.fromCharCode(header[156] || 0x30)
    const dataStart = offset + 512
    if ((type === '0' || type === '\0') && size > 0 && dataStart + size <= tarBuf.length) {
      const base = name.split('/').pop() ?? name
      if (wantedBasenames.has(base) && !out.has(base)) {
        out.set(base, tarBuf.subarray(dataStart, dataStart + size))
      }
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return out
}

/**
 * 批量确保字体文件存在并返回 base64（渲染层经 FontFace API 注册，见 src/core/fonts.ts）。
 * items: [{ path, sources }]；sources 按优先级尝试：
 * - { kind: 'tarball', url, member }：下载 npm 包 tgz 后解压提取 member（按 basename 匹配）；
 *   同一批 items 引用同一 tarball 时只下载解压一次（普体 400/600 同包）。
 * - { kind: 'file', url }：单文件直链兜底（如 jsDelivr）。
 * 已有合法缓存直接读文件返回，不联网。返回与 items 对齐的
 * [{ ok: true, base64 } | { ok: false, error }]；单个失败不影响其余。
 */
async function ensureFontFiles(items) {
  if (!Array.isArray(items)) {
    throw new Error('参数必须是数组')
  }
  // 预扫描每个 tarball 需要的成员集合：一个包只下载解压一次，一次提取全部所需字重
  const wantedByTarball = new Map()
  const normalized = []
  for (const item of items) {
    let error = null
    try {
      assertValidPath(item && item.path)
      assertFontExt(item.path)
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    const sources = !error && Array.isArray(item.sources) ? item.sources.filter((s) => s && s.url) : []
    normalized.push({ path: item && item.path, sources, error })
    if (error) continue
    for (const src of sources) {
      if (src.kind === 'tarball') {
        const base = String(src.member || '').split('/').pop()
        if (base) {
          if (!wantedByTarball.has(src.url)) wantedByTarball.set(src.url, new Set())
          wantedByTarball.get(src.url).add(base)
        }
      }
    }
  }

  const membersCache = new Map() // tarball url → Map<basename, Buffer>
  const results = []
  for (const item of normalized) {
    if (item.error) {
      results.push({ ok: false, error: item.error })
      continue
    }
    const cached = readValidFontFile(item.path)
    if (cached) {
      results.push({ ok: true, base64: cached.toString('base64') })
      continue
    }
    let buf = null
    let lastError = '无可用下载源'
    for (const src of item.sources) {
      try {
        if (src.kind === 'tarball') {
          const base = String(src.member || '').split('/').pop()
          if (!base) throw new Error('tarball 源缺少 member')
          let members = membersCache.get(src.url)
          if (!members) {
            const gz = await fetchBuffer(src.url, FONT_TARBALL_MAX_BYTES)
            members = extractTarMembers(zlib.gunzipSync(gz), wantedByTarball.get(src.url) || new Set())
            membersCache.set(src.url, members)
          }
          buf = members.get(base) ?? null
          if (!buf) throw new Error(`字体包中未找到 ${base}`)
        } else {
          buf = await fetchBuffer(src.url, FONT_FILE_MAX_BYTES)
        }
        if (!isValidFontBuffer(buf)) throw new Error('下载内容不是有效字体文件')
        break
      } catch (e) {
        buf = null
        lastError = e instanceof Error ? e.message : String(e)
      }
    }
    if (!buf) {
      console.error('[snap-memo] 字体下载失败', item.path, lastError)
      results.push({ ok: false, error: lastError })
      continue
    }
    try {
      writeFontFileAtomic(item.path, buf)
      results.push({ ok: true, base64: buf.toString('base64') })
    } catch (e) {
      results.push({ ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return results
}

// ---- 地址识别模型（addr_extractor.node：从文本中提取地址信息）----
// 与字体缓存同一策略：二进制不随安装包分发，首次启用时下载到宿主 pluginData 目录，
// 之后由 require 加载（N-API 模块，跨 Electron 版本 ABI 稳定）。差异点：
// - 目标在 GitHub Release，国内直连不稳：下载前先「镜像竞速」挑最快的加速前缀
//   （gh-proxy 系列，与 f-provider 同款做法），全部失败/超时回退直连，保证不卡死；
// - 19MB+ 走流式写盘并上报进度（字体那种先攒内存再原子写不合适），但仍是
//   「临时文件 → 校验 → rename」：中途失败/取消不会留下半截文件被误认为就绪；
// - 下载地址、文件名与版本来自 plugin.json 的 nativeAddr 配置（见 readAddrModelConfig），
//   版本号变化即视为需要重新下载（旁挂同名 .json 记录已装版本）。
//   **不校验 sha256**：产物发布在同一个固定 tag/文件名下，更新时直接覆盖同名资产，
//   把哈希钉进 plugin.json 只会让「资产已更新」变成「老客户端全部下载失败」；
//   完整性靠体积下限 + 平台魔数 + require 试加载三道实际检测，足够拦住半截文件与错产物。
// 平台分发：原生模块必须按「平台 + 架构」各编一份（Mach-O / PE / ELF 互不通用，N-API 的
// ABI 稳定只跨 Node 版本、不跨系统），所以 nativeAddr.targets 以 `${platform}-${arch}` 为键
// （win32-x64 / darwin-arm64 / darwin-x64 / linux-x64）；当前平台没有对应产物时明确标记
// 「不支持」，不下载也不假装可用。旧的扁平结构与 { win, mac } 分组仍兼容。

/** 地址模型文件大小上限（下载中断/源异常时的兜底，避免磁盘被写满）。 */
const ADDR_MODEL_MAX_BYTES = 96 * 1024 * 1024
/** 地址模型文件大小下限：比这还小说明下到的是错误页/残缺文件。 */
const ADDR_MODEL_MIN_BYTES = 1024 * 1024
/** 地址模型默认文件名（require 认扩展名，必须保持 .node；仅旧版扁平配置的兜底）。 */
const ADDR_MODEL_DEFAULT_FILE = 'addr_extractor.node'

/**
 * GitHub 下载加速前缀（竞速选最快）：格式为「前缀 + 完整原始 URL」，如
 * https://v6.gh-proxy.org/https://github.com/o/r/releases/download/tag/f.zip
 */
const GH_PROXY_HOSTS = [
  'https://gh-proxy.org/',
  'https://v4.gh-proxy.org/',
  'https://v6.gh-proxy.org/',
  'https://cdn.gh-proxy.org/'
]
/** 单个镜像探测的超时（毫秒）：超过即放弃该镜像，全部超时则回退直连。 */
const GH_PROXY_RACE_TIMEOUT_MS = 8000

/** 插件根目录（preload 位于 <pluginRoot>/preload/services.cjs；asar 内也能同步读）。 */
function pluginRootDir() {
  return path.join(__dirname, '..')
}

/** 当前平台-架构键（与 release 产物命名一致，如 win32-x64）。 */
function currentAddrTarget() {
  return `${process.platform}-${process.arch}`
}

/**
 * 读取 plugin.json 的 nativeAddr 配置块（结果缓存）。
 * 优先级：targets[`${platform}-${arch}`] > 旧的 { win, mac } 分组 > 扁平结构。
 * 返回 { supported, target, fileName, downloadUrl, version, minBytes }；
 * supported=false 表示当前平台没有产物（如 win32-arm64 / linux-arm64），调用方应停用能力。
 */
let addrModelConfigCache = null
function readAddrModelConfig() {
  if (addrModelConfigCache) return addrModelConfigCache
  let raw = {}
  try {
    raw = JSON.parse(fs.readFileSync(path.join(pluginRootDir(), 'plugin.json'), 'utf8')) || {}
  } catch (e) {
    console.error('[snap-memo] 读取 plugin.json 失败，地址模型使用默认配置', e)
  }
  const block = (raw && raw.nativeAddr) || {}
  const target = currentAddrTarget()
  const targets = block && typeof block.targets === 'object' && block.targets ? block.targets : null
  let picked = {}
  let supported = true
  if (targets) {
    picked = targets[target] || {}
    supported = Boolean(targets[target])
  } else {
    // 旧结构：按 { win, mac } 分组优先，其次扁平；这种结构对任何平台都视为「有产物」
    const platformKey = process.platform === 'darwin' ? 'mac' : 'win'
    picked = block && (block.mac || block.win) ? block[platformKey] || {} : block
  }
  const fileName =
    typeof picked.fileName === 'string' && /^[A-Za-z0-9._-]+\.node$/.test(picked.fileName)
      ? picked.fileName
      : ADDR_MODEL_DEFAULT_FILE
  addrModelConfigCache = {
    supported,
    target,
    fileName,
    downloadUrl: typeof picked.downloadUrl === 'string' && picked.downloadUrl ? picked.downloadUrl : '',
    version:
      typeof picked.version === 'string' && picked.version
        ? picked.version
        : typeof block.version === 'string' && block.version
          ? block.version
          : '0',
    minBytes:
      Number.isFinite(picked.minBytes) && picked.minBytes > 0
        ? Math.min(Number(picked.minBytes), ADDR_MODEL_MAX_BYTES)
        : Number.isFinite(block.minBytes) && block.minBytes > 0
          ? Math.min(Number(block.minBytes), ADDR_MODEL_MAX_BYTES)
          : ADDR_MODEL_MIN_BYTES
  }
  return addrModelConfigCache
}

/** 校验模型目录：非空绝对路径、无 NUL（与图片目录同口径）。 */
function assertModelDir(dir) {
  if (typeof dir !== 'string' || !dir.trim()) {
    throw new Error('模型目录不能为空')
  }
  if (dir.includes('\0')) {
    throw new Error('模型目录包含非法字符')
  }
  if (!path.isAbsolute(dir)) {
    throw new Error('模型目录必须是绝对路径')
  }
}

/** 模型旁挂元数据路径（记录已安装版本，用于判断配置升级后是否要重下）。 */
function addrModelMetaPath(dir, cfg) {
  return path.join(dir, `${cfg.fileName}.json`)
}

/** 读取旁挂元数据；不存在/坏 JSON 返回 null。 */
function readAddrModelMeta(metaPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch (e) {
    return null
  }
}

/** 已加载的地址模型句柄（require 结果 + 来源路径），避免每次识别重复 dlopen。 */
let addrModule = null
let addrModulePath = ''
/** 最近一次加载失败的原因（文件在但 dlopen 失败时用于状态提示，如平台不匹配）。 */
let addrModuleError = ''
/** 上述失败对应的文件路径：只有与当前文件一致时才算「这份文件加载不了」。 */
let addrModuleErrorPath = ''

/**
 * 卸载已加载的模型（覆盖文件/删除前调用，避免引用悬空）。
 * 注意：这只清 JS 层的引用，OS 对 .node 文件的 dlopen 映射仍保留——Windows 上被
 * 映射过的文件 unlink / rename-覆盖 都会 EPERM，覆盖与删除要靠「让位」改名自愈
 * （见 evictAddrFile）。
 */
function unloadAddrModule() {
  if (addrModule && addrModulePath) {
    try {
      delete require.cache[require.resolve(addrModulePath)]
    } catch (e) {
      /* 未进缓存或路径已消失，忽略 */
    }
  }
  addrModule = null
  addrModulePath = ''
  addrModuleError = ''
  addrModuleErrorPath = ''
}

/**
 * 加载模型模块（惰性，只加载一次）。
 * 失败时不抛错而是把原因记在 addrModuleError 里返回 null：识别链路按「无模型」降级。
 * 加载前先查「是否静态依赖 node.exe」——那种产物一 require 就会把整个渲染进程带走
 * （见 nativeHostConflict），所以宁可不加载。
 */
function loadAddrModule(filePath) {
  if (addrModule && addrModulePath === filePath) return addrModule
  // 同一份文件已加载失败过：直接复用失败结论，避免每次识别都重试一次 dlopen
  if (addrModuleErrorPath === filePath && addrModuleError) return null
  unloadAddrModule()
  const conflict = nativeHostConflict(filePath)
  if (conflict) {
    addrModuleError = conflict
    addrModuleErrorPath = filePath
    console.error('[snap-memo] 拒绝加载地址模型：', filePath, conflict)
    return null
  }
  try {
    // 先清缓存再 require：文件被重新下载后必须拿到新实例
    try {
      delete require.cache[require.resolve(filePath)]
    } catch (e) {
      /* 首次加载无缓存条目，忽略 */
    }
    const mod = require(filePath)
    if (!mod || typeof mod.extract !== 'function') {
      throw new Error('模块未导出 extract 函数')
    }
    addrModule = mod
    addrModulePath = filePath
    addrModuleError = ''
    addrModuleErrorPath = ''
    return addrModule
  } catch (e) {
    addrModuleError = e instanceof Error ? e.message : String(e)
    addrModuleErrorPath = filePath
    console.error('[snap-memo] 地址模型加载失败', filePath, addrModuleError)
    return null
  }
}

/** 二进制形状 → 平台名（用于「平台不匹配」提示里说人话）。 */
const BINARY_KIND_LABEL = { pe: 'Windows', macho: 'macOS', elf: 'Linux' }

/**
 * 按文件头魔数判定原生模块的产物平台（pe / macho / elf）：只读 4 字节，不 dlopen。
 * 读不到或不是已知形状返回 ''（交给 dlopen 自己去报错）。
 */
function sniffBinaryKind(filePath) {
  let fd = null
  try {
    fd = fs.openSync(filePath, 'r')
    const head = Buffer.alloc(4)
    if (fs.readSync(fd, head, 0, 4, 0) < 4) return ''
    if (head[0] === 0x4d && head[1] === 0x5a) return 'pe' // 'MZ'：Windows PE/COFF
    if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return 'elf'
    const magic = head.readUInt32BE(0)
    // Mach-O（含 32/64 位与大小端）与 fat/universal 头
    if (magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe) return 'macho'
    if (magic === 0xcafebabe || magic === 0xbebafeca) return 'macho'
    return ''
  } catch (e) {
    return ''
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch (e) {
        /* 关闭失败忽略 */
      }
    }
  }
}

/** 当前平台需要的二进制形状。 */
function expectedBinaryKind() {
  if (process.platform === 'win32') return 'pe'
  if (process.platform === 'darwin') return 'macho'
  return 'elf'
}

/** 平台不匹配时的人话说明（下载路径与状态查询共用同一句）。 */
function binaryMismatchReason(kind) {
  return `模型二进制与当前平台不匹配：文件是 ${BINARY_KIND_LABEL[kind]} 产物，当前平台需要 ${
    BINARY_KIND_LABEL[expectedBinaryKind()]
  }`
}

/** 从文件里读一小段（不足则截断返回），PE 头解析用；不整文件读入，20MB 也不会抖。 */
function readFileAt(fd, offset, length) {
  if (offset < 0 || length <= 0) return Buffer.alloc(0)
  const buf = Buffer.alloc(length)
  const n = fs.readSync(fd, buf, 0, length, offset)
  return n === length ? buf : buf.subarray(0, n)
}

/**
 * 读 PE 的导入表，返回 { statics: [dll...], delayed: [dll...] }（DLL 名小写）。
 * 只读头/节表/导入描述符/名字字符串这几段，不碰代码与数据；解析失败返回 null。
 */
function peImportDlls(filePath) {
  let fd = null
  try {
    fd = fs.openSync(filePath, 'r')
    const dos = readFileAt(fd, 0, 0x40)
    if (dos.length < 0x40 || dos[0] !== 0x4d || dos[1] !== 0x5a) return null
    const peOff = dos.readUInt32LE(0x3c)
    const peHdr = readFileAt(fd, peOff, 24)
    if (peHdr.length < 24 || peHdr.toString('latin1', 0, 4) !== 'PE\0\0') return null
    const numSections = peHdr.readUInt16LE(6)
    const optSize = peHdr.readUInt16LE(20)
    const opt = readFileAt(fd, peOff + 24, Math.min(optSize, 240))
    if (opt.length < 120) return null
    const plus = opt.readUInt16LE(0) === 0x20b // PE32+
    const ddOff = plus ? 112 : 96
    const importRva = opt.readUInt32LE(ddOff + 8)
    const delayRva = ddOff + 13 * 8 + 4 <= opt.length ? opt.readUInt32LE(ddOff + 13 * 8) : 0
    const secTable = readFileAt(fd, peOff + 24 + optSize, numSections * 40)
    const secs = []
    for (let i = 0; i < numSections; i++) {
      const o = i * 40
      if (o + 40 > secTable.length) break
      secs.push({
        va: secTable.readUInt32LE(o + 12),
        size: Math.max(secTable.readUInt32LE(o + 8), secTable.readUInt32LE(o + 16)),
        raw: secTable.readUInt32LE(o + 20)
      })
    }
    /** RVA → 文件偏移；落在任何节之外返回 -1。 */
    const toOffset = (rva) => {
      for (const s of secs) if (rva >= s.va && rva < s.va + s.size) return rva - s.va + s.raw
      return -1
    }
    const readName = (rva) => {
      const off = toOffset(rva)
      if (off < 0) return ''
      const raw = readFileAt(fd, off, 64)
      let end = 0
      while (end < raw.length && raw[end] !== 0) end++
      return raw.toString('latin1', 0, end).toLowerCase()
    }
    const statics = []
    const delayed = []
    const importOff = importRva ? toOffset(importRva) : -1
    for (let i = 0; importOff >= 0 && i < 64; i++) {
      const d = readFileAt(fd, importOff + i * 20, 20)
      if (d.length < 20) break
      const nameRva = d.readUInt32LE(12)
      if (!nameRva) break
      statics.push(readName(nameRva))
    }
    const delayOff = delayRva ? toOffset(delayRva) : -1
    for (let i = 0; delayOff >= 0 && i < 32; i++) {
      const d = readFileAt(fd, delayOff + i * 32, 32)
      if (d.length < 32) break
      const nameRva = d.readUInt32LE(4)
      if (!nameRva) break
      delayed.push(readName(nameRva))
    }
    return { statics, delayed }
  } catch (e) {
    return null
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch (e) {
        /* 关闭失败忽略 */
      }
    }
  }
}

/**
 * 检查原生模块是否「静态依赖 node.exe」——这类产物**只能在 node.exe 进程里加载**。
 *
 * 背景（真机踩过的坑，exitCode -36861 整进程崩）：node-gyp 默认把 napi_* 作为**静态导入**
 * 写进导入表，DLL 名就是 `node.exe`。Electron 的宿主进程叫 electron.exe / ZTools.exe，
 * 于是 Windows 会去 PATH 上找 `node.exe`——开发者机器上几乎必然有（C:\Program Files\nodejs），
 * 加载进来的是**另一套运行时**，模型的 napi 调用落到那个 node.exe 的实现上、却拿着 Electron 的
 * napi_env，一调用就访问违例，整个渲染进程直接消失（宿主日志「插件崩溃，已返回搜索页面」）。
 * 正规 napi 构建（@napi-rs/cli、以及 qrcode-helper/lmdb/sharp 这些能用的插件）都是
 * `/DELAYLOAD:node.exe` + node-gyp 自带的 `win_delay_load_hook`（把 node.exe 解析到**当前进程**），
 * 导入表里只有「延迟加载」条目，因此不会有这个问题。
 *
 * 返回 '' 表示可以安全加载；否则返回给用户看的原因（不 require，避免崩进程）。
 */
function nativeHostConflict(filePath) {
  const info = peImportDlls(filePath)
  if (!info) return ''
  const host = path.basename(process.execPath).toLowerCase()
  if (host === 'node.exe') return '' // 本来就在 node 进程里，静态导入没问题
  const staticNode = info.statics.includes('node.exe')
  if (!staticNode) return ''
  // 静态导入 + 延迟导入同时存在时以静态为准（静态的会先被解析）
  return `该二进制静态依赖 node.exe，只能在 node 进程里加载；当前宿主是 ${host}，加载会让插件崩溃（需用 node-gyp / @napi-rs/cli 重新编译，它们会带 delay-load 钩子）`
}

/**
 * 地址模型状态：真值来源 = 文件存在 + 旁挂元数据在 + 体积达标 + 已装版本与配置一致（不靠记忆）。
 * 返回 { supported, target, ready, version, fileName, path, dir, bytes, installedVersion, loadError }；
 * supported=false 表示当前平台-架构在 plugin.json 里没有对应产物（不下载、不假装可用）；
 * loadError 在两种情况下有值：二进制形状与当前平台不符（只读文件头，不 dlopen，
 * 所以重启插件后也不会「假就绪」），或文件已就绪但 require 失败。
 */
function addrModelStatus(dir) {
  assertModelDir(dir)
  const cfg = readAddrModelConfig()
  const filePath = path.join(dir, cfg.fileName)
  const meta = readAddrModelMeta(addrModelMetaPath(dir, cfg))
  const status = {
    supported: cfg.supported,
    target: cfg.target,
    ready: false,
    version: cfg.version,
    fileName: cfg.fileName,
    path: filePath,
    dir,
    bytes: 0,
    installedVersion: meta && typeof meta.version === 'string' ? meta.version : null,
    loadError: ''
  }
  // 当前平台没有产物：不碰文件系统，交给渲染层按「平台不支持」展示
  if (!cfg.supported) return status
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return status
    status.bytes = stat.size
    // 文件在、旁挂元数据不在 = 「删除」没删干净的孤儿（Windows 上被 dlopen 占用的文件
    // unlink 会 EPERM；删除流程此时已把它让位成 stale 旁挂，这里是最后的兜底）。
    // 这种不当作已安装，并顺手再删一次——下次启动时还没加载过它，这一步就真删掉了，
    // 20MB 不会永远留着。
    if (!status.installedVersion) {
      try {
        fs.unlinkSync(filePath)
        status.bytes = 0
      } catch (e) {
        // 仍被占用（EPERM/EBUSY）：改名让位成 stale 旁挂，避免它被误认为可用模型，
        // 也顺手清空目标路径；让位也失败就按「存在但未安装」如实上报
        if (e && (e.code === 'EPERM' || e.code === 'EBUSY') && evictAddrFile(filePath)) {
          status.bytes = 0
        }
      }
      return status
    }
    status.ready = stat.size >= cfg.minBytes && status.installedVersion === cfg.version
  } catch (e) {
    return status
  }
  const kind = sniffBinaryKind(filePath)
  if (kind && kind !== expectedBinaryKind()) {
    status.ready = false
    status.loadError = binaryMismatchReason(kind)
    return status
  }
  // 静态依赖 node.exe 的产物在 Electron 里加载会崩进程：直接判不可用，别让 UI 去试
  const conflict = nativeHostConflict(filePath)
  if (conflict) {
    status.ready = false
    status.loadError = conflict
    return status
  }
  if (status.ready && addrModuleErrorPath === filePath && addrModuleError) status.loadError = addrModuleError
  return status
}

/**
 * 清理同目录下不属于当前目标的模型文件：换过命名/平台后留下的旧产物（一份近 20MB），
 * 以及被 dlopen 占用时「让位」出来的 stale 文件（见 evictAddrFile）。
 * 只认 `addr_extractor*.node` 及其 `.json` / `.stale-*` 旁挂这一形状，
 * 当前目标文件与其旁注跳过；返回删除个数。
 */
function pruneStaleAddrModelFiles(dir, cfg) {
  const keep = new Set([cfg.fileName, `${cfg.fileName}.json`])
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch (e) {
    return 0
  }
  let count = 0
  for (const name of names) {
    if (!/^addr_extractor[^\\/]*\.node(\.json|\.stale-\d+-\d+)?$/.test(name)) continue
    if (keep.has(name)) continue
    try {
      fs.unlinkSync(path.join(dir, name))
      count += 1
    } catch (e) {
      /* 被占用（如正被加载）就留着，下次再说 */
    }
  }
  return count
}

/** 进行中的下载信号（{ aborted, reqs }）；同一时刻只允许一个下载。 */
let addrDownloadSignal = null

/**
 * 把占用中的旧模型文件「让位」改名，给新文件腾出目标路径。
 * Windows 实测：被 dlopen 映射过的文件 unlink / rename-覆盖 均 EPERM，但
 * **rename 到另一个新路径可以成功**（rename 只改目录项，不碰文件的映射视图）。
 * 让位后目标路径空出，新文件即可正常 rename 落位；旧文件本体留给
 * pruneStaleAddrModelFiles / addrModelStatus 在下次启动（模块未加载时）再清。
 * 返回让位后的路径；失败返回 ''（占用的不止是名字，连名字都改不动时无计可施）。
 */
function evictAddrFile(target) {
  const stale = `${target}.stale-${process.pid}-${Date.now()}`
  try {
    fs.renameSync(target, stale)
    return stale
  } catch (e) {
    return ''
  }
}

/**
 * 并发竞速选最快的加速镜像（仅对 github.com 域名启用）。
 * 谁先返回响应头谁胜出并立即销毁其余请求；全部失败/超时回退原始 URL 直连。
 */
function pickFastestMirror(rawUrl, signal) {
  if (signal && signal.aborted) return Promise.resolve(rawUrl)
  let u
  try {
    u = new URL(rawUrl)
  } catch (e) {
    return Promise.resolve(rawUrl)
  }
  if (u.hostname !== 'github.com') return Promise.resolve(rawUrl)
  const candidates = GH_PROXY_HOSTS.map((prefix) => prefix + rawUrl)
  return new Promise((resolve) => {
    let settled = false
    const reqs = []
    const timers = []
    const finish = (url) => {
      if (settled) return
      settled = true
      for (const t of timers) clearTimeout(t)
      for (const r of reqs) {
        try {
          r.destroy()
        } catch (e) {
          /* 已结束 */
        }
      }
      resolve(url)
    }
    for (const url of candidates) {
      let parsed
      try {
        parsed = new URL(url)
      } catch (e) {
        continue
      }
      const req = https.get(parsed, { headers: { 'user-agent': 'snap-memo-addr-model' } }, (res) => {
        const code = res.statusCode || 0
        // 只有 2xx/3xx 才算胜出：镜像返回 404/403 时立刻放弃它，让其余镜像继续竞速
        if (code >= 200 && code < 400) {
          finish(url)
          return
        }
        try {
          res.resume()
          req.destroy()
        } catch (e) {
          /* 已结束 */
        }
      })
      req.on('error', () => {})
      reqs.push(req)
      timers.push(
        setTimeout(() => {
          try {
            req.destroy()
          } catch (e) {
            /* 已结束 */
          }
        }, GH_PROXY_RACE_TIMEOUT_MS)
      )
    }
    if (signal) {
      signal.reqs = reqs
      if (signal.aborted) {
        finish(rawUrl)
        return
      }
    }
    // 全部探测结束（成功者已 finish，其余失败/超时）仍无胜者 → 直连
    Promise.all(
      reqs.map(
        (r) =>
          new Promise((res) => {
            if (r.destroyed) return res()
            r.on('close', () => res())
            r.on('error', () => res())
          })
      )
    ).then(() => {
      if (!settled) finish(rawUrl)
    })
  })
}

/** 对 github.com 域名的下载地址套上加速前缀（竞速选最快）；其余域名原样返回。 */
async function applyGhProxy(rawUrl, signal) {
  let u
  try {
    u = new URL(rawUrl)
  } catch (e) {
    return rawUrl
  }
  if (u.hostname !== 'github.com') return rawUrl
  return pickFastestMirror(rawUrl, signal)
}

/**
 * 流式下载到本地文件：跟随 ≤5 次重定向（GitHub Release 会 302 到 CDN），
 * 边下边写并上报 { loaded, total, percent }；超过上限或取消时中断并抛错。
 */
function downloadStreamTo(url, dest, onProgress, signal, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('下载已取消'))
      return
    }
    let u
    try {
      u = new URL(url)
    } catch (e) {
      reject(new Error(`无效 URL：${url}`))
      return
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      reject(new Error(`不支持的协议：${u.protocol}`))
      return
    }
    if (redirectsLeft < 0) {
      reject(new Error('重定向次数过多'))
      return
    }
    const req = (u.protocol === 'https:' ? https : http).get(
      u,
      { headers: { 'user-agent': 'snap-memo-addr-model' } },
      (res) => {
        if (signal) signal.req = req
        const status = res.statusCode || 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          downloadStreamTo(new URL(res.headers.location, u).toString(), dest, onProgress, signal, redirectsLeft - 1).then(
            resolve,
            reject
          )
          return
        }
        if (status < 200 || status >= 300) {
          res.resume()
          reject(new Error(`下载失败：HTTP ${status}`))
          return
        }
        const total = Number(res.headers['content-length']) || 0
        if (total > ADDR_MODEL_MAX_BYTES) {
          res.resume()
          reject(new Error(`模型文件超过 ${(ADDR_MODEL_MAX_BYTES / 1048576) | 0}MB 上限`))
          return
        }
        let loaded = 0
        const file = fs.createWriteStream(dest)
        const fail = (err) => {
          file.destroy()
          reject(err)
        }
        res.on('data', (chunk) => {
          loaded += chunk.length
          if (loaded > ADDR_MODEL_MAX_BYTES) {
            req.destroy()
            fail(new Error(`模型文件超过 ${(ADDR_MODEL_MAX_BYTES / 1048576) | 0}MB 上限`))
            return
          }
          if (onProgress) {
            // 只在字节收齐时才报 100：四舍五入会让最后几 KB 提前变成 100%，
            // 界面于是显示「正在下载 100%」却还没结束（看起来就是卡住）。
            onProgress({ loaded, total, percent: total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : 0 })
          }
        })
        res.on('error', (err) => fail(err))
        res.pipe(file)
        file.on('error', (err) => fail(err))
        file.on('finish', () => file.close(() => resolve({ loaded, total })))
      }
    )
    req.setTimeout(DOWNLOAD_IDLE_TIMEOUT_MS, () => {
      req.destroy(new Error('下载超时（60 秒无数据）'))
    })
    req.on('error', reject)
  })
}

/**
 * 下载地址模型到 dir（渲染层传入 pluginData 下的目录）：
 * 镜像竞速 → 流式下载到临时文件 → 体积校验 → 原子 rename → 写旁挂版本文件。
 * 不比对哈希（产物在同名资产上滚动更新，见文件头说明），完整性交给体积下限、
 * 平台魔数与 require 试加载。
 * onProgress({ loaded, total, percent }) 逐块回调；返回 { ok, status } 或 { ok:false, error, cancelled }。
 */
async function addrModelDownload(dir, onProgress) {
  assertModelDir(dir)
  const cfg = readAddrModelConfig()
  // 当前平台-架构没有产物（如 win32-arm64）：直接说明，不去下一份用不了的二进制
  if (!cfg.supported) {
    return { ok: false, error: `当前平台（${cfg.target}）没有可用的模型产物` }
  }
  if (!cfg.downloadUrl) {
    return { ok: false, error: `plugin.json 未配置 ${cfg.target} 的模型下载地址` }
  }
  // 取消上一次在途下载，避免两个写入抢同一个文件
  if (addrDownloadSignal) addrDownloadSignal.aborted = true
  const signal = { aborted: false, reqs: [], req: null }
  addrDownloadSignal = signal
  const target = path.join(dir, cfg.fileName)
  const tmp = path.join(dir, `.${cfg.fileName}.part-${process.pid}-${Date.now()}`)
  try {
    fs.mkdirSync(dir, { recursive: true })
    // 覆盖前卸载旧模块（只清 JS 引用；OS 对旧文件的 dlopen 映射卸不掉，
    // 真撞上 EPERM 时由下面 rename 的让位重试自愈）
    unloadAddrModule()
    if (onProgress) onProgress({ loaded: 0, total: 0, percent: 0 })
    const url = await applyGhProxy(cfg.downloadUrl, signal)
    if (signal.aborted) throw new Error('下载已取消')
    await downloadStreamTo(url, tmp, onProgress, signal)
    const bytes = fs.statSync(tmp).size
    if (bytes < cfg.minBytes) {
      throw new Error(`下载内容仅 ${bytes} 字节，小于下限 ${cfg.minBytes} 字节（可能不是模型文件）`)
    }
    try {
      fs.renameSync(tmp, target)
    } catch (e) {
      // Windows 上被 dlopen 映射过的旧文件 rename-覆盖不了（EPERM）。unloadAddrModule
      // 只清了 JS 引用，OS 层面的文件映射还在。实测「让位」改名可以成功：
      // 先把旧文件挪到 stale 名字腾出目标路径，再落新文件——不需要重启插件。
      const stale = evictAddrFile(target)
      if (!stale) {
        // 连让位都失败（极少见）：给一句能照着做的提示，而不是把
        // "operation not permitted, rename ..." 原样甩给用户
        throw new Error(
          `模型文件正被占用（本进程已加载过它），请重启插件后再下载：${e instanceof Error ? e.message : String(e)}`
        )
      }
      try {
        fs.renameSync(tmp, target)
      } catch (e2) {
        // 让位成功但落位仍失败：把旧文件挪回原位，不留「既没有新文件、旧文件又换了名」的悬空态
        try {
          fs.renameSync(stale, target)
        } catch (e3) {
          /* 旧文件回位也失败就只能保留 stale 旁挂（status 会按无模型处理） */
        }
        throw e2 instanceof Error ? e2 : new Error(String(e2))
      }
    }
    fs.writeFileSync(
      addrModelMetaPath(dir, cfg),
      JSON.stringify({ version: cfg.version, bytes, downloadedAt: Date.now() }, null, 2),
      'utf8'
    )
    // 新版落地之后再清旧命名/旧平台的残留产物（历史版本叫 addr_extractor.node）与
    // 让位出来的 stale 文件，别白占 20MB；放在成功后清，是保证
    // 「升级失败也不会连旧的可用文件一起丢掉」。本次刚让位的旧模块仍被映射着删不动，
    // 留给下次启动（模块未加载时）的 prune/状态回查清掉
    pruneStaleAddrModelFiles(dir, cfg)
    // 先按文件头确认产物平台：拿错了平台的二进制（如 Windows 上装到 macOS 产物）就当场判失败，
    // 不再往下 dlopen——既不白跑一次加载，也不会让设置页先报「已就绪」再翻脸
    const kind = sniffBinaryKind(target)
    if (kind && kind !== expectedBinaryKind()) {
      return { ok: false, error: binaryMismatchReason(kind) }
    }
    // 再确认它不是「静态依赖 node.exe」的产物：那种文件在 Electron 里一 require 就崩整个插件
    const conflict = nativeHostConflict(target)
    if (conflict) {
      return { ok: false, error: conflict }
    }
    // 这里**不** require 试加载：Windows 上 dlopen 会把文件映射进本进程，之后「删除模型」
    // 删不掉、「重新下载」也覆盖不了它——但让位改名（evictAddrFile）可以成功，重下与删除
    // 都靠它自愈，无需重启插件。可用性已经由平台魔数与 node.exe 导入表两项静态检查判定，
    // 真正的加载留给首次识别（一次 ~300ms，之后走模块缓存），失败了也会由状态回查把原因
    // 显示到设置页。
    return { ok: true, status: addrModelStatus(dir) }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (signal.aborted || message === '下载已取消') return { ok: false, cancelled: true, error: '下载已取消' }
    console.error('[snap-memo] 地址模型下载失败', message)
    return { ok: false, error: message }
  } finally {
    addrDownloadSignal = null
    try {
      fs.unlinkSync(tmp)
    } catch (e) {
      /* 已 rename 或不存在 */
    }
  }
}

/** 取消进行中的地址模型下载。 */
function addrModelCancel() {
  if (!addrDownloadSignal) return false
  addrDownloadSignal.aborted = true
  for (const r of addrDownloadSignal.reqs) {
    try {
      r.destroy()
    } catch (e) {
      /* 已结束 */
    }
  }
  if (addrDownloadSignal.req) {
    try {
      addrDownloadSignal.req.destroy()
    } catch (e) {
      /* 已结束 */
    }
  }
  return true
}

/** 删除已下载的地址模型（含旁挂版本文件与旧命名的残留产物），并卸载内存中的模块。 */
function addrModelRemove(dir) {
  assertModelDir(dir)
  const cfg = readAddrModelConfig()
  unloadAddrModule()
  let removed = false
  for (const p of [path.join(dir, cfg.fileName), addrModelMetaPath(dir, cfg)]) {
    try {
      fs.unlinkSync(p)
      removed = true
    } catch (e) {
      // 文件本体被 dlopen 占用（EPERM）时把「让位」改名视为删除成功——
      // 路径上已经没有模型了，残留的 stale 文件交给 prune 在下次启动清掉；
      // 文件不存在（ENOENT）时不算删除
      if (e && (e.code === 'EPERM' || e.code === 'EBUSY')) {
        if (evictAddrFile(p)) removed = true
      }
      /* 不存在等其他情况忽略 */
    }
  }
  // 旧命名/旧平台的残留文件一并清掉（返回是否还有东西被删）
  if (pruneStaleAddrModelFiles(dir, cfg) > 0) removed = true
  return removed
}

/**
 * 用地址模型从一段文本里提取地址信息，返回 [{ start, end, text }]（UTF-16 码元下标，可直接 slice）。
 * 模型未就绪或加载失败返回 { ok:false, error }，调用方按「无模型」降级为仅规则层识别。
 * 偏移与原文严格对齐：模型输出越界/倒置的条目直接丢弃，不做任何猜测性修正。
 */
function addrModelExtract(dir, text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: true, hits: [] }
  const status = addrModelStatus(dir)
  if (!status.ready) return { ok: false, error: status.loadError || '模型未就绪' }
  const mod = loadAddrModule(status.path)
  if (!mod) return { ok: false, error: addrModuleError || '模型加载失败' }
  try {
    const raw = mod.extract(text)
    const hits = []
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item !== 'object') continue
        const start = Number(item.start)
        const end = Number(item.end)
        if (!Number.isInteger(start) || !Number.isInteger(end)) continue
        if (start < 0 || end <= start) continue
        // 原样带上模型给的 text（可能为空）：渲染层用它兜底校正偏移约定差异
        hits.push({ start, end, text: typeof item.text === 'string' ? item.text : '' })
      }
    }
    return { ok: true, hits }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    console.error('[snap-memo] 地址模型识别失败', message)
    return { ok: false, error: message }
  }
}

// ---- 宿主数据提取（跨插件导入：只读打开 ZTools 本地 LMDB）----
// 用途：把其他插件（如备忘快贴 memo-quick-paste）存储在宿主数据库里的文档与附件
// 只读提取出来，交给渲染层转换后走常规导入管线。约束：
// - 全程只读（lmdb readOnly + 多进程并发读），绝不写入宿主数据库；
// - 不改动、不删除、不外传任何数据，读取范围限定在指定插件命名空间前缀内；
// - 依赖宿主自带的 lmdb 模块（N-API，与宿主同进程环境，必然可加载），
//   找不到宿主安装目录或数据目录时抛带中文信息的 Error，由渲染层提示降级。

/** 校验插件名：与宿主 PLUGIN/<name>/ 命名空间约定一致的宽松白名单。 */
function assertPluginName(pluginName) {
  if (typeof pluginName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(pluginName)) {
    throw new Error(`插件名不合法：${String(pluginName).slice(0, 40)}`)
  }
}

// ---- 诊断日志（临时排查用）----
// 宿主数据提取此前把所有探测失败静默吞掉，报错只剩一句笼统提示。这里给整条链路
// （loadHostLmdb / findZtoolsRoot / resolveAccountDbPath / readHostPluginData）加上
// console 输出，并保留最近 500 行到内存缓冲：渲染层 DevTools 控制台可随时调用
// window.__snapMemoDumpLogs() 导出全部历史（含打开 DevTools 之前的日志）。

/** 诊断日志统一前缀，便于在控制台过滤。 */
const HOSTDBG_TAG = '[snap-memo][hostdata]'
/** 内存日志环形缓冲（最近 500 行），弥补 DevTools 晚开导致控制台日志丢失。 */
const hostDbgLines = []

/** 把任意值转成可读的日志片段：Error 带名称/code 与前几行堆栈，其余 JSON 序列化。 */
function debugValue(v) {
  if (v instanceof Error) {
    const stack = typeof v.stack === 'string' ? v.stack.split('\n').slice(1, 4).join(' | ') : ''
    return `${v.name}: ${v.message}${v.code !== undefined ? ` (code=${v.code})` : ''}${stack ? ` @ ${stack}` : ''}`
  }
  if (typeof v === 'string') return v
  try {
    return JSON.stringify(v) ?? String(v)
  } catch (_) {
    return String(v)
  }
}

/** 输出一条诊断日志：控制台 + 内存缓冲各一份。 */
function hostDbg(...args) {
  const line = `${new Date().toISOString().slice(11, 23)} ${args.map(debugValue).join(' ')}`
  hostDbgLines.push(line)
  if (hostDbgLines.length > 500) hostDbgLines.shift()
  console.warn(HOSTDBG_TAG, line)
}

/** 宿主自带 lmdb 模块缓存：undefined=未探测，null=探测失败。 */
let hostLmdb = undefined

/**
 * 加载宿主安装目录自带的 lmdb 模块（宿主主进程用同一份，N-API 二进制与本 Electron 兼容）。
 * 候选：安装版 app.asar 内主入口 → 安装版免 asar 的 resources/app → 开发态
 * （resourcesPath 位于 <工程>/node_modules/electron/dist/resources，向上回退到工程 node_modules）。
 * 全部失败返回 null，调用方降级提示。
 */
function loadHostLmdb() {
  if (hostLmdb !== undefined) {
    hostDbg('loadHostLmdb 使用缓存结果:', hostLmdb ? '已加载' : 'null（此前探测失败）')
    return hostLmdb
  }
  hostLmdb = null
  try {
    hostDbg('开始探测宿主 lmdb 模块，环境:', {
      platform: process.platform,
      arch: process.arch,
      electron: process.versions && process.versions.electron,
      node: process.versions && process.versions.node,
      type: process.type,
      sandboxed: process.sandboxed,
      resourcesPath: process.resourcesPath,
      execPath: process.execPath
    })
    const { createRequire } = require('node:module')
    hostDbg('require("node:module") 可用, typeof createRequire =', typeof createRequire)
    const resources = process.resourcesPath
    if (!resources) {
      hostDbg('失败原因：process.resourcesPath 为空（非打包 Electron 环境？）')
      return hostLmdb
    }
    const candidates = [
      path.join(resources, 'app.asar', 'out', 'main', 'index.js'),
      path.join(resources, 'app', 'out', 'main', 'index.js'),
      // 开发态：<project>/node_modules/electron/dist/resources → <project>/package.json
      path.join(resources, '..', '..', '..', 'package.json')
    ]
    // 第一轮：直接加载。宿主插件页若为 file:// 页面，lmdb 的环境探测分支本就正确。
    hostLmdb = tryLoadHostLmdbCandidates(createRequire, resources, candidates, false)
    if (!hostLmdb) {
      // 第二轮：ZTools 3.x 用自定义协议加载插件页，渲染进程里 document 存在，lmdb
      // （dist/index.cjs）的环境探测走浏览器分支，把 document.baseURI（页面地址，
      // 非 file://）传给 fileURLToPath 抛 ERR_INVALID_URL_SCHEME，导致整个模块
      // 加载失败。这里临时把 Document.prototype.baseURI 覆盖为 asar 内 lmdb/dist
      // 的 file:// 地址，让其算出正确的模块目录；require 完成后立即还原。
      // 已用宿主同版本 lmdb 3.4.4 在本机验证：覆盖后可完整加载并读出数据。
      hostDbg('第一轮直接加载失败，第二轮重试：临时覆盖 baseURI 指向 asar 内 lmdb/dist')
      hostLmdb = tryLoadHostLmdbCandidates(createRequire, resources, candidates, true)
    }
    if (!hostLmdb) {
      // 两轮都失败：把 resources 顶层结构也打出来，便于比对宿主实际打包布局
      hostDbg('两轮候选均失败。resources 顶层内容：')
      try {
        hostDbg('  readdir(resources) =', fs.readdirSync(resources))
        hostDbg('  exists(app.asar) =', fs.existsSync(path.join(resources, 'app.asar')),
          'exists(app.asar.unpacked) =', fs.existsSync(path.join(resources, 'app.asar.unpacked')))
      } catch (e) {
        hostDbg('  readdir(resources) 失败:', e)
      }
    }
  } catch (e) {
    hostDbg('loadHostLmdb 外层异常:', e)
    hostLmdb = null
  }
  if (!hostLmdb) hostDbg('loadHostLmdb 最终结果：null（将在 readHostPluginData 中抛出宿主数据模块错误）')
  return hostLmdb
}

/**
 * 按候选路径逐个 require 宿主 lmdb；patchBaseUri 为 true 时先临时覆盖
 * Document.prototype.baseURI（见 loadHostLmdb 内说明），无论成败最后都还原。
 * 返回宿主 lmdb 的 open 函数或 null；每个候选的成败都写诊断日志。
 */
function tryLoadHostLmdbCandidates(createRequire, resources, candidates, patchBaseUri) {
  let restore = null
  if (patchBaseUri) {
    try {
      if (typeof document === 'undefined' || typeof Document === 'undefined') {
        hostDbg('baseURI 方案不可用：当前环境没有 document/Document')
        return null
      }
      const { pathToFileURL } = require('node:url')
      const distDir = path.join(resources, 'app.asar', 'node_modules', 'lmdb', 'dist')
      const fakeBase = pathToFileURL(distDir + path.sep).href
      const orig = Object.getOwnPropertyDescriptor(Document.prototype, 'baseURI')
      Object.defineProperty(Document.prototype, 'baseURI', { configurable: true, get() { return fakeBase } })
      restore = () => {
        if (orig) Object.defineProperty(Document.prototype, 'baseURI', orig)
        else delete Document.prototype.baseURI
      }
      hostDbg('baseURI 已临时指向:', fakeBase, '（原描述符存在 =', Boolean(orig), '）')
    } catch (e) {
      hostDbg('覆盖 baseURI 失败，放弃该方案:', e)
      return null
    }
  }
  let loaded = null
  try {
    for (const base of candidates) {
      let baseExists = null
      try {
        baseExists = fs.existsSync(base)
        hostDbg('尝试候选:', base, '候选文件存在 =', baseExists)
        const mod = createRequire(base)('lmdb')
        // CJS 下模块是命名空间对象（open 为命名导出）；兼容直接导出函数的形态
        loaded = typeof mod === 'function' ? mod : typeof mod?.open === 'function' ? mod.open : null
        if (loaded) {
          hostDbg('宿主 lmdb 加载成功，候选 =', base, '（baseURI 方案 =', patchBaseUri, '）')
          break
        }
        hostDbg('候选模块可 require 但缺少 open 导出，typeof mod =', typeof mod, 'keys =',
          mod && typeof mod === 'object' ? Object.keys(mod).slice(0, 30) : [], '，继续下一个候选')
      } catch (e) {
        hostDbg('候选加载失败:', base, '候选文件存在 =', baseExists, e)
      }
    }
  } finally {
    if (restore) {
      try {
        restore()
        hostDbg('baseURI 已还原')
      } catch (e) {
        hostDbg('还原 baseURI 失败:', e)
      }
    }
  }
  return loaded
}

/**
 * ZTools 数据根目录候选（按优先级）：
 * 3.0 布局固定在 ~/.ztools；旧版数据在系统用户数据目录的 ZTools/lmdb 下。
 */
function ztoolsRootCandidates() {
  const home = os.homedir()
  const candidates = [path.join(home, '.ztools')]
  const appData =
    process.env.APPDATA ||
    (process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? path.join(home, 'AppData', 'Roaming')
        : path.join(home, '.config'))
  candidates.push(path.join(appData, 'ZTools'))
  return candidates
}

/** 返回第一个存在 lmdb 数据痕迹的根目录；都不存在返回 null。 */
function findZtoolsRoot() {
  for (const root of ztoolsRootCandidates()) {
    const lmdbRoot = path.join(root, 'lmdb')
    const traces = [
      path.join(lmdbRoot, 'device', 'data.mdb'),
      path.join(lmdbRoot, 'accounts', 'default', 'data.mdb'),
      path.join(lmdbRoot, 'data.mdb')
    ].map((p) => ({ path: p, exists: fs.existsSync(p) }))
    hostDbg('数据根候选:', root, '痕迹检查:', traces)
    if (traces.some((t) => t.exists)) return root
  }
  hostDbg('所有数据根候选都没有 lmdb 痕迹，findZtoolsRoot = null')
  return null
}

/** 与宿主 hashAccountId 一致：uid 的 sha256 前 16 位十六进制作为账号目录名。 */
function hashAccountId(uid) {
  return nodeCrypto.createHash('sha256').update(uid).digest('hex').slice(0, 16)
}

/**
 * 解析当前激活账号的 LMDB 环境目录。
 * 3.0 布局：<root>/lmdb/device/data.mdb 存在时读其中的 SYNC/current-account 决定
 * accounts/<hash> 还是 accounts/default；旧版布局回落 <root>/lmdb（扁平单库）。
 */
function resolveAccountDbPath(openLmdb, root) {
  const lmdbRoot = path.join(root, 'lmdb')
  if (!fs.existsSync(path.join(lmdbRoot, 'device', 'data.mdb'))) {
    hostDbg('无 device/data.mdb，按旧版扁平布局使用:', lmdbRoot)
    return lmdbRoot // 旧版扁平布局
  }
  let uid = null
  try {
    const env = openLmdb({ path: path.join(lmdbRoot, 'device'), readOnly: true, maxDbs: 6, compression: false })
    try {
      const main = env.openDB({ name: 'main', encoding: 'string' })
      const raw = main.get('SYNC/current-account')
      hostDbg('device 库读取 SYNC/current-account:', raw ? String(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')).slice(0, 300) : '(空)')
      if (raw) {
        const doc = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'))
        if (doc && doc.data && typeof doc.data.uid === 'string' && doc.data.uid.trim()) {
          uid = doc.data.uid.trim()
        }
      }
    } finally {
      try {
        env.close()
      } catch (_) {
        /* 关闭失败忽略 */
      }
    }
  } catch (e) {
    hostDbg('读取 device 库 current-account 失败（回落 default 账号）:', e)
    uid = null
  }
  let chosen = null
  if (uid) {
    const byHash = path.join(lmdbRoot, 'accounts', hashAccountId(uid))
    hostDbg('当前账号 uid 存在，hash =', hashAccountId(uid), '，账号目录 data.mdb 存在 =', fs.existsSync(path.join(byHash, 'data.mdb')))
    if (fs.existsSync(path.join(byHash, 'data.mdb'))) chosen = byHash
  }
  if (!chosen) chosen = path.join(lmdbRoot, 'accounts', 'default')
  hostDbg('resolveAccountDbPath 结果:', chosen, 'data.mdb 存在 =', fs.existsSync(path.join(chosen, 'data.mdb')))
  return chosen
}

/** 单次提取的附件总字节上限（备忘快贴单图 ≤10MB；防极端数据把渲染进程撑爆）。 */
const HOST_DUMP_MAX_ATTACHMENT_BYTES = 128 * 1024 * 1024

/**
 * 只读提取一个插件在宿主数据库里的全部文档与附件。
 * 返回 { account, docs, attachments, truncated }：
 * - docs: [{ id, doc }]，id 为去掉 PLUGIN/<name>/ 前缀后的 key，doc 为解析后的文档体
 *   （已剔除墓碑 _deleted 与坏文档）；
 * - attachments: [{ id, mime, bytes }]，id 为去掉前缀后的附件文档 key，mime 来自附件
 *   元数据（缺失为空串，渲染层按魔数兜底嗅探）；超过总字节上限后停止收集并置 truncated。
 * 找不到宿主 lmdb 模块 / 数据目录，或打开数据库失败时抛带中文信息的 Error。
 */
function readHostPluginData(pluginName) {
  hostDbg('===== readHostPluginData 开始, pluginName =', pluginName, '=====')
  assertPluginName(pluginName)
  const openLmdb = loadHostLmdb()
  if (!openLmdb) {
    hostDbg('抛错：无法加载宿主数据模块（loadHostLmdb 返回 null，原因见上方日志）')
    throw new Error('无法加载宿主数据模块（需要在已安装的 ZTools 中运行）')
  }
  const root = findZtoolsRoot()
  if (!root) {
    hostDbg('抛错：未找到 ZTools 本地数据目录，候选 =', ztoolsRootCandidates())
    throw new Error('未找到 ZTools 本地数据目录')
  }
  const dbPath = resolveAccountDbPath(openLmdb, root)
  let env
  try {
    env = openLmdb({ path: dbPath, readOnly: true, maxDbs: 6, compression: false })
    hostDbg('打开数据成功:', dbPath)
  } catch (e) {
    hostDbg('抛错：打开数据库失败:', dbPath, e)
    throw new Error(`打开 ZTools 数据库失败：${e instanceof Error ? e.message : String(e)}`)
  }
  try {
    const prefix = `PLUGIN/${pluginName}/`
    hostDbg('扫描文档前缀:', prefix)
    const docs = []
    let badDocs = 0
    try {
      const main = env.openDB({ name: 'main', encoding: 'string' })
      for (const { key, value } of main.getRange({ start: prefix })) {
        if (!key.startsWith(prefix)) break
        let doc
        try {
          doc = JSON.parse(typeof value === 'string' ? value : Buffer.from(value).toString('utf8'))
        } catch (_) {
          badDocs += 1
          continue // 坏文档跳过，不拖垮整体导入
        }
        if (!doc || doc._deleted) continue
        docs.push({ id: key.slice(prefix.length), doc })
      }
      hostDbg('文档扫描完成: docs =', docs.length, '坏文档(解析失败跳过) =', badDocs)
    } catch (e) {
      hostDbg('main 库读取失败（视为无文档）:', e)
    }
    const attachments = []
    let truncated = false
    let totalBytes = 0
    try {
      const att = env.openDB({ name: 'attachment', encoding: 'binary' })
      const attPrefix = `attachment:${prefix}`
      for (const { key, value } of att.getRange({ start: attPrefix })) {
        if (!key.startsWith(attPrefix)) break
        const buf = Buffer.from(value)
        if (totalBytes + buf.length > HOST_DUMP_MAX_ATTACHMENT_BYTES) {
          truncated = true
          hostDbg('附件总字节超过上限，停止收集，truncated = true')
          break
        }
        const id = key.slice(attPrefix.length)
        let mime = ''
        try {
          const extRaw = att.get(`attachment-ext:${id}`)
          if (extRaw !== undefined) {
            const meta = JSON.parse(typeof extRaw === 'string' ? extRaw : Buffer.from(extRaw).toString('utf8'))
            if (meta && typeof meta.type === 'string') mime = meta.type
          }
        } catch (_) {
          /* 元数据缺失时渲染层按魔数嗅探 */
        }
        attachments.push({ id, mime, bytes: new Uint8Array(buf) })
        totalBytes += buf.length
      }
      hostDbg('附件扫描完成: attachments =', attachments.length, 'totalBytes =', totalBytes)
    } catch (e) {
      hostDbg('attachment 库读取失败（视为无附件）:', e)
    }
    hostDbg('===== readHostPluginData 完成 =====')
    return { account: path.basename(dbPath), docs, attachments, truncated }
  } finally {
    try {
      env.close()
    } catch (_) {
      /* 关闭失败忽略 */
    }
  }
}

if (typeof window !== 'undefined') {
  window.snapMemoFs = {
    readTextFile,
    writeTextFile,
    readClipboardText,
    readClipboardImage,
    readImageFile,
    writeTempImage,
    writeStoredImage,
    readStoredImage,
    removeStoredImage,
    listStoredImages,
    ensureFontFiles,
    addrModelStatus,
    addrModelDownload,
    addrModelCancel,
    addrModelRemove,
    addrModelExtract,
    ghProxyHosts: () => GH_PROXY_HOSTS.slice(),
    readHostPluginData
  }
  // 诊断辅助（排查宿主数据提取用）：DevTools 控制台可直接调用。
  // - __snapMemoDumpLogs()：打印并返回全部 hostdata 诊断日志（含 DevTools 打开前的历史）；
  // - __snapMemoProbeHost()：只读快速探测 lmdb 模块与数据目录，不读取业务数据。
  window.__snapMemoDumpLogs = function () {
    for (const line of hostDbgLines) console.info(HOSTDBG_TAG, line)
    return hostDbgLines.slice()
  }
  window.__snapMemoProbeHost = function () {
    const openLmdb = loadHostLmdb()
    const root = openLmdb ? findZtoolsRoot() : null
    const dbPath = openLmdb && root ? resolveAccountDbPath(openLmdb, root) : null
    const summary = { lmdbLoaded: Boolean(openLmdb), resourcesPath: process.resourcesPath || null, root, dbPath }
    hostDbg('__snapMemoProbeHost 结果:', summary)
    return summary
  }
}

module.exports = {
  readTextFile,
  writeTextFile,
  readClipboardText,
  readClipboardImage,
  readImageFile,
  writeTempImage,
  writeStoredImage,
  readStoredImage,
  removeStoredImage,
  listStoredImages,
  ensureFontFiles,
  addrModelStatus,
  addrModelDownload,
  addrModelCancel,
  addrModelRemove,
  addrModelExtract,
  readHostPluginData
}
