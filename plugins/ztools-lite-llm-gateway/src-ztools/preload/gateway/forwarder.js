'use strict'

const http = require('node:http')
const https = require('node:https')
const { StringDecoder } = require('node:string_decoder')

const { clone, nowIso } = require('./store')
const { healthKey, orderTargets, classifyUpstreamError } = require('./routing')
const protocols = require('./protocols')
const { getAdapter, buildUpstreamUrl, formatErrorBody, extractUpstreamError, joinUrl } = protocols
const anthropicAdapter = require('./protocols/anthropic')
const {
  mergeUsage,
  hasUsage,
  normalizeFinishReason,
  stringifyArguments,
  contentToText,
} = require('./protocols/canonical')

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 })
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64 })

const MAX_NONSTREAM_BODY_BYTES = 64 * 1024 * 1024
const MAX_ERROR_BODY_BYTES = 512 * 1024

class GatewayError extends Error {
  constructor(info) {
    super(info.message || 'gateway error')
    this.name = 'GatewayError'
    this.status = info.status || 502
    this.errorClass = info.errorClass || 'internal_error'
    this.code = info.code || null
    this.cancelled = !!info.cancelled
    this.attempts = info.attempts || []
    this.providerId = info.providerId || null
    this.providerName = info.providerName || null
    this.resolvedModel = info.resolvedModel || null
    this.egressProtocol = info.egressProtocol || null
    this.upstreamLatencyMs = info.upstreamLatencyMs || 0
  }
}

class ClientAbortError extends Error {
  constructor() {
    super('客户端已断开连接')
    this.code = 'ECLIENTABORTED'
    this.clientAborted = true
  }
}

class EarlyStreamError extends Error {
  constructor(message, code) {
    super(message || 'upstream stream error')
    this.code = code || 'ESTREAMERROR'
    this.earlyStream = true
  }
}

function streamHeaders(jsonArray) {
  if (jsonArray) {
    return { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' }
  }
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  }
}

function truncateText(text, maxChars) {
  const value = text == null ? '' : String(text)
  const limit = Math.max(50, Number(maxChars) || 4000)
  if (value.length <= limit) return value
  return value.slice(0, limit) + '…[truncated]'
}

function computeThroughput(usage, startMs, endMs) {
  const completion = usage ? Number(usage.completionTokens) || 0 : 0
  const durMs = Math.max(1, endMs - startMs)
  if (completion <= 0) return 0
  return Math.round((completion / (durMs / 1000)) * 10) / 10
}

function parseRetryAfter(value) {
  if (!value) return null
  const str = Array.isArray(value) ? value[0] : String(value)
  const seconds = Number(str)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const date = new Date(str)
  if (!Number.isNaN(date.getTime())) {
    const diff = date.getTime() - Date.now()
    return diff > 0 ? diff : null
  }
  return null
}

function buildHeaders(provider, apiKey, clientHeaders, stream) {
  const headers = { 'Content-Type': 'application/json' }
  headers.Accept = stream ? 'text/event-stream' : 'application/json'
  const authDisabled = provider.authMode === 'none'
  if (provider.protocol === 'openai') {
    if (!authDisabled && apiKey) headers.Authorization = 'Bearer ' + apiKey
  } else if (provider.protocol === 'anthropic') {
    if (!authDisabled && apiKey) headers['x-api-key'] = apiKey
    headers['anthropic-version'] =
      (clientHeaders && clientHeaders.anthropicVersion) || anthropicAdapter.ANTHROPIC_VERSION
    if (clientHeaders && clientHeaders.anthropicBeta) headers['anthropic-beta'] = clientHeaders.anthropicBeta
  } else if (provider.protocol === 'gemini') {
    if (!authDisabled && apiKey) headers['x-goog-api-key'] = apiKey
  }
  const forbidden = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'accept-encoding'])
  for (const [key, value] of Object.entries(provider.headers || {})) {
    if (forbidden.has(key.toLowerCase())) continue
    headers[key] = value
  }
  return headers
}

/**
 * Inject the session id detected from the inbound client request into each
 * provider-configured session header. Overrides any same-named static custom
 * header (case-insensitive) so the upstream sees the caller's session identity.
 */
function applySessionIdHeaders(headers, provider, sessionId) {
  if (!sessionId) return headers
  const names = Array.isArray(provider && provider.sessionIdHeaders) ? provider.sessionIdHeaders : []
  if (names.length === 0) return headers
  const forbidden = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'accept-encoding'])
  for (const rawName of names) {
    const name = String(rawName == null ? '' : rawName).trim()
    if (!name || forbidden.has(name.toLowerCase())) continue
    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing]
    }
    headers[name] = sessionId
  }
  return headers
}

/**
 * Start an upstream POST. Resolves on response headers; rejects on network
 * error / TTFB timeout / client abort before headers. Returns an abort handle
 * through `onController` immediately so callers can cancel in-flight requests.
 */
function startUpstreamRequest(opts) {
  let req = null
  let res = null
  let aborted = false

  function abort(reason) {
    if (aborted) return
    aborted = true
    const err = reason instanceof Error ? reason : new Error(reason || 'request aborted')
    try {
      if (res) res.destroy(err)
    } catch {
      // ignore
    }
    try {
      if (req) req.destroy(err)
    } catch {
      // ignore
    }
  }

  if (typeof opts.onController === 'function') opts.onController({ abort })

  const promise = new Promise((resolve, reject) => {
    let url
    try {
      url = new URL(opts.url)
    } catch {
      reject(Object.assign(new Error('无效的上游 URL: ' + opts.url), { code: 'EINVALIDURL' }))
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      reject(Object.assign(new Error('不支持的 URL 协议: ' + url.protocol), { code: 'EINVALIDURL' }))
      return
    }
    const transport = url.protocol === 'https:' ? https : http
    const bodyBuf = Buffer.from(opts.body == null ? '' : String(opts.body), 'utf8')
    const headers = Object.assign({}, opts.headers, { 'Content-Length': bodyBuf.length })
    const startedAt = Date.now()
    let settled = false
    let ttfbTimer = null

    function settleReject(err) {
      if (settled) return
      settled = true
      if (ttfbTimer) clearTimeout(ttfbTimer)
      reject(err)
    }

    ttfbTimer = setTimeout(() => {
      const err = new Error('上游响应超时（TTFB）')
      err.code = 'ETIMEDOUT_TTFB'
      abort(err)
      settleReject(err)
    }, Math.max(100, opts.ttfbTimeoutMs || 60000))
    if (ttfbTimer.unref) ttfbTimer.unref()

    try {
      req = transport.request(
        url,
        {
          method: opts.method || 'POST',
          headers,
          agent: url.protocol === 'https:' ? httpsAgent : httpAgent,
        },
        (response) => {
          if (settled) {
            response.destroy()
            return
          }
          settled = true
          if (ttfbTimer) clearTimeout(ttfbTimer)
          res = response
          if (opts.stream) {
            response.setTimeout(Math.max(1000, opts.idleTimeoutMs || 120000), () => {
              const err = new Error('上游流式响应空闲超时')
              err.code = 'ETIMEDOUT_IDLE'
              abort(err)
            })
          }
          resolve({
            status: response.statusCode || 0,
            headers: response.headers || {},
            res: response,
            req,
            ttfbMs: Date.now() - startedAt,
            abort,
          })
        }
      )
      req.on('error', (err) => {
        if (aborted) {
          const abortErr = new Error('客户端已断开连接')
          abortErr.code = 'ECLIENTABORTED'
          abortErr.clientAborted = true
          settleReject(abortErr)
        } else {
          settleReject(err)
        }
      })
      req.end(bodyBuf)
    } catch (err) {
      settleReject(err)
    }
  })

  promise.abort = abort
  return promise
}

