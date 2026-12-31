'use strict'

const STRATEGIES = ['weighted', 'priority', 'cooldown', 'latency']

const ERROR_INFO = {
  transient: { fallback: 'next', clientStatus: 502, gatewayClass: 'upstream_exhausted' },
  rate_limited: { fallback: 'next', clientStatus: 429, gatewayClass: 'rate_limit_exceeded' },
  upstream_auth: { fallback: 'next', clientStatus: 401, gatewayClass: 'upstream_auth_failed' },
  bad_request: { fallback: 'fail', clientStatus: 400, gatewayClass: 'bad_request' },
  model_not_found: { fallback: 'fail', clientStatus: 404, gatewayClass: 'model_not_found' },
  overloaded: { fallback: 'next', clientStatus: 503, gatewayClass: 'upstream_overloaded' },
  deadline_exceeded: { fallback: 'next', clientStatus: 504, gatewayClass: 'deadline_exceeded' },
  capability_mismatch: { fallback: 'fail', clientStatus: 400, gatewayClass: 'capability_mismatch' },
}

function healthKey(providerId, modelId) {
  return String(providerId) + '::' + String(modelId)
}

function parseHealthKey(key) {
  const idx = String(key).indexOf('::')
  if (idx < 0) return { providerId: String(key), modelId: '' }
  return { providerId: String(key).slice(0, idx), modelId: String(key).slice(idx + 2) }
}

