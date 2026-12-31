'use strict'

const fs = require('node:fs')
const path = require('node:path')
const {
  loadOrCreateMasterKey,
  encryptSecret,
  decryptSecret,
  maskSecret,
  hashApiKey,
  newId,
  generateApiKey,
} = require('./crypto')

const CONFIG_VERSION = 1
const PROTOCOLS = ['openai', 'anthropic', 'gemini']
const STRATEGIES = ['weighted', 'priority', 'cooldown', 'latency']
const AUTH_MODES = ['api_key', 'none']

const VENDOR_DEFAULTS = {
  openai: { protocol: 'openai', apiBase: 'https://api.openai.com/v1' },
  anthropic: { protocol: 'anthropic', apiBase: 'https://api.anthropic.com' },
  google: { protocol: 'gemini', apiBase: 'https://generativelanguage.googleapis.com/v1beta' },
  gemini: { protocol: 'gemini', apiBase: 'https://generativelanguage.googleapis.com/v1beta' },
  deepseek: { protocol: 'openai', apiBase: 'https://api.deepseek.com/v1' },
  openrouter: { protocol: 'openai', apiBase: 'https://openrouter.ai/api/v1' },
  siliconflow: { protocol: 'openai', apiBase: 'https://api.siliconflow.cn/v1' },
  groq: { protocol: 'openai', apiBase: 'https://api.groq.com/openai/v1' },
  together: { protocol: 'openai', apiBase: 'https://api.together.xyz/v1' },
  xai: { protocol: 'openai', apiBase: 'https://api.x.ai/v1' },
  moonshot: { protocol: 'openai', apiBase: 'https://api.moonshot.cn/v1' },
  zhipu: { protocol: 'openai', apiBase: 'https://open.bigmodel.cn/api/paas/v4' },
  dashscope: { protocol: 'openai', apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  ollama: { protocol: 'openai', apiBase: 'http://localhost:11434/v1', authMode: 'none' },
  custom: { protocol: 'openai', apiBase: 'https://api.openai.com/v1' },
}

const DEFAULT_SETTINGS = {
  host: '127.0.0.1',
  port: 8787,
  autoStart: true,
  requireApiKey: false,
  defaultStrategy: 'priority',
  requestTimeoutMs: 60000,
  requestDeadlineMs: 180000,
  streamIdleTimeoutMs: 120000,
  maxAttempts: 8,
  maxRequestBodyMb: 16,
  failureThreshold: 3,
  recoveryTiersSeconds: [60, 180, 600, 1800],
  rateLimitCooldownSeconds: 60,
  authFailureCooldownSeconds: 300,
  latencyEwmaAlpha: 0.3,
  includeStreamUsage: true,
  logRetentionDays: 14,
  maxLogEntries: 1000,
  capturePayloads: true,
  maxPayloadChars: 4000,
  statsRetentionDays: 90,
}

const SETTING_RULES = {
  host: { type: 'string' },
  port: { type: 'int', min: 1, max: 65535 },
  autoStart: { type: 'bool' },
  requireApiKey: { type: 'bool' },
  defaultStrategy: { type: 'enum', values: STRATEGIES },
  requestTimeoutMs: { type: 'int', min: 1000, max: 600000 },
  requestDeadlineMs: { type: 'int', min: 5000, max: 1800000 },
  streamIdleTimeoutMs: { type: 'int', min: 1000, max: 3600000 },
  maxAttempts: { type: 'int', min: 1, max: 16 },
  maxRequestBodyMb: { type: 'int', min: 1, max: 64 },
  failureThreshold: { type: 'int', min: 1, max: 20 },
  recoveryTiersSeconds: { type: 'intArray', min: 1, max: 86400, maxLength: 6 },
  rateLimitCooldownSeconds: { type: 'int', min: 1, max: 3600 },
  authFailureCooldownSeconds: { type: 'int', min: 1, max: 3600 },
  latencyEwmaAlpha: { type: 'float', min: 0.05, max: 0.95 },
  includeStreamUsage: { type: 'bool' },
  logRetentionDays: { type: 'int', min: 1, max: 365 },
  maxLogEntries: { type: 'int', min: 50, max: 10000 },
  capturePayloads: { type: 'bool' },
  maxPayloadChars: { type: 'int', min: 200, max: 20000 },
  statsRetentionDays: { type: 'int', min: 7, max: 730 },
}

const DEFAULT_QUOTA = {
  requestsPerMinute: null,
  requestsPerDay: null,
  tokensPerMinute: null,
  tokensPerDay: null,
}

function clone(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function nowIso() {
  return new Date().toISOString()
}

function safeLoadJSON(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    const raw = fs.readFileSync(filePath, 'utf8')
    if (!raw.trim()) return fallback
    return JSON.parse(raw)
  } catch (err) {
    console.warn(`[lite-llm-gateway] 读取 ${filePath} 失败，已使用默认值:`, err && err.message)
    try {
      if (fs.existsSync(filePath)) {
        fs.renameSync(filePath, filePath + '.corrupt.' + Date.now())
      }
    } catch {
      // ignore backup failure
    }
    return fallback
  }
}

function writeJSONAtomic(filePath, data, pretty) {
  const tmp = filePath + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data, null, pretty ? 2 : 0), 'utf8')
  fs.renameSync(tmp, filePath)
}

