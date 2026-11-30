'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

function createCredentialCodec(ztools, safeStorage) {
  function hasSystemStorage() {
    try {
      return Boolean(safeStorage?.isEncryptionAvailable() &&
        safeStorage.getSelectedStorageBackend?.() !== 'basic_text')
    } catch {
      return false
    }
  }

  function localKey(create) {
    const directory = ztools.getPath('pluginData')
    if (!directory || !path.isAbsolute(directory)) throw new Error('当前 ZTools 无法提供插件数据目录')
    const target = path.join(directory, 'credential-key-v1')
    try {
      const stat = fs.lstatSync(target)
      if (!stat.isFile() || stat.size !== 32) throw new Error('本机凭据密钥无效')
      return fs.readFileSync(target)
    } catch (error) {
      if (!create || error.code !== 'ENOENT') throw error
    }
    const key = crypto.randomBytes(32)
    const temporary = path.join(directory, '.credential-' + crypto.randomUUID())
    fs.writeFileSync(temporary, key, { mode: 0o600, flag: 'wx' })
    try {
      fs.linkSync(temporary, target)
      return key
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      return localKey(false)
    } finally {
      fs.unlinkSync(temporary)
    }
  }

  return {
    mode: () => hasSystemStorage() ? 'system' : 'local',
    seal(value) {
      const plain = JSON.stringify(value)
      if (hasSystemStorage()) return 'system:' + safeStorage.encryptString(plain).toString('base64')
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv('aes-256-gcm', localKey(true), iv)
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return 'local:' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
    },
    open(encoded) {
      try {
        const [mode, payload] = encoded.split(':')
        const bytes = Buffer.from(payload, 'base64')
        if (mode === 'system' && hasSystemStorage()) return JSON.parse(safeStorage.decryptString(bytes))
        if (mode === 'local') {
          const cipher = crypto.createDecipheriv('aes-256-gcm', localKey(false), bytes.subarray(0, 12))
          cipher.setAuthTag(bytes.subarray(12, 28))
          return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'))
        }
      } catch {
        throw new Error('无法解密已保存的访问密钥，请重新填写')
      }
      throw new Error('系统安全存储不可用，请重新填写访问密钥')
    },
  }
}

module.exports = { createCredentialCodec }
