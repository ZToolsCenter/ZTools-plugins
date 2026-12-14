function sniffImageMime(buf, text) {
  const len = buf.length
  if (len >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png'
  }
  if (len >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (len >= 6 && (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a')) {
    return 'image/gif'
  }
  if (len >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  if (len >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  if (len >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) {
    return 'image/x-icon'
  }
  if (len >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12)
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
  }
  const head = text.slice(0, 1024).replace(/^﻿/, '').trimStart().toLowerCase()
  if (head.startsWith('<svg') || head.includes('<svg')) return 'image/svg+xml'
  return ''
}

// 二进制安全结果：base64 便于渲染预览，text/isText 用于区分可读文本。
function describeBytes(buf, declaredMime = '') {
  const text = buf.toString('utf-8')
  const isText = Buffer.from(text, 'utf-8').equals(buf)
  const declared = String(declaredMime).toLowerCase()
  const mime = sniffImageMime(buf, text) ||
    (declared.startsWith('image/') ? declared : '')
  return {
    base64: buf.toString('base64'),
    mime,
    size: buf.length,
    text: isText ? text : '',
    isText,
    isImage: mime.startsWith('image/')
  }
}

function bufferFromBase64(raw) {
  const s = String(raw ?? '').replace(/\s+/g, '')
  if (!s) return Buffer.alloc(0)
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 !== 0) return null
  const buf = Buffer.from(s, 'base64')
  if (buf.toString('base64').replace(/=+$/, '') !== s.replace(/=+$/, '')) return null
  return buf
}

module.exports = { sniffImageMime, describeBytes, bufferFromBase64 }
