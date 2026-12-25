// 文件类型判定：扩展名 + 文件头魔数。
const fs = require('node:fs')
const path = require('node:path')

class UnsupportedError extends Error {
  constructor(message) {
    super(message)
    this.code = 'UNSUPPORTED'
  }
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.gif', '.tif', '.tiff'])
const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.wmv', '.ts', '.m4v', '.mpg', '.mpeg', '.3gp'])
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.wma', '.amr', '.opus', '.aiff', '.aif'])
const DOC_EXTS = new Set([
  '.doc', '.docx', '.docm', '.dotx', '.dotm', '.ppt', '.pptx', '.pptm', '.ppsx', '.potx',
  '.xls', '.xlsx', '.xlsm', '.xltx', '.xltm', '.odt', '.ods', '.odp', '.rtf', '.epub', '.csv', '.pdf'
])
const TEXT_EXTS = new Set([
  '.txt', '.text', '.md', '.markdown', '.json', '.jsonc', '.xml', '.yaml', '.yml', '.log',
  '.ini', '.toml', '.conf', '.cfg', '.properties', '.tsv', '.html', '.htm', '.css', '.scss',
  '.less', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.vue', '.py', '.java', '.kt', '.go',
  '.rs', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.rb', '.swift', '.sql', '.sh', '.bash',
  '.zsh', '.bat', '.cmd', '.ps1', '.tex', '.srt', '.vtt', '.ass', '.lrc', '.env', '.gitignore',
  '.editorconfig', '.dockerfile'
])

function startsWith(buf, bytes, offset = 0) {
  if (buf.length < offset + bytes.length) return false
  for (let i = 0; i < bytes.length; i++) {
    if (buf[offset + i] !== bytes[i]) return false
  }
  return true
}

function ascii(buf, offset, text) {
  return startsWith(buf, Buffer.from(text, 'ascii'), offset)
}

function sniffImage(head) {
  return (
    startsWith(head, [0x89, 0x50, 0x4e, 0x47]) || // PNG
    startsWith(head, [0xff, 0xd8, 0xff]) || // JPEG
    ascii(head, 0, 'GIF87a') ||
    ascii(head, 0, 'GIF89a') ||
    (ascii(head, 0, 'BM') && head.length > 26 && head[6] === 0 && head[7] === 0) ||
    (ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP')) ||
    startsWith(head, [0x49, 0x49, 0x2a, 0x00]) || // TIFF LE
    startsWith(head, [0x4d, 0x4d, 0x00, 0x2a]) // TIFF BE
  )
}

function looksLikeText(head) {
  if (head.length === 0) return false
  let suspicious = 0
  let printable = 0
  for (let i = 0; i < head.length; i++) {
    const b = head[i]
    if (b === 0) return false
    if (b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0c || b === 0x1b) {
      printable++
    } else if (b >= 0x20 && b !== 0x7f) {
      printable++
    } else if (b >= 0x80) {
      // UTF-8 多字节或非 ASCII 文本，按中性处理
      printable++
    } else {
      suspicious++
    }
  }
  return printable / head.length >= 0.9 && suspicious / head.length < 0.05
}

/**
 * @returns {{kind:'image'|'audio'|'video'|'doc'|'pdf'|'text'|'binary', size:number, ext:string}}
 */
function inspect(filePath) {
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch (err) {
    throw new UnsupportedError(`无法读取文件：${err.message}`)
  }
  if (stat.isDirectory()) throw new UnsupportedError('这是一个文件夹，请选择单个文件')
  if (!stat.isFile()) throw new UnsupportedError('不支持的路径类型')
  if (stat.size === 0) throw new UnsupportedError('文件是空的（0 字节）')

  const ext = path.extname(filePath).toLowerCase()
  const head = Buffer.alloc(Math.min(8192, stat.size))
  const fd = fs.openSync(filePath, 'r')
  try {
    fs.readSync(fd, head, 0, head.length, 0)
  } finally {
    fs.closeSync(fd)
  }

  let kind
  if (sniffImage(head) || IMAGE_EXTS.has(ext)) kind = 'image'
  else if (ascii(head, 0, '%PDF-')) kind = 'pdf'
  else if (ext === '.ts' && looksLikeText(head)) kind = 'text' // TypeScript 源码与 MPEG-TS 同名，按内容区分
  else if (VIDEO_EXTS.has(ext)) kind = 'video'
  else if (AUDIO_EXTS.has(ext)) kind = 'audio'
  else if (DOC_EXTS.has(ext)) kind = 'doc'
  else if (TEXT_EXTS.has(ext)) kind = 'text'
  else if (looksLikeText(head)) kind = 'text'
  else if (
    // 常见音视频容器魔数（扩展名缺失/不对时）
    ascii(head, 4, 'ftyp') ||
    startsWith(head, [0x1a, 0x45, 0xdf, 0xa3]) ||
    ascii(head, 0, 'RIFF') && ascii(head, 8, 'WAVE') ||
    ascii(head, 0, 'ID3') ||
    ascii(head, 0, 'fLaC') ||
    ascii(head, 0, 'OggS')
  ) {
    kind = AUDIO_EXTS.has(ext) ? 'audio' : 'video'
    if (ascii(head, 0, 'RIFF') && ascii(head, 8, 'WAVE')) kind = 'audio'
    if (ascii(head, 0, 'ID3') || ascii(head, 0, 'fLaC') || ascii(head, 0, 'OggS')) kind = 'audio'
  } else if (
    // 无扩展名但其实是文档容器
    startsWith(head, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) ||
    ascii(head, 0, '{\\rtf')
  ) {
    kind = 'doc'
  } else {
    kind = 'binary'
  }

  return { kind, size: stat.size, ext }
}

module.exports = { inspect, UnsupportedError, looksLikeText }
