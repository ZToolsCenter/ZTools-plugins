const { ok, fail, tryCrypt } = require('./envelope')
const { bufferFromBase64, describeBytes } = require('./byte-utils')

function encodeBuffer(buf, stripPadding) {
  let b64 = buf.toString('base64')
  b64 = b64.replace(/\+/g, '-').replace(/\//g, '_')
  if (stripPadding) {
    b64 = b64.replace(/=+$/, '')
  }
  return b64
}

function decodeBuffer(input) {
  let b64 = String(input).trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null
  const pad = b64.length % 4
  if (pad) {
    b64 += '='.repeat(4 - pad)
  }
  return Buffer.from(b64, 'base64')
}

function urlSafeBase64Encode({ input, stripPadding }) {
  return tryCrypt(() => ok(encodeBuffer(Buffer.from(String(input), 'utf-8'), stripPadding)))
}

function urlSafeBase64Decode({ input }) {
  return tryCrypt(() => {
    const buf = decodeBuffer(input)
    if (!buf) return fail('Safe Base64 字符无效')
    return ok(buf.toString('utf-8'))
  })
}

function urlSafeBase64EncodeBytes({ base64, stripPadding }) {
  return tryCrypt(() => {
    const buf = bufferFromBase64(base64)
    if (!buf) return fail('原始字节无效，无法编码')
    return ok(encodeBuffer(buf, stripPadding))
  })
}

function urlSafeBase64DecodeBytes({ input }) {
  return tryCrypt(() => {
    const buf = decodeBuffer(input)
    if (!buf) return fail('Safe Base64 字符无效')
    return ok(describeBytes(buf))
  })
}

module.exports = {
  urlSafeBase64Encode,
  urlSafeBase64Decode,
  urlSafeBase64EncodeBytes,
  urlSafeBase64DecodeBytes
}
