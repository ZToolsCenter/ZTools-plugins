'use strict'

const { clone, isPlainObject, nowIso } = require('./store')

function emptyMetrics() {
  return {
    count: 0,
    errorCount: 0,
    cancelledCount: 0,
    failoverCount: 0,
    promptTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    latencySumMs: 0,
    upstreamLatencySumMs: 0,
    ttfbSumMs: 0,
    ttfbCount: 0,
    throughputSumTps: 0,
    throughputCount: 0,
  }
}

function normalizeMetrics(raw) {
  const base = emptyMetrics()
  if (!isPlainObject(raw)) return base
  for (const key of Object.keys(base)) {
    const value = Number(raw[key])
    base[key] = Number.isFinite(value) ? value : 0
  }
  return base
}

function applySample(metrics, sample) {
  if (!sample) return
  metrics.count += 1
  if (sample.error) metrics.errorCount += 1
  if (sample.cancelled) metrics.cancelledCount += 1
  if (sample.failover) metrics.failoverCount += Number(sample.failover) || 0
  metrics.promptTokens += Number(sample.promptTokens) || 0
  metrics.completionTokens += Number(sample.completionTokens) || 0
  metrics.reasoningTokens += Number(sample.reasoningTokens) || 0
  metrics.cacheReadTokens += Number(sample.cacheReadTokens) || 0
  metrics.cacheWriteTokens += Number(sample.cacheWriteTokens) || 0
  metrics.totalTokens += Number(sample.totalTokens) || 0
  if (Number.isFinite(sample.latencyMs)) metrics.latencySumMs += Math.max(0, sample.latencyMs)
  if (Number.isFinite(sample.upstreamLatencyMs)) {
    metrics.upstreamLatencySumMs += Math.max(0, sample.upstreamLatencyMs)
  }
  if (Number.isFinite(sample.ttfbMs)) {
    metrics.ttfbSumMs += Math.max(0, sample.ttfbMs)
    metrics.ttfbCount += 1
  }
  if (Number.isFinite(sample.throughputTps) && sample.throughputTps > 0) {
    metrics.throughputSumTps += sample.throughputTps
    metrics.throughputCount += 1
  }
}

function combineMetrics(target, source) {
  for (const key of Object.keys(target)) target[key] += source[key] || 0
}

