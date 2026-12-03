'use strict'

/**
 * 纯函数集合：链接识别、文件名推断、IDM 参数构造。
 *
 * 本文件不依赖 electron / fs / child_process，也不做任何 IO，
 * 因此可以在 Node 里直接跑单元测试（见 test/url-parse.test.js）。
 */

/**
 * 从一段文本中抓出第一个 http(s) 链接。
 *
 * 排除空白、引号、尖括号、反引号，以及中日韩标点/全角符号/弯引号/破折号，
 * 这样「https://a.com/x.zip，谢谢」只会取到链接本身。
 * 中文汉字（\u4e00-\u9fff）不排除，因为有些站点的链接里直接含中文。
 */
const URL_PATTERN = /https?:\/\/[^\s"'<>`\u3000-\u303f\uff00-\uffef\u2018\u2019\u201c\u201d\u2013\u2014]+/i

/** 文件名主体最大长度（含扩展名），超过后截断 */
const MAX_FILE_NAME_LENGTH = 120

/** Windows 文件名非法字符 */
const ILLEGAL_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g

/** Windows 保留设备名 */
const RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9'
])

/** content-type 到扩展名的常见映射，仅用于界面提示 */
const CONTENT_TYPE_EXT = {
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/x-rar-compressed': 'rar',
  'application/vnd.rar': 'rar',
  'application/x-7z-compressed': '7z',
  'application/pdf': 'pdf',
  'application/json': 'json',
  'application/xml': 'xml',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/octet-stream': '',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'text/html': 'html',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
  'video/x-matroska': 'mkv'
}

/**
 * 去掉粘贴文本尾部常见的标点（中英文句号、逗号、引号、括号等）。
 * 只有括号不配对时才去掉右括号，避免破坏 wikipedia/xxx_(yyy) 这类链接。
 * @param {string} url 原始链接
 * @returns {string} 清理后的链接
 */
function trimUrlTail(url) {
  let result = String(url || '')
  const trailingPunctuation =
    /[.,;:!?'"\u3002\uff0c\uff1b\uff1a\uff01\uff1f\u3001\u3010\u3011\u300a\u300b\u300c\u300d\u2018\u2019\u201c\u201d]+$/
  result = result.replace(trailingPunctuation, '')
  // 全角括号和半角括号分别判断配对
  const bracketPairs = [
    { close: ')', open: '(' },
    { close: '\uff09', open: '\uff08' },
    { close: ']', open: '[' },
    { close: '\u3011', open: '\u3010' }
  ]
  for (const pair of bracketPairs) {
    while (result.endsWith(pair.close)) {
      const open = result.split(pair.open).length - 1
      const close = result.split(pair.close).length - 1
      if (close > open) {
        result = result.slice(0, -1)
      } else {
        break
      }
    }
  }
  return result
}

/**
 * 从用户输入（可能是一整段文字）里提取第一个 http(s) 链接。
 * @param {unknown} input 用户输入
 * @returns {string} 链接，没有则返回空串
 */
function extractUrl(input) {
  if (typeof input !== 'string') return ''
  const match = input.match(URL_PATTERN)
  if (!match) return ''
  return trimUrlTail(match[0])
}

/**
 * 校验并规范化链接。
 *
 * 无论输入是纯链接还是一整段文字，都先走 extractUrl 截取，
 * 这样「https://a.com/x.zip，谢谢」里的中文标点不会被编码进 URL。
 *
 * @param {unknown} input 用户输入或单个链接
 * @returns {{ ok: boolean, url: string, reason?: string }}
 */
function parseDownloadUrl(input) {
  const candidate = extractUrl(typeof input === 'string' ? input : '')

  if (!candidate) {
    return { ok: false, url: '', reason: '没有找到 http/https 链接' }
  }

  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    return { ok: false, url: '', reason: '链接格式不正确' }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, url: '', reason: '只支持 http / https 链接' }
  }
  if (!parsed.hostname) {
    return { ok: false, url: '', reason: '链接缺少域名' }
  }

  return { ok: true, url: parsed.href }
}

/**
 * 安全解码 URI 片段，失败时原样返回。
 * @param {string} value 待解码文本
 * @returns {string}
 */
