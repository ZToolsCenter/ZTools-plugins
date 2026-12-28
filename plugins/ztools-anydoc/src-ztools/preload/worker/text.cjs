// 纯文本读取（编码兜底）与二进制可读字符串抽取。
const fs = require('node:fs')

const MAX_TEXT_BYTES = 20 * 1024 * 1024
const MAX_STRINGS_BYTES = 16 * 1024 * 1024
const MAX_STRINGS_OUTPUT = 64 * 1024

function decodeBuffer(buf, truncated) {
  // 截断可能把多字节字符切在中间，去掉尾部最多 3 个不完整字节
  let data = buf
  if (truncated) {
    let cut = 0
    while (cut < 3 && data.length - cut > 0) {
      const b = data[data.length - 1 - cut]
      if ((b & 0xc0) === 0x80) cut++
      else break
    }
    if (cut > 0) data = data.subarray(0, data.length - cut)
  }

  if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    return { text: data.subarray(3).toString('utf8'), encoding: 'utf-8' }
  }
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    return { text: data.subarray(2).toString('utf16le'), encoding: 'utf-16le' }
  }
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    const swapped = Buffer.from(data.subarray(2))
    swapped.swap16()
    return { text: swapped.toString('utf16le'), encoding: 'utf-16be' }
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    return { text, encoding: 'utf-8' }
  } catch {
    const iconv = require('iconv-lite')
    return { text: iconv.decode(data, 'gb18030'), encoding: 'gb18030' }
  }
}

function readText(filePath) {
  const size = fs.statSync(filePath).size
  const truncated = size > MAX_TEXT_BYTES
  const length = Math.min(size, MAX_TEXT_BYTES)
  const buf = Buffer.alloc(length)
  const fd = fs.openSync(filePath, 'r')
  try {
    fs.readSync(fd, buf, 0, length, 0)
  } finally {
    fs.closeSync(fd)
  }
  const { text, encoding } = decodeBuffer(buf, truncated)
  return { text, encoding, truncated }
}

function extractStrings(filePath) {
  const size = fs.statSync(filePath).size
  const length = Math.min(size, MAX_STRINGS_BYTES)
  const buf = Buffer.alloc(length)
  const fd = fs.openSync(filePath, 'r')
  try {
    fs.readSync(fd, buf, 0, length, 0)
  } finally {
    fs.closeSync(fd)
  }

  const out = []
  let outBytes = 0
  let start = -1
  const flush = (end) => {
    if (start < 0) return
    const len = end - start
    if (len >= 4) {
      const s = buf.toString('latin1', start, end)
      if (outBytes + s.length + 1 > MAX_STRINGS_OUTPUT) return false
      out.push(s)
      outBytes += s.length + 1
    }
    start = -1
    return true
  }
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]
    const printable = (b >= 0x20 && b <= 0x7e) || b === 0x09
    if (printable) {
      if (start < 0) start = i
    } else if (flush(i) === false) {
      break
    }
  }
  flush(buf.length)
  const text = out.join('\n')
  return {
    text,
    truncated: size > length || outBytes >= MAX_STRINGS_OUTPUT
  }
}

module.exports = { readText, extractStrings, MAX_TEXT_BYTES }
