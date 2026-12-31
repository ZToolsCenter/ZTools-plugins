export type Protocol = 'openai' | 'anthropic' | 'gemini'
export type RoutingStrategy = 'weighted' | 'priority' | 'cooldown' | 'latency'
export type AuthMode = 'api_key' | 'none'
export type TabKey = 'overview' | 'providers' | 'routes' | 'apiKeys' | 'logs' | 'stats' | 'settings'

export interface GatewayStatus {
  running: boolean
  host: string
  port: number
  rootUrl: string
  baseUrl: string
  startedAt: string | null
  uptimeMs: number
  lastError: { message: string; at: string; code?: string | null } | null
  dataDir: string
  version: string
  activeConnections: number
  requireApiKey: boolean
  autoStart: boolean
}

export interface Settings {
  host: string
  port: number
  autoStart: boolean
  requireApiKey: boolean
  defaultStrategy: RoutingStrategy
  requestTimeoutMs: number
  requestDeadlineMs: number
  streamIdleTimeoutMs: number
  maxAttempts: number
  maxRequestBodyMb: number
  failureThreshold: number
  recoveryTiersSeconds: number[]
  rateLimitCooldownSeconds: number
  authFailureCooldownSeconds: number
  latencyEwmaAlpha: number
  includeStreamUsage: boolean
  logRetentionDays: number
  maxLogEntries: number
  capturePayloads: boolean
  maxPayloadChars: number
  statsRetentionDays: number
}

export interface Provider {
  id: string
  name: string
  vendor: string
  protocol: Protocol
  apiBase: string
  authMode: AuthMode
  headers: Record<string, string>
  sessionIdHeaders: string[]
  models: string[]
  hasApiKey: boolean
  apiKeyHint: string
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface ProviderInput {
  name: string
  vendor: string
  protocol: Protocol
  apiBase: string
  apiKey?: string
  clearApiKey?: boolean
  authMode: AuthMode
  headers: Record<string, string>
  sessionIdHeaders?: string[]
  enabled: boolean
}

export interface ProviderDeleteImpactRoute {
  routeId: string
  virtualModel: string
  targetCount: number
  remainingTargetCount: number
  willDeleteRoute: boolean
}

export interface ProviderDeleteImpact {
  providerId: string
  providerName: string
  routeCount: number
  targetCount: number
  routes: ProviderDeleteImpactRoute[]
}

export interface RouteTarget {
  providerId: string
  modelId: string
  weight: number
  enabled: boolean
}

export interface Route {
  id: string
  virtualModel: string
  targets: RouteTarget[]
  routingStrategy: RoutingStrategy | null
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface RouteInput {
  virtualModel: string
  targets: RouteTarget[]
  routingStrategy: RoutingStrategy | null
  enabled: boolean
}

export interface Quota {
  requestsPerMinute: number | null
  requestsPerDay: number | null
  tokensPerMinute: number | null
  tokensPerDay: number | null
}

export interface ApiKeyUsage {
  requestsPerMinute: number
  requestsPerDay: number
  tokensPerMinute: number
  tokensPerDay: number
}

export interface ApiKey {
  id: string
  name: string
  keyPrefix: string
  quota: Quota
  allowedModels: string[] | null
  status: 'active' | 'disabled'
  createdAt: string
  updatedAt: string
  usage?: ApiKeyUsage
}

export interface ApiKeyInput {
  name: string
  secret?: string
  quota?: Partial<Quota>
  allowedModels?: string[] | null
  status?: 'active' | 'disabled'
}

export interface CreateApiKeyResponse {
  apiKey: ApiKey
  secret: string
}

export interface Attempt {
  index?: number
  providerId: string
  providerName: string
  modelId: string
  protocol: string | null
  ok: boolean
  resolved: boolean
  cancelled?: boolean
  httpStatus: number | null
  errorClass: string | null
  errorMessage: string | null
  latencyMs: number
  startedAt?: string
}

export interface RequestLog {
  requestId: string
  ts: string
  virtualModel: string | null
  ingressProtocol: string
  egressProtocol: string | null
  resolvedProvider: string | null
  resolvedProviderName: string | null
  resolvedModel: string | null
  stream: boolean
  status: 'success' | 'error' | 'cancelled'
  errorClass: string | null
  errorMessage: string | null
  errorSource: string | null
  httpStatus: number | null
  finishReason: string | null
  totalLatencyMs: number
  upstreamLatencyMs: number
  ttfbMs: number | null
  throughputTps: number
  promptTokens: number
  completionTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
  apiKeyId: string | null
  apiKeyName: string | null
  clientIp: string | null
  userAgent: string | null
  sessionId: string | null
  requestHeaders: Record<string, string> | null
  requestPreview: string | null
  responsePreview: string | null
  attempts: Attempt[]
}

export interface LogFilter {
  requestId?: string
  model?: string
  providerId?: string
  status?: string
  errorClass?: string
  apiKeyId?: string
  since?: string
  until?: string
  q?: string
  limit?: number
  offset?: number
}

export interface LogListResponse {
  total: number
  limit: number
  offset: number
  entries: RequestLog[]
}

export interface LogFilterOptions {
  models: string[]
  providers: string[]
  statuses: string[]
  errorClasses: string[]
}

export interface StatBucket {
  bucket: string
  count: number
  success_count: number
  error_count: number
  cancelled_count: number
  failover_count: number
  prompt_tokens: number
  completion_tokens: number
  reasoning_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  total_tokens: number
  avg_latency_ms: number
  avg_upstream_latency_ms: number
  avg_ttfb_ms: number
  avg_throughput_tps: number
}

export interface StatsResponse {
  since: string
  until: string
  buckets: StatBucket[]
}

export interface OverviewDay {
  date: string
  count: number
  success_count: number
  error_count: number
  cancelled_count: number
  failover_count: number
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  avg_latency_ms: number
  avg_throughput_tps: number
}

export interface OverviewResponse {
  since: string
  until: string
  totals: StatBucket
  series: OverviewDay[]
}

export interface HealthEntry {
  key: string
  providerId: string
  modelId: string
  providerName?: string
  route?: string | null
  targetEnabled?: boolean
  state: 'healthy' | 'cooling' | 'circuit_broken'
  healthy: boolean
  probing: boolean
  consecutiveFailures: number
  coolingReason: string | null
  until: number | null
  remainingSeconds: number
  latencyMs: number | null
  latencySamples: number
  lastFailureAt: number | null
  lastSuccessAt: number | null
  lastError: string | null
  totalFailures: number
  totalSuccesses: number
}

export interface TestRouteResult {
  ok: boolean
  latencyMs?: number
  status?: number
  providerId?: string | null
  providerName?: string | null
  resolvedModel?: string | null
  content?: string
  usage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  } | null
  attempts: Attempt[]
  error?: string
  errorClass?: string
}

export interface ProviderModelsResult {
  models: string[]
  latencyMs: number
  provider: Provider
}

export interface ImportResult {
  mode: 'replace' | 'merge'
  providers: number
  routes: number
  apiKeys: number
  skippedApiKeys: number
}

export interface GatewayApi {
  getStatus(): Promise<GatewayStatus>
  start(): Promise<GatewayStatus>
  stop(): Promise<GatewayStatus>
  restart(): Promise<GatewayStatus>
  getSettings(): Promise<Settings>
  updateSettings(patch: Partial<Settings>): Promise<Settings>
  getDefaults(): Promise<{ settings: Settings; vendors: Record<string, { protocol: Protocol; apiBase: string; authMode?: AuthMode }> }>

