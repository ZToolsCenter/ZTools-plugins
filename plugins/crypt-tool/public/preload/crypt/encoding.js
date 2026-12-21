const { ok, fail, tryCrypt } = require('./envelope')
const { describeBytes, bufferFromBase64 } = require('./byte-utils')

const BASE64_BODY_RE = /^[A-Za-z0-9+/]*={0,2}$/

// 解析纯 Base64 或 data:...;base64, 数据 URI，返回规范化前的字符与声明的 MIME。
function parseBase64Source(raw) {
  let s = String(raw).trim()
  let declaredMime = ''
  if (/^data:/i.test(s)) {
    const comma = s.indexOf(',')
    if (comma === -1) return null
    const header = s.slice(5, comma).toLowerCase()
    const parts = header.split(';')
    if (!parts.includes('base64')) return null
    declaredMime = parts[0] || ''
    s = s.slice(comma + 1)
  }
  s = s.replace(/\s+/g, '')
  return { body: s, declaredMime }
}

function decodeBase64Body(body) {
  if (!BASE64_BODY_RE.test(body) || body.length % 4 !== 0) return null
  const buf = Buffer.from(body, 'base64')
  if (buf.toString('base64').replace(/=+$/, '') !== body.replace(/=+$/, '')) return null
  return buf
}

const base64 = {
  encode(input) {
    return tryCrypt(() => ok(Buffer.from(String(input), 'utf-8').toString('base64')))
  },
  encodeBytes(base64) {
    return tryCrypt(() => {
      const buf = bufferFromBase64(base64)
      if (!buf) return fail('原始字节无效，无法编码')
      return ok(buf.toString('base64'))
    })
  },
  decode(input) {
    return tryCrypt(() => {
      const parsed = parseBase64Source(input)
      const buf = parsed && decodeBase64Body(parsed.body)
      if (!buf) return fail('Base64 格式无效，无法解码')
      return ok(buf.toString('utf-8'))
    })
  },
  // 二进制安全解码：同时返回图片 MIME、字节数与 UTF-8 文本可用性，供图片预览使用。
  decodeBytes(input) {
    return tryCrypt(() => {
      const parsed = parseBase64Source(input)
      const buf = parsed && decodeBase64Body(parsed.body)
      if (!buf) return fail('Base64 格式无效，无法解码')
      return ok(describeBytes(buf, parsed.declaredMime))
    })
  }
}

const hex = {
  encode(input) {
    return tryCrypt(() => ok(Buffer.from(String(input), 'utf-8').toString('hex')))
  },
  encodeBytes(base64) {
    return tryCrypt(() => ok(Buffer.from(String(base64), 'base64').toString('hex')))
  },
  decode(input) {
    return tryCrypt(() => {
      const s = String(input).trim().replace(/\s+/g, '')
      if (!/^[0-9a-fA-F]*$/.test(s) || s.length % 2 !== 0) {
        return fail('Hex 格式无效（需偶数位 0-9a-f）')
      }
      return ok(Buffer.from(s, 'hex').toString('utf-8'))
    })
  },
  decodeBytes(input) {
    return tryCrypt(() => {
      const s = String(input).trim().replace(/\s+/g, '')
      if (!/^[0-9a-fA-F]*$/.test(s) || s.length % 2 !== 0) {
        return fail('Hex 格式无效（需偶数位 0-9a-f）')
      }
      return ok(describeBytes(Buffer.from(s, 'hex')))
    })
  }
}

const url = {
  encode(input) {
    return tryCrypt(() => ok(encodeURIComponent(String(input))))
  },
  decode(input) {
    return tryCrypt(() => {
      try {
        return ok(decodeURIComponent(String(input)))
      } catch (e) {
        return fail('URL 编码无效，无法解码')
      }
    })
  }
}

module.exports = { base64, hex, url }