function readBodyWithLimit(res, opts = {}) {
  return new Promise((resolve, reject) => {
    const maxBytes = opts.maxBytes || MAX_NONSTREAM_BODY_BYTES
    const abort = typeof opts.abort === 'function' ? opts.abort : () => {}
    const getAborted = typeof opts.getAborted === 'function' ? opts.getAborted : () => false
    const chunks = []
    let size = 0
    let settled = false
    let timer = null

    function cleanup() {
      if (timer) clearTimeout(timer)
      res.removeListener('data', onData)
      res.removeListener('end', onEnd)
      res.removeListener('error', onError)
      res.removeListener('aborted', onAborted)
      res.removeListener('close', onClose)
    }
    function finish(err, value) {
      if (settled) return
      settled = true
      cleanup()
      if (err) reject(err)
      else resolve(value)
    }
    function onData(chunk) {
      if (getAborted()) {
        const err = new ClientAbortError()
        abort(err)
        finish(err)
        return
      }
      size += chunk.length
      if (size > maxBytes) {
        const err = new Error('上游响应体过大')
        err.code = 'ERESPONSETOOLARGE'
        abort(err)
        finish(err)
        return
      }
      chunks.push(chunk)
    }
    function onEnd() {
      finish(null, Buffer.concat(chunks).toString('utf8'))
    }
    function onError(err) {
      if (getAborted()) finish(new ClientAbortError())
      else finish(err)
    }
    function onAborted() {
      const err = new Error('上游连接中断')
      err.code = 'ECONNRESET'
      finish(err)
    }
    function onClose() {
      if (!settled) {
        const err = new Error('上游连接提前关闭')
        err.code = 'ECONNRESET'
        finish(err)
      }
    }
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        const err = new Error('上游响应超时')
        err.code = 'ETIMEDOUT_TOTAL'
        abort(err)
        finish(err)
      }, Math.max(100, opts.timeoutMs))
      if (timer.unref) timer.unref()
    }
    res.on('data', onData)
    res.on('end', onEnd)
    res.on('error', onError)
    res.on('aborted', onAborted)
    res.on('close', onClose)
  })
}

function createSseRewriter(protocol, virtualModel) {
  const decoder = new StringDecoder('utf8')
  let buffer = ''
  const adapter = getAdapter(protocol)

  function rewriteLine(line) {
    if (!line.startsWith('data:')) return line
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') return line
    let obj
    try {
      obj = JSON.parse(payload)
    } catch {
      return line
    }
    if (!obj || typeof obj !== 'object') return line
    adapter.rewriteEventModel(obj, virtualModel)
    return 'data: ' + JSON.stringify(obj)
  }

  return {
    transform(chunk) {
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk)
      let out = ''
      let idx = 0
      while (true) {
        const nl = buffer.indexOf('\n', idx)
        if (nl < 0) break
        let line = buffer.slice(idx, nl)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        out += rewriteLine(line) + '\n'
        idx = nl + 1
      }
      buffer = buffer.slice(idx)
      return out
    },
    flush() {
      buffer += decoder.end()
      let out = ''
      if (buffer.length > 0) {
        let line = buffer
        if (line.endsWith('\r')) line = line.slice(0, -1)
        out = rewriteLine(line)
        buffer = ''
      }
      return out
    },
  }
}

function canonicalResponseToEvents(resp) {
  const events = []
  if (resp.reasoning) events.push({ type: 'reasoning-delta', text: resp.reasoning })
  let toolIndex = 0
  for (const part of resp.content || []) {
    if (!part) continue
    if (part.type === 'text' && part.text) events.push({ type: 'text-delta', text: part.text })
    else if (part.type === 'tool_call') {
      events.push({
        type: 'tool-call-start',
        index: toolIndex,
        id: part.id || `call_${toolIndex}`,
        name: part.name || '',
      })
      events.push({
        type: 'tool-call-delta',
        index: toolIndex,
        argumentsDelta: stringifyArguments(part.arguments),
      })
      toolIndex += 1
    }
  }
  if (hasUsage(resp.usage)) events.push({ type: 'usage', usage: resp.usage })
  events.push({ type: 'finish', reason: resp.finishReason || (toolIndex > 0 ? 'tool_calls' : 'stop') })
  events.push({ type: 'done' })
  return events
}

function errorEventText(protocol, message, geminiJsonArray) {
  const msg = message || 'upstream stream error'
  if (protocol === 'openai') {
    return (
      'data: ' +
      JSON.stringify({ error: { message: msg, type: 'server_error', code: 'upstream_stream_error' } }) +
      '\n\ndata: [DONE]\n\n'
    )
  }
  if (protocol === 'anthropic') {
    return (
      'event: error\ndata: ' +
      JSON.stringify({ type: 'error', error: { type: 'api_error', message: msg } }) +
      '\n\n'
    )
  }
  const payload = JSON.stringify({
    error: { code: 500, message: msg, status: 'INTERNAL' },
  })
  if (geminiJsonArray) return ',\n' + payload + '\n]'
  return 'data: ' + payload + '\n\n'
}