  listProviders(): Promise<Provider[]>
  createProvider(input: ProviderInput): Promise<Provider>
  updateProvider(id: string, input: Partial<ProviderInput>): Promise<Provider>
  getProviderDeleteImpact(id: string): Promise<ProviderDeleteImpact>
  duplicateProvider(id: string): Promise<Provider>
  deleteProvider(id: string, options?: { force?: boolean }): Promise<{ deleted: boolean; updatedRoutes: number; deletedRoutes: number }>
  fetchProviderModels(id: string): Promise<ProviderModelsResult>

  listRoutes(): Promise<Route[]>
  createRoute(input: RouteInput): Promise<Route>
  updateRoute(id: string, input: RouteInput): Promise<Route>
  deleteRoute(id: string): Promise<void>
  testRoute(input: { virtualModel: string; prompt?: string; maxTokens?: number }): Promise<TestRouteResult>

  listApiKeys(): Promise<ApiKey[]>
  createApiKey(input: ApiKeyInput): Promise<CreateApiKeyResponse>
  updateApiKey(id: string, input: Partial<ApiKeyInput>): Promise<ApiKey>
  deleteApiKey(id: string): Promise<void>

  listLogs(filter?: LogFilter): Promise<LogListResponse>
  getLog(requestId: string): Promise<RequestLog | null>
  getLogFilterOptions(): Promise<LogFilterOptions>
  clearLogs(): Promise<void>
  queryStats(options: { groupBy: 'model' | 'provider' | 'apiKey' | 'target'; since?: string; until?: string }): Promise<StatsResponse>
  getOverview(options?: { since?: string; until?: string }): Promise<OverviewResponse>
  resetStats(since?: string, until?: string): Promise<void>
  getHealth(): Promise<HealthEntry[]>
  resetHealth(): Promise<void>
  clearData(): Promise<{ cleared: boolean }>

  exportConfig(options?: { includeSecrets?: boolean }): Promise<string>
  importConfig(raw: string, options?: { mode?: 'replace' | 'merge' }): Promise<ImportResult>
}
