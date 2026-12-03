'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { pipeline } = require('node:stream/promises')

let Operator = null
let opendalVersion = null
let loadError = null

try {
  const opendal = require('@fagao-ai/opendal-s3')
  Operator = opendal.Operator
  try {
    opendalVersion = require('@fagao-ai/opendal-s3/package.json').version
  } catch {
    opendalVersion = null
  }
} catch (error) {
  loadError = error
}

function getRuntimeInfo() {
  return {
    available: Boolean(Operator),
    version: opendalVersion,
    error: loadError ? shortError(loadError) : null,
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    electron: process.versions.electron || null,
    napi: process.versions.napi || null
  }
}

function shortError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return message.length > 600 ? `${message.slice(0, 600)}…` : message
}

function expandHome(input) {
  const value = String(input || '').trim()
  if (!value) return value
  if (value === '~') return os.homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2))
  }
  return path.resolve(value)
}

function normalizeObjectKey(prefix, key) {
  const rawKey = String(key || '').trim()
  if (!rawKey) throw new Error('请填写 object key')
  if (/[\r\n]/.test(rawKey)) throw new Error('object key 不能包含换行符')
  if (rawKey.endsWith('/')) throw new Error('object key 不能以 / 结尾，请填写具体文件')

  const cleanKey = rawKey.replace(/\\/g, '/').replace(/^\/+/, '')
  const cleanPrefix = String(prefix || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')

  if (!cleanPrefix) return cleanKey
  if (cleanKey === cleanPrefix || cleanKey.startsWith(`${cleanPrefix}/`)) return cleanKey
  return `${cleanPrefix}/${cleanKey}`
}

function truncateUtf8(value, maxBytes) {
  let output = ''
  for (const char of value) {
    if (Buffer.byteLength(output + char, 'utf8') > maxBytes) break
    output += char
  }
  return output
}

function sanitizeFilename(input) {
  let name = String(input || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .trim()

  name = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')

  if (!name || name === '.' || name === '..') name = 'download.bin'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) {
    name = `_${name}`
  }

  if (Buffer.byteLength(name, 'utf8') > 200) {
    const extension = path.extname(name)
    const stem = extension ? name.slice(0, -extension.length) : name
    const safeExtension = truncateUtf8(extension, 24)
    name = `${truncateUtf8(stem, 200 - Buffer.byteLength(safeExtension, 'utf8'))}${safeExtension}`
  }

  return name || 'download.bin'
}

function filenameFromKey(objectKey) {
  const normalized = String(objectKey || '').replace(/\\/g, '/')
  const base = normalized.split('/').pop()
  if (!base) throw new Error('无法从 object key 推断文件名')
  return sanitizeFilename(base)
}

async function exists(filePath) {
  try {
    await fsp.access(filePath)
    return true
  } catch {
    return false
  }
}

async function resolveTargetPath(directory, filename) {
  const targetDirectory = expandHome(directory) || path.join(os.homedir(), 'Downloads')
  await fsp.mkdir(targetDirectory, { recursive: true })

  const extension = path.extname(filename)
  const stem = extension ? filename.slice(0, -extension.length) : filename
  let candidate = path.join(targetDirectory, filename)
  let index = 1

  while (await exists(candidate)) {
    candidate = path.join(targetDirectory, `${stem} (${index})${extension}`)
    index += 1
  }

  return candidate
}

function friendlyError(error, context = {}) {
  const original = error instanceof Error ? error.message : String(error)
  const message = original.toLowerCase()

  if (error && error.cancelled) return new Error('已取消下载')
  if (message.includes('cancelled') || message.includes('canceled')) return new Error('已取消下载')

  if (message.includes('notfound') || message.includes('not found')) {
    return new Error(context.objectKey ? `对象不存在：${context.objectKey}` : '对象不存在')
  }
  if (
    message.includes('permissiondenied') ||
    message.includes('accessdenied') ||
    message.includes('forbidden') ||
    message.includes('403')
  ) {
    return new Error('没有权限读取该对象，请检查凭证、桶名和 object key')
  }
  if (
    message.includes('invalidaccesskeyid') ||
    message.includes('signaturedoesnotmatch') ||
    message.includes('configinvalid')
  ) {
    return new Error('凭证、Region 或 Endpoint 不匹配')
  }
  if (message.includes('econnrefused')) {
    return new Error('无法连接 Endpoint，请确认地址、端口和服务状态')
  }
  if (message.includes('enotfound') || message.includes('eai_again')) {
    return new Error('Endpoint 域名解析失败，请检查网络或地址')
  }
  if (message.includes('timeout') || message.includes('timed out') || message.includes('etimedout')) {
    return new Error('连接超时，请检查 Endpoint 和网络')
  }
  if (message.includes('certificate') || message.includes('ssl') || message.includes('tls')) {
    return new Error('TLS 证书校验失败，请检查 Endpoint 协议')
  }
  if (message.includes('unsupported')) {
    return new Error(`当前存储不支持该操作：${original}`)
  }

  return new Error(`下载失败：${shortError(error)}`)
}

class S3Downloader {
  constructor() {
    this._active = null
    this._operatorCache = null
  }

  _getOperator(credential, bucket) {
    if (!Operator) {
      throw new Error(
        `OpenDAL 原生模块加载失败（${process.platform}/${process.arch}）：${
          loadError ? shortError(loadError) : '未知错误'
        }`
      )
    }

    const bucketName = String(bucket && bucket.bucket ? bucket.bucket : '')
      .trim()
      .replace(/^\/+|\/+$/g, '')
    if (!bucketName) throw new Error('请选择或配置桶')
    if (!credential || !credential.name) throw new Error('请选择或配置凭证')

    const endpoint = String(credential.endpoint || '').trim().replace(/\/+$/, '')
    if (endpoint) {
      let parsed
      try {
        parsed = new URL(endpoint)
      } catch {
        throw new Error('Endpoint 格式不正确，需要包含 http:// 或 https://')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Endpoint 只支持 http:// 或 https://')
      }
    }

    const accessKeyId = String(credential.accessKeyId || '').trim()
    const secretAccessKey = String(credential.secretAccessKey || '')
    const sessionToken = String(credential.sessionToken || '').trim()
    const anonymous = Boolean(credential.anonymous)

    if (!anonymous && (!accessKeyId || !secretAccessKey)) {
      throw new Error('该凭证缺少 Access Key ID 或 Secret Access Key')
    }

    const region = String(credential.region || 'us-east-1').trim() || 'us-east-1'
    const forcePathStyle = credential.forcePathStyle !== false
    const cacheKey = JSON.stringify({
      bucketName,
      endpoint,
      region,
      accessKeyId,
      secretAccessKey,
      sessionToken,
      anonymous,
      forcePathStyle
    })

    if (this._operatorCache && this._operatorCache.key === cacheKey) {
      return this._operatorCache.operator
    }

    const options = {
      bucket: bucketName,
      region,
      disable_config_load: 'true',
      enable_virtual_host_style: forcePathStyle ? 'false' : 'true'
    }

    if (endpoint) options.endpoint = endpoint

    if (anonymous) {
      options.allow_anonymous = 'true'
      options.skip_signature = 'true'
    } else {
      options.access_key_id = accessKeyId
      options.secret_access_key = secretAccessKey
      if (sessionToken) options.session_token = sessionToken
    }

    const operator = new Operator('s3', options)
    this._operatorCache = { key: cacheKey, operator }
    return operator
  }

  async testConnection(credential, bucket, key) {
    try {
      const operator = this._getOperator(credential, bucket)
      const rawKey = String(key || '').trim()

      if (rawKey) {
        const objectKey = normalizeObjectKey(bucket.prefix, rawKey)
        const metadata = await operator.stat(objectKey)
        return {
          ok: true,
          mode: 'stat',
          key: objectKey,
          size: metadata.contentLength == null ? null : Number(metadata.contentLength),
          lastModified: metadata.lastModified || null
        }
      }

      await operator.check()
      return { ok: true, mode: 'list' }
    } catch (error) {
      console.error('[S3 Downloader] testConnection failed:', error)
      throw friendlyError(error, { objectKey: key })
    }
  }

  async download(options, onProgress) {
    if (this._active) throw new Error('已有下载任务正在进行')

    const { credential, bucket, key, downloadDir, defaultDir } = options || {}
    const objectKey = normalizeObjectKey(bucket && bucket.prefix, key)
    const filename = filenameFromKey(objectKey)
    const targetPath = await resolveTargetPath(downloadDir || defaultDir, filename)
    const tempPath = `${targetPath}.part-${process.pid}-${Date.now()}`
    const task = { cancelled: false, source: null, output: null, tempPath, targetPath }
    const emit = (payload) => {
      if (typeof onProgress !== 'function') return
      try {
        onProgress(payload)
      } catch (error) {
        console.warn('[S3 Downloader] progress callback failed:', error)
      }
    }

    this._active = task
    let committed = false

    try {
      const operator = this._getOperator(credential, bucket)
      emit({ phase: 'stat', loaded: 0, total: null, percent: null })

      let total = null
      try {
        const metadata = await operator.stat(objectKey)
        if (metadata.isDirectory()) {
          throw new Error('该 object key 指向目录，请填写具体文件')
        }
        total = metadata.contentLength == null ? null : Number(metadata.contentLength)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/notfound|not found/i.test(message)) throw error
        console.warn('[S3 Downloader] stat failed, continue with reader:', error)
      }

      if (task.cancelled) throw Object.assign(new Error('已取消下载'), { cancelled: true })

      const reader = await operator.reader(objectKey)
      if (task.cancelled) throw Object.assign(new Error('已取消下载'), { cancelled: true })

      const source = reader.createReadStream()
      const output = fs.createWriteStream(tempPath)
      task.source = source
      task.output = output

      let loaded = 0
      let lastEmitAt = 0
      const startedAt = Date.now()

      source.on('data', (chunk) => {
        loaded += chunk.length
        const now = Date.now()
        if (now - lastEmitAt < 100) return
        lastEmitAt = now
        const elapsed = Math.max((now - startedAt) / 1000, 0.001)
        emit({
          phase: 'download',
          loaded,
          total,
          percent: total ? Math.min(100, (loaded / total) * 100) : null,
          bytesPerSecond: loaded / elapsed
        })
      })

      await pipeline(source, output)
      if (task.cancelled) throw Object.assign(new Error('已取消下载'), { cancelled: true })

      await fsp.rename(tempPath, targetPath)
      committed = true
      emit({
        phase: 'done',
        loaded,
        total: total || loaded,
        percent: 100,
        bytesPerSecond: loaded / Math.max((Date.now() - startedAt) / 1000, 0.001)
      })

      return {
        ok: true,
        path: targetPath,
        key: objectKey,
        filename,
        bytes: loaded
      }
    } catch (error) {
      if (task.cancelled) throw new Error('已取消下载')
      console.error('[S3 Downloader] download failed:', error)
      throw friendlyError(error, { objectKey })
    } finally {
      if (!committed) {
        await fsp.unlink(tempPath).catch(() => {})
      }
      if (this._active === task) this._active = null
    }
  }

  cancel() {
    const task = this._active
    if (!task) return false

    task.cancelled = true
    try {
      task.source?.destroy(Object.assign(new Error('已取消下载'), { cancelled: true }))
    } catch (error) {
      console.warn('[S3 Downloader] destroy source failed:', error)
    }
    try {
      task.output?.destroy()
    } catch (error) {
      console.warn('[S3 Downloader] destroy output failed:', error)
    }
    return true
  }
}

module.exports = {
  S3Downloader,
  getRuntimeInfo,
  normalizeObjectKey,
  filenameFromKey,
  sanitizeFilename,
  friendlyError
}
