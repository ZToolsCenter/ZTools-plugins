'use strict'

const crypto = require('node:crypto')
const { createStore } = require('./store')
const { createHealthRegistry } = require('./routing')
const { createStatsService } = require('./stats')
const { createQuotaService } = require('./quota')
const { createForwarder, discoverModels, GatewayError } = require('./forwarder')
const { createIngressServer } = require('./server')

let pluginVersion = '0.0.0'
try {
  pluginVersion = require('../../plugin.json').version || pluginVersion
} catch {
  // ignore
}

function createSilentSink() {
  return {
    isAborted: () => false,
    onAbort: () => () => {},
    writeHead: () => {},
    write: () => {},
    end: () => {},
  }
}

function sanitizeAttempts(attempts) {
  return (attempts || []).map((a) => ({
    providerId: a.providerId,
    providerName: a.providerName,
    modelId: a.modelId,
    protocol: a.protocol,
    ok: !!a.ok,
    resolved: !!a.resolved,
    httpStatus: a.httpStatus != null ? a.httpStatus : null,
    errorClass: a.errorClass || null,
    errorMessage: a.errorMessage || null,
    latencyMs: a.latencyMs || 0,
  }))
}

const PROD_DEFAULT_PORT = 8787
const DEV_DEFAULT_PORT = 8788

