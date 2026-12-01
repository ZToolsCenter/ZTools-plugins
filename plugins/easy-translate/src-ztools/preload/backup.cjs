'use strict'

const crypto = require('node:crypto')

const marker = Buffer.from('Salted__')

function deriveLegacyKey(password, salt) {
  if (typeof password !== 'string' || password.length > 256) throw new Error('备份密码长度超出限制')
  let material = Buffer.alloc(0)
  let previous = Buffer.alloc(0)
  // The original build encodes a CryptoJS password-based cipher in OpenSSL format.
  while (material.length < 48) {
    previous = crypto.createHash('md5').update(previous).update(password).update(salt).digest()
    material = Buffer.concat([material, previous])
  }
  return [material.subarray(0, 32), material.subarray(32, 48)]
}

function exportBackup(config, password = '') {
  const json = JSON.stringify(config)
  if (!json || Buffer.byteLength(json) > 192000) throw new Error('配置信息超出备份大小限制')
  const salt = crypto.randomBytes(8)
  const cipher = crypto.createCipheriv('aes-256-cbc', ...deriveLegacyKey(password, salt))
  return Buffer.concat([marker, salt, cipher.update(json, 'utf8'), cipher.final()]).toString('base64')
}

function importBackup(text, password = '') {
  if (typeof text !== 'string' || text.length > 262144) throw new Error('请输入有效的备份内容')
  try {
    const payload = Buffer.from(text.trim(), 'base64')
    if (!payload.subarray(0, 8).equals(marker) || payload.length <= 16) throw new Error('未知的备份格式')
    const decipher = crypto.createDecipheriv('aes-256-cbc', ...deriveLegacyKey(password, payload.subarray(8, 16)))
    const config = JSON.parse(Buffer.concat([decipher.update(payload.subarray(16)), decipher.final()]).toString('utf8'))
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('无效的备份内容')
    return config
  } catch {
    throw new Error('无法导入备份，请检查备份内容和密码')
  }
}

module.exports = { exportBackup, importBackup }