function coerceSetting(key, value) {
  const rule = SETTING_RULES[key]
  if (!rule) throw new Error(`未知设置项: ${key}`)
  if (rule.type === 'bool') {
    if (typeof value === 'boolean') return value
    throw new Error(`设置项 ${key} 需要布尔值`)
  }
  if (rule.type === 'enum') {
    if (!rule.values.includes(value)) {
      throw new Error(`设置项 ${key} 只能是 ${rule.values.join(' / ')}`)
    }
    return value
  }
  if (rule.type === 'string') {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`设置项 ${key} 不能为空`)
    return value.trim()
  }
  if (rule.type === 'int' || rule.type === 'float') {
    const num = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(num)) throw new Error(`设置项 ${key} 需要数字`)
    const normalized = rule.type === 'int' ? Math.round(num) : num
    if (normalized < rule.min || normalized > rule.max) {
      throw new Error(`设置项 ${key} 需在 ${rule.min} 到 ${rule.max} 之间`)
    }
    return normalized
  }
  if (rule.type === 'intArray') {
    let arr = value
    if (typeof value === 'string') {
      arr = value
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map(Number)
    }
    if (!Array.isArray(arr) || arr.length === 0) throw new Error(`设置项 ${key} 需要至少一个数字`)
    if (arr.length > (rule.maxLength || 6)) throw new Error(`设置项 ${key} 最多 ${rule.maxLength} 个数字`)
    const nums = arr.map((v) => {
      const n = Number(v)
      if (!Number.isFinite(n)) throw new Error(`设置项 ${key} 需要数字`)
      const r = Math.round(n)
      if (r < rule.min || r > rule.max) {
        throw new Error(`设置项 ${key} 的数值需在 ${rule.min} 到 ${rule.max} 之间`)
      }
      return r
    })
    return nums
  }
  return value
}

function normalizeSettings(input, base) {
  const out = Object.assign({}, base || DEFAULT_SETTINGS)
  if (isPlainObject(input)) {
    for (const key of Object.keys(input)) {
      if (!(key in SETTING_RULES)) continue
      out[key] = coerceSetting(key, input[key])
    }
  }
  if (!isPlainObject(input) || !('recoveryTiersSeconds' in input)) {
    out.recoveryTiersSeconds = clone((base || DEFAULT_SETTINGS).recoveryTiersSeconds)
  }
  return out
}

function validateApiBase(apiBase) {
  let url
  try {
    url = new URL(apiBase)
  } catch {
    throw new Error('API Base 需要是合法的 URL，例如 https://api.openai.com/v1')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('API Base 仅支持 http:// 或 https://')
  }
  return apiBase.replace(/\/+$/, '')
}

function normalizeHeaders(headers) {
  if (headers == null) return {}
  if (!isPlainObject(headers)) throw new Error('自定义请求头需要是键值对对象')
  const out = {}
  const entries = Object.entries(headers).slice(0, 50)
  for (const [rawKey, rawValue] of entries) {
    const key = String(rawKey).trim()
    if (!key) continue
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key)) {
      throw new Error(`请求头名称不合法: ${key}`)
    }
    const value = rawValue == null ? '' : String(rawValue)
    if (value) out[key] = value
  }
  return out
}

function normalizeHeaderNames(names) {
  if (names == null) return []
  if (!Array.isArray(names)) throw new Error('Session ID 请求头需要是请求头名称数组')
  const out = []
  const seen = new Set()
  for (const raw of names.slice(0, 20)) {
    const name = String(raw == null ? '' : raw).trim()
    if (!name) continue
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) {
      throw new Error(`Session ID 请求头名称不合法: ${name}`)
    }
    const lower = name.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push(name)
  }
  return out
}

