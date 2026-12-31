'use strict'

const path = require('node:path')
const os = require('node:os')
const { createGatewayManager } = require('./gateway')

const DEV_DEFAULT_PORT = 8788

function detectDevMode() {
  if (process.env.LITE_LLM_GATEWAY_DEV === '1') return true
  if (process.env.NODE_ENV === 'development') return true
  try {
    const location = window.location
    if (location && (location.protocol === 'http:' || location.protocol === 'https:')) {
      const host = String(location.hostname || '').toLowerCase()
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true
    }
  } catch {
    // fall through
  }
  return false
}

function resolveDevDefaultPort() {
  const fromEnv = Number(process.env.LITE_LLM_GATEWAY_DEV_PORT)
  if (Number.isFinite(fromEnv) && fromEnv >= 1 && fromEnv <= 65535) return Math.round(fromEnv)
  return DEV_DEFAULT_PORT
}

const INSTANCE_KEY = '__ztoolsLiteLlmGatewayManager__'

function resolveDataDir() {
  if (process.env.LITE_LLM_GATEWAY_DATA_DIR) return process.env.LITE_LLM_GATEWAY_DATA_DIR
  try {
    const ztools = typeof window !== 'undefined' && window.ztools
    if (ztools && typeof ztools.getPath === 'function') {
      const base =
        ztools.getPath('userData') ||
        ztools.getPath('appData') ||
        ztools.getPath('home')
      if (base) return path.join(base, 'ztools-lite-llm-gateway')
    }
  } catch (err) {
    console.warn('[lite-llm-gateway] 无法获取 ZTools 用户数据目录:', err && err.message)
  }
  try {
    return path.join(os.homedir(), '.ztools-lite-llm-gateway')
  } catch {
    return path.join(os.tmpdir(), 'ztools-lite-llm-gateway')
  }
}

function getManager() {
  let manager = globalThis[INSTANCE_KEY]
  if (!manager) {
    manager = createGatewayManager({
      dataDir: resolveDataDir(),
      persist: true,
      devMode: detectDevMode(),
      devDefaultPort: resolveDevDefaultPort(),
    })
    globalThis[INSTANCE_KEY] = manager
    if (manager.getSettings().autoStart) {
      manager.start().catch((err) => {
        console.warn('[lite-llm-gateway] 自动启动网关失败:', err && err.message)
      })
    }
    process.on('exit', () => {
      try {
        manager.flush()
      } catch {
        // ignore
      }
    })
  }
  return manager
}

const manager = getManager()

// 通过 window 对象向渲染进程注入 Node.js 能力
window.services = {
  gateway: {
    // ---- lifecycle & settings ----
    getStatus: () => manager.getStatus(),
    start: () => manager.start(),
    stop: () => manager.stop(),
    restart: () => manager.restart(),
    getSettings: () => manager.getSettings(),
    updateSettings: (patch) => manager.updateSettings(patch),
    getDefaults: () => manager.getDefaults(),

    // ---- providers ----
    listProviders: () => manager.listProviders(),
    createProvider: (input) => manager.createProvider(input),
    updateProvider: (id, input) => manager.updateProvider(id, input),
    getProviderDeleteImpact: (id) => manager.getProviderDeleteImpact(id),
    duplicateProvider: (id) => manager.duplicateProvider(id),
    deleteProvider: (id, options) => manager.deleteProvider(id, options),
    fetchProviderModels: (id) => manager.fetchProviderModels(id),

    // ---- routes ----
    listRoutes: () => manager.listRoutes(),
    createRoute: (input) => manager.createRoute(input),
    updateRoute: (id, input) => manager.updateRoute(id, input),
    deleteRoute: (id) => manager.deleteRoute(id),
    testRoute: (input) => manager.testRoute(input),

    // ---- api keys ----
    listApiKeys: () => manager.listApiKeys(),
    createApiKey: (input) => manager.createApiKey(input),
    updateApiKey: (id, input) => manager.updateApiKey(id, input),
    deleteApiKey: (id) => manager.deleteApiKey(id),

    // ---- logs / stats / health ----
    listLogs: (filter) => manager.listLogs(filter),
    getLog: (requestId) => manager.getLog(requestId),
    getLogFilterOptions: () => manager.getLogFilterOptions(),
    clearLogs: () => manager.clearLogs(),
    queryStats: (options) => manager.queryStats(options),
    getOverview: (options) => manager.getOverview(options),
    resetStats: (since, until) => manager.resetStats(since, until),
    getHealth: () => manager.getHealth(),
    resetHealth: () => manager.resetHealth(),
    clearData: () => manager.clearData(),

    // ---- config export / import ----
    exportConfig: (options) => manager.exportConfig(options),
    importConfig: (raw, options) => manager.importConfig(raw, options),
  },
}

window.addEventListener('beforeunload', () => {
  try {
    manager.flush()
  } catch {
    // ignore
  }
})