function createForwarder(deps) {
  const { store, health } = deps

  function makeFailure(classification, message, code, extra = {}) {
    return {
      errorClass: extra.errorClass || classification.errorClass,
      fallback: classification.fallback,
      clientStatus: classification.clientStatus,
      gatewayClass: classification.gatewayClass,
      message: message || 'upstream error',
      code: code || null,
      providerId: extra.providerId || null,
      providerName: extra.providerName || null,
      modelId: extra.modelId || null,
      httpStatus: extra.httpStatus != null ? extra.httpStatus : null,
    }
  }

  function failureToError(failure, attempts, prefix) {
    const message = prefix ? `${prefix}：${failure.message}` : failure.message
    return new GatewayError({
      status: failure.clientStatus || 502,
      errorClass: failure.errorClass || 'upstream_exhausted',
      code: failure.code || null,
      message,
      attempts,
      providerId: failure.providerId || null,
      providerName: failure.providerName || null,
      resolvedModel: failure.modelId || null,
    })
  }

  async function execute(ctx) {
    const settings = store.getSettings()
    const startedAt = ctx.startedAt || Date.now()
    const deadlineAt = startedAt + settings.requestDeadlineMs
    const sink = ctx.sink || null
    const attempts = []
    let lastFailure = null
    let activeAbort = null
    let canonical = null
    let disposedAbort = null

    if (sink && typeof sink.onAbort === 'function') {
      disposedAbort = sink.onAbort(() => {
        if (activeAbort) {
          try {
            activeAbort(new ClientAbortError())
          } catch {
            // ignore
          }
        }
      })
    }

    function clientAborted() {
      return !!(sink && typeof sink.isAborted === 'function' && sink.isAborted())
    }

    function throwCancelled() {
      throw new GatewayError({
        status: 499,
        errorClass: 'client_cancelled',
        message: '客户端已断开连接',
        cancelled: true,
        attempts,
      })
    }

    function pushAttempt(attempt) {
      attempts.push(attempt)
      return attempt
    }

    function recordAttemptFailure(attempt, provider, classification, message, code, httpStatus, retryAfterMs) {
      const key = healthKey(attempt.providerId, attempt.modelId)
      attempt.ok = false
      attempt.resolved = false
      attempt.errorClass = classification.errorClass
      attempt.errorMessage = message
      attempt.httpStatus = httpStatus != null ? httpStatus : null
      attempt.latencyMs = Date.now() - attempt._startMs
      delete attempt._startMs
      pushAttempt(attempt)
      if (classification.errorClass === 'rate_limited') {
        const cooldownMs =
          (retryAfterMs != null && retryAfterMs > 0 ? retryAfterMs : settings.rateLimitCooldownSeconds * 1000)
        health.recordFailure(key, { message, cooldownMs, reason: 'rate_limited' })
      } else if (classification.errorClass === 'upstream_auth') {
        health.recordFailure(key, {
          message,
          cooldownMs: settings.authFailureCooldownSeconds * 1000,
          reason: 'upstream_auth',
        })
      } else if (classification.errorClass !== 'capability_mismatch') {
        health.recordFailure(key, { message })
      }
      lastFailure = makeFailure(classification, message, code, {
        providerId: attempt.providerId,
        providerName: attempt.providerName,
        modelId: attempt.modelId,
        httpStatus: attempt.httpStatus,
      })
    }

    function recordAttemptSuccess(attempt, provider, latencyMs, ttfbMs) {
      const key = healthKey(attempt.providerId, attempt.modelId)
      attempt.ok = true
      attempt.resolved = true
      attempt.httpStatus = attempt.httpStatus || 200
      attempt.latencyMs = latencyMs
      delete attempt._startMs
      pushAttempt(attempt)
      health.recordSuccess(key, { latencyMs })
    }

    function failureResult(failure, attempt, startedAttemptAt) {
      return {
        ok: false,
        committed: false,
        errorClass: failure.errorClass,
        message: failure.message,
        attempts,
        failedAttempt: attempt,
        providerId: failure.providerId,
        providerName: failure.providerName,
        resolvedModel: failure.modelId,
        totalLatencyMs: Date.now() - startedAt,
        upstreamLatencyMs: Date.now() - startedAttemptAt,
      }
    }

    try {
      if (ctx.endpoint !== 'embeddings' && !ctx.rawBody) {
        throw new GatewayError({
          status: 400,
          errorClass: 'bad_request',
          message: '请求体需要是 JSON 对象',
          attempts,
        })
      }
      const route = store.getRouteByVirtualModel(ctx.model)
      if (!route) {
        throw new GatewayError({
          status: 404,
          errorClass: 'route_not_found',
          code: 'model_not_found',
          message: `未找到虚拟模型路由: ${ctx.model}`,
          attempts,
        })
      }
      const strategy = route.routingStrategy || settings.defaultStrategy
      const ordered = orderTargets(route.targets, strategy, health)
      if (ordered.length === 0) {
        throw new GatewayError({
          status: 503,
          errorClass: 'no_available_target',
          message: `虚拟模型 ${ctx.model} 没有启用的上游目标`,
          attempts,
        })
      }
      const anyHealthy = ordered.some((t) => health.isHealthy(healthKey(t.providerId, t.modelId)))

      for (const target of ordered) {
        if (attempts.length >= settings.maxAttempts) break
        if (clientAborted()) throwCancelled()
        if (Date.now() >= deadlineAt) {
          lastFailure = makeFailure(
            { errorClass: 'deadline_exceeded', fallback: 'fail', clientStatus: 504, gatewayClass: 'deadline_exceeded' },
            '请求整体超时',
            'deadline_exceeded',
            { providerId: target.providerId, modelId: target.modelId }
          )
          break
        }
        const key = healthKey(target.providerId, target.modelId)
        if (!health.isHealthy(key) && anyHealthy) continue

        const provider = store.getProviderRaw(target.providerId)
        const attempt = {
          index: attempts.length,
          providerId: target.providerId,
          providerName: provider ? provider.name : target.providerId,
          modelId: target.modelId,
          protocol: provider ? provider.protocol : null,
          startedAt: nowIso(),
          ok: false,
          resolved: false,
          httpStatus: null,
          errorClass: null,
          errorMessage: null,
          latencyMs: 0,
          _startMs: Date.now(),
        }
        const attemptStart = attempt._startMs

        if (!provider) {
          recordAttemptFailure(
            attempt,
            null,
            { errorClass: 'provider_unavailable', fallback: 'next', clientStatus: 503, gatewayClass: 'provider_unavailable' },
            '服务商不存在',
            'provider_not_found',
            503
          )
          continue
        }
        if (provider.enabled === false) {
          recordAttemptFailure(
            attempt,
            provider,
            { errorClass: 'provider_unavailable', fallback: 'next', clientStatus: 503, gatewayClass: 'provider_unavailable' },
            '服务商已禁用',
            'provider_disabled',
            503
          )
          continue
        }
        if (ctx.endpoint === 'embeddings' && provider.protocol !== 'openai') {
          recordAttemptFailure(
            attempt,
            provider,
            { errorClass: 'capability_mismatch', fallback: 'next', clientStatus: 400, gatewayClass: 'capability_mismatch' },
            `服务商 ${provider.name} 使用 ${provider.protocol} 协议，不支持 Embeddings`,
            'capability_mismatch',
            400
          )
          continue
        }

        const apiKey = provider.authMode === 'none' ? '' : store.getProviderApiKey(provider.id)
        if (provider.authMode !== 'none' && !apiKey) {
          recordAttemptFailure(
            attempt,
            provider,
            { errorClass: 'upstream_auth', fallback: 'next', clientStatus: 401, gatewayClass: 'upstream_auth_failed' },
            `服务商 ${provider.name} 未配置 API Key`,
            'missing_api_key',
            401
          )
          continue
        }

        let upstreamUrl
        let bodyStr
        const canPassthrough =
          ctx.endpoint === 'chat' &&
          provider.protocol === ctx.ingressProtocol &&
          !(provider.protocol === 'gemini' && ctx.stream && ctx.geminiJsonArray)

        if (ctx.endpoint === 'embeddings') {
          const bodyObj = clone(ctx.rawBody) || {}
          bodyObj.model = target.modelId
          delete bodyObj.stream
          upstreamUrl = buildUpstreamUrl(provider, 'embeddings', target.modelId, false)
          bodyStr = JSON.stringify(bodyObj)
        } else if (canPassthrough) {
          const bodyObj = clone(ctx.rawBody)
          if (provider.protocol === 'openai') {
            bodyObj.model = target.modelId
            if (ctx.stream) {
              bodyObj.stream = true
              if (settings.includeStreamUsage) {
                bodyObj.stream_options = Object.assign({}, bodyObj.stream_options || {}, { include_usage: true })
              }
            }
          } else if (provider.protocol === 'anthropic') {
            bodyObj.model = target.modelId
            if (ctx.stream) bodyObj.stream = true
            if (bodyObj.max_tokens == null) bodyObj.max_tokens = 4096
          }
          upstreamUrl = buildUpstreamUrl(provider, 'chat', target.modelId, ctx.stream)
          bodyStr = JSON.stringify(bodyObj)
        } else {
          if (!canonical) {
            canonical = getAdapter(ctx.ingressProtocol).decodeRequest(ctx.rawBody, { stream: ctx.stream })
            canonical.stream = !!ctx.stream
          }
          const encoded = getAdapter(provider.protocol).encodeRequest(canonical, target.modelId, {
            includeStreamUsage: settings.includeStreamUsage !== false,
          })
          upstreamUrl = buildUpstreamUrl(provider, 'chat', target.modelId, ctx.stream)
          bodyStr = JSON.stringify(encoded)
        }

        const upstreamHeaders = applySessionIdHeaders(
          buildHeaders(provider, apiKey, ctx.clientHeaders || {}, ctx.stream),
          provider,
          ctx.sessionId
        )
        const remainingMs = deadlineAt - Date.now()
        if (remainingMs <= 0) {
          lastFailure = makeFailure(
            { errorClass: 'deadline_exceeded', fallback: 'fail', clientStatus: 504, gatewayClass: 'deadline_exceeded' },
            '请求整体超时',
            'deadline_exceeded',
            { providerId: provider.id, providerName: provider.name, modelId: target.modelId }
          )
          delete attempt._startMs
          break
        }

        let up
        try {
          up = await startUpstreamRequest({
            url: upstreamUrl,
            headers: upstreamHeaders,
            body: bodyStr,
            stream: ctx.stream,
            ttfbTimeoutMs: Math.min(settings.requestTimeoutMs, remainingMs),
            idleTimeoutMs: settings.streamIdleTimeoutMs,
            onController: (controller) => {
              activeAbort = controller.abort
            },
          })
        } catch (err) {
          activeAbort = null
          if (err.clientAborted || clientAborted() || err.code === 'ECLIENTABORTED') {
            delete attempt._startMs
            throwCancelled()
          }
          const classification = classifyUpstreamError(undefined, err.code, err.message)
          recordAttemptFailure(attempt, provider, classification, err.message || '网络请求失败', err.code || null, null)
          if (classification.fallback === 'fail') {
            throw failureToError(lastFailure, attempts)
          }
          continue
        }
        activeAbort = up.abort

        // ---- non-2xx: read error body, classify, failover ----
        if (up.status < 200 || up.status >= 300) {
          let bodyText = ''
          try {
            bodyText = await readBodyWithLimit(up.res, {
              timeoutMs: Math.min(settings.requestTimeoutMs, Math.max(1000, deadlineAt - Date.now())),
              maxBytes: MAX_ERROR_BODY_BYTES,
              abort: up.abort,
              getAborted: clientAborted,
            })
          } catch {
            bodyText = ''
          }
          if (clientAborted()) {
            delete attempt._startMs
            throwCancelled()
          }
          const upstreamErr = extractUpstreamError(provider.protocol, up.status, bodyText)
          const classification = classifyUpstreamError(up.status, upstreamErr.code, upstreamErr.message)
          const retryAfterMs = parseRetryAfter(up.headers['retry-after'])
          recordAttemptFailure(
            attempt,
            provider,
            classification,
            `HTTP ${up.status}: ${upstreamErr.message}`,
            upstreamErr.code,
            up.status,
            retryAfterMs
          )
          activeAbort = null
          if (classification.fallback === 'fail') {
            throw failureToError(lastFailure, attempts)
          }
          continue
        }

        // ---- 2xx streaming ----
        if (ctx.stream) {
          const contentType = String(up.headers['content-type'] || '').toLowerCase()
          const isJson = contentType.includes('application/json') && !contentType.includes('event-stream')
          if (isJson) {
            let bodyText
            try {
              bodyText = await readBodyWithLimit(up.res, {
                timeoutMs: Math.min(settings.requestTimeoutMs, Math.max(1000, deadlineAt - Date.now())),
                maxBytes: MAX_NONSTREAM_BODY_BYTES,
                abort: up.abort,
                getAborted: clientAborted,
              })
            } catch (err) {
              if (err.clientAborted || clientAborted()) {
                delete attempt._startMs
                throwCancelled()
              }
              const classification = classifyUpstreamError(undefined, err.code, err.message)
              recordAttemptFailure(attempt, provider, classification, err.message, err.code || null, up.status)
              if (classification.fallback === 'fail') throw failureToError(lastFailure, attempts)
              continue
            }
            let json = null
            try {
              json = JSON.parse(bodyText)
            } catch {
              json = null
            }
            if (!json || typeof json !== 'object') {
              const classification = classifyUpstreamError(up.status, 'invalid_json', '上游返回无效 JSON')
              recordAttemptFailure(attempt, provider, classification, '上游返回无效 JSON', 'invalid_json', up.status)
              continue
            }
            if (json.error) {
              const upstreamErr = extractUpstreamError(provider.protocol, up.status, bodyText)
              const classification = classifyUpstreamError(undefined, upstreamErr.code, upstreamErr.message)
              recordAttemptFailure(attempt, provider, classification, upstreamErr.message, upstreamErr.code, up.status)
              if (classification.fallback === 'fail') throw failureToError(lastFailure, attempts)
              continue
            }
            // Upstream ignored stream=true; synthesize the ingress stream format.
            const targetAdapter = getAdapter(provider.protocol)
            const ingressAdapter = getAdapter(ctx.ingressProtocol)
            const decoded = targetAdapter.decodeResponse(json)
            const encoder = ingressAdapter.createStreamEncoder({
              model: ctx.model,
              includeUsage: ctx.ingressProtocol === 'openai' && !!(ctx.rawBody && ctx.rawBody.stream_options && ctx.rawBody.stream_options.include_usage),
              jsonArray: ctx.geminiJsonArray,
            })
            const firstWriteAt = Date.now()
            const headers = streamHeaders(ctx.geminiJsonArray)
            if (sink && !clientAborted()) sink.writeHead(200, headers)
            let outText = ''
            for (const ev of canonicalResponseToEvents(decoded)) outText += encoder.push(ev)
            outText += encoder.end()
            if (sink && !clientAborted()) {
              if (outText) sink.write(outText)
              sink.end()
            }
            const latencyMs = Date.now() - attemptStart
            recordAttemptSuccess(attempt, provider, latencyMs, up.ttfbMs)
            activeAbort = null
            const endAt = Date.now()
            return {
              ok: !clientAborted(),
              cancelled: clientAborted(),
              committed: true,
              stream: true,
              status: 200,
              headers,
              usage: mergeUsage(null, decoded.usage),
              finishReason: decoded.finishReason || 'stop',
              providerId: provider.id,
              providerName: provider.name,
              egressProtocol: provider.protocol,
              ingressProtocol: ctx.ingressProtocol,
              resolvedModel: target.modelId,
              attempts,
              totalLatencyMs: endAt - startedAt,
              upstreamLatencyMs: latencyMs,
              ttfbMs: up.ttfbMs,
              throughputTps: computeThroughput(decoded.usage, firstWriteAt, endAt),
              responsePreview: truncateText(contentToText(decoded.content), settings.maxPayloadChars),
              streamError: null,
              requestId: ctx.requestId,
            }
          }

          // ---- SSE stream ----
          if (canPassthrough) {
            const outcome = await runPassthroughStream({
              up,
              provider,
              attempt,
              attemptStart,
              ctx,
              settings,
              sink,
              clientAborted,
              clientHeaders: ctx.clientHeaders,
            })
            activeAbort = null
            if (outcome.kind === 'success') {
              recordAttemptSuccess(attempt, provider, outcome.latencyMs, outcome.ttfbMs)
              return buildStreamResult(ctx, provider, target, attempts, startedAt, outcome)
            }
            if (outcome.kind === 'failure') {
              const classification = classifyUpstreamError(undefined, outcome.code, outcome.message)
              recordAttemptFailure(
                attempt,
                provider,
                classification,
                outcome.message,
                outcome.code || null,
                null,
                outcome.retryAfterMs || null
              )
              if (classification.fallback === 'fail') throw failureToError(lastFailure, attempts)
              continue
            }
            if (outcome.kind === 'stream_error') {
              const classification = classifyUpstreamError(undefined, outcome.code, outcome.message)
              attempt.ok = false
              attempt.resolved = true
              attempt.errorClass = classification.errorClass
              attempt.errorMessage = outcome.message
              attempt.latencyMs = Date.now() - attemptStart
              delete attempt._startMs
              pushAttempt(attempt)
              health.recordFailure(healthKey(attempt.providerId, attempt.modelId), { message: outcome.message })
              return buildCommittedErrorResult(ctx, provider, target, attempts, startedAt, outcome, classification)
            }
            if (outcome.kind === 'cancelled') {
              delete attempt._startMs
              attempt.cancelled = true
              attempt.ok = false
              attempt.resolved = true
              attempt.latencyMs = Date.now() - attemptStart
              pushAttempt(attempt)
              return {
                ok: false,
                cancelled: true,
                committed: outcome.committed,
                stream: true,
                errorClass: 'client_cancelled',
                message: '客户端已断开连接',
                providerId: provider.id,
                providerName: provider.name,
                egressProtocol: provider.protocol,
                resolvedModel: target.modelId,
                attempts,
                totalLatencyMs: Date.now() - startedAt,
                upstreamLatencyMs: attempt.latencyMs,
                ttfbMs: outcome.ttfbMs || null,
                usage: outcome.usage || null,
                finishReason: outcome.finishReason || null,
                responsePreview: outcome.text || '',
                streamError: null,
              }
            }
          } else {
            const outcome = await runTranslatedStream({
              up,
              provider,
              target,
              attempt,
              attemptStart,
              ctx,
              settings,
              sink,
              clientAborted,
              canonical,
              getCanonical: () => {
                if (!canonical) {
                  canonical = getAdapter(ctx.ingressProtocol).decodeRequest(ctx.rawBody, { stream: ctx.stream })
                  canonical.stream = !!ctx.stream
                }
                return canonical
              },
            })
            activeAbort = null
            if (outcome.kind === 'success') {
              recordAttemptSuccess(attempt, provider, outcome.latencyMs, outcome.ttfbMs)
              return buildStreamResult(ctx, provider, target, attempts, startedAt, outcome)
            }
            if (outcome.kind === 'failure') {
              const classification = classifyUpstreamError(undefined, outcome.code, outcome.message)
              recordAttemptFailure(
                attempt,
                provider,
                classification,
                outcome.message,
                outcome.code || null,
                null,
                outcome.retryAfterMs || null
              )
              if (classification.fallback === 'fail') throw failureToError(lastFailure, attempts)
              continue
            }
            if (outcome.kind === 'stream_error') {
              const classification = classifyUpstreamError(undefined, outcome.code, outcome.message)
              attempt.ok = false
              attempt.resolved = true
              attempt.errorClass = classification.errorClass
              attempt.errorMessage = outcome.message
              attempt.latencyMs = Date.now() - attemptStart
              delete attempt._startMs
              pushAttempt(attempt)
              health.recordFailure(healthKey(attempt.providerId, attempt.modelId), { message: outcome.message })
              return buildCommittedErrorResult(ctx, provider, target, attempts, startedAt, outcome, classification)
            }
            if (outcome.kind === 'cancelled') {
              delete attempt._startMs
              attempt.cancelled = true
              attempt.ok = false
              attempt.resolved = true
              attempt.latencyMs = Date.now() - attemptStart
              pushAttempt(attempt)
              return {
                ok: false,
                cancelled: true,
                committed: outcome.committed,
                stream: true,
                errorClass: 'client_cancelled',
                message: '客户端已断开连接',
                providerId: provider.id,
                providerName: provider.name,
                egressProtocol: provider.protocol,
                resolvedModel: target.modelId,
                attempts,
                totalLatencyMs: Date.now() - startedAt,
                upstreamLatencyMs: attempt.latencyMs,
                ttfbMs: outcome.ttfbMs || null,
                usage: outcome.usage || null,
                finishReason: outcome.finishReason || null,
                responsePreview: outcome.text || '',
                streamError: null,
              }
            }
          }
        }

        // ---- 2xx non-stream ----
        let bodyText
        try {
          bodyText = await readBodyWithLimit(up.res, {
            timeoutMs: Math.min(settings.requestTimeoutMs, Math.max(1000, deadlineAt - Date.now())),
            maxBytes: MAX_NONSTREAM_BODY_BYTES,
            abort: up.abort,
            getAborted: clientAborted,
          })
        } catch (err) {
          activeAbort = null
          if (err.clientAborted || clientAborted()) {
            delete attempt._startMs
            throwCancelled()
          }
          const classification = classifyUpstreamError(undefined, err.code, err.message)
          recordAttemptFailure(attempt, provider, classification, err.message || '读取上游响应失败', err.code || null, up.status)
          if (classification.fallback === 'fail') throw failureToError(lastFailure, attempts)
          continue
        }
        activeAbort = null
        if (clientAborted()) {
          delete attempt._startMs
          throwCancelled()
        }
        let responseJson
        try {
          responseJson = JSON.parse(bodyText)
        } catch {
          const classification = classifyUpstreamError(up.status, 'invalid_json', '上游返回无效 JSON')
          recordAttemptFailure(attempt, provider, classification, '上游返回无效 JSON', 'invalid_json', up.status)
          continue
        }
        if (responseJson && typeof responseJson === 'object' && responseJson.error) {
          const upstreamErr = extractUpstreamError(provider.protocol, up.status, bodyText)
          const classification = classifyUpstreamError(undefined, upstreamErr.code, upstreamErr.message)
          recordAttemptFailure(attempt, provider, classification, upstreamErr.message, upstreamErr.code, up.status)
          if (classification.fallback === 'fail') throw failureToError(lastFailure, attempts)
          continue
        }

        const targetAdapter = getAdapter(provider.protocol)
        let outputBody
        let usage
        let finishReason
        let previewText = ''
        if (ctx.endpoint === 'embeddings') {
          const inspected = require('./protocols/openai').inspectEmbeddingsResponse(responseJson)
          usage = inspected.usage
          finishReason = 'stop'
          if (responseJson && typeof responseJson === 'object' && !responseJson.error) {
            responseJson.model = ctx.model
          }
          outputBody = JSON.stringify(responseJson)
          previewText = ''
        } else if (canPassthrough) {
          const inspected = targetAdapter.inspectResponse(responseJson)
          usage = inspected.usage
          finishReason = inspected.finishReason
          previewText = [inspected.reasoning, inspected.text].filter(Boolean).join('\n')
          targetAdapter.rewriteResponseModel(responseJson, ctx.model)
          outputBody = JSON.stringify(responseJson)
        } else {
          const decoded = targetAdapter.decodeResponse(responseJson)
          const encoded = getAdapter(ctx.ingressProtocol).encodeResponse(decoded, {
            id: decoded.id,
            model: ctx.model,
            created: decoded.created,
          })
          usage = decoded.usage
          finishReason = decoded.finishReason
          previewText = [decoded.reasoning, contentToText(decoded.content)].filter(Boolean).join('\n')
          outputBody = JSON.stringify(encoded)
        }

        const endAt = Date.now()
        const latencyMs = endAt - attemptStart
        recordAttemptSuccess(attempt, provider, latencyMs, up.ttfbMs)
        return {
          ok: true,
          stream: false,
          committed: true,
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: outputBody,
          usage: usage || null,
          finishReason: finishReason || 'stop',
          providerId: provider.id,
          providerName: provider.name,
          egressProtocol: provider.protocol,
          ingressProtocol: ctx.ingressProtocol,
          resolvedModel: target.modelId,
          attempts,
          totalLatencyMs: endAt - startedAt,
          upstreamLatencyMs: latencyMs,
          ttfbMs: up.ttfbMs,
          throughputTps: computeThroughput(usage, attemptStart, endAt),
          responsePreview: truncateText(previewText || outputBody, settings.maxPayloadChars),
          streamError: null,
          requestId: ctx.requestId,
        }
      }

      if (clientAborted()) throwCancelled()
      if (!lastFailure) {
        lastFailure = makeFailure(
          { errorClass: 'upstream_exhausted', fallback: 'fail', clientStatus: 502, gatewayClass: 'upstream_exhausted' },
          '没有可用的上游响应',
          null
        )
      }
      throw failureToError(lastFailure, attempts, `所有上游目标均失败（${attempts.length} 次尝试）`)
    } finally {
      if (typeof disposedAbort === 'function') disposedAbort()
    }
  }

  function computeThroughput(usage, startMs, endMs) {
    const completion = usage ? Number(usage.completionTokens) || 0 : 0
    const durMs = Math.max(1, endMs - startMs)
    if (completion <= 0) return 0
    return Math.round((completion / (durMs / 1000)) * 10) / 10
  }

  function buildStreamResult(ctx, provider, target, attempts, startedAt, outcome) {
    const endAt = Date.now()
    return {
      ok: !outcome.cancelled,
      cancelled: !!outcome.cancelled,
      committed: outcome.committed,
      stream: true,
      status: 200,
      headers: outcome.headers,
      usage: outcome.usage || null,
      finishReason: outcome.finishReason || 'stop',
      providerId: provider.id,
      providerName: provider.name,
      egressProtocol: provider.protocol,
      ingressProtocol: ctx.ingressProtocol,
      resolvedModel: target.modelId,
      attempts,
      totalLatencyMs: outcome.endedAt ? outcome.endedAt - startedAt : endAt - startedAt,
      upstreamLatencyMs: outcome.latencyMs,
      ttfbMs: outcome.ttfbMs,
      throughputTps: computeThroughput(outcome.usage, outcome.firstWriteAt || outcome.startedAt, outcome.endedAt || endAt),
      responsePreview: truncateText(outcome.text || '', 4000),
      streamError: null,
      requestId: ctx.requestId,
    }
  }

  function buildCommittedErrorResult(ctx, provider, target, attempts, startedAt, outcome, classification) {
    const endAt = Date.now()
    return {
      ok: false,
      stream: true,
      committed: true,
      status: 200,
      errorClass: classification.errorClass,
      message: outcome.message,
      providerId: provider.id,
      providerName: provider.name,
      egressProtocol: provider.protocol,
      ingressProtocol: ctx.ingressProtocol,
      resolvedModel: target.modelId,
      attempts,
      totalLatencyMs: outcome.endedAt ? outcome.endedAt - startedAt : endAt - startedAt,
      upstreamLatencyMs: outcome.latencyMs,
      ttfbMs: outcome.ttfbMs,
      usage: outcome.usage || null,
      finishReason: outcome.finishReason || null,
      throughputTps: 0,
      responsePreview: truncateText(outcome.text || '', 4000),
      streamError: { errorClass: classification.errorClass, message: outcome.message },
      requestId: ctx.requestId,
    }
  }

  async function runPassthroughStream(args) {
    const { up, provider, attempt, attemptStart, ctx, settings, sink, clientAborted, clientHeaders } = args
    const adapter = getAdapter(provider.protocol)
    const observer = adapter.createStreamObserver()
    const rewriter = createSseRewriter(provider.protocol, ctx.model)
    const headers = streamHeaders(false)
    let committed = false
    let firstWriteAt = null
    let ttfbMs = null
    let wroteBytes = false

    function writeOut(text) {
      if (!text || !sink || clientAborted()) return
      if (!committed) {
        sink.writeHead(200, headers)
        committed = true
        firstWriteAt = Date.now()
        ttfbMs = firstWriteAt - attemptStart
      }
      sink.write(text)
      wroteBytes = true
    }

    try {
      for await (const chunk of up.res) {
        if (clientAborted()) {
          up.abort(new ClientAbortError())
          const result = observer.getResult()
          return { kind: 'cancelled', committed, usage: result.usage, finishReason: result.finishReason, text: result.text, ttfbMs }
        }
        observer.feed(chunk)
        const out = rewriter.transform(chunk)
        if (out) writeOut(out)
      }
      const tail = rewriter.flush()
      if (tail) writeOut(tail)
      observer.flush()
      const result = observer.getResult()
      if (!wroteBytes) {
        try {
          up.abort(new Error('empty upstream stream'))
        } catch {
          // ignore
        }
        return {
          kind: 'failure',
          message: result.errorMessage || '上游返回空的流式响应',
          code: result.errorMessage ? 'stream_error' : 'empty_stream',
        }
      }
      if (result.errorMessage) {
        if (sink) sink.end()
        return {
          kind: 'stream_error',
          message: result.errorMessage,
          code: 'stream_error',
          usage: result.usage,
          finishReason: result.finishReason || 'stop',
          text: result.text,
          latencyMs: Date.now() - attemptStart,
          ttfbMs,
          endedAt: Date.now(),
        }
      }
      if (sink) sink.end()
      return {
        kind: 'success',
        committed,
        headers,
        usage: result.usage,
        finishReason: result.finishReason || 'stop',
        text: result.text,
        latencyMs: Date.now() - attemptStart,
        ttfbMs,
        firstWriteAt,
        endedAt: Date.now(),
        startedAt: attemptStart,
      }
    } catch (err) {
      if (clientAborted() || err.clientAborted) {
        return {
          kind: 'cancelled',
          committed,
          usage: observer.getResult().usage,
          finishReason: observer.getResult().finishReason,
          text: observer.getResult().text,
          ttfbMs,
        }
      }
      if (!committed) {
        try {
          up.abort(new Error(err.message || 'upstream stream failure'))
        } catch {
          // ignore
        }
        return {
          kind: 'failure',
          message: err.message || '上游流式连接失败',
          code: err.code || 'stream_error',
        }
      }
      // Committed: send a protocol-native error frame and terminate.
      if (sink) {
        try {
          const extra = errorEventText(ctx.ingressProtocol, err.message || 'upstream stream error', ctx.geminiJsonArray)
          if (extra) sink.write(extra)
        } catch {
          // ignore write errors
        }
        sink.end()
      }
      const result = observer.getResult()
      return {
        kind: 'stream_error',
        message: err.message || '上游流式连接失败',
        code: err.code || 'stream_error',
        usage: result.usage,
        finishReason: result.finishReason || 'stop',
        text: result.text,
        latencyMs: Date.now() - attemptStart,
        ttfbMs,
        endedAt: Date.now(),
      }
    }
  }

  async function runTranslatedStream(args) {
    const { up, provider, target, attempt, attemptStart, ctx, settings, sink, clientAborted } = args
    const targetAdapter = getAdapter(provider.protocol)
    const ingressAdapter = getAdapter(ctx.ingressProtocol)
    const headers = streamHeaders(ctx.geminiJsonArray)
    let committed = false
    let firstWriteAt = null
    let ttfbMs = null
    let usageAcc = null
    let finishReason = null
    let previewText = ''
    let streamError = null
    let encoderEnded = false

    const encoder = ingressAdapter.createStreamEncoder({
      model: ctx.model,
      includeUsage:
        ctx.ingressProtocol === 'openai' &&
        !!(ctx.rawBody && ctx.rawBody.stream_options && ctx.rawBody.stream_options.include_usage),
      jsonArray: ctx.geminiJsonArray,
    })

    function writeOut(text) {
      if (!text || !sink || clientAborted()) return
      if (!committed) {
        sink.writeHead(200, headers)
        committed = true
        firstWriteAt = Date.now()
        ttfbMs = firstWriteAt - attemptStart
      }
      sink.write(text)
    }

    const decoder = targetAdapter.createStreamDecoder((ev) => {
      if (!ev) return
      if (ev.type === 'usage') {
        usageAcc = mergeUsage(usageAcc, ev.usage)
      } else if (ev.type === 'finish') {
        finishReason = ev.reason || 'stop'
      } else if (ev.type === 'text-delta') {
        previewText += ev.text || ''
      }
      if (ev.type === 'error') {
        if (!committed) {
          throw new EarlyStreamError(ev.message, ev.code || 'stream_error')
        }
        streamError = { message: ev.message || 'upstream stream error', code: ev.code || 'stream_error' }
        writeOut(encoder.push(ev))
        return
      }
      writeOut(encoder.push(ev))
    })

    try {
      for await (const chunk of up.res) {
        if (clientAborted()) {
          up.abort(new ClientAbortError())
          return {
            kind: 'cancelled',
            committed,
            usage: usageAcc,
            finishReason,
            text: previewText,
            ttfbMs,
          }
        }
        decoder.feed(chunk)
      }
      decoder.flush()
      if (!encoderEnded) {
        encoderEnded = true
        writeOut(encoder.end())
      }
      if (!committed) {
        return { kind: 'failure', message: '上游返回空的流式响应', code: 'empty_stream' }
      }
      if (sink) sink.end()
      if (streamError) {
        return {
          kind: 'stream_error',
          message: streamError.message,
          code: streamError.code,
          usage: usageAcc || encoder.getUsage(),
          finishReason: finishReason || 'stop',
          text: previewText,
          latencyMs: Date.now() - attemptStart,
          ttfbMs,
          endedAt: Date.now(),
        }
      }
      return {
        kind: 'success',
        committed,
        headers,
        usage: usageAcc || encoder.getUsage(),
        finishReason: finishReason || 'stop',
        text: previewText,
        latencyMs: Date.now() - attemptStart,
        ttfbMs,
        firstWriteAt,
        endedAt: Date.now(),
        startedAt: attemptStart,
      }
    } catch (err) {
      if (err && err.earlyStream) {
        // Failover is still possible because no bytes were written to the client.
        try {
          up.abort(new Error('early upstream stream error'))
        } catch {
          // ignore
        }
        return { kind: 'failure', message: err.message, code: err.code || 'stream_error' }
      }
      if (clientAborted() || (err && err.clientAborted)) {
        return {
          kind: 'cancelled',
          committed,
          usage: usageAcc,
          finishReason,
          text: previewText,
          ttfbMs,
        }
      }
      if (!committed) {
        return {
          kind: 'failure',
          message: (err && err.message) || '上游流式连接失败',
          code: (err && err.code) || 'stream_error',
        }
      }
      if (sink) {
        try {
          const leftover = encoder.push({
            type: 'error',
            message: (err && err.message) || 'upstream stream error',
            code: err && err.code,
          })
          if (leftover) writeOut(leftover)
          if (!encoderEnded) {
            encoderEnded = true
            goEnd()
          }
        } catch {
          // ignore
        }
        sink.end()
      }
      return {
        kind: 'stream_error',
        message: (err && err.message) || '上游流式连接失败',
        code: (err && err.code) || 'stream_error',
        usage: usageAcc,
        finishReason: finishReason || 'stop',
        text: previewText,
        latencyMs: Date.now() - attemptStart,
        ttfbMs,
        endedAt: Date.now(),
      }
    }

    function goEnd() {
      try {
        const endText = encoder.end()
        if (endText) writeOut(endText)
      } catch {
        // ignore
      }
    }
  }

  return { execute, computeThroughput }
}