function normalizeModels(models) {
  if (models == null) return undefined
  if (!Array.isArray(models)) throw new Error('模型列表需要是字符串数组')
  const seen = new Set()
  const out = []
  for (const item of models) {
    const id = typeof item === 'string' ? item.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function normalizeProvider(input, existing, masterKey) {
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k)
  const vendor = String(has('vendor') ? input.vendor : existing?.vendor || 'custom').trim() || 'custom'
  const vendorDefaults = VENDOR_DEFAULTS[vendor] || VENDOR_DEFAULTS.custom
  const name = String(has('name') ? input.name : existing?.name || '').trim()
  if (!name) throw new Error('服务商名称不能为空')
  const protocol = String(has('protocol') ? input.protocol : existing?.protocol || vendorDefaults.protocol)
  if (!PROTOCOLS.includes(protocol)) {
    throw new Error(`协议只能是 ${PROTOCOLS.join(' / ')}`)
  }
  let apiBase = has('apiBase') ? input.apiBase : existing?.apiBase
  if (apiBase == null || String(apiBase).trim() === '') apiBase = vendorDefaults.apiBase
  if (!apiBase) throw new Error('API Base 不能为空')
  apiBase = validateApiBase(String(apiBase).trim())

  let authMode = has('authMode') ? input.authMode : existing?.authMode || vendorDefaults.authMode || 'api_key'
  if (!AUTH_MODES.includes(authMode)) throw new Error('认证方式只能是 api_key 或 none')

  const headers = has('headers') ? normalizeHeaders(input.headers) : clone(existing?.headers || {})
  const sessionIdHeaders = has('sessionIdHeaders')
    ? normalizeHeaderNames(input.sessionIdHeaders)
    : clone(existing?.sessionIdHeaders || [])
  const models = has('models') ? normalizeModels(input.models) || [] : clone(existing?.models || [])
  const enabled = has('enabled') ? !!input.enabled : existing?.enabled !== false

  let encryptedApiKey = existing?.encryptedApiKey || ''
  let apiKeyHint = existing?.apiKeyHint || ''
  if (input.clearApiKey === true) {
    encryptedApiKey = ''
    apiKeyHint = ''
  } else if (typeof input.apiKey === 'string' && input.apiKey.trim() !== '') {
    const plain = input.apiKey.trim()
    encryptedApiKey = encryptSecret(plain, masterKey)
    apiKeyHint = maskSecret(plain)
  }

  const ts = nowIso()
  return {
    id: existing?.id || input.id || newId('prv'),
    name,
    vendor,
    protocol,
    apiBase,
    authMode,
    headers,
    sessionIdHeaders,
    models,
    encryptedApiKey,
    apiKeyHint,
    enabled,
    createdAt: existing?.createdAt || input.createdAt || ts,
    updatedAt: ts,
  }
}

function normalizeQuota(input, base) {
  const out = Object.assign({}, DEFAULT_QUOTA, base || {})
  if (!isPlainObject(input)) return out
  for (const key of Object.keys(DEFAULT_QUOTA)) {
    if (!(key in input)) continue
    const raw = input[key]
    if (raw === null || raw === undefined || raw === '') {
      out[key] = null
      continue
    }
    const num = Number(raw)
    if (!Number.isFinite(num) || num < 1) throw new Error(`配额 ${key} 需要是大于 0 的数字或留空`)
    out[key] = Math.round(num)
  }
  return out
}

function normalizeAllowedModels(input) {
  if (input === null || input === undefined) return null
  if (!Array.isArray(input)) throw new Error('允许的模型需要是模型名数组或留空')
  const seen = new Set()
  const out = []
  for (const item of input) {
    const name = String(item).trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

function normalizeApiKey(input, existing, secretInput) {
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k)
  const name = String(has('name') ? input.name : existing?.name || '').trim()
  if (!name) throw new Error('API Key 名称不能为空')
  const quota = has('quota') ? normalizeQuota(input.quota, existing?.quota) : clone(existing?.quota || DEFAULT_QUOTA)
  const allowedModels = has('allowedModels')
    ? normalizeAllowedModels(input.allowedModels)
    : existing
      ? clone(existing.allowedModels)
      : null
  const status = has('status') ? input.status : existing?.status || 'active'
  if (!['active', 'disabled'].includes(status)) throw new Error('API Key 状态只能是 active 或 disabled')

  const ts = nowIso()
  const base = {
    id: existing?.id || input.id || newId('key'),
    name,
    quota,
    allowedModels,
    status,
    createdAt: existing?.createdAt || input.createdAt || ts,
    updatedAt: ts,
  }

  if (secretInput) {
    const secret = String(secretInput).trim()
    if (secret.length < 8) throw new Error('自定义 API Key 长度至少 8 位')
    base.keyHash = hashApiKey(secret)
    base.keyPrefix = secret.slice(0, Math.min(10, secret.length)) + '…'
    return { record: base, secret }
  }
  if (existing) {
    base.keyHash = existing.keyHash
    base.keyPrefix = existing.keyPrefix
    return { record: base, secret: undefined }
  }
  const secret = generateApiKey()
  base.keyHash = hashApiKey(secret)
  base.keyPrefix = secret.slice(0, 10) + '…'
  return { record: base, secret }
}

function normalizeRoute(input, existing, providers) {
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k)
  const virtualModel = String(has('virtualModel') ? input.virtualModel : existing?.virtualModel || '').trim()
  if (!virtualModel) throw new Error('虚拟模型名称不能为空')
  const rawTargets = has('targets') ? input.targets : existing?.targets
  if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
    throw new Error('至少需要配置一个上游目标')
  }
  if (rawTargets.length > 24) throw new Error('单条路由最多支持 24 个上游目标')
  const providerIds = new Set(providers.map((p) => p.id))
  const seen = new Set()
  const targets = []
  for (const raw of rawTargets) {
    if (!isPlainObject(raw)) throw new Error('上游目标格式不正确')
    const providerId = String(raw.providerId || '').trim()
    const modelId = String(raw.modelId || '').trim()
    if (!providerId || !modelId) throw new Error('上游目标需要选择服务商并填写模型 ID')
    if (!providerIds.has(providerId)) throw new Error(`服务商不存在: ${providerId}`)
    const dedupeKey = providerId + '::' + modelId
    if (seen.has(dedupeKey)) throw new Error(`上游目标重复: ${modelId}`)
    seen.add(dedupeKey)
    const weight = raw.weight == null || raw.weight === '' ? 1 : Number(raw.weight)
    if (!Number.isFinite(weight) || weight < 0) throw new Error('目标权重需要是大于等于 0 的数字')
    targets.push({
      providerId,
      modelId,
      weight,
      enabled: raw.enabled !== false,
    })
  }
  let routingStrategy = has('routingStrategy') ? input.routingStrategy : existing?.routingStrategy ?? null
  if (routingStrategy === '') routingStrategy = null
  if (routingStrategy !== null && !STRATEGIES.includes(routingStrategy)) {
    throw new Error(`路由策略只能是 ${STRATEGIES.join(' / ')} 或继承默认`)
  }
  const enabled = has('enabled') ? !!input.enabled : existing?.enabled !== false
  const ts = nowIso()
  return {
    id: existing?.id || input.id || newId('rte'),
    virtualModel,
    targets,
    routingStrategy,
    enabled,
    createdAt: existing?.createdAt || input.createdAt || ts,
    updatedAt: ts,
  }
}

