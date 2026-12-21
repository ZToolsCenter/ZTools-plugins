const { ok, fail, tryCrypt } = require('./envelope')
const { bufferFromBase64, describeBytes } = require('./byte-utils')

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const PAD_CHAR = '='

function encodeBuffer(buf, padding) {
  if (buf.length === 0) return ''
  let bits = 0
  let value = 0
  let output = ''
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i]
    bits += 8
    while (bits >= 5) {
      bits -= 5
      output += ALPHABET[(value >>> bits) & 0x1F]
    }
  }
  if (bits > 0) {
    output += ALPHABET[(value << (5 - bits)) & 0x1F]
  }
  // Default: apply RFC 4648 padding unless explicitly disabled
  if (padding !== false) {
    while (output.length % 8 !== 0) {
      output += PAD_CHAR
    }
  }
  return output
}

function decodeBuffer(input) {
  const str = String(input).replace(/=+$/, '').toUpperCase().replace(/\s+/g, '')
  if (!str) return Buffer.alloc(0)
  if (!/^[A-Z2-7]+$/.test(str)) return null
  const decodeMap = {}
  for (let i = 0; i < ALPHABET.length; i++) {
    decodeMap[ALPHABET[i]] = i
  }
  let bits = 0
  let value = 0
  const bytes = []
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (decodeMap[ch] === undefined) continue
    value = (value << 5) | decodeMap[ch]
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >>> bits) & 0xFF)
    }
  }
  return Buffer.from(bytes)
}

function base32Encode({ input, padding }) {
  return tryCrypt(() => ok(encodeBuffer(Buffer.from(String(input), 'utf-8'), padding)))
}

function base32Decode({ input }) {
  return tryCrypt(() => {
    const buf = decodeBuffer(input)
    if (!buf) return fail('Base32 字符无效')
    return ok(buf.toString('utf-8'))
  })
}

function base32EncodeBytes({ base64, padding }) {
  return tryCrypt(() => {
    const buf = bufferFromBase64(base64)
    if (!buf) return fail('原始字节无效，无法编码')
    return ok(encodeBuffer(buf, padding))
  })
}

function base32DecodeBytes({ input }) {
  return tryCrypt(() => {
    const buf = decodeBuffer(input)
    if (!buf) return fail('Base32 字符无效')
    return ok(describeBytes(buf))
  })
}

module.exports = { base32Encode, base32Decode, base32EncodeBytes, base32DecodeBytes }
