'use strict'
/**
 * 配置与密码的导入 / 导出。
 *
 * 导出文件结构（UTF-8 文本）：
 *   ZCD-BACKUP/1
 *   {"format":"convenient-decompression-backup","version":1,"kdf":"scrypt","salt":...}
 *
 * 加密：AES-256-GCM，密钥用 scrypt(导出密码, 随机 salt) 派生；GCM 的 tag 同时充当
 * 「密码是否正确」的校验，密码错会直接报错而不是解出乱码。
 *
 * 导出内容里的密码是明文（放在加密载荷内部），因此换一台电脑也能导入：
 * 导入时会用本机 DPAPI 重新加密落盘，DPI 密文本身不跨机器。
 */

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const config = require('./config')
const secrets = require('./secrets')

const MAGIC = 'ZCD-BACKUP/1'
const BACKUP_FORMAT = 'convenient-decompression-backup'
const BACKUP_VERSION = 1
/** scrypt 参数：交互式场景下兼顾安全与耗时 */
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }

function createError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function deriveKey(password, salt) {
  return crypto.scryptSync(Buffer.from(String(password), 'utf8'), salt, 32, SCRYPT)
}

function encryptPayload(payload, password) {
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const key = deriveKey(password, salt)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const envelope = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: data.toString('base64'),
    createdAt: Date.now()
  }
  return `${MAGIC}\n${JSON.stringify(envelope)}`
}

function readEnvelope(filePath) {
  let text = ''
  try {
    text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
  } catch (err) {
    throw createError('READ_FAILED', `无法读取备份文件：${err.message}`)
  }
  const newline = text.indexOf('\n')
  if (newline < 0 || text.slice(0, newline).trim() !== MAGIC) {
    throw createError('BAD_FORMAT', '不是本插件导出的备份文件（缺少文件头）')
  }
  let envelope
  try {
    envelope = JSON.parse(text.slice(newline + 1).trim())
  } catch {
    throw createError('BAD_FORMAT', '备份文件内容损坏，无法解析')
  }
  if (!envelope || envelope.format !== BACKUP_FORMAT) {
    throw createError('BAD_FORMAT', '备份文件格式不正确')
  }
  if (Number(envelope.version) > BACKUP_VERSION) {
    throw createError('BAD_VERSION', '备份文件来自更新版本的插件，请升级后再导入')
  }
  return envelope
}

function decryptPayload(envelope, password) {
  if (!password) throw createError('EMPTY_PASSWORD', '请输入导出时设置的密码')
  let key
  try {
    key = deriveKey(password, Buffer.from(String(envelope.salt || ''), 'base64'))
  } catch {
    throw createError('BAD_FORMAT', '备份文件的密钥参数无效')
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(String(envelope.iv || ''), 'base64'))
    decipher.setAuthTag(Buffer.from(String(envelope.tag || ''), 'base64'))
    const plain = Buffer.concat([
      decipher.update(Buffer.from(String(envelope.data || ''), 'base64')),
      decipher.final()
    ])
    return JSON.parse(plain.toString('utf8'))
  } catch {
    // GCM 校验失败基本等于密码错误，也可能文件被改过
    throw createError('BAD_PASSWORD', '密码错误，或备份文件已损坏')
  }
}

/** 导出时只带走可迁移的偏好，不带最近记录（换机后路径大概率不存在） */
function portableSettings() {
  const { recentArchives, ...rest } = config.getSettings()
  return rest
}