function createGatewayManager(options = {}) {
  const store = options.store || createStore({ dataDir: options.dataDir, persist: options.persist !== false })
  const devMode = options.devMode === true
  const devDefaultPort = Number(options.devDefaultPort) || DEV_DEFAULT_PORT
  const health = createHealthRegistry(() => store.getSettings())
  const stats = createStatsService(store)
  const quota = createQuotaService(stats)
  const forwarder = createForwarder({ store, health, stats, quota })
  const server = createIngressServer({ store, forwarder, stats, quota, version: pluginVersion })

  let boundAddress = null
  let startedAt = null
  let lastError = null
  let startingPromise = null

  /**
   * In dev mode, avoid colliding with the production plugin instance's default
   * port (8787) by transparently mapping that stored default to 8788 without
   * modifying the user's persisted config.
   */
  function effectivePort(settings) {
    const stored = Number(settings && settings.port)
    if (devMode && stored === PROD_DEFAULT_PORT) return devDefaultPort
    return stored
  }

  function effectiveSettings(base) {
    const settings = base ? Object.assign({}, base) : store.getSettings()
    const port = effectivePort(settings)
    if (port !== settings.port) settings.port = port
    return settings
  }

  function getStatus() {
    const settings = effectiveSettings()
    const running = server.isRunning()
    const address = boundAddress || { address: settings.host, port: settings.port }
    const actualHost = address.address || settings.host
    const actualPort = address.port || settings.port
    const displayHost =
      actualHost === '0.0.0.0' || actualHost === '::' || actualHost === '' ? '127.0.0.1' : actualHost
    const port = running || boundAddress ? actualPort : settings.port
    return {
      running,
      host: actualHost,
      port,
      rootUrl: `http://${displayHost}:${port}`,
      baseUrl: `http://${displayHost}:${port}/v1`,
      startedAt,
      uptimeMs: running && startedAt ? Date.now() - startedAt : 0,
      lastError,
      dataDir: store.dataDir || '',
      version: pluginVersion,
      activeConnections: server.activeConnections(),
      requireApiKey: settings.requireApiKey,
      autoStart: settings.autoStart,
    }
  }

  async function start() {
    if (server.isRunning()) return getStatus()
    if (startingPromise) return startingPromise
    const settings = effectiveSettings()
    startingPromise = (async () => {
      try {
        const address = await server.start(settings.host, settings.port)
        boundAddress = address
        startedAt = Date.now()
        lastError = null
        return getStatus()
      } catch (err) {
        boundAddress = null
        startedAt = null
        let message = err && err.message ? err.message : String(err)
        if (err && err.code === 'EADDRINUSE') {
          message = `端口 ${settings.port} 已被占用，请更换端口或关闭占用该端口的程序`
        } else if (err && err.code === 'EACCES') {
          message = `无权限监听端口 ${settings.port}，请尝试使用 1024 以上的端口`
        }
        lastError = { message, at: new Date().toISOString(), code: err && err.code ? err.code : null }
        throw new Error(message)
      } finally {
        startingPromise = null
      }
    })()
    return startingPromise
  }

  async function stop() {
    await server.stop()
    boundAddress = null
    startedAt = null
    store.flush()
    return getStatus()
  }

  async function restart() {
    await server.stop()
    boundAddress = null
    startedAt = null
    return start()
  }

  function updateSettings(patch) {
    const before = effectiveSettings()
    let storePatch = patch
    if (
      devMode &&
      patch &&
      typeof patch === 'object' &&
      Object.prototype.hasOwnProperty.call(patch, 'port')
    ) {
      const requested = Number(patch.port)
      const stored = Number(store.getSettings().port)
      // Keep the persisted production default when dev saves the transparently
      // derived dev default, and reject explicitly selecting the production
      // default inside a dev window.
      if (requested === PROD_DEFAULT_PORT || (requested === devDefaultPort && stored === PROD_DEFAULT_PORT)) {
        storePatch = Object.assign({}, patch)
        delete storePatch.port
      }
    }
    const updatedStored = store.updateSettings(storePatch)
    const next = effectiveSettings(updatedStored)
    const endpointChanged =
      server.isRunning() && (before.host !== next.host || before.port !== next.port)
    if (endpointChanged) {
      restart().catch(() => {})
    }
    return next
  }

  // ---- providers ----
  function listProviders() {
    return store.listProviders()
  }
  function createProvider(input) {
    return store.createProvider(input)
  }
  function updateProvider(id, input) {
    return store.updateProvider(id, input)
  }
  function getProviderDeleteImpact(id) {
    return store.providerDeleteImpact(id)
  }
  function duplicateProvider(id) {
    return store.duplicateProvider(id)
  }
  function deleteProvider(id, options) {
    return store.deleteProvider(id, options)
  }
  async function fetchProviderModels(id) {
    const provider = store.getProviderRaw(id)
    if (!provider) throw new Error('服务商不存在')
    const apiKey = provider.authMode === 'none' ? '' : store.getProviderApiKey(id)
    if (provider.authMode !== 'none' && !apiKey) {
      throw new Error('请先配置 API Key，或把认证方式设为“无需认证”')
    }
    const settings = store.getSettings()
    const result = await discoverModels({
      provider,
      apiKey,
      timeoutMs: Math.min(settings.requestTimeoutMs, 30000),
    })
    const updated = store.setProviderModels(id, result.models)
    return {
      models: result.models,
      latencyMs: result.latencyMs,
      provider: updated,
    }
  }

  // ---- routes ----
  function listRoutes() {
    return store.listRoutes()
  }
  function createRoute(input) {
    return store.createRoute(input)
  }
  function updateRoute(id, input) {
    return store.updateRoute(id, input)
  }
  function deleteRoute(id) {
    return store.deleteRoute(id)
  }
  async function testRoute(input) {
    const virtualModel = typeof input === 'string' ? input : input && input.virtualModel
    const prompt = (input && input.prompt) || '请只回复 OK'
    const maxTokens = Math.min(256, Math.max(1, Number(input && input.maxTokens) || 16))
    const startedAt = Date.now()
    if (!virtualModel) {
      return { ok: false, error: '缺少虚拟模型名称', errorClass: 'invalid_request', attempts: [] }
    }
    const body = {
      model: virtualModel,
      messages: [{ role: 'user', content: String(prompt) }],
      max_tokens: maxTokens,
      stream: false,
    }
    try {
      const result = await forwarder.execute({
        requestId: crypto.randomUUID(),
        startedAt,
        ingressProtocol: 'openai',
        endpoint: 'chat',
        model: virtualModel,
        rawBody: body,
        stream: false,
        geminiJsonArray: false,
        clientHeaders: {},
        sink: createSilentSink(),
        isTest: true,
      })
      let content = ''
      try {
        const parsed = JSON.parse(result.body)
        const message = parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].message
        content = message && typeof message.content === 'string' ? message.content : ''
      } catch {
        content = ''
      }
      return {
        ok: true,
        latencyMs: result.totalLatencyMs,
        status: result.status,
        providerId: result.providerId,
        providerName: result.providerName,
        resolvedModel: result.resolvedModel,
        content,
        usage: result.usage,
        attempts: sanitizeAttempts(result.attempts),
      }
    } catch (err) {
      if (err instanceof GatewayError) {
        return {
          ok: false,
          error: err.message,
          errorClass: err.errorClass,
          status: err.status,
          latencyMs: Date.now() - startedAt,
          providerId: err.providerId,
          providerName: err.providerName,
          resolvedModel: err.resolvedModel,
          attempts: sanitizeAttempts(err.attempts),
        }
      }
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
        errorClass: 'internal_error',
        latencyMs: Date.now() - startedAt,
        attempts: [],
      }
    }
  }

  // ---- api keys ----
  function listApiKeys() {
    return store.listApiKeys().map((k) => {
      const daily = stats.getApiKeyDailyUsage(k.id)
      const minute = quota.getMinuteUsage(k.id)
      return Object.assign({}, k, {
        usage: {
          requestsPerMinute: minute.requestsPerMinute,
          requestsPerDay: daily.requestsToday,
          tokensPerMinute: minute.tokensPerMinute,
          tokensPerDay: daily.tokensToday,
        },
      })
    })
  }
  function createApiKey(input) {
    return store.createApiKey(input)
  }
  function updateApiKey(id, input) {
    return store.updateApiKey(id, input)
  }
  function deleteApiKey(id) {
    return store.deleteApiKey(id)
  }

  // ---- logs / stats / health ----
  function listLogs(filter) {
    return stats.queryLogs(filter)
  }
  function getLog(requestId) {
    return stats.getLog(requestId)
  }
  function getLogFilterOptions() {
    return stats.logFilterOptions()
  }
  function clearLogs() {
    stats.clearLogs()
  }
  function queryStats(options) {
    return stats.queryStats(options)
  }
  function getOverview(options) {
    return stats.getOverview(options)
  }
  function resetStats(since, until) {
    stats.resetStats(since, until)
  }
  function getHealth() {
    const providers = new Map(store.listProviders().map((p) => [p.id, p.name]))
    const routes = store.listRoutes()
    const targetEnabled = new Map()
    for (const r of routes) {
      for (const t of r.targets) {
        targetEnabled.set(t.providerId + '::' + t.modelId, { enabled: t.enabled !== false, route: r.virtualModel })
      }
    }
    return health.list().map((h) => {
      const info = targetEnabled.get(h.key)
      return Object.assign({}, h, {
        providerName: providers.get(h.providerId) || h.providerId,
        route: info ? info.route : null,
        targetEnabled: info ? info.enabled : false,
      })
    })
  }
  function resetHealth() {
    health.reset()
  }
  function clearData() {
    stats.clearLogs()
    stats.resetStats()
    health.reset()
    quota.reset()
    store.flush()
    return { cleared: true }
  }

  // ---- config export / import ----
  function exportConfig(options) {
    return JSON.stringify(store.exportConfig(options || {}), null, 2)
  }
  function importConfig(raw, options) {
    return store.importConfig(raw, options || {})
  }

  function flush() {
    store.flush()
  }
  function close() {
    store.close()
  }

  return {
    getStatus,
    start,
    stop,
    restart,
    updateSettings,
    getSettings: () => effectiveSettings(),
    getDefaults: () => {
      const defaults = store.defaults
      const settings = devMode ? Object.assign({}, defaults.settings, { port: devDefaultPort }) : defaults.settings
      return Object.assign({}, defaults, { settings })
    },
    listProviders,
    createProvider,
    updateProvider,
    getProviderDeleteImpact,
    duplicateProvider,
    deleteProvider,
    fetchProviderModels,
    listRoutes,
    createRoute,
    updateRoute,
    deleteRoute,
    testRoute,
    listApiKeys,
    createApiKey,
    updateApiKey,
    deleteApiKey,
    listLogs,
    getLog,
    getLogFilterOptions,
    clearLogs,
    queryStats,
    getOverview,
    resetStats,
    getHealth,
    resetHealth,
    clearData,
    exportConfig,
    importConfig,
    flush,
    close,
    // exposed for tests / advanced usage
    _internal: { store, health, stats, quota, forwarder, server },
  }
}

module.exports = { createGatewayManager, pluginVersion }
