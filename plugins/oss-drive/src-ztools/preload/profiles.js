'use strict'

const { randomUUID } = require('node:crypto')

const STORAGE_KEY = 'oss-drive.profiles.v1'
const MAX_PROFILES = 30
const TRANSFER_FORMAT = 'ztools-oss-drive-profile'
const TRANSFER_VERSION = 1
const TRANSFER_FIELDS = [
  'name', 'endpoint', 'bucket', 'region', 'prefix', 'publicBase', 'accessKeyId', 'secretAccessKey',
]

function normalizeUrl(input, label, endpoint = false) {
  const value = String(input ?? '').trim()
  if (!value) return ''
  let url
  try {
    url = new URL(value.includes('://') ? value : 'https://' + value)
  } catch {
    throw new Error(label + '地址无效')
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash ||
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    (endpoint && url.pathname !== '/')) {
    throw new Error(label + (endpoint ? '应填写 HTTPS 节点地址，本机服务可使用 HTTP' : '应填写 HTTPS 访问域名'))
  }
  return url.href.replace(/\/+$/, '')
}

function normalizeProfile(input) {
  const endpoint = normalizeUrl(input.endpoint, 'Endpoint', true)
  const name = String(input.name ?? '').trim()
  const bucket = String(input.bucket ?? '').trim()
  const region = String(input.region ?? '').trim()
  const prefix = String(input.prefix ?? '').trim().replace(/^\/+|\/+$/g, '')
  const aliyun = Boolean(endpoint && /(^|\.)oss-[a-z0-9-]+\.aliyuncs\.com$/.test(new URL(endpoint).hostname))
  if (!name || name.length > 60) throw new Error('请输入 1 至 60 个字符的连接名称')
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..')) throw new Error('Bucket 名称无效')
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(region)) throw new Error('Region 无效')
  if (Buffer.byteLength(prefix) > 480 || (prefix && prefix.split('/').some(part => !part || part === '.' || part === '..')) || /[\\\0-\x1f]/.test(prefix)) {
    throw new Error('对象前缀无效')
  }
  if (aliyun && input.pathStyle) throw new Error('阿里云 OSS 请使用虚拟主机式地址，关闭 Path-style')
  return { name, endpoint, bucket, region, prefix, pathStyle: input.pathStyle === true,
    publicBase: normalizeUrl(input.publicBase, '公开域名') }
}

function storageTarget(profile) {
  return JSON.stringify([profile.endpoint, profile.bucket, profile.region, profile.pathStyle])
}