async function discoverModels(options) {
  const { provider, apiKey, timeoutMs = 15000 } = options
  const url = buildUpstreamUrl(provider, 'models', '', false)
  const headers = { Accept: 'application/json' }
  const authDisabled = provider.authMode === 'none'
  if (provider.protocol === 'openai') {
    if (!authDisabled && apiKey) headers.Authorization = 'Bearer ' + apiKey
  } else if (provider.protocol === 'anthropic') {
    if (!authDisabled && apiKey) headers['x-api-key'] = apiKey
    headers['anthropic-version'] = anthropicAdapter.ANTHROPIC_VERSION
  } else if (provider.protocol === 'gemini') {
    if (!authDisabled && apiKey) headers['x-goog-api-key'] = apiKey
  }
  for (const [key, value] of Object.entries(provider.headers || {})) {
    if (/^(host|content-length|connection)$/i.test(key)) continue
    headers[key] = value
  }
  const startedAt = Date.now()
  const req = await startUpstreamRequest({
    url,
    method: 'GET',
    headers,
    body: '',
    stream: false,
    ttfbTimeoutMs: timeoutMs,
  })
  const bodyText = await readBodyWithLimit(req.res, {
    timeoutMs,
    maxBytes: 8 * 1024 * 1024,
    abort: req.abort,
  })
  if (req.status < 200 || req.status >= 300) {
    const upstreamErr = extractUpstreamError(provider.protocol, req.status, bodyText)
    throw new Error(`HTTP ${req.status}: ${upstreamErr.message}`)
  }
  let json
  try {
    json = JSON.parse(bodyText)
  } catch {
    throw new Error('模型列表接口返回无效 JSON')
  }
  let models = []
  if (provider.protocol === 'gemini') {
    const list = Array.isArray(json.models) ? json.models : []
    models = list
      .map((m) => (m && typeof m.name === 'string' ? m.name.replace(/^models\//, '') : ''))
      .filter(Boolean)
  } else if (provider.protocol === 'anthropic') {
    const list = Array.isArray(json.data) ? json.data : []
    models = list.map((m) => (m && m.id ? String(m.id) : '')).filter(Boolean)
  } else {
    const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : []
    models = list
      .map((m) => (typeof m === 'string' ? m : m && (m.id || m.name) ? String(m.id || m.name) : ''))
      .filter(Boolean)
  }
  const unique = Array.from(new Set(models))
  return { models: unique, latencyMs: Date.now() - startedAt }
}

module.exports = {
  GatewayError,
  createForwarder,
  discoverModels,
  startUpstreamRequest,
  readBodyWithLimit,
  buildHeaders,
  applySessionIdHeaders,
  streamHeaders,
  formatErrorBody,
  parseRetryAfter,
  truncateText,
  computeThroughput,
}