function decodeSafe(value) {
  const text = String(value || '')
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * 把任意字符串清理成 Windows 可用的文件名。
 * @param {string} name 原始名称
 * @returns {string} 清理后的名称（可能为空串）
 */
function sanitizeFileName(name) {
  let result = String(name || '')
    .replace(ILLEGAL_CHARS, '_')
    .replace(/\s+/g, ' ')
    .trim()

  // Windows 不允许文件名以点或空格结尾
  result = result.replace(/[. ]+$/, '')

  if (!result) return ''

  const base = result.split('.')[0].toLowerCase()
  if (RESERVED_NAMES.has(base)) {
    result = '_' + result
  }

  return result
}

/**
 * 拆分文件名与扩展名。
 * @param {string} fileName 文件名
 * @returns {{ base: string, ext: string }}
 */
function splitExtension(fileName) {
  const text = String(fileName || '')
  const index = text.lastIndexOf('.')
  if (index <= 0 || index === text.length - 1) {
    return { base: text, ext: '' }
  }
  const ext = text.slice(index + 1)
  // 扩展名过长基本不是真扩展名（如 a.b.c.d 里的长串）
  if (ext.length > 12 || !/^[A-Za-z0-9]+$/.test(ext)) {
    return { base: text, ext: '' }
  }
  return { base: text.slice(0, index), ext }
}

/**
 * 截断文件名，保留扩展名。
 * @param {string} fileName 文件名
 * @param {number} [maxLength] 最大长度
 * @returns {string}
 */
function truncateFileName(fileName, maxLength = MAX_FILE_NAME_LENGTH) {
  const text = String(fileName || '')
  if (text.length <= maxLength) return text

  const { base, ext } = splitExtension(text)
  const suffix = ext ? '.' + ext : ''
  const room = maxLength - suffix.length
  if (room <= 0) {
    return text.slice(0, maxLength)
  }
  return base.slice(0, room) + suffix
}

/**
 * 从 content-disposition 头里取文件名。
 * @param {string} header content-disposition 值
 * @returns {string} 文件名，取不到返回空串
 */
function fileNameFromContentDisposition(header) {
  const text = String(header || '')
  if (!text) return ''

  // filename*=UTF-8''xxx 优先
  const extended = text.match(/filename\*\s*=\s*([^;]+)/i)
  if (extended) {
    let value = extended[1].trim()
    const parts = value.split("''")
    if (parts.length === 2) {
      value = parts[1]
    } else {
      value = value.replace(/^[^']*'[^']*'/, '')
    }
    const decoded = decodeSafe(value.replace(/^"|"$/g, ''))
    const cleaned = sanitizeFileName(decoded)
    if (cleaned) return cleaned
  }

  const plain = text.match(/filename\s*=\s*([^;]+)/i)
  if (plain) {
    const decoded = decodeSafe(plain[1].trim().replace(/^"|"$/g, ''))
    const cleaned = sanitizeFileName(decoded)
    if (cleaned) return cleaned
  }

  return ''
}

/**
 * 从链接里推断文件名。
 *
 * 路径最后一段优先；但如果路径末段没有扩展名（如 /download?filename=setup.exe），
 * 而查询参数里给出了带扩展名的文件名，则采用查询参数里的名字。
 *
 * @param {string} url 已校验的链接
 * @returns {{ fileName: string, source: 'path' | 'query' | 'none' }}
 */
function fileNameFromUrl(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return { fileName: '', source: 'none' }
  }

  let pathName = ''
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length > 0) {
    const raw = decodeSafe(segments[segments.length - 1])
    pathName = sanitizeFileName(raw)
  }

  // 路径末段已经是像样的文件名，直接用它
  if (pathName && looksLikeFileName(pathName)) {
    return { fileName: truncateFileName(pathName), source: 'path' }
  }

  // 有些下载站把文件名放在查询参数里
  for (const key of ['filename', 'file', 'name', 'download', 'fname']) {
    const value = parsed.searchParams.get(key)
    if (!value) continue
    const cleaned = sanitizeFileName(decodeSafe(value))
    if (cleaned && looksLikeFileName(cleaned)) {
      return { fileName: truncateFileName(cleaned), source: 'query' }
    }
  }

  if (pathName) {
    return { fileName: truncateFileName(pathName), source: 'path' }
  }

  return { fileName: '', source: 'none' }
}

/**
 * 根据 content-type 猜扩展名。
 * @param {string} contentType content-type 头
 * @returns {string} 扩展名（不含点），猜不到返回空串
 */
function extensionFromContentType(contentType) {
  const value = String(contentType || '').split(';')[0].trim().toLowerCase()
  if (!value) return ''
  if (Object.prototype.hasOwnProperty.call(CONTENT_TYPE_EXT, value)) {
    return CONTENT_TYPE_EXT[value]
  }
  return ''
}

/**
 * 生成默认文件名（时间戳），不猜扩展名。
 * @param {Date} [now] 当前时间
 * @returns {string}
 */
function buildTimestampFileName(now = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate())
  ].join('') + '_' + [pad(now.getHours()), pad(now.getMinutes()), pad(now.getSeconds())].join('')
  return 'download_' + stamp
}

/**
 * 判断名称是否看起来像文件名（有扩展名）。
 * @param {string} name 名称
 * @returns {boolean}
 */
function looksLikeFileName(name) {
  const { base, ext } = splitExtension(String(name || ''))
  return Boolean(base) && Boolean(ext)
}

/**
 * 构造 IDMan.exe 的参数数组。
 *
 * 参考 IDM 官方命令行：IDMan.exe /d URL [/p 目录] [/f 文件名] [/q] [/h] [/n] [/a]
 * 这里固定加 /n（静默），不传 /q（不关闭用户的 IDM）。
 *
 * @param {{ url: string, saveDir?: string, fileName?: string, queueOnly?: boolean }} options 参数
 * @returns {string[]} argv 数组（不含可执行文件本身）
 * @throws {TypeError} url 为空时抛出
 */
function buildIdmArgs(options = {}) {
  const url = String(options.url || '')
  if (!url) {
    throw new TypeError('buildIdmArgs: url 不能为空')
  }

  const args = ['/d', url]

  const saveDir = String(options.saveDir || '').trim().replace(/\//g, '\\')
  if (saveDir) {
    // 去掉末尾反斜杠，但保留盘符根 D:\
    const normalized = saveDir.length > 3 ? saveDir.replace(/\\+$/, '') : saveDir
    args.push('/p', normalized)
  }

  const fileName = String(options.fileName || '').trim()
  if (fileName) {
    args.push('/f', fileName)
  }

  args.push('/n')

  if (options.queueOnly) {
    args.push('/a')
  }

  return args
}

module.exports = {
  MAX_FILE_NAME_LENGTH,
  URL_PATTERN,
  extractUrl,
  parseDownloadUrl,
  trimUrlTail,
  decodeSafe,
  sanitizeFileName,
  splitExtension,
  truncateFileName,
  fileNameFromContentDisposition,
  fileNameFromUrl,
  extensionFromContentType,
  buildTimestampFileName,
  looksLikeFileName,
  buildIdmArgs
}