function createProfiles(storage, codec) {
  function read() {
    const stored = storage.getItem(STORAGE_KEY)
    const profiles = Array.isArray(stored?.profiles) ? stored.profiles
      .filter(profile => profile && typeof profile.id === 'string' && typeof profile.sealed === 'string') : []
    return { profiles, defaultId: profiles.some(profile => profile.id === stored?.defaultId) ? stored.defaultId : profiles[0]?.id ?? '' }
  }

  function view() {
    const { profiles, defaultId } = read()
    return {
      profiles: profiles.map(({ sealed, ...profile }) => ({ ...profile, hasCredentials: Boolean(sealed) })),
      defaultId,
      credentialStorage: codec.mode(),
    }
  }

  function resolve(input) {
    const previous = read().profiles.find(profile => profile.id === input.id)
    if (input.id && !previous) throw new Error('此连接已移除')
    const profile = normalizeProfile(input)
    const accessKeyId = String(input.accessKeyId ?? '').trim()
    const secretAccessKey = String(input.secretAccessKey ?? '').trim()
    let credentials
    if (accessKeyId || secretAccessKey) {
      if (!accessKeyId || !secretAccessKey || accessKeyId.length > 512 || secretAccessKey.length > 512) {
        throw new Error('请填写完整的 Access Key ID 和 Secret Access Key')
      }
      credentials = { accessKeyId, secretAccessKey }
    } else {
      if (!previous?.sealed) throw new Error('请填写访问密钥')
      if (storageTarget(previous) !== storageTarget(profile)) throw new Error('存储节点变更后，请重新填写访问密钥')
      credentials = codec.open(previous.sealed)
    }
    return { profile, previous, credentials, replaceCredentials: Boolean(accessKeyId) }
  }

  function get(id, expectedTarget) {
    const { profiles, defaultId } = read()
    const selected = profiles.find(profile => profile.id === (id || defaultId))
    if (!selected) throw new Error('请选择一个存储连接')
    if (expectedTarget && storageTarget(selected) !== expectedTarget) throw new Error('此记录的存储节点已变更')
    const { sealed, ...profile } = selected
    return { profile, credentials: codec.open(sealed) }
  }

  function save(input) {
    const state = read()
    const { profile, previous, credentials, replaceCredentials } = resolve(input)
    if (!previous && state.profiles.length >= MAX_PROFILES) throw new Error('最多可保存 30 个连接')
    const record = {
      ...profile,
      id: previous?.id ?? randomUUID(),
      sealed: replaceCredentials ? codec.seal(credentials) : previous.sealed,
    }
    const profiles = previous
      ? state.profiles.map(item => item.id === record.id ? record : item)
      : [...state.profiles, record]
    storage.setItem(STORAGE_KEY, {
      profiles,
      defaultId: input.makeDefault || !state.defaultId ? record.id : state.defaultId,
    })
    return view()
  }

  function exportProfile(id) {
    if (typeof id !== 'string' || !id) throw new Error('请先选择一个已保存的连接')
    const { profile, credentials } = get(id)
    return JSON.stringify({
      format: TRANSFER_FORMAT,
      version: TRANSFER_VERSION,
      profile: { ...normalizeProfile(profile), ...credentials },
    }, null, 2)
  }

  function importProfile(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('剪贴板没有配置文本')
    if (text.length > 16 * 1024) throw new Error('剪贴板配置过大')
    let data
    try {
      data = JSON.parse(text.trim())
    } catch {
      throw new Error('剪贴板中没有有效的 OSS 网盘配置')
    }
    if (data?.format !== TRANSFER_FORMAT) throw new Error('剪贴板中没有有效的 OSS 网盘配置')
    if (data.version !== TRANSFER_VERSION) throw new Error('此配置版本暂不支持')
    const incoming = data.profile
    if (!incoming || Array.isArray(incoming) || typeof incoming.pathStyle !== 'boolean' ||
      !TRANSFER_FIELDS.every(field => typeof incoming[field] === 'string') ||
      !incoming.accessKeyId.trim() || !incoming.secretAccessKey.trim()) {
      throw new Error('配置字段不完整，请重新复制')
    }

    // Incoming identifiers and default flags have no meaning on this device.
    const { profile, credentials } = resolve({ ...incoming, id: undefined })
    const state = read()
    // Compare connection settings without the local display name so a
    // connection renamed on import is still matched when imported again.
    const serialized = JSON.stringify({ ...profile, name: undefined })
    for (const saved of state.profiles) {
      if (JSON.stringify({ ...normalizeProfile(saved), name: undefined }) !== serialized) continue
      let savedCredentials
      try {
        savedCredentials = codec.open(saved.sealed)
      } catch {
        continue
      }
      if (savedCredentials?.accessKeyId === credentials.accessKeyId &&
        savedCredentials?.secretAccessKey === credentials.secretAccessKey) {
        return { state: view(), id: saved.id, created: false }
      }
    }

    const names = new Set(state.profiles.map(item => item.name))
    const baseName = profile.name
    let number = 2
    while (names.has(profile.name)) {
      const suffix = ' (' + number++ + ')'
      profile.name = baseName.slice(0, 60 - suffix.length).trimEnd() + suffix
    }
    const updated = save({ ...profile, ...credentials })
    return { state: updated, id: updated.profiles[updated.profiles.length - 1].id, created: true }
  }

  function remove(id) {
    const state = read()
    const profiles = state.profiles.filter(profile => profile.id !== id)
    storage.setItem(STORAGE_KEY, { profiles, defaultId: state.defaultId === id ? profiles[0]?.id ?? '' : state.defaultId })
    return view()
  }

  return { view, resolve, get, save, remove, exportProfile, importProfile }
}

module.exports = { createProfiles, storageTarget }
