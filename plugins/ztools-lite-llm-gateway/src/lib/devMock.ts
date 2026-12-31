import type {
  ApiKey,
  ApiKeyInput,
  CreateApiKeyResponse,
  GatewayApi,
  GatewayStatus,
  HealthEntry,
  ImportResult,
  LogFilter,
  LogFilterOptions,
  LogListResponse,
  OverviewResponse,
  Provider,
  ProviderDeleteImpact,
  ProviderInput,
  ProviderModelsResult,
  RequestLog,
  Route,
  RouteInput,
  Settings,
  StatBucket,
  StatsResponse,
  TestRouteResult,
} from './types'
import { localDateKey, rangeForDays } from './format'

const DAY = 24 * 60 * 60 * 1000

let uid = 100
function nextId(prefix: string): string {
  uid += 1
  return `${prefix}_${uid}`
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v))
}

const DEFAULT_SETTINGS: Settings = {
  host: '127.0.0.1',
  port: import.meta.env.DEV ? 8788 : 8787,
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

function emptyBucket(bucket: string): StatBucket {
  return {
    bucket,
    count: 0,
    success_count: 0,
    error_count: 0,
    cancelled_count: 0,
    failover_count: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    reasoning_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    total_tokens: 0,
    avg_latency_ms: 0,
    avg_upstream_latency_ms: 0,
    avg_ttfb_ms: 0,
    avg_throughput_tps: 0,
  }
}

export function createDevMockApi(): GatewayApi {
  let running = true
  let startedAt: string | null = new Date(Date.now() - 42 * 60 * 1000).toISOString()
  let uptimeBase = Date.now() - 42 * 60 * 1000
  let lastError: GatewayStatus['lastError'] = null
  let settings: Settings = clone(DEFAULT_SETTINGS)

  const now = Date.now()
  let providers: Provider[] = [
    {
      id: 'prv_openai',
      name: 'OpenAI 主账号',
      vendor: 'openai',
      protocol: 'openai',
      apiBase: 'https://api.openai.com/v1',
      authMode: 'api_key',
      headers: {},
      sessionIdHeaders: ['x-claude-code-session-id'],
      models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1'],
      hasApiKey: true,
      apiKeyHint: '••••••••7kQ2',
      enabled: true,
      createdAt: new Date(now - 5 * DAY).toISOString(),
      updatedAt: new Date(now - 2 * DAY).toISOString(),
    },
    {
      id: 'prv_deepseek',
      name: 'DeepSeek 备用',
      vendor: 'deepseek',
      protocol: 'openai',
      apiBase: 'https://api.deepseek.com/v1',
      authMode: 'api_key',
      headers: {},
      sessionIdHeaders: ['CommandCode-Session-Id'],
      models: ['deepseek-chat', 'deepseek-reasoner'],
      hasApiKey: true,
      apiKeyHint: '••••••••9fLm',
      enabled: true,
      createdAt: new Date(now - 4 * DAY).toISOString(),
      updatedAt: new Date(now - DAY).toISOString(),
    },
    {
      id: 'prv_anthropic',
      name: 'Anthropic Claude',
      vendor: 'anthropic',
      protocol: 'anthropic',
      apiBase: 'https://api.anthropic.com',
      authMode: 'api_key',
      headers: {},
      sessionIdHeaders: [],
      models: ['claude-sonnet-4-5', 'claude-opus-4-1'],
      hasApiKey: false,
      apiKeyHint: '',
      enabled: true,
      createdAt: new Date(now - 3 * DAY).toISOString(),
      updatedAt: new Date(now - 3 * DAY).toISOString(),
    },
  ]

  let routes: Route[] = [
    {
      id: 'rte_smart',
      virtualModel: 'gpt-4o-smart',
      targets: [
        { providerId: 'prv_openai', modelId: 'gpt-4o', weight: 10, enabled: true },
        { providerId: 'prv_deepseek', modelId: 'deepseek-chat', weight: 5, enabled: true },
        { providerId: 'prv_openai', modelId: 'gpt-4.1', weight: 1, enabled: false },
      ],
      routingStrategy: 'priority',
      enabled: true,
      createdAt: new Date(now - 5 * DAY).toISOString(),
      updatedAt: new Date(now - DAY).toISOString(),
    },
    {
      id: 'rte_claude',
      virtualModel: 'claude-sonnet',
      targets: [{ providerId: 'prv_anthropic', modelId: 'claude-sonnet-4-5', weight: 1, enabled: true }],
      routingStrategy: null,
      enabled: true,
      createdAt: new Date(now - 3 * DAY).toISOString(),
      updatedAt: new Date(now - 3 * DAY).toISOString(),
    },
    {
      id: 'rte_reasoner',
      virtualModel: 'deepseek-reasoner',
      targets: [{ providerId: 'prv_deepseek', modelId: 'deepseek-reasoner', weight: 1, enabled: true }],
      routingStrategy: 'latency',
      enabled: false,
      createdAt: new Date(now - 2 * DAY).toISOString(),
      updatedAt: new Date(now - 2 * DAY).toISOString(),
    },
  ]

  let apiKeys: ApiKey[] = [
    {
      id: 'key_desktop',
      name: '桌面客户端',
      keyPrefix: 'sk-lgw-8f2c1…',
      quota: { requestsPerMinute: 60, requestsPerDay: 2000, tokensPerMinute: null, tokensPerDay: 500000 },
      allowedModels: null,
      status: 'active',
      createdAt: new Date(now - 6 * DAY).toISOString(),
      updatedAt: new Date(now - 2 * DAY).toISOString(),
    },
    {
      id: 'key_ci',
      name: 'CI 测试 Key',
      keyPrefix: 'sk-lgw-1d7a9…',
      quota: { requestsPerMinute: 10, requestsPerDay: 100, tokensPerMinute: null, tokensPerDay: null },
      allowedModels: ['gpt-4o-smart'],
      status: 'active',
      createdAt: new Date(now - 2 * DAY).toISOString(),
      updatedAt: new Date(now - 2 * DAY).toISOString(),
    },
  ]

  // Deterministic pseudo logs across the past week for dashboard previews.
  const logs: RequestLog[] = []
  let seed = 42
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
  const models = ['gpt-4o-smart', 'gpt-4o-smart', 'gpt-4o-smart', 'claude-sonnet', 'deepseek-reasoner']
  for (let i = 0; i < 28; i++) {
    const dayOffset = Math.min(6, Math.floor(i / 4))
    const ts = new Date(now - dayOffset * DAY - Math.floor(rand() * 8 * 3600 * 1000)).toISOString()
    const model = models[Math.floor(rand() * models.length)]
    const isClaude = model === 'claude-sonnet'
    const failed = i === 2 || i === 11 || i === 21
    const failover = model === 'gpt-4o-smart' && (i === 5 || i === 14)
    const providerId = isClaude ? 'prv_anthropic' : failover ? 'prv_deepseek' : 'prv_openai'
    const providerName = providers.find((p) => p.id === providerId)?.name || providerId
    const resolvedModel =
      isClaude ? 'claude-sonnet-4-5' : model === 'deepseek-reasoner' ? 'deepseek-reasoner' : failover ? 'deepseek-chat' : 'gpt-4o'
    const prompt = 120 + Math.floor(rand() * 800)
    const completion = failed ? 0 : 40 + Math.floor(rand() * 400)
    const latency = failed ? 900 + Math.floor(rand() * 1200) : 420 + Math.floor(rand() * 2200)
    const attempts = failover
      ? [
          {
            index: 0,
            providerId: 'prv_openai',
            providerName: 'OpenAI 主账号',
            modelId: 'gpt-4o',
            protocol: 'openai',
            ok: false,
            resolved: false,
            httpStatus: 429,
            errorClass: 'rate_limited',
            errorMessage: 'HTTP 429: rate limit exceeded',
            latencyMs: 180,
          },
          {
            index: 1,
            providerId,
            providerName,
            modelId: resolvedModel,
            protocol: isClaude ? 'anthropic' : 'openai',
            ok: true,
            resolved: true,
            httpStatus: 200,
            errorClass: null,
            errorMessage: null,
            latencyMs: latency,
          },
        ]
      : [
          {
            index: 0,
            providerId,
            providerName,
            modelId: resolvedModel,
            protocol: isClaude ? 'anthropic' : 'openai',
            ok: !failed,
            resolved: true,
            httpStatus: failed ? 500 : 200,
            errorClass: failed ? 'transient' : null,
            errorMessage: failed ? 'HTTP 500: upstream internal error' : null,
            latencyMs: latency,
          },
        ]
    logs.push({
      requestId: `req_demo_${String(1000 + i)}`,
      ts,
      virtualModel: model,
      ingressProtocol: 'openai',
      egressProtocol: isClaude ? 'anthropic' : 'openai',
      resolvedProvider: providerId,
      resolvedProviderName: providerName,
      resolvedModel,
      stream: rand() > 0.4,
      status: failed ? 'error' : 'success',
      errorClass: failed ? 'transient' : null,
      errorMessage: failed ? '上游连接超时或返回 5xx' : null,
      errorSource: failed ? 'upstream' : null,
      httpStatus: failed ? 502 : 200,
      finishReason: failed ? null : 'stop',
      totalLatencyMs: latency + (failover ? 180 : 0),
      upstreamLatencyMs: latency,
      ttfbMs: failed ? null : Math.floor(latency * 0.18),
      throughputTps: failed || completion === 0 ? 0 : Math.round((completion / (latency / 1000)) * 10) / 10,
      promptTokens: prompt,
      completionTokens: completion,
      reasoningTokens: model === 'deepseek-reasoner' && !failed ? 80 : 0,
      cacheReadTokens: model === 'gpt-4o-smart' && !failover && !failed ? 120 : 0,
      cacheWriteTokens: 0,
      totalTokens: failed ? 0 : prompt + completion,
      apiKeyId: i % 3 === 0 ? 'key_desktop' : i % 7 === 0 ? 'key_ci' : null,
      apiKeyName: i % 3 === 0 ? '桌面客户端' : i % 7 === 0 ? 'CI 测试 Key' : null,
      clientIp: '127.0.0.1',
      userAgent: i % 2 === 0 ? 'openai-python/1.54.0' : 'curl/8.5.0',
      sessionId: i % 3 === 0 ? `sess_demo_${(i % 4) + 1}` : null,
      requestHeaders: {
        'content-type': 'application/json',
        'user-agent': i % 2 === 0 ? 'openai-python/1.54.0' : 'curl/8.5.0',
        authorization: 'Bearer ***',
        accept: '*/*',
      },
      requestPreview: JSON.stringify({
        model,
        stream: rand() > 0.4,
        messages: [{ role: 'user', content: '请用一句话介绍 LiteLLM Gateway 的故障转移能力。' }],
      }),
      responsePreview: failed ? null : `这是一个轻量级网关示例响应（${model}）。`,
      attempts,
    })
  }
  logs.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime())

  function dayKeyOf(iso: string): string {
    return localDateKey(new Date(iso))
  }

  function inRange(ts: string, since?: string, until?: string): boolean {
    const t = new Date(ts).getTime()
    if (since && t < new Date(since).getTime()) return false
    if (until && t > new Date(until).getTime()) return false
    return true
  }

  function aggregateLogs(filtered: RequestLog[], keyFn: (log: RequestLog) => string): StatBucket[] {
    const map = new Map<string, { metrics: StatBucket; latencySum: number; ttfbSum: number; ttfbCount: number; tpsSum: number; tpsCount: number }>()
    for (const log of filtered) {
      const key = keyFn(log)
      let entry = map.get(key)
      if (!entry) {
        entry = { metrics: emptyBucket(key), latencySum: 0, ttfbSum: 0, ttfbCount: 0, tpsSum: 0, tpsCount: 0 }
        map.set(key, entry)
      }
      const m = entry.metrics
      m.count += 1
      if (log.status === 'success') m.success_count += 1
      else if (log.status === 'error') m.error_count += 1
      else m.cancelled_count += 1
      m.failover_count += Math.max(0, log.attempts.length - 1)
      m.prompt_tokens += log.promptTokens
      m.completion_tokens += log.completionTokens
      m.reasoning_tokens += log.reasoningTokens
      m.cache_read_tokens += log.cacheReadTokens
      m.cache_write_tokens += log.cacheWriteTokens
      m.total_tokens += log.totalTokens
      entry.latencySum += log.totalLatencyMs
      if (log.ttfbMs != null) {
        entry.ttfbSum += log.ttfbMs
        entry.ttfbCount += 1
      }
      if (log.throughputTps > 0) {
        entry.tpsSum += log.throughputTps
        entry.tpsCount += 1
      }
    }
    return Array.from(map.values())
      .map(({ metrics, latencySum, ttfbSum, ttfbCount, tpsSum, tpsCount }) => ({
        ...metrics,
        avg_latency_ms: metrics.count ? Math.round((latencySum / metrics.count) * 10) / 10 : 0,
        avg_upstream_latency_ms: metrics.count ? Math.round((latencySum / metrics.count) * 10) / 10 : 0,
        avg_ttfb_ms: ttfbCount ? Math.round((ttfbSum / ttfbCount) * 10) / 10 : 0,
        avg_throughput_tps: tpsCount ? Math.round((tpsSum / tpsCount) * 10) / 10 : 0,
      }))
      .sort((a, b) => b.count - a.count || a.bucket.localeCompare(b.bucket))
  }

  function aggregateTotals(filtered: RequestLog[]): StatBucket {
    const rows = aggregateLogs(filtered, () => 'total')
    return rows[0] || emptyBucket('total')
  }

  const health: HealthEntry[] = [
    {
      key: 'prv_openai::gpt-4o',
      providerId: 'prv_openai',
      modelId: 'gpt-4o',
      providerName: 'OpenAI 主账号',
      route: 'gpt-4o-smart',
      targetEnabled: true,
      state: 'healthy',
      healthy: true,
      probing: false,
      consecutiveFailures: 0,
      coolingReason: null,
      until: null,
      remainingSeconds: 0,
      latencyMs: 860,
      latencySamples: 18,
      lastFailureAt: null,
      lastSuccessAt: now - 120000,
      lastError: null,
      totalFailures: 1,
      totalSuccesses: 17,
    },
    {
      key: 'prv_deepseek::deepseek-chat',
      providerId: 'prv_deepseek',
      modelId: 'deepseek-chat',
      providerName: 'DeepSeek 备用',
      route: 'gpt-4o-smart',
      targetEnabled: true,
      state: 'cooling',
      healthy: false,
      probing: false,
      consecutiveFailures: 2,
      coolingReason: 'rate_limited',
      until: Date.now() + 35000,
      remainingSeconds: 35,
      latencyMs: 1240,
      latencySamples: 6,
      lastFailureAt: now - 25000,
      lastSuccessAt: now - 300000,
      lastError: 'HTTP 429: rate limit exceeded',
      totalFailures: 3,
      totalSuccesses: 5,
    },
    {
      key: 'prv_anthropic::claude-sonnet-4-5',
      providerId: 'prv_anthropic',
      modelId: 'claude-sonnet-4-5',
      providerName: 'Anthropic Claude',
      route: 'claude-sonnet',
      targetEnabled: true,
      state: 'healthy',
      healthy: true,
      probing: false,
      consecutiveFailures: 0,
      coolingReason: null,
      until: null,
      remainingSeconds: 0,
      latencyMs: 1580,
      latencySamples: 9,
      lastFailureAt: null,
      lastSuccessAt: now - 600000,
      lastError: null,
      totalFailures: 0,
      totalSuccesses: 9,
    },
  ]

  const status = (): GatewayStatus => {
    const host = settings.host === '0.0.0.0' ? '127.0.0.1' : settings.host
    return {
      running,
      host: settings.host,
      port: settings.port,
      rootUrl: `http://${host}:${settings.port}`,
      baseUrl: `http://${host}:${settings.port}/v1`,
      startedAt: running ? startedAt : null,
      uptimeMs: running ? Date.now() - uptimeBase : 0,
      lastError,
      dataDir: '（浏览器预览模式 · 模拟数据）',
      version: '0.0.1',
      activeConnections: running ? 1 : 0,
      requireApiKey: settings.requireApiKey,
      autoStart: settings.autoStart,
    }
  }

  const api: GatewayApi = {
    async getStatus() {
      return status()
    },
    async start() {
      running = true
      startedAt = new Date().toISOString()
      uptimeBase = Date.now()
      lastError = null
      return status()
    },
    async stop() {
      running = false
      startedAt = null
      return status()
    },
    async restart() {
      running = true
      const base = Date.now()
      startedAt = new Date().toISOString()
      uptimeBase = base
      lastError = null
      return status()
    },
    async getSettings() {
      return clone(settings)
    },
    async updateSettings(patch) {
      settings = { ...settings, ...patch }
      return clone(settings)
    },
    async getDefaults() {
      return { settings: clone(DEFAULT_SETTINGS), vendors: {} }
    },

    async listProviders() {
      return clone(providers)
    },
    async createProvider(input: ProviderInput) {
      if (providers.some((p) => p.name.toLowerCase() === input.name.toLowerCase())) {
        throw new Error(`已存在同名服务商: ${input.name}`)
      }
      const created: Provider = {
        id: nextId('prv'),
        name: input.name,
        vendor: input.vendor,
        protocol: input.protocol,
        apiBase: input.apiBase,
        authMode: input.authMode,
        headers: input.headers || {},
        sessionIdHeaders: input.sessionIdHeaders || [],
        models: [],
        hasApiKey: !!input.apiKey,
        apiKeyHint: input.apiKey ? '••••••••' + input.apiKey.slice(-4) : '',
        enabled: input.enabled,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      providers = [...providers, created]
      return clone(created)
    },
    async updateProvider(id: string, input: Partial<ProviderInput>) {
      const idx = providers.findIndex((p) => p.id === id)
      if (idx < 0) throw new Error('服务商不存在')
      const prev = providers[idx]
      const next: Provider = {
        ...prev,
        ...input,
        headers: input.headers ?? prev.headers,
        sessionIdHeaders: input.sessionIdHeaders ?? prev.sessionIdHeaders,
        hasApiKey: input.clearApiKey ? false : input.apiKey ? true : prev.hasApiKey,
        apiKeyHint: input.clearApiKey
          ? ''
          : input.apiKey
            ? '••••••••' + input.apiKey.slice(-4)
            : prev.apiKeyHint,
        updatedAt: new Date().toISOString(),
      }
      providers = providers.map((p) => (p.id === id ? next : p))
      return clone(next)
    },
    async getProviderDeleteImpact(id: string): Promise<ProviderDeleteImpact> {
      const provider = providers.find((p) => p.id === id)
      if (!provider) throw new Error('服务商不存在')
      const impacted = routes
        .filter((r) => r.targets.some((t) => t.providerId === id))
        .map((r) => {
          const targetCount = r.targets.filter((t) => t.providerId === id).length
          const remainingTargetCount = r.targets.length - targetCount
          return {
            routeId: r.id,
            virtualModel: r.virtualModel,
            targetCount,
            remainingTargetCount,
            willDeleteRoute: remainingTargetCount === 0,
          }
        })
      return {
        providerId: id,
        providerName: provider.name,
        routeCount: impacted.length,
        targetCount: impacted.reduce((sum, r) => sum + r.targetCount, 0),
        routes: impacted,
      }
    },
    async duplicateProvider(id: string) {
      const source = providers.find((p) => p.id === id)
      if (!source) throw new Error('服务商不存在')
      let copyName = source.name + ' 副本'
      let n = 2
      while (providers.some((p) => p.name.toLowerCase() === copyName.toLowerCase())) {
        copyName = source.name + ' 副本 ' + n
        n += 1
      }
      const ts = new Date().toISOString()
      const copy: Provider = { ...clone(source), id: nextId('prv'), name: copyName, createdAt: ts, updatedAt: ts }
      providers = [...providers, copy]
      return clone(copy)
    },
    async deleteProvider(id: string, options) {
      const impact = await api.getProviderDeleteImpact(id)
      if (impact.routeCount > 0 && !(options && options.force)) {
        throw new Error('服务商仍被路由引用，请确认影响后强制删除')
      }
      providers = providers.filter((p) => p.id !== id)
      let updatedRoutes = 0
      let deletedRoutes = 0
      const nextRoutes: Route[] = []
      for (const r of routes) {
        const before = r.targets.length
        const targets = r.targets.filter((t) => t.providerId !== id)
        if (targets.length === 0) {
          deletedRoutes += 1
          continue
        }
        if (targets.length !== before) {
          updatedRoutes += 1
          nextRoutes.push({ ...r, targets, updatedAt: new Date().toISOString() })
        } else {
          nextRoutes.push(r)
        }
      }
      routes = nextRoutes
      return { deleted: true, updatedRoutes, deletedRoutes }
    },
    async fetchProviderModels(id: string): Promise<ProviderModelsResult> {
      const provider = providers.find((p) => p.id === id)
      if (!provider) throw new Error('服务商不存在')
      await new Promise((r) => setTimeout(r, 350))
      const models =
        provider.protocol === 'anthropic'
          ? ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5']
          : provider.protocol === 'gemini'
            ? ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash']
            : ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'o4-mini']
      providers = providers.map((p) => (p.id === id ? { ...p, models, updatedAt: new Date().toISOString() } : p))
      return { models, latencyMs: 320, provider: clone(providers.find((p) => p.id === id)!) }
    },

    async listRoutes() {
      return clone(routes)
    },
    async createRoute(input: RouteInput) {
      if (routes.some((r) => r.virtualModel === input.virtualModel)) throw new Error(`虚拟模型已存在: ${input.virtualModel}`)
      const created: Route = {
        id: nextId('rte'),
        virtualModel: input.virtualModel,
        targets: input.targets,
        routingStrategy: input.routingStrategy,
        enabled: input.enabled,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      routes = [...routes, created]
      return clone(created)
    },
    async updateRoute(id: string, input: RouteInput) {
      const idx = routes.findIndex((r) => r.id === id)
      if (idx < 0) throw new Error('路由不存在')
      const next: Route = { ...routes[idx], ...input, updatedAt: new Date().toISOString() }
      routes = routes.map((r) => (r.id === id ? next : r))
      return clone(next)
    },
    async deleteRoute(id: string) {
      routes = routes.filter((r) => r.id !== id)
    },
    async testRoute(input): Promise<TestRouteResult> {
      await new Promise((r) => setTimeout(r, 450))
      const route = routes.find((r) => r.virtualModel === input.virtualModel && r.enabled)
      if (!route) {
        return { ok: false, error: `未找到虚拟模型路由: ${input.virtualModel}`, errorClass: 'route_not_found', attempts: [] }
      }
      const target = route.targets.find((t) => t.enabled)
      if (!target) {
        return { ok: false, error: '该路由没有启用的上游目标', errorClass: 'no_available_target', attempts: [] }
      }
      const provider = providers.find((p) => p.id === target.providerId)
      return {
        ok: true,
        latencyMs: 512,
        status: 200,
        providerId: target.providerId,
        providerName: provider?.name || target.providerId,
        resolvedModel: target.modelId,
        content: 'OK（浏览器预览模式的模拟响应）',
        usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
        attempts: [
          {
            index: 0,
            providerId: target.providerId,
            providerName: provider?.name || target.providerId,
            modelId: target.modelId,
            protocol: provider?.protocol || 'openai',
            ok: true,
            resolved: true,
            httpStatus: 200,
            errorClass: null,
            errorMessage: null,
            latencyMs: 512,
          },
        ],
      }
    },

    async listApiKeys() {
      return clone(
        apiKeys.map((k) => ({
          ...k,
          usage: {
            requestsPerMinute: k.status === 'active' ? 4 : 0,
            requestsPerDay: k.id === 'key_desktop' ? 37 : 6,
            tokensPerMinute: k.id === 'key_desktop' ? 1840 : 420,
            tokensPerDay: k.id === 'key_desktop' ? 48210 : 3900,
          },
        }))
      )
    },
    async createApiKey(input: ApiKeyInput): Promise<CreateApiKeyResponse> {
      if (apiKeys.some((k) => k.name.toLowerCase() === input.name.toLowerCase())) {
        throw new Error(`已存在同名 API Key: ${input.name}`)
      }
      const secret = input.secret?.trim() || 'sk-lgw-' + Math.random().toString(16).slice(2, 14) + Math.random().toString(16).slice(2, 10)
      const created: ApiKey = {
        id: nextId('key'),
        name: input.name,
        keyPrefix: secret.slice(0, 10) + '…',
        quota: {
          requestsPerMinute: null,
          requestsPerDay: null,
          tokensPerMinute: null,
          tokensPerDay: null,
          ...(input.quota || {}),
        },
        allowedModels: input.allowedModels ?? null,
        status: input.status || 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      apiKeys = [...apiKeys, created]
      return { apiKey: clone(created), secret }
    },
    async updateApiKey(id: string, input: Partial<ApiKeyInput>) {
      const idx = apiKeys.findIndex((k) => k.id === id)
      if (idx < 0) throw new Error('API Key 不存在')
      const prev = apiKeys[idx]
      const next: ApiKey = {
        ...prev,
        name: input.name ?? prev.name,
        quota: { ...prev.quota, ...(input.quota || {}) },
        allowedModels: input.allowedModels !== undefined ? input.allowedModels : prev.allowedModels,
        status: input.status ?? prev.status,
        updatedAt: new Date().toISOString(),
      }
      apiKeys = apiKeys.map((k) => (k.id === id ? next : k))
      return clone(next)
    },
    async deleteApiKey(id: string) {
      apiKeys = apiKeys.filter((k) => k.id !== id)
    },

    async listLogs(filter: LogFilter = {}): Promise<LogListResponse> {
      const q = (filter.q || '').trim().toLowerCase()
      const filtered = logs.filter((log) => {
        if (filter.requestId && !log.requestId.includes(filter.requestId)) return false
        if (filter.model && log.virtualModel !== filter.model) return false
        if (filter.providerId && log.resolvedProvider !== filter.providerId) return false
        if (filter.status && log.status !== filter.status) return false
        if (filter.errorClass && log.errorClass !== filter.errorClass) return false
        if (filter.apiKeyId && (log.apiKeyId || 'anonymous') !== filter.apiKeyId) return false
        if (filter.since && new Date(log.ts).getTime() < new Date(filter.since).getTime()) return false
        if (filter.until && new Date(log.ts).getTime() > new Date(filter.until).getTime()) return false
        if (q) {
          const hay = [log.requestId, log.virtualModel, log.resolvedProviderName, log.resolvedModel, log.errorClass, log.errorMessage, log.apiKeyName, log.sessionId]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
      const limit = Math.min(500, Math.max(1, filter.limit || 50))
      const offset = Math.max(0, filter.offset || 0)
      return { total: filtered.length, limit, offset, entries: clone(filtered.slice(offset, offset + limit)) }
    },
    async getLog(requestId: string) {
      const log = logs.find((l) => l.requestId === requestId)
      return log ? clone(log) : null
    },
    async getLogFilterOptions(): Promise<LogFilterOptions> {
      return {
        models: Array.from(new Set(logs.map((l) => l.virtualModel).filter(Boolean))) as string[],
        providers: Array.from(new Set(logs.map((l) => l.resolvedProvider).filter(Boolean))) as string[],
        statuses: Array.from(new Set(logs.map((l) => l.status))),
        errorClasses: Array.from(new Set(logs.map((l) => l.errorClass).filter(Boolean))) as string[],
      }
    },
    async clearLogs() {
      logs.length = 0
    },
    async queryStats(options): Promise<StatsResponse> {
      const filtered = logs.filter((l) => inRange(l.ts, options.since, options.until))
      const keyFn =
        options.groupBy === 'provider'
          ? (l: RequestLog) => l.resolvedProvider || 'unknown'
          : options.groupBy === 'apiKey'
            ? (l: RequestLog) => l.apiKeyId || 'anonymous'
            : options.groupBy === 'target'
              ? (l: RequestLog) => `${l.resolvedProvider || 'unknown'}/${l.resolvedModel || ''}`
              : (l: RequestLog) => l.virtualModel || 'unknown'
      const since = options.since ? localDateKey(new Date(options.since)) : localDateKey(new Date())
      const until = options.until ? localDateKey(new Date(options.until)) : localDateKey(new Date())
      return { since, until, buckets: aggregateLogs(filtered, keyFn) }
    },
    async getOverview(options = {}): Promise<OverviewResponse> {
      const range = rangeForDays(7)
      const since = options.since || range.since
      const until = options.until || range.until
      const filtered = logs.filter((l) => inRange(l.ts, since, until))
      const dayMap = new Map<string, RequestLog[]>()
      for (const log of filtered) {
        const key = dayKeyOf(log.ts)
        if (!dayMap.has(key)) dayMap.set(key, [])
        dayMap.get(key)!.push(log)
      }
      const series = Array.from(dayMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, items]) => {
          const t = aggregateTotals(items)
          return {
            date,
            count: t.count,
            success_count: t.success_count,
            error_count: t.error_count,
            cancelled_count: t.cancelled_count,
            failover_count: t.failover_count,
            prompt_tokens: t.prompt_tokens,
            completion_tokens: t.completion_tokens,
            total_tokens: t.total_tokens,
            avg_latency_ms: t.avg_latency_ms,
            avg_throughput_tps: t.avg_throughput_tps,
          }
        })
      return {
        since: localDateKey(new Date(since)),
        until: localDateKey(new Date(until)),
        totals: aggregateTotals(filtered),
        series,
      }
    },
    async resetStats() {
      logs.length = 0
    },
    async getHealth() {
      return clone(health)
    },
    async resetHealth() {
      health.forEach((h) => {
        h.state = 'healthy'
        h.healthy = true
        h.consecutiveFailures = 0
        h.coolingReason = null
        h.remainingSeconds = 0
        h.until = null
        h.lastError = null
        h.probing = false
      })
    },
    async clearData() {
      logs.length = 0
      await api.resetHealth()
      return { cleared: true }
    },

    async exportConfig(options) {
      return JSON.stringify(
        {
          kind: 'ztools-lite-llm-gateway-config',
          version: 1,
          exportedAt: new Date().toISOString(),
          includesSecrets: !!options?.includeSecrets,
          settings: clone(settings),
          providers: providers.map((p) => {
            const { hasApiKey, apiKeyHint, ...rest } = p
            return options?.includeSecrets ? { ...rest, apiKey: 'sk-demo-secret' } : rest
          }),
          routes: clone(routes),
          apiKeys: apiKeys.map((k) => ({ ...k, keyPrefix: k.keyPrefix })),
        },
        null,
        2
      )
    },
    async importConfig(raw: string, options): Promise<ImportResult> {
      let parsed: any
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new Error('配置 JSON 解析失败')
      }
      if (!parsed || !Array.isArray(parsed.providers) || !Array.isArray(parsed.routes)) {
        throw new Error('配置格式不正确：缺少 providers 或 routes')
      }
      const mode: 'replace' | 'merge' = options?.mode === 'merge' ? 'merge' : 'replace'
      const incomingProviders: Provider[] = parsed.providers.map((p: any) => ({
        id: p.id || nextId('prv'),
        name: p.name,
        vendor: p.vendor || 'custom',
        protocol: p.protocol || 'openai',
        apiBase: p.apiBase || '',
        authMode: p.authMode || 'api_key',
        headers: p.headers || {},
        sessionIdHeaders: p.sessionIdHeaders || [],
        models: p.models || [],
        hasApiKey: !!p.apiKey,
        apiKeyHint: p.apiKey ? '••••••••' + String(p.apiKey).slice(-4) : '',
        enabled: p.enabled !== false,
        createdAt: p.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }))
      const incomingRoutes: Route[] = parsed.routes.map((r: any) => ({
        id: r.id || nextId('rte'),
        virtualModel: r.virtualModel,
        targets: r.targets || [],
        routingStrategy: r.routingStrategy ?? null,
        enabled: r.enabled !== false,
        createdAt: r.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }))
      if (mode === 'replace') {
        providers = incomingProviders
        routes = incomingRoutes
        apiKeys = []
      } else {
        for (const p of incomingProviders) {
          const idx = providers.findIndex((x) => x.name.toLowerCase() === p.name.toLowerCase())
          if (idx >= 0) providers[idx] = p
          else providers.push(p)
        }
        for (const r of incomingRoutes) {
          if (!routes.some((x) => x.virtualModel === r.virtualModel)) routes.push(r)
        }
      }
      return {
        mode,
        providers: providers.length,
        routes: routes.length,
        apiKeys: apiKeys.length,
        skippedApiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys.length : 0,
      }
    },
  }

  return api
}