function createHealthRegistry(getSettings) {
  const states = new Map()
  const latencies = new Map()

  function settings() {
    const s = typeof getSettings === 'function' ? getSettings() : getSettings || {}
    return {
      failureThreshold: Math.max(1, Number(s.failureThreshold) || 3),
      recoveryTiersSeconds:
        Array.isArray(s.recoveryTiersSeconds) && s.recoveryTiersSeconds.length > 0
          ? s.recoveryTiersSeconds
          : [60, 180, 600, 1800],
      latencyEwmaAlpha: Number.isFinite(s.latencyEwmaAlpha) ? s.latencyEwmaAlpha : 0.3,
    }
  }

  function recoveryDurationMs(consecutiveFailures) {
    const cfg = settings()
    const overflow = Math.max(0, consecutiveFailures - cfg.failureThreshold)
    const tiers = cfg.recoveryTiersSeconds
    const idx = Math.min(overflow, tiers.length - 1)
    return Math.max(1, Number(tiers[idx]) || 60) * 1000
  }

  function ensureState(key) {
    let state = states.get(key)
    if (!state) {
      const { providerId, modelId } = parseHealthKey(key)
      state = {
        key,
        providerId,
        modelId,
        consecutiveFailures: 0,
        lastFailureAt: null,
        lastSuccessAt: null,
        coolingUntil: null,
        coolingReason: null,
        lastError: null,
        totalFailures: 0,
        totalSuccesses: 0,
      }
      states.set(key, state)
    }
    return state
  }

  function isHealthy(key) {
    const state = states.get(key)
    if (!state) return true
    const now = Date.now()
    if (state.coolingUntil && now < state.coolingUntil) return false
    const cfg = settings()
    if (state.consecutiveFailures >= cfg.failureThreshold && state.lastFailureAt) {
      const until = state.lastFailureAt + recoveryDurationMs(state.consecutiveFailures)
      if (now < until) return false
    }
    return true
  }

  function getStatus(key) {
    const state = states.get(key)
    const latency = latencies.get(key)
    if (!state) {
      const { providerId, modelId } = parseHealthKey(key)
      return {
        key,
        providerId,
        modelId,
        state: 'healthy',
        healthy: true,
        probing: false,
        consecutiveFailures: 0,
        coolingReason: null,
        until: null,
        remainingSeconds: 0,
        latencyMs: latency ? Math.round(latency.ewma) : null,
        latencySamples: latency ? latency.samples : 0,
        lastFailureAt: null,
        lastSuccessAt: null,
        lastError: null,
        totalFailures: 0,
        totalSuccesses: 0,
      }
    }
    const now = Date.now()
    const cfg = settings()
    let healthState = 'healthy'
    let until = null
    let probing = false
    if (state.coolingUntil && now < state.coolingUntil) {
      healthState = 'cooling'
      until = state.coolingUntil
    } else if (state.consecutiveFailures >= cfg.failureThreshold && state.lastFailureAt) {
      const recoveryUntil = state.lastFailureAt + recoveryDurationMs(state.consecutiveFailures)
      if (now < recoveryUntil) {
        healthState = 'circuit_broken'
        until = recoveryUntil
      } else {
        probing = true
      }
    }
    return {
      key,
      providerId: state.providerId,
      modelId: state.modelId,
      state: healthState,
      healthy: healthState === 'healthy',
      probing,
      consecutiveFailures: state.consecutiveFailures,
      coolingReason: state.coolingReason,
      until,
      remainingSeconds: until ? Math.max(1, Math.ceil((until - now) / 1000)) : 0,
      latencyMs: latency ? Math.round(latency.ewma) : null,
      latencySamples: latency ? latency.samples : 0,
      lastFailureAt: state.lastFailureAt,
      lastSuccessAt: state.lastSuccessAt,
      lastError: state.lastError,
      totalFailures: state.totalFailures,
      totalSuccesses: state.totalSuccesses,
    }
  }

  function recordLatency(key, latencyMs) {
    if (!Number.isFinite(latencyMs) || latencyMs < 0) return
    const alpha = settings().latencyEwmaAlpha
    const entry = latencies.get(key) || { ewma: 0, samples: 0 }
    if (entry.samples === 0) entry.ewma = latencyMs
    else entry.ewma = alpha * latencyMs + (1 - alpha) * entry.ewma
    entry.samples += 1
    latencies.set(key, entry)
  }

  function ewmaLatency(key) {
    const entry = latencies.get(key)
    return entry ? Math.round(entry.ewma) : null
  }

  function recordSuccess(key, options = {}) {
    const state = ensureState(key)
    state.consecutiveFailures = 0
    state.coolingUntil = null
    state.coolingReason = null
    state.lastError = null
    state.lastSuccessAt = Date.now()
    state.totalSuccesses += 1
    if (Number.isFinite(options.latencyMs)) recordLatency(key, options.latencyMs)
  }

  function recordFailure(key, options = {}) {
    const state = ensureState(key)
    state.consecutiveFailures += 1
    state.lastFailureAt = Date.now()
    state.totalFailures += 1
    state.lastError = options.message || options.reason || 'upstream error'
    if (Number.isFinite(options.cooldownMs) && options.cooldownMs > 0) {
      state.coolingUntil = Date.now() + options.cooldownMs
      state.coolingReason = options.reason || state.lastError
    }
    return state
  }

  function applyCooling(key, durationMs, reason) {
    const state = ensureState(key)
    state.coolingUntil = Date.now() + Math.max(1, durationMs)
    state.coolingReason = reason || 'cooling'
    state.lastFailureAt = Date.now()
    state.lastError = reason || state.lastError
  }

  function list() {
    const keys = new Set([...states.keys(), ...latencies.keys()])
    return Array.from(keys).map((key) => getStatus(key))
  }

  function reset(keys) {
    if (Array.isArray(keys)) {
      for (const key of keys) {
        states.delete(key)
        latencies.delete(key)
      }
    } else {
      states.clear()
      latencies.clear()
    }
  }

  return {
    isHealthy,
    getStatus,
    list,
    recordSuccess,
    recordFailure,
    applyCooling,
    recordLatency,
    ewmaLatency,
    reset,
    healthKey,
  }
}

/**
 * Weighted random permutation without replacement (Efraimidis-Spirakis).
 * Targets with zero weight sort after positive-weight targets in original order.
 */