function publicProvider(p) {
  return {
    id: p.id,
    name: p.name,
    vendor: p.vendor,
    protocol: p.protocol,
    apiBase: p.apiBase,
    authMode: p.authMode,
    headers: clone(p.headers || {}),
    sessionIdHeaders: clone(p.sessionIdHeaders || []),
    models: clone(p.models || []),
    hasApiKey: !!p.encryptedApiKey,
    apiKeyHint: p.apiKeyHint || '',
    enabled: p.enabled !== false,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }
}

function publicApiKey(k) {
  return {
    id: k.id,
    name: k.name,
    keyPrefix: k.keyPrefix,
    quota: clone(k.quota),
    allowedModels: clone(k.allowedModels),
    status: k.status,
    createdAt: k.createdAt,
    updatedAt: k.updatedAt,
  }
}

function createStore(options = {}) {
  const persist = options.persist !== false
  const dataDir = options.dataDir || null
  const masterKey = options.masterKey || loadOrCreateMasterKey(dataDir, persist)

  if (persist && dataDir) fs.mkdirSync(dataDir, { recursive: true })

  const configPath = dataDir ? path.join(dataDir, 'config.json') : null
  const logsPath = dataDir ? path.join(dataDir, 'logs.json') : null
  const statsPath = dataDir ? path.join(dataDir, 'stats.json') : null

  const rawConfig = persist && configPath ? safeLoadJSON(configPath, null) : null
  const config = {
    version: CONFIG_VERSION,
    settings: normalizeSettings(rawConfig && rawConfig.settings, DEFAULT_SETTINGS),
    providers: [],
    routes: [],
    apiKeys: [],
  }

  // Normalize loaded records defensively; corrupt entries are dropped.
  if (rawConfig) {
    if (Array.isArray(rawConfig.providers)) {
      for (const p of rawConfig.providers) {
        try {
          const normalized = normalizeProvider(
            {
              id: p.id,
              name: p.name,
              vendor: p.vendor,
              protocol: p.protocol,
              apiBase: p.apiBase,
              authMode: p.authMode,
              headers: p.headers,
              sessionIdHeaders: p.sessionIdHeaders,
              models: p.models,
              enabled: p.enabled,
              createdAt: p.createdAt,
            },
            {
              id: p.id,
              createdAt: p.createdAt,
              encryptedApiKey: p.encryptedApiKey || '',
              apiKeyHint: p.apiKeyHint || '',
            },
            masterKey
          )
          normalized.updatedAt = p.updatedAt || normalized.updatedAt
          config.providers.push(normalized)
        } catch (err) {
          console.warn('[lite-llm-gateway] 忽略损坏的服务商配置:', err && err.message)
        }
      }
    }
    if (Array.isArray(rawConfig.apiKeys)) {
      for (const k of rawConfig.apiKeys) {
        try {
          const record = normalizeApiKey(
            {
              id: k.id,
              name: k.name,
              quota: k.quota,
              allowedModels: k.allowedModels,
              status: k.status,
              createdAt: k.createdAt,
            },
            {
              id: k.id,
              keyHash: k.keyHash,
              keyPrefix: k.keyPrefix,
              createdAt: k.createdAt,
            },
            null
          ).record
          record.updatedAt = k.updatedAt || record.updatedAt
          if (record.keyHash) config.apiKeys.push(record)
        } catch (err) {
          console.warn('[lite-llm-gateway] 忽略损坏的 API Key 配置:', err && err.message)
        }
      }
    }
    if (Array.isArray(rawConfig.routes)) {
      for (const r of rawConfig.routes) {
        try {
          const normalized = normalizeRoute(
            {
              id: r.id,
              virtualModel: r.virtualModel,
              targets: r.targets,
              routingStrategy: r.routingStrategy,
              enabled: r.enabled,
              createdAt: r.createdAt,
            },
            { id: r.id, createdAt: r.createdAt },
            config.providers
          )
          normalized.updatedAt = r.updatedAt || normalized.updatedAt
          config.routes.push(normalized)
        } catch (err) {
          console.warn('[lite-llm-gateway] 忽略损坏的路由配置:', err && err.message)
        }
      }
    }
  }

  const logs = persist && logsPath ? safeLoadJSON(logsPath, []) : []
  const statsRaw = persist && statsPath ? safeLoadJSON(statsPath, null) : null
  const stats = {
    days: isPlainObject(statsRaw) && isPlainObject(statsRaw.days) ? statsRaw.days : {},
  }

  let configDirty = false
  let logsDirty = false
  let statsDirty = false
  let logsTimer = null
  let statsTimer = null

  function saveConfig() {
    if (!persist || !configPath) return
    try {
      writeJSONAtomic(configPath, config, true)
      configDirty = false
    } catch (err) {
      console.warn('[lite-llm-gateway] 保存配置失败:', err && err.message)
    }
  }

  function scheduleLogsSave() {
    logsDirty = true
    if (!persist || !logsPath || logsTimer) return
    logsTimer = setTimeout(() => {
      logsTimer = null
      saveLogs()
    }, 800)
    if (logsTimer.unref) logsTimer.unref()
  }

  function saveLogs() {
    if (!persist || !logsPath) {
      logsDirty = false
      return
    }
    try {
      writeJSONAtomic(logsPath, logs, false)
      logsDirty = false
    } catch (err) {
      console.warn('[lite-llm-gateway] 保存日志失败:', err && err.message)
    }
  }

  function scheduleStatsSave() {
    statsDirty = true
    if (!persist || !statsPath || statsTimer) return
    statsTimer = setTimeout(() => {
      statsTimer = null
      saveStats()
    }, 1500)
    if (statsTimer.unref) statsTimer.unref()
  }

  function saveStats() {
    if (!persist || !statsPath) {
      statsDirty = false
      return
    }
    try {
      writeJSONAtomic(statsPath, stats, false)
      statsDirty = false
    } catch (err) {
      console.warn('[lite-llm-gateway] 保存统计失败:', err && err.message)
    }
  }

  function flush() {
    if (logsTimer) {
      clearTimeout(logsTimer)
      logsTimer = null
    }
    if (statsTimer) {
      clearTimeout(statsTimer)
      statsTimer = null
    }
    if (configDirty) saveConfig()
    if (logsDirty) saveLogs()
    if (statsDirty) saveStats()
  }

  function close() {
    flush()
  }

  function markConfigDirty() {
    configDirty = true
    saveConfig()
  }

  const store = {
    dataDir,
    masterKey,
    defaults: { settings: clone(DEFAULT_SETTINGS), vendors: clone(VENDOR_DEFAULTS) },
    // ---- raw internal accessors (used by stats/logs modules) ----
    getConfigRef: () => config,
    getLogsRef: () => logs,
    getStatsRef: () => stats,
    markConfigDirty,
    scheduleLogsSave,
    scheduleStatsSave,
    flush,
    close,

    // ---- settings ----
    getSettings() {
      return clone(config.settings)
    },
    updateSettings(patch) {
      if (!isPlainObject(patch)) throw new Error('设置参数格式不正确')
      const next = normalizeSettings(patch, config.settings)
      config.settings = next
      markConfigDirty()
      return clone(next)
    },

    // ---- providers ----
    listProviders() {
      return config.providers.map(publicProvider)
    },
    getProviderPublic(id) {
      const p = config.providers.find((x) => x.id === id)
      return p ? publicProvider(p) : null
    },
    getProviderRaw(id) {
      return config.providers.find((x) => x.id === id) || null
    },
    getProviderApiKey(id) {
      const p = config.providers.find((x) => x.id === id)
      if (!p || !p.encryptedApiKey) return ''
      try {
        return decryptSecret(p.encryptedApiKey, masterKey)
      } catch (err) {
        console.warn(`[lite-llm-gateway] 解密服务商 ${p.name} 的 API Key 失败:`, err && err.message)
        return ''
      }
    },
    createProvider(input) {
      if (!isPlainObject(input)) throw new Error('服务商参数格式不正确')
      const record = normalizeProvider(input, null, masterKey)
      if (config.providers.some((p) => p.name.toLowerCase() === record.name.toLowerCase())) {
        throw new Error(`已存在同名服务商: ${record.name}`)
      }
      config.providers.push(record)
      markConfigDirty()
      return publicProvider(record)
    },
    updateProvider(id, input) {
      const idx = config.providers.findIndex((x) => x.id === id)
      if (idx < 0) throw new Error('服务商不存在')
      if (!isPlainObject(input)) throw new Error('服务商参数格式不正确')
      const record = normalizeProvider(input, config.providers[idx], masterKey)
      if (
        config.providers.some((p) => p.id !== id && p.name.toLowerCase() === record.name.toLowerCase())
      ) {
        throw new Error(`已存在同名服务商: ${record.name}`)
      }
      config.providers[idx] = record
      markConfigDirty()
      return publicProvider(record)
    },
    providerDeleteImpact(id) {
      const p = config.providers.find((x) => x.id === id)
      if (!p) throw new Error('服务商不存在')
      const routes = []
      let targetCount = 0
      for (const r of config.routes) {
        const owned = r.targets.filter((t) => t.providerId === id).length
        if (owned === 0) continue
        targetCount += owned
        const remaining = r.targets.length - owned
        routes.push({
          routeId: r.id,
          virtualModel: r.virtualModel,
          targetCount: owned,
          remainingTargetCount: remaining,
          willDeleteRoute: remaining === 0,
        })
      }
      return { providerId: id, providerName: p.name, routeCount: routes.length, targetCount, routes }
    },
    duplicateProvider(id) {
      const source = config.providers.find((x) => x.id === id)
      if (!source) throw new Error('服务商不存在')
      let copyName = source.name + ' 副本'
      let n = 2
      while (config.providers.some((p) => p.name.toLowerCase() === copyName.toLowerCase())) {
        copyName = source.name + ' 副本 ' + n
        n += 1
      }
      const ts = nowIso()
      const copy = Object.assign(clone(source), {
        id: newId('prv'),
        name: copyName,
        createdAt: ts,
        updatedAt: ts,
      })
      config.providers.push(copy)
      markConfigDirty()
      return publicProvider(copy)
    },
    deleteProvider(id, options = {}) {
      const p = config.providers.find((x) => x.id === id)
      if (!p) throw new Error('服务商不存在')
      const impact = store.providerDeleteImpact(id)
      if (impact.routeCount > 0 && !options.force) {
        const err = new Error('服务商仍被路由引用，请确认影响后强制删除')
        err.code = 'PROVIDER_IN_USE'
        err.impact = impact
        throw err
      }
      config.providers = config.providers.filter((x) => x.id !== id)
      let updatedRoutes = 0
      let deletedRoutes = 0
      const nextRoutes = []
      for (const r of config.routes) {
        const before = r.targets.length
        r.targets = r.targets.filter((t) => t.providerId !== id)
        if (r.targets.length === 0) {
          deletedRoutes += 1
          continue
        }
        if (r.targets.length !== before) {
          r.updatedAt = nowIso()
          updatedRoutes += 1
        }
        nextRoutes.push(r)
      }
      config.routes = nextRoutes
      markConfigDirty()
      return { deleted: true, updatedRoutes, deletedRoutes }
    },
    setProviderModels(id, models) {
      const p = config.providers.find((x) => x.id === id)
      if (!p) throw new Error('服务商不存在')
      p.models = normalizeModels(models) || []
      p.updatedAt = nowIso()
      markConfigDirty()
      return publicProvider(p)
    },

    // ---- routes ----
    listRoutes() {
      return config.routes.map((r) => Object.assign(clone(r), { targets: clone(r.targets) }))
    },
    getRoutePublic(id) {
      const r = config.routes.find((x) => x.id === id)
      return r ? clone(r) : null
    },
    getRouteByVirtualModel(virtualModel) {
      const r = config.routes.find((x) => x.virtualModel === virtualModel && x.enabled !== false)
      return r ? clone(r) : null
    },
    createRoute(input) {
      if (!isPlainObject(input)) throw new Error('路由参数格式不正确')
      const record = normalizeRoute(input, null, config.providers)
      if (config.routes.some((r) => r.virtualModel === record.virtualModel)) {
        throw new Error(`虚拟模型已存在: ${record.virtualModel}`)
      }
      config.routes.push(record)
      markConfigDirty()
      return clone(record)
    },
    updateRoute(id, input) {
      const idx = config.routes.findIndex((x) => x.id === id)
      if (idx < 0) throw new Error('路由不存在')
      if (!isPlainObject(input)) throw new Error('路由参数格式不正确')
      const record = normalizeRoute(input, config.routes[idx], config.providers)
      if (config.routes.some((r) => r.id !== id && r.virtualModel === record.virtualModel)) {
        throw new Error(`虚拟模型已存在: ${record.virtualModel}`)
      }
      config.routes[idx] = record
      markConfigDirty()
      return clone(record)
    },
    deleteRoute(id) {
      const idx = config.routes.findIndex((x) => x.id === id)
      if (idx < 0) throw new Error('路由不存在')
      config.routes.splice(idx, 1)
      markConfigDirty()
    },

    // ---- api keys ----
    listApiKeys() {
      return config.apiKeys.map(publicApiKey)
    },
    getApiKeyRaw(id) {
      return config.apiKeys.find((k) => k.id === id) || null
    },
    findApiKeyBySecret(secret) {
      const hash = hashApiKey(secret)
      const { safeEqualHex } = require('./crypto')
      for (const k of config.apiKeys) {
        if (safeEqualHex(k.keyHash, hash)) return k
      }
      return null
    },
    createApiKey(input) {
      if (!isPlainObject(input)) throw new Error('API Key 参数格式不正确')
      const secretInput = typeof input.secret === 'string' && input.secret.trim() ? input.secret : null
      let normalized
      if (secretInput) {
        const hash = hashApiKey(secretInput.trim())
        if (config.apiKeys.some((k) => k.keyHash === hash)) throw new Error('该 API Key 密钥已存在')
      }
      normalized = normalizeApiKey(input, null, secretInput)
      if (config.apiKeys.some((k) => k.name.toLowerCase() === normalized.record.name.toLowerCase())) {
        throw new Error(`已存在同名 API Key: ${normalized.record.name}`)
      }
      config.apiKeys.push(normalized.record)
      markConfigDirty()
      return { apiKey: publicApiKey(normalized.record), secret: normalized.secret }
    },
    updateApiKey(id, input) {
      const idx = config.apiKeys.findIndex((x) => x.id === id)
      if (idx < 0) throw new Error('API Key 不存在')
      if (!isPlainObject(input)) throw new Error('API Key 参数格式不正确')
      const normalized = normalizeApiKey(input, config.apiKeys[idx], null)
      if (
        config.apiKeys.some(
          (k) => k.id !== id && k.name.toLowerCase() === normalized.record.name.toLowerCase()
        )
      ) {
        throw new Error(`已存在同名 API Key: ${normalized.record.name}`)
      }
      config.apiKeys[idx] = normalized.record
      markConfigDirty()
      return publicApiKey(normalized.record)
    },
    deleteApiKey(id) {
      const idx = config.apiKeys.findIndex((x) => x.id === id)
      if (idx < 0) throw new Error('API Key 不存在')
      config.apiKeys.splice(idx, 1)
      markConfigDirty()
    },

    // ---- export / import ----
    exportConfig(options = {}) {
      const includeSecrets = !!options.includeSecrets
      const settings = clone(config.settings)
      const providers = config.providers.map((p) => {
        const pub = publicProvider(p)
        delete pub.hasApiKey
        delete pub.apiKeyHint
        if (includeSecrets) {
          try {
            pub.apiKey = decryptSecret(p.encryptedApiKey, masterKey)
          } catch {
            pub.apiKey = ''
          }
        }
        return pub
      })
      return {
        kind: 'ztools-lite-llm-gateway-config',
        version: CONFIG_VERSION,
        exportedAt: nowIso(),
        includesSecrets: includeSecrets,
        settings,
        providers,
        routes: clone(config.routes),
        apiKeys: config.apiKeys.map(publicApiKey),
      }
    },
    importConfig(raw, options = {}) {
      let parsed = raw
      if (typeof raw === 'string') {
        try {
          parsed = JSON.parse(raw)
        } catch {
          throw new Error('配置 JSON 解析失败')
        }
      }
      if (!isPlainObject(parsed) || !Array.isArray(parsed.providers) || !Array.isArray(parsed.routes)) {
        throw new Error('配置格式不正确：缺少 providers 或 routes')
      }
      if (parsed.kind && parsed.kind !== 'ztools-lite-llm-gateway-config') {
        throw new Error('配置类型不匹配，需要 LiteLLM Gateway 导出的配置')
      }
      const mode = options.mode === 'merge' ? 'merge' : 'replace'
      const nextSettings = isPlainObject(parsed.settings)
        ? normalizeSettings(parsed.settings, config.settings)
        : clone(config.settings)
      const nextProviders = []
      const providerIdMap = new Map()
      for (const p of parsed.providers) {
        try {
          const existingId = mode === 'merge' ? (config.providers.find((x) => x.name === p.name) || {}).id : undefined
          const record = normalizeProvider(
            Object.assign({}, p, { id: existingId || undefined }),
            existingId ? config.providers.find((x) => x.id === existingId) : undefined,
            masterKey
          )
          if (existingId) record.id = existingId
          if (p.id) providerIdMap.set(p.id, record.id)
          if (nextProviders.some((x) => x.name.toLowerCase() === record.name.toLowerCase())) {
            const suffix = ' (' + (nextProviders.length + 1) + ')'
            record.name = record.name + suffix
          }
          nextProviders.push(record)
        } catch (err) {
          console.warn('[lite-llm-gateway] 导入时忽略无效服务商:', err && err.message)
        }
      }
      const nextRoutes = []
      const providerIdSet = new Set(nextProviders.map((p) => p.id))
      for (const r of parsed.routes) {
        try {
          const targets = (Array.isArray(r.targets) ? r.targets : [])
            .map((t) => Object.assign({}, t, { providerId: providerIdMap.get(t.providerId) || t.providerId }))
            .filter((t) => providerIdSet.has(t.providerId))
          if (targets.length === 0) continue
          if (nextRoutes.some((x) => x.virtualModel === r.virtualModel)) continue
          const record = normalizeRoute(
            Object.assign({}, r, { id: undefined, targets }),
            null,
            nextProviders
          )
          nextRoutes.push(record)
        } catch (err) {
          console.warn('[lite-llm-gateway] 导入时忽略无效路由:', err && err.message)
        }
      }
      const skippedApiKeys = Array.isArray(parsed.apiKeys) ? parsed.apiKeys.length : 0
      // Caller API keys are stored as one-way hashes and cannot be exported,
      // so imported config never recreates them; users re-create keys in the UI.
      if (mode === 'replace') {
        config.settings = nextSettings
        config.providers = nextProviders
        config.routes = nextRoutes
        config.apiKeys = []
      } else {
        config.settings = nextSettings
        for (const p of nextProviders) {
          const idx = config.providers.findIndex((x) => x.name.toLowerCase() === p.name.toLowerCase())
          if (idx >= 0) config.providers[idx] = p
          else config.providers.push(p)
        }
        for (const r of nextRoutes) {
          if (!config.routes.some((x) => x.virtualModel === r.virtualModel)) config.routes.push(r)
        }
      }
      markConfigDirty()
      return {
        mode,
        providers: config.providers.length,
        routes: config.routes.length,
        apiKeys: config.apiKeys.length,
        skippedApiKeys,
      }
    },
  }

  return store
}

module.exports = {
  createStore,
  DEFAULT_SETTINGS,
  VENDOR_DEFAULTS,
  PROTOCOLS,
  STRATEGIES,
  AUTH_MODES,
  normalizeSettings,
  clone,
  isPlainObject,
  nowIso,
  DEFAULT_QUOTA,
}