/** 写文件也走「临时文件 + rename」，避免导出中途失败留下半个文件 */
function writeFileAtomic(filePath, text) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const temp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`)
  try {
    fs.writeFileSync(temp, text, 'utf8')
    fs.renameSync(temp, filePath)
  } catch (err) {
    try {
      fs.unlinkSync(temp)
    } catch {
      // 临时文件可能没有创建成功
    }
    throw createError('WRITE_FAILED', `写入备份文件失败：${err.message}`)
  }
}

/**
 * 导出设置与密码
 * @param {{filePath: string, password: string}} options
 */
function exportBackup(options) {
  const filePath = String((options && options.filePath) || '').trim()
  const password = String((options && options.password) || '')
  if (!filePath) return { ok: false, message: '请选择导出文件位置' }
  if (password.length < 4) return { ok: false, message: '导出密码至少 4 位，用于保护备份文件' }

  const items = []
  let skipped = 0
  // 逐条解密；单条损坏（例如来自其他电脑）只跳过，不让整个导出失败
  for (const entry of config.listPasswords()) {
    const revealed = config.revealPassword(entry.id)
    if (revealed.ok) items.push({ label: entry.label, password: revealed.password })
    else skipped += 1
  }

  const payload = {
    app: BACKUP_FORMAT,
    exportedAt: Date.now(),
    settings: portableSettings(),
    passwords: items
  }

  try {
    writeFileAtomic(filePath, encryptPayload(payload, password))
  } catch (err) {
    return { ok: false, message: err.message || '导出失败' }
  }
  return { ok: true, filePath, passwordCount: items.length, skipped }
}

/** 预览里最多列出的密码备注名数量 */
const MAX_LABELS = 10

/**
 * 导入前预览：只用密码解出摘要，不改任何本地数据
 */
function inspectBackup(options) {
  const filePath = String((options && options.filePath) || '').trim()
  const password = String((options && options.password) || '')
  if (!filePath) return { ok: false, message: '请选择备份文件' }
  try {
    const envelope = readEnvelope(filePath)
    const payload = decryptPayload(envelope, password)
    const settings = payload && payload.settings && typeof payload.settings === 'object' ? payload.settings : {}
    const passwords = Array.isArray(payload && payload.passwords) ? payload.passwords : []
    return {
      ok: true,
      createdAt: Number(payload && payload.exportedAt) || Number(envelope.createdAt) || 0,
      settings,
      settingKeys: Object.keys(settings),
      labels: passwords.map((item) => String((item && item.label) || '未命名密码')).slice(0, MAX_LABELS),
      passwordCount: passwords.length
    }
  } catch (err) {
    return { ok: false, message: err.message || '无法读取备份文件', code: err.code }
  }
}

/**
 * 应用备份
 * @param {{filePath: string, password: string, mode?: 'merge'|'replace'}} options
 */
function applyBackup(options) {
  const filePath = String((options && options.filePath) || '').trim()
  const password = String((options && options.password) || '')
  const mode = options && options.mode === 'replace' ? 'replace' : 'merge'
  if (!filePath) return { ok: false, message: '请选择备份文件' }

  let payload
  try {
    const envelope = readEnvelope(filePath)
    payload = decryptPayload(envelope, password)
  } catch (err) {
    return { ok: false, message: err.message || '无法读取备份文件', code: err.code }
  }

  const rawSettings = payload && payload.settings && typeof payload.settings === 'object' ? payload.settings : null
  if (rawSettings) config.updateSettings(rawSettings)

  const passwords = Array.isArray(payload && payload.passwords) ? payload.passwords : []
  let imported = 0
  let failed = 0
  let warning = ''
  if (passwords.length) {
    if (!secrets.available()) {
      warning = '系统加密组件（DPAPI）不可用，密码未能导入（设置项已生效）'
      failed = passwords.length
    } else {
      if (mode === 'replace') config.clearPasswords()
      for (const item of passwords) {
        const saved = config.savePassword({
          password: String((item && item.password) || ''),
          label: String((item && item.label) || '')
        })
        if (saved.ok) imported += 1
        else failed += 1
      }
    }
  }

  return {
    ok: true,
    mode,
    settingsApplied: rawSettings ? Object.keys(rawSettings) : [],
    passwordCount: passwords.length,
    imported,
    failed,
    warning
  }
}

module.exports = { exportBackup, inspectBackup, applyBackup }