function localDayKey(value) {
  const date = value instanceof Date ? value : new Date(value)
  const d = Number.isNaN(date.getTime()) ? new Date() : date
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function addDaysToKey(dayKey, delta) {
  const [y, m, d] = String(dayKey).split('-').map(Number)
  const date = new Date(y, (m || 1) - 1, d || 1)
  date.setDate(date.getDate() + delta)
  return localDayKey(date)
}

function enumerateDays(since, until) {
  const startKey = localDayKey(since || Date.now())
  const endKey = localDayKey(until || Date.now())
  const days = []
  if (startKey > endKey) return days
  let cursor = startKey
  let guard = 0
  while (cursor <= endKey && guard < 800) {
    days.push(cursor)
    cursor = addDaysToKey(cursor, 1)
    guard += 1
  }
  return days
}

function formatBucket(bucket, metrics) {
  const count = metrics.count
  const avg = (sum, denom) => (denom > 0 ? Math.round((sum / denom) * 10) / 10 : 0)
  return {
    bucket,
    count,
    success_count: Math.max(0, count - metrics.errorCount - metrics.cancelledCount),
    error_count: metrics.errorCount,
    cancelled_count: metrics.cancelledCount,
    failover_count: metrics.failoverCount,
    prompt_tokens: metrics.promptTokens,
    completion_tokens: metrics.completionTokens,
    reasoning_tokens: metrics.reasoningTokens,
    cache_read_tokens: metrics.cacheReadTokens,
    cache_write_tokens: metrics.cacheWriteTokens,
    total_tokens: metrics.totalTokens,
    avg_latency_ms: avg(metrics.latencySumMs, count),
    avg_upstream_latency_ms: avg(metrics.upstreamLatencySumMs, count),
    avg_ttfb_ms: avg(metrics.ttfbSumMs, metrics.ttfbCount),
    avg_throughput_tps:
      metrics.throughputCount > 0
        ? Math.round((metrics.throughputSumTps / metrics.throughputCount) * 10) / 10
        : 0,
  }
}

function emptyDayBucket() {
  return {
    totals: emptyMetrics(),
    byModel: {},
    byProvider: {},
    byApiKey: {},
    byTarget: {},
  }
}

function metricMapEntry(container, key) {
  if (!container[key]) container[key] = emptyMetrics()
  return container[key]
}

function createStatsService(store) {
  let initialized = false

  function settings() {
    return store.getSettings()
  }

  function ensureDay(day) {
    const stats = store.getStatsRef()
    if (!stats.days[day]) stats.days[day] = emptyDayBucket()
    const bucket = stats.days[day]
    if (!bucket.totals) bucket.totals = emptyMetrics()
    else bucket.totals = normalizeMetrics(bucket.totals)
    for (const field of ['byModel', 'byProvider', 'byApiKey', 'byTarget']) {
      if (!isPlainObject(bucket[field])) bucket[field] = {}
      for (const key of Object.keys(bucket[field])) {
        bucket[field][key] = normalizeMetrics(bucket[field][key])
      }
    }
    return bucket
  }

  function pruneStats() {
    const cfg = settings()
    const cutoff = addDaysToKey(localDayKey(Date.now()), -Math.max(1, cfg.statsRetentionDays || 90))
    const stats = store.getStatsRef()
    let changed = false
    for (const day of Object.keys(stats.days)) {
      if (day < cutoff) {
        delete stats.days[day]
        changed = true
      }
    }
    if (changed) store.scheduleStatsSave()
  }

  function init() {
    if (initialized) return
    initialized = true
    pruneStats()
    const logs = store.getLogsRef()
    if (logs.length > 1) logs.sort((a, b) => logTimestamp(b) - logTimestamp(a))
  }

  function pruneLogs() {
    const cfg = settings()
    const logs = store.getLogsRef()
    const cutoffMs = Date.now() - Math.max(1, cfg.logRetentionDays || 14) * 24 * 60 * 60 * 1000
    while (logs.length > 0 && new Date(logs[logs.length - 1].ts).getTime() < cutoffMs) {
      logs.pop()
    }
    const maxEntries = Math.max(50, cfg.maxLogEntries || 1000)
    if (logs.length > maxEntries) logs.length = maxEntries
  }

  function logTimestamp(log) {
    const ts = new Date(log && log.ts).getTime()
    return Number.isFinite(ts) ? ts : 0
  }

  function addLog(log) {
    const logs = store.getLogsRef()
    const ts = logTimestamp(log)
    // Keep the in-memory store sorted newest-first by request start time.
    let index = 0
    while (index < logs.length && logTimestamp(logs[index]) > ts) index += 1
    if (index === 0) logs.unshift(log)
    else if (index >= logs.length) logs.push(log)
    else logs.splice(index, 0, log)
    pruneLogs()
    store.scheduleLogsSave()
  }

  function recordMetrics(log, attempts) {
    if (!log || log.isTest) return
    const day = localDayKey(log.ts || Date.now())
    const bucket = ensureDay(day)
    const tokens = {
      promptTokens: log.promptTokens || 0,
      completionTokens: log.completionTokens || 0,
      reasoningTokens: log.reasoningTokens || 0,
      cacheReadTokens: log.cacheReadTokens || 0,
      cacheWriteTokens: log.cacheWriteTokens || 0,
      totalTokens: log.totalTokens || 0,
    }
    const requestSample = Object.assign(
      {
        error: log.status === 'error',
        cancelled: log.status === 'cancelled',
        failover: attempts && attempts.length > 1 ? attempts.length - 1 : 0,
        latencyMs: log.totalLatencyMs,
        upstreamLatencyMs: log.upstreamLatencyMs,
        ttfbMs: log.ttfbMs,
        throughputTps: log.throughputTps,
      },
      tokens
    )
    applySample(bucket.totals, requestSample)
    if (log.virtualModel) applySample(metricMapEntry(bucket.byModel, log.virtualModel), requestSample)
    applySample(
      metricMapEntry(bucket.byApiKey, log.apiKeyId || 'anonymous'),
      requestSample
    )
    if (log.resolvedProvider) {
      applySample(metricMapEntry(bucket.byProvider, log.resolvedProvider), requestSample)
    }

    for (const attempt of attempts || []) {
      if (!attempt || !attempt.providerId) continue
      const targetKey = attempt.providerId + '/' + (attempt.modelId || '')
      const isResolved = attempt.resolved === true
      const capabilityFailure = attempt.errorClass === 'capability_mismatch'
      applySample(metricMapEntry(bucket.byTarget, targetKey), {
        error: !attempt.ok && !capabilityFailure,
        cancelled: attempt.cancelled === true,
        latencyMs: attempt.latencyMs,
        upstreamLatencyMs: attempt.latencyMs,
        ttfbMs: isResolved ? log.ttfbMs : undefined,
        throughputTps: isResolved ? log.throughputTps : undefined,
        promptTokens: isResolved ? tokens.promptTokens : 0,
        completionTokens: isResolved ? tokens.completionTokens : 0,
        reasoningTokens: isResolved ? tokens.reasoningTokens : 0,
        cacheReadTokens: isResolved ? tokens.cacheReadTokens : 0,
        cacheWriteTokens: isResolved ? tokens.cacheWriteTokens : 0,
        totalTokens: isResolved ? tokens.totalTokens : 0,
      })
    }
    store.scheduleStatsSave()
  }

  function recordRequest(log, attempts) {
    addLog(log)
    recordMetrics(log, attempts)
  }

  function cloneLog(log) {
    return clone(log)
  }

  function queryLogs(filter = {}) {
    let logs = store.getLogsRef()
    const f = isPlainObject(filter) ? filter : {}
    const sinceMs = f.since ? new Date(f.since).getTime() : null
    const untilMs = f.until ? new Date(f.until).getTime() : null
    const q = typeof f.q === 'string' ? f.q.trim().toLowerCase() : ''
    const matches = (log) => {
      if (f.requestId && !String(log.requestId).includes(String(f.requestId))) return false
      if (f.model && log.virtualModel !== f.model) return false
      if (f.providerId && log.resolvedProvider !== f.providerId) return false
      if (f.status && log.status !== f.status) return false
      if (f.errorClass && log.errorClass !== f.errorClass) return false
      if (f.apiKeyId && (log.apiKeyId || 'anonymous') !== f.apiKeyId) return false
      if (f.ingressProtocol && log.ingressProtocol !== f.ingressProtocol) return false
      const ts = new Date(log.ts).getTime()
      if (Number.isFinite(sinceMs) && ts < sinceMs) return false
      if (Number.isFinite(untilMs) && ts > untilMs) return false
      if (q) {
        const haystack = [
          log.requestId,
          log.virtualModel,
          log.resolvedProviderName,
          log.resolvedModel,
          log.errorClass,
          log.errorMessage,
          log.apiKeyName,
          log.sessionId,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    }
    const filtered = logs
      .filter(matches)
      .sort((a, b) => logTimestamp(b) - logTimestamp(a))
    const limit = Math.min(500, Math.max(1, Number(f.limit) || 50))
    const offset = Math.max(0, Number(f.offset) || 0)
    return {
      total: filtered.length,
      limit,
      offset,
      entries: filtered.slice(offset, offset + limit).map(cloneLog),
    }
  }

  function logFilterOptions() {
    const logs = store.getLogsRef()
    const models = new Set()
    const providers = new Set()
    const statuses = new Set()
    const errorClasses = new Set()
    for (const log of logs) {
      if (log.virtualModel) models.add(log.virtualModel)
      if (log.resolvedProvider) providers.add(log.resolvedProvider)
      if (log.status) statuses.add(log.status)
      if (log.errorClass) errorClasses.add(log.errorClass)
    }
    return {
      models: Array.from(models).sort(),
      providers: Array.from(providers).sort(),
      statuses: Array.from(statuses).sort(),
      errorClasses: Array.from(errorClasses).sort(),
    }
  }

  function getLog(requestId) {
    const log = store.getLogsRef().find((l) => l.requestId === requestId)
    return log ? cloneLog(log) : null
  }

  function clearLogs() {
    const logs = store.getLogsRef()
    logs.length = 0
    store.scheduleLogsSave()
  }

  function queryStats(options = {}) {
    const cfg = settings()
    pruneStats()
    const days = enumerateDays(options.since, options.until)
    const stats = store.getStatsRef()
    const groupBy = options.groupBy || 'model'
    const fieldMap = {
      model: 'byModel',
      provider: 'byProvider',
      apiKey: 'byApiKey',
      target: 'byTarget',
    }
    const field = fieldMap[groupBy]
    if (!field) throw new Error(`不支持的分组维度: ${groupBy}`)
    const merged = {}
    for (const day of days) {
      const bucket = stats.days[day]
      if (!bucket || !isPlainObject(bucket[field])) continue
      for (const [key, metrics] of Object.entries(bucket[field])) {
        if (!merged[key]) merged[key] = emptyMetrics()
        combineMetrics(merged[key], normalizeMetrics(metrics))
      }
    }
    const buckets = Object.entries(merged)
      .map(([key, metrics]) => formatBucket(key, metrics))
      .sort((a, b) => b.count - a.count || b.total_tokens - a.total_tokens || a.bucket.localeCompare(b.bucket))
    return { since: localDayKey(options.since || Date.now()), until: localDayKey(options.until || Date.now()), buckets }
  }

  function getOverview(options = {}) {
    const cfg = settings()
    pruneStats()
    const since = options.since || Date.now()
    const until = options.until || Date.now()
    const days = enumerateDays(since, until)
    const stats = store.getStatsRef()
    const totals = emptyMetrics()
    const series = []
    for (const day of days) {
      const bucket = stats.days[day]
      const dayTotals = bucket && bucket.totals ? normalizeMetrics(bucket.totals) : emptyMetrics()
      combineMetrics(totals, dayTotals)
      const row = formatBucket(day, dayTotals)
      series.push({
        date: day,
        count: row.count,
        success_count: row.success_count,
        error_count: row.error_count,
        cancelled_count: row.cancelled_count,
        failover_count: row.failover_count,
        prompt_tokens: row.prompt_tokens,
        completion_tokens: row.completion_tokens,
        total_tokens: row.total_tokens,
        avg_latency_ms: row.avg_latency_ms,
        avg_throughput_tps: row.avg_throughput_tps,
      })
    }
    const totalRow = formatBucket('total', totals)
    return {
      since: localDayKey(since),
      until: localDayKey(until),
      totals: totalRow,
      series,
    }
  }

  function getApiKeyDailyUsage(keyId) {
    const stats = store.getStatsRef()
    const today = localDayKey(Date.now())
    const bucket = stats.days[today]
    const metrics = bucket && bucket.byApiKey && bucket.byApiKey[keyId]
    if (!metrics) return { date: today, requestsToday: 0, tokensToday: 0 }
    const m = normalizeMetrics(metrics)
    return { date: today, requestsToday: m.count, tokensToday: m.totalTokens }
  }

  function resetStats(since, until) {
    const stats = store.getStatsRef()
    if (!since && !until) {
      stats.days = {}
    } else {
      for (const day of enumerateDays(since, until)) delete stats.days[day]
    }
    store.scheduleStatsSave()
  }

  init()

  return {
    addLog,
    recordRequest,
    recordMetrics,
    queryLogs,
    logFilterOptions,
    getLog,
    clearLogs,
    queryStats,
    getOverview,
    getApiKeyDailyUsage,
    resetStats,
    pruneLogs,
    pruneStats,
    localDayKey,
  }
}

module.exports = {
  createStatsService,
  emptyMetrics,
  normalizeMetrics,
  applySample,
  formatBucket,
  localDayKey,
  enumerateDays,
  addDaysToKey,
}