function weightedPermutation(targets) {
  const weighted = []
  const zero = []
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i]
    const weight = Number(t.weight)
    if (Number.isFinite(weight) && weight > 0) {
      weighted.push({ target: t, index: i, key: Math.pow(Math.random(), 1 / weight) })
    } else {
      zero.push({ target: t, index: i })
    }
  }
  weighted.sort((a, b) => (b.key === a.key ? a.index - b.index : b.key - a.key))
  return weighted.map((x) => x.target).concat(zero.map((x) => x.target))
}

function orderTargets(allTargets, strategy, health) {
  const targets = (allTargets || []).filter((t) => t && t.enabled !== false)
  if (targets.length <= 1) return targets.slice()
  const effective = STRATEGIES.includes(strategy) ? strategy : 'priority'

  if (effective === 'priority') {
    return targets
      .map((t, index) => ({ t, index }))
      .sort((a, b) => {
        const diff = (Number(b.t.weight) || 0) - (Number(a.t.weight) || 0)
        return diff !== 0 ? diff : a.index - b.index
      })
      .map((x) => x.t)
  }
  if (effective === 'weighted') {
    const total = targets.reduce((sum, t) => sum + Math.max(0, Number(t.weight) || 0), 0)
    if (total <= 0) return targets.slice()
    return weightedPermutation(targets)
  }
  if (effective === 'cooldown') {
    return targets
      .map((t, index) => ({ t, index, ok: health.isHealthy(health.healthKey(t.providerId, t.modelId)) ? 0 : 1 }))
      .sort((a, b) => (a.ok - b.ok) || (a.index - b.index))
      .map((x) => x.t)
  }
  // latency: healthy first, lowest EWMA first, unobserved first (to gather samples)
  return targets
    .map((t, index) => {
      const key = health.healthKey(t.providerId, t.modelId)
      const healthy = health.isHealthy(key) ? 0 : 1
      const latency = health.ewmaLatency(key)
      const latencyKey = latency == null ? 0 : latency
      return { t, index, healthy, latencyKey }
    })
    .sort((a, b) => (a.healthy - b.healthy) || (a.latencyKey - b.latencyKey) || (a.index - b.index))
    .map((x) => x.t)
}

function classifyUpstreamError(status, code, message) {
  const lowerCode = code == null ? '' : String(code).toLowerCase()
  const lowerMessage = message == null ? '' : String(message).toLowerCase()
  let errorClass = null

  if (Number.isFinite(status)) {
    if (status === 429) errorClass = 'rate_limited'
    else if (status === 401 || status === 403) errorClass = 'upstream_auth'
    else if (status === 400 || status === 422) errorClass = 'bad_request'
    else if (status === 404) errorClass = 'model_not_found'
    else if (status === 503 || status === 529) errorClass = 'overloaded'
    else if (status === 504) errorClass = 'deadline_exceeded'
    else if (status >= 500) errorClass = 'transient'
  }
  if (!errorClass) {
    const haystack = lowerCode + ' ' + lowerMessage
    if (/rate[_-]?limit|quota|resource_exhausted|\b429\b/.test(haystack)) errorClass = 'rate_limited'
    else if (/invalid_api_key|authentication|unauthorized|permission|unauthenticated|\b401\b|\b403\b/.test(haystack)) errorClass = 'upstream_auth'
    else if (/model_not_found|not_found|\b404\b/.test(haystack)) errorClass = 'model_not_found'
    else if (/overloaded|service_unavailable|unavailable|\b503\b|\b529\b/.test(haystack)) errorClass = 'overloaded'
    else if (/timeout|deadline|\b504\b/.test(haystack)) errorClass = 'deadline_exceeded'
    else if (/bad_request|invalid_argument|invalid_request|\b400\b|\b422\b/.test(haystack)) errorClass = 'bad_request'
    else errorClass = 'transient'
  }
  const info = ERROR_INFO[errorClass] || ERROR_INFO.transient
  return {
    errorClass,
    fallback: info.fallback,
    clientStatus: info.clientStatus,
    gatewayClass: info.gatewayClass,
  }
}

module.exports = {
  STRATEGIES,
  ERROR_INFO,
  healthKey,
  createHealthRegistry,
  orderTargets,
  classifyUpstreamError,
}
