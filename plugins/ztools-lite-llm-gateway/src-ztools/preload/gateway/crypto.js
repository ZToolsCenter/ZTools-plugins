'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const SECRET_PREFIX = 'v1:'

/**
 * Load the gateway's local AES-256-GCM master key, creating it on first run.
 * Falls back to an ephemeral key when persistence is unavailable.
 */
function loadOrCreateMasterKey(dataDir, persist) {
  if (persist && dataDir) {
    try {
      fs.mkdirSync(dataDir, { recursive: true })
      const keyPath = path.join(dataDir, 'master.key')
      if (fs.existsSync(keyPath)) {
        const raw = fs.readFileSync(keyPath, 'utf8').trim()
        const buf = Buffer.from(raw, 'hex')
        if (buf.length === 32) return buf
      }
      const key = crypto.randomBytes(32)
      fs.writeFileSync(keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 })
      return key
    } catch (err) {
      console.warn('[lite-llm-gateway] 无法持久化主密钥，本次会话使用临时密钥:', err && err.message)
    }
  }
  return crypto.randomBytes(32)
}

function encryptSecret(plain, key) {
  const text = plain == null ? '' : String(plain)
  if (!text) return ''
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return SECRET_PREFIX + Buffer.concat([iv, tag, ciphertext]).toString('base64')
}

function decryptSecret(value, key) {
  if (!value) return ''
  const str = String(value)
  // Legacy plaintext values are tolerated so configs remain readable.
  if (!str.startsWith(SECRET_PREFIX)) return str
  const raw = Buffer.from(str.slice(SECRET_PREFIX.length), 'base64')
  if (raw.length < 28) throw new Error('invalid ciphertext')
  const iv = raw.subarray(0, 12)
  const tag = raw.subarray(12, 28)
  const ciphertext = raw.subarray(28)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

function maskSecret(secret) {
  const text = secret == null ? '' : String(secret)
  if (!text) return ''
  if (text.length <= 4) return '••••'
  if (text.length <= 10) return '••••' + text.slice(-2)
  return '••••••••' + text.slice(-4)
}

function hashApiKey(secret) {
  return crypto.createHash('sha256').update(String(secret), 'utf8').digest('hex')
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  if (a.length !== b.length) return false
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  } catch {
    return false
  }
}

function newId(prefix) {
  return (prefix ? prefix + '_' : '') + crypto.randomUUID()
}

function generateApiKey() {
  return 'sk-lgw-' + crypto.randomBytes(18).toString('hex')
}

function randomToken(bytes) {
  return crypto.randomBytes(bytes).toString('hex')
}

module.exports = {
  loadOrCreateMasterKey,
  encryptSecret,
  decryptSecret,
  maskSecret,
  hashApiKey,
  safeEqualHex,
  newId,
  generateApiKey,
  randomToken,
}
