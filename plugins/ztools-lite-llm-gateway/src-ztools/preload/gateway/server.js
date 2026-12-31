'use strict'

const http = require('node:http')
const crypto = require('node:crypto')

const { GatewayError } = require('./forwarder')
const { extractSessionId } = require('./session')
const protocols = require('./protocols')
const { formatErrorBody, parseGeminiPath } = protocols

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, x-api-key, anthropic-version, anthropic-beta, x-goog-api-key, x-request-id, openai-organization, openai-project',
  'Access-Control-Max-Age': '600',
}

class HttpError extends Error {
  constructor(status, errorClass, message, code) {
    super(message)
    this.status = status
    this.errorClass = errorClass || 'invalid_request'
    this.code = code || null
  }
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    function done(err, value) {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve(value)
    }
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        const err = new HttpError(413, 'payload_too_large', `请求体超过大小限制（${Math.round(maxBytes / (1024 * 1024))} MB）`)
        err.closeConnection = true
        done(err)
        try {
          req.destroy()
        } catch {
          // ignore
        }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => done(null, Buffer.concat(chunks).toString('utf8')))
    req.on('error', (err) => done(err))
    req.on('aborted', () => done(new HttpError(400, 'client_cancelled', '客户端已断开')))
  })
}

function parseJsonBody(text) {
  if (!text || !text.trim()) return {}
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new HttpError(400, 'invalid_request', '请求体不是合法的 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'invalid_request', '请求体需要是 JSON 对象')
  }
  return parsed
}

const SENSITIVE_PREVIEW_KEY = /^(authorization|api_?key|secret|password|access_?token|refresh_?token)$/i

function truncatePreviewString(text, limit) {
  if (text.length <= limit) return text
  return text.slice(0, limit) + `…[truncated ${text.length - limit} chars]`
}

/**
 * Truncate a request body per-field while keeping the JSON structure intact:
 * long strings are shortened, oversized arrays and objects keep their head
 * with a marker entry, and sensitive fields are masked.
 */
function truncatePreviewValue(value, options, depth = 0) {
  const { stringLimit, arrayLimit, maxKeys } = options
  if (value == null) return value
  if (typeof value === 'string') return truncatePreviewString(value, stringLimit)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value !== 'object') return String(value)
  if (depth >= 12) return '…[depth limit]'
  if (Array.isArray(value)) {
    const kept = value.slice(0, arrayLimit).map((item) => truncatePreviewValue(item, options, depth + 1))
    if (value.length > arrayLimit) kept.push(`…[${value.length - arrayLimit} more items]`)
    return kept
  }
  const out = {}
  const entries = Object.entries(value)
  for (const [key, val] of entries.slice(0, maxKeys)) {
    out[key] = SENSITIVE_PREVIEW_KEY.test(key)
      ? '***'
      : truncatePreviewValue(val, options, depth + 1)
  }
  if (entries.length > maxKeys) out['…'] = `[${entries.length - maxKeys} more fields]`
  return out
}

const SENSITIVE_REQUEST_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
  'cookie',
  'set-cookie',
  'x-auth-token',
])

function sanitizeRequestHeaders(headers, valueLimit = 500) {
  const out = {}
  if (!headers || typeof headers !== 'object') return out
  let count = 0
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    if (count >= 64) break
    const key = String(rawKey).toLowerCase()
    if (!key) continue
    const text = Array.isArray(rawValue)
      ? rawValue.join(', ')
      : rawValue == null
        ? ''
        : String(rawValue)
    let value
    if (key === 'authorization' || key === 'proxy-authorization') {
      const scheme = /^\s*(Bearer|Basic|Digest)\s+/i.exec(text)
      value = scheme ? scheme[1] + ' ***' : '***'
    } else if (SENSITIVE_REQUEST_HEADERS.has(key)) {
      value = '***'
    } else {
      value = text.length > valueLimit ? truncatePreviewString(text, valueLimit) : text
    }
    out[key] = value
    count += 1
  }
  return out
}

function buildRequestPreview(body, maxChars) {
  if (body == null) return ''
  const limit = Math.max(50, Math.floor(Number(maxChars) || 4000))
  try {
    let stringLimit = Math.max(48, Math.min(500, Math.floor(limit / 8)))
    let arrayLimit = 32
    let maxKeys = 64
    let text = ''
    for (let attempt = 0; attempt < 10; attempt++) {
      const preview = truncatePreviewValue(body, { stringLimit, arrayLimit, maxKeys })
      text = JSON.stringify(preview)
      if (text == null) return ''
      if (text.length <= limit) return text
      if (stringLimit <= 24 && arrayLimit <= 8 && maxKeys <= 8) break
      stringLimit = Math.max(24, Math.floor(stringLimit / 2))
      arrayLimit = Math.max(8, Math.floor(arrayLimit / 2))
      maxKeys = Math.max(8, Math.floor(maxKeys / 2))
    }
    // Extremely large/deep payloads: keep the output valid JSON with a summary.
    if (text.length > limit) {
      let summary = JSON.stringify({ _truncated: true, preview: text })
      let keep = text.length
      while (summary.length > limit && keep > 0) {
        const overflow = summary.length - limit
        keep = Math.max(0, keep - Math.max(1, Math.ceil(overflow * 1.1)))
        summary = JSON.stringify({ _truncated: true, preview: text.slice(0, keep) })
      }
      return summary.length <= limit ? summary : JSON.stringify({ _truncated: true })
    }
    return text
  } catch {
    return ''
  }
}

function protocolForPath(pathname) {
  if (pathname === '/v1/messages') return 'anthropic'
  if (/^\/(v1beta|v1)\/models\/.+:/.test(pathname)) return 'gemini'
  return 'openai'
}

function extractApiKeyFromRequest(req, url) {
  const headers = req.headers || {}
  const auth = headers.authorization
  if (typeof auth === 'string' && /^bearer\s+/i.test(auth)) {
    const token = auth.replace(/^bearer\s+/i, '').trim()
    if (token) return token
  }
  if (typeof headers['x-api-key'] === 'string' && headers['x-api-key'].trim()) {
    return headers['x-api-key'].trim()
  }
  if (typeof headers['x-goog-api-key'] === 'string' && headers['x-goog-api-key'].trim()) {
    return headers['x-goog-api-key'].trim()
  }
  if (url && typeof url.searchParams.get('key') === 'string' && url.searchParams.get('key').trim()) {
    return url.searchParams.get('key').trim()
  }
  return ''
}

function createIngressServer(deps) {
  const { store, forwarder, stats, quota, version } = deps
  const sockets = new Set()
  let server = null
  let startedAt = null

  function settings() {
    return store.getSettings()
  }

  function authorize(rawKey, model, enforceQuota) {
    const cfg = settings()
    const record = rawKey ? store.findApiKeyBySecret(rawKey) : null
    if (record) {
      if (record.status === 'disabled') {
        return { ok: false, status: 403, errorClass: 'auth_disabled', message: 'API Key 已被禁用', record }
      }
      if (
        model &&
        Array.isArray(record.allowedModels) &&
        !record.allowedModels.includes(model)
      ) {
        return {
          ok: false,
          status: 403,
          errorClass: 'model_access_denied',
          message: `该 API Key 无权访问模型: ${model}`,
          record,
        }
      }
      if (enforceQuota) {
        const check = quota.check(record)
        if (!check.allowed) {
          return {
            ok: false,
            status: 429,
            errorClass: check.errorClass || 'quota_exceeded',
            message: check.message || 'API Key 配额已用尽',
            record,
          }
        }
      }
      return { ok: true, record }
    }
    if (cfg.requireApiKey) {
      return rawKey
        ? { ok: false, status: 401, errorClass: 'auth_invalid', message: 'API Key 无效', record: null }
        : { ok: false, status: 401, errorClass: 'auth_missing', message: '缺少 API Key', record: null }
    }
    return { ok: true, record: null }
  }

  function sendError(res, protocol, status, errorClass, message, code) {
    if (res.writableEnded || res.destroyed) return
    if (res.headersSent) {
      try {
        res.end()
      } catch {
        // ignore
      }
      return
    }
    const body = formatErrorBody(protocol, status, code || errorClass, message)
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }

  function makeAbortSink(req, res) {
    let aborted = false
    const listeners = new Set()
    function markAborted() {
      if (res.writableEnded) return
      if (aborted) return
      aborted = true
      for (const fn of Array.from(listeners)) {
        try {
          fn()
        } catch {
          // ignore
        }
      }
    }
    req.on('aborted', markAborted)
    res.on('close', () => {
      if (!res.writableEnded) markAborted()
    })
    return {
      isAborted: () => aborted,
      onAbort(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      writeHead(status, headers) {
        if (res.headersSent || res.writableEnded) return
        try {
          res.writeHead(status, headers)
        } catch {
          // response was aborted or already committed concurrently
        }
      },
      write(chunk) {
        if (!aborted && !res.writableEnded) {
          try {
            res.write(chunk)
          } catch {
            // ignore write failure after disconnect
          }
        }
      },
      end() {
        if (!res.writableEnded) {
          try {
            res.end()
          } catch {
            // ignore
          }
        }
      },
    }
  }

  function baseLog(ctx, extra) {
    return Object.assign(
      {
        requestId: ctx.requestId,
        ts: new Date(ctx.startedAt).toISOString(),
        virtualModel: ctx.model || null,
        ingressProtocol: ctx.ingressProtocol || 'openai',
        egressProtocol: null,
        resolvedProvider: null,
        resolvedProviderName: null,
        resolvedModel: null,
        stream: !!ctx.stream,
        status: 'error',
        errorClass: null,
        errorMessage: null,
        errorSource: null,
        httpStatus: null,
        finishReason: null,
        totalLatencyMs: Math.max(0, Date.now() - ctx.startedAt),
        upstreamLatencyMs: 0,
        ttfbMs: null,
        throughputTps: 0,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
        apiKeyId: ctx.apiKeyRecord ? ctx.apiKeyRecord.id : null,
        apiKeyName: ctx.apiKeyRecord ? ctx.apiKeyRecord.name : null,
        clientIp: ctx.clientIp || null,
        userAgent: ctx.userAgent || null,
        sessionId: ctx.sessionId || null,
        requestHeaders: ctx.requestHeaders || null,
        requestPreview: ctx.requestPreview || null,
        responsePreview: null,
        attempts: [],
        isTest: !!ctx.isTest,
      },
      extra || {}
    )
  }

  function logRejection(ctx, protocol, status, errorClass, message, record) {
    const log = baseLog(ctx, {
      virtualModel: ctx.model || null,
      resolvedProvider: ctx.providerId || null,
      resolvedProviderName: ctx.providerName || null,
      status: 'error',
      errorClass,
      errorMessage: message,
      errorSource: 'gateway',
      httpStatus: status,
      apiKeyId: record ? record.id : ctx.apiKeyRecord ? ctx.apiKeyRecord.id : null,
      apiKeyName: record ? record.name : ctx.apiKeyRecord ? ctx.apiKeyRecord.name : null,
      attempts: [],
    })
    stats.addLog(log)
  }

  function sanitizeAttempts(attempts) {
    return (attempts || []).map((a) => ({
      index: a.index,
      providerId: a.providerId,
      providerName: a.providerName,
      modelId: a.modelId,
      protocol: a.protocol,
      startedAt: a.startedAt,
      ok: !!a.ok,
      resolved: !!a.resolved,
      cancelled: !!a.cancelled,
      httpStatus: a.httpStatus != null ? a.httpStatus : null,
      errorClass: a.errorClass || null,
      errorMessage: a.errorMessage || null,
      latencyMs: a.latencyMs || 0,
    }))
  }

  function usageLogFields(usage) {
    const u = usage || {}
    return {
      promptTokens: u.promptTokens || 0,
      completionTokens: u.completionTokens || 0,
      reasoningTokens: u.reasoningTokens || 0,
      cacheReadTokens: u.cacheReadTokens || 0,
      cacheWriteTokens: u.cacheWriteTokens || 0,
      totalTokens: u.totalTokens || 0,
    }
  }

  async function handle(req, res) {
    const pathname = (() => {
      try {
        return new URL(req.url, 'http://localhost').pathname
      } catch {
        return '/'
      }
    })()
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v)

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const startedAt = Date.now()
    const requestId = crypto.randomUUID()
    res.setHeader('X-Request-Id', requestId)
    const url = new URL(req.url, 'http://localhost')
    const cfg = settings()
    const sessionId = extractSessionId(req.headers)
    const clientHeaders = {
      anthropicVersion: req.headers['anthropic-version'],
      anthropicBeta: req.headers['anthropic-beta'],
    }

    // ---- health probes (no auth) ----
    if (req.method === 'GET' && (pathname === '/health' || pathname === '/healthz' || pathname === '/readyz')) {
      const routes = store.listRoutes().filter((r) => r.enabled)
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(
        JSON.stringify({
          status: 'ok',
          service: 'ztools-lite-llm-gateway',
          version: version || '0.0.0',
          uptimeMs: startedAt - (server._gatewayStartedAt || startedAt),
          models: routes.length,
          timestamp: new Date().toISOString(),
        })
      )
      return
    }

    const rawKey = extractApiKeyFromRequest(req, url)
    const rawRecord = rawKey ? store.findApiKeyBySecret(rawKey) : null

    // ---- model listing ----
    if (req.method === 'GET' && (pathname === '/v1/models' || pathname === '/v1beta/models')) {
      const protocol = pathname === '/v1beta/models' ? 'gemini' : 'openai'
      const auth = authorize(rawKey, null, false)
      if (!auth.ok) {
        const ctx = {
          requestId,
          startedAt,
          ingressProtocol: protocol,
          apiKeyRecord: rawRecord,
          sessionId,
          requestHeaders: sanitizeRequestHeaders(req.headers),
          clientIp: req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : null,
          userAgent: req.headers['user-agent'] || null,
        }
        logRejection(ctx, protocol, auth.status, auth.errorClass, auth.message, rawRecord)
        sendError(res, protocol, auth.status, auth.errorClass, auth.message, null)
        return
      }
      let routes = store.listRoutes().filter((r) => r.enabled)
      if (auth.record && Array.isArray(auth.record.allowedModels)) {
        const allowed = new Set(auth.record.allowedModels)
        routes = routes.filter((r) => allowed.has(r.virtualModel))
      }
      if (protocol === 'gemini') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(
          JSON.stringify({
            models: routes.map((r) => ({
              name: 'models/' + r.virtualModel,
              displayName: r.virtualModel,
              supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
            })),
          })
        )
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(
          JSON.stringify({
            object: 'list',
            data: routes.map((r) => ({
              id: r.virtualModel,
              object: 'model',
              created: r.createdAt ? Math.floor(new Date(r.createdAt).getTime() / 1000) : 0,
              owned_by: 'lite-llm-gateway',
            })),
          })
        )
      }
      return
    }

    const protocol = protocolForPath(pathname)
    const ctx = {
      requestId,
      startedAt,
      ingressProtocol: protocol,
      clientIp: req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : null,
      userAgent: req.headers['user-agent'] || null,
      rawHeaders: req.headers,
      requestHeaders: sanitizeRequestHeaders(req.headers),
      sessionId,
      clientHeaders,
    }

    function handleAuthOrReject(auth, protocolForError) {
      if (auth.ok) return true
      const record = auth.record || rawRecord
      ctx.apiKeyRecord = record || null
      logRejection(ctx, protocolForError, auth.status, auth.errorClass, auth.message, record)
      sendError(res, protocolForError, auth.status, auth.errorClass, auth.message, null)
      return false
    }

    try {
      let endpoint = null
      let model = null
      let body = null
      let stream = false
      let geminiJsonArray = false

      if (req.method === 'POST' && pathname === '/v1/chat/completions') {
        endpoint = 'chat'
        const text = await readRequestBody(req, cfg.maxRequestBodyMb * 1024 * 1024)
        body = parseJsonBody(text)
        ctx.requestPreview = cfg.capturePayloads ? buildRequestPreview(body, cfg.maxPayloadChars) : null
        model = typeof body.model === 'string' ? body.model.trim() : ''
        ctx.model = model
        ctx.requestPreview = ctx.requestPreview
        if (!model) throw new HttpError(400, 'invalid_request', '缺少 model 参数')
        stream = !!body.stream
        ctx.body = body
      } else if (req.method === 'POST' && pathname === '/v1/messages') {
        endpoint = 'chat'
        const text = await readRequestBody(req, cfg.maxRequestBodyMb * 1024 * 1024)
        body = parseJsonBody(text)
        ctx.requestPreview = cfg.capturePayloads ? buildRequestPreview(body, cfg.maxPayloadChars) : null
        model = typeof body.model === 'string' ? body.model.trim() : ''
        ctx.model = model
        ctx.body = body
        if (!model) throw new HttpError(400, 'invalid_request', '缺少 model 参数')
        stream = !!body.stream
      } else if (req.method === 'POST' && pathname === '/v1/embeddings') {
        endpoint = 'embeddings'
        const text = await readRequestBody(req, cfg.maxRequestBodyMb * 1024 * 1024)
        body = parseJsonBody(text)
        ctx.requestPreview = cfg.capturePayloads ? buildRequestPreview(body, cfg.maxPayloadChars) : null
        model = typeof body.model === 'string' ? body.model.trim() : ''
        ctx.model = model
        ctx.body = body
        if (!model) throw new HttpError(400, 'invalid_request', '缺少 model 参数')
        stream = false
      } else if (req.method === 'POST' && pathname === '/v1/responses') {
        ctx.ingressProtocol = 'openai'
        logRejection(ctx, 'openai', 501, 'not_implemented', 'Responses API 暂未支持，请使用 /v1/chat/completions', rawRecord)
        sendError(res, 'openai', 501, 'not_implemented', 'Responses API 暂未支持，请使用 /v1/chat/completions', 'not_implemented')
        return
      } else if (req.method === 'POST' && parseGeminiPath(pathname)) {
        const parsed = parseGeminiPath(pathname)
        if (parsed.method !== 'generateContent' && parsed.method !== 'streamGenerateContent') {
          throw new HttpError(400, 'not_implemented', `Gemini 方法 ${parsed.method} 暂未支持`)
        }
        endpoint = 'chat'
        model = parsed.model
        ctx.model = model
        const text = await readRequestBody(req, cfg.maxRequestBodyMb * 1024 * 1024)
        body = parseJsonBody(text)
        ctx.requestPreview = cfg.capturePayloads ? buildRequestPreview(body, cfg.maxPayloadChars) : null
        ctx.body = body
        stream = parsed.stream
        geminiJsonArray = parsed.stream && url.searchParams.get('alt') !== 'sse'
      } else {
        throw new HttpError(404, 'not_found', `未知路径: ${req.method} ${pathname}`)
      }

      ctx.endpoint = endpoint
      ctx.rawBody = body
      ctx.stream = stream
      ctx.geminiJsonArray = geminiJsonArray
      ctx.model = model

      const auth = authorize(rawKey, model, true)
      if (!handleAuthOrReject(auth, ctx.ingressProtocol)) return
      ctx.apiKeyRecord = auth.record || null

      const sink = makeAbortSink(req, res)
      let result
      try {
        result = await forwarder.execute({
          requestId,
          startedAt,
          ingressProtocol: ctx.ingressProtocol,
          endpoint,
          model,
          rawBody: body,
          stream,
          geminiJsonArray,
          clientHeaders,
          sessionId,
          sink,
          isTest: false,
        })
      } catch (err) {
        if (err instanceof GatewayError) {
          const now = Date.now()
          const attempts = sanitizeAttempts(err.attempts)
          if (err.cancelled || err.errorClass === 'client_cancelled') {
            const log = baseLog(ctx, {
              status: 'cancelled',
              errorClass: 'client_cancelled',
              errorMessage: '客户端已断开连接',
              errorSource: 'client',
              httpStatus: 499,
              attempts,
              totalLatencyMs: now - startedAt,
              requestPreview: ctx.requestPreview,
            })
            stats.recordRequest(log, attempts)
            if (!res.writableEnded && !sink.isAborted()) {
              sendError(res, ctx.ingressProtocol, 499, 'client_cancelled', '客户端已断开连接', null)
            }
            return
          }
          const lastResolved = attempts.length > 0 ? attempts[attempts.length - 1] : null
          const log = baseLog(ctx, {
            status: 'error',
            resolvedProvider: err.providerId || (lastResolved ? lastResolved.providerId : null),
            resolvedProviderName: err.providerName || (lastResolved ? lastResolved.providerName : null),
            resolvedModel: err.resolvedModel || (lastResolved ? lastResolved.modelId : null),
            egressProtocol: err.egressProtocol || (lastResolved ? lastResolved.protocol : null),
            errorClass: err.errorClass,
            errorMessage: err.message,
            errorSource: attempts.length > 0 ? 'upstream' : 'gateway',
            httpStatus: err.status,
            totalLatencyMs: now - startedAt,
            attempts,
            requestPreview: ctx.requestPreview,
          })
          stats.recordRequest(log, attempts)
          sendError(res, ctx.ingressProtocol, err.status, err.errorClass, err.message, err.code)
          return
        }
        throw err
      }

      // ---- forwarder returned ----
      const usageFields = usageLogFields(result.usage)
      if (result.stream) {
        const now = Date.now()
        if (result.cancelled) {
          const log = baseLog(ctx, {
            status: 'cancelled',
            resolvedProvider: result.providerId,
            resolvedProviderName: result.providerName,
            resolvedModel: result.resolvedModel,
            egressProtocol: result.egressProtocol,
            errorClass: 'client_cancelled',
            errorMessage: '客户端已断开连接',
            errorSource: 'client',
            httpStatus: 499,
            totalLatencyMs: result.totalLatencyMs || now - startedAt,
            upstreamLatencyMs: result.upstreamLatencyMs || 0,
            ttfbMs: result.ttfbMs != null ? result.ttfbMs : null,
            throughputTps: result.throughputTps || 0,
            finishReason: result.finishReason || null,
            attempts: sanitizeAttempts(result.attempts),
            requestPreview: ctx.requestPreview,
            responsePreview: result.responsePreview ? String(result.responsePreview).slice(0, cfg.maxPayloadChars) : null,
            ...usageFields,
          })
          stats.recordRequest(log, log.attempts)
          if (auth.record) quota.recordTokens(auth.record.id, result.usage)
          sink.end()
          return
        }
        if (!result.ok) {
          const log = baseLog(ctx, {
            status: 'error',
            resolvedProvider: result.providerId,
            resolvedProviderName: result.providerName,
            resolvedModel: result.resolvedModel,
            egressProtocol: result.egressProtocol,
            errorClass: result.errorClass || 'stream_error',
            errorMessage: result.message || (result.streamError && result.streamError.message) || '流式响应中断',
            errorSource: 'upstream',
            httpStatus: result.status || 200,
            totalLatencyMs: result.totalLatencyMs || now - startedAt,
            upstreamLatencyMs: result.upstreamLatencyMs || 0,
            ttfbMs: result.ttfbMs != null ? result.ttfbMs : null,
            throughputTps: result.throughputTps || 0,
            finishReason: result.finishReason || null,
            attempts: sanitizeAttempts(result.attempts),
            requestPreview: ctx.requestPreview,
            responsePreview: result.responsePreview ? String(result.responsePreview).slice(0, cfg.maxPayloadChars) : null,
            ...usageFields,
          })
          stats.recordRequest(log, log.attempts)
          if (auth.record) quota.recordTokens(auth.record.id, result.usage)
          sink.end()
          return
        }
        const log = baseLog(ctx, {
          status: 'success',
          resolvedProvider: result.providerId,
          resolvedProviderName: result.providerName,
          resolvedModel: result.resolvedModel,
          egressProtocol: result.egressProtocol,
          httpStatus: result.status || 200,
          totalLatencyMs: result.totalLatencyMs || now - startedAt,
          upstreamLatencyMs: result.upstreamLatencyMs || 0,
          ttfbMs: result.ttfbMs != null ? result.ttfbMs : null,
          throughputTps: result.throughputTps || 0,
          finishReason: result.finishReason || 'stop',
          attempts: sanitizeAttempts(result.attempts),
          requestPreview: ctx.requestPreview,
          responsePreview: result.responsePreview ? String(result.responsePreview).slice(0, cfg.maxPayloadChars) : null,
          ...usageFields,
        })
        stats.recordRequest(log, log.attempts)
        if (auth.record) quota.recordTokens(auth.record.id, result.usage)
        sink.end()
        return
      }

      // non-stream result
      const now = Date.now()
      const log = baseLog(ctx, {
        status: 'success',
        resolvedProvider: result.providerId,
        resolvedProviderName: result.providerName,
        resolvedModel: result.resolvedModel,
        egressProtocol: result.egressProtocol,
        httpStatus: result.status || 200,
        totalLatencyMs: result.totalLatencyMs || now - startedAt,
        upstreamLatencyMs: result.upstreamLatencyMs || 0,
        ttfbMs: result.ttfbMs != null ? result.ttfbMs : null,
        throughputTps: result.throughputTps || 0,
        finishReason: result.finishReason || 'stop',
        attempts: sanitizeAttempts(result.attempts),
        requestPreview: ctx.requestPreview,
        responsePreview: result.responsePreview ? String(result.responsePreview).slice(0, cfg.maxPayloadChars) : null,
        ...usageFields,
      })
      stats.recordRequest(log, log.attempts)
      if (auth.record) quota.recordTokens(auth.record.id, result.usage)
      if (!res.writableEnded) {
        if (!res.headersSent) {
          res.writeHead(result.status || 200, result.headers || { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(result.body || '')
        } else {
          try {
            res.end()
          } catch {
            // ignore
          }
        }
      }
    } catch (err) {
      if (err instanceof HttpError) {
        const record = rawRecord
        logRejection(ctx, protocol, err.status, err.errorClass, err.message, record)
        sendError(res, protocol, err.status, err.errorClass, err.message, err.code)
        return
      }
      console.error('[lite-llm-gateway] 未捕获的请求错误:', err)
      const message = err && err.message ? err.message : '内部错误'
      if (err && err.code === 'ERR_HTTP_HEADERS_SENT') {
        // A response was already committed (typically after client cancellation);
        // finish the stream without recording a misleading gateway error.
        if (!res.writableEnded) {
          try {
            res.end()
          } catch {
            // ignore
          }
        }
        return
      }
      try {
        logRejection(ctx, protocol, 500, 'internal_error', message, rawRecord)
      } catch {
        // ignore logging failure
      }
      sendError(res, protocol, 500, 'internal_error', '网关内部错误: ' + message, 'internal_error')
    }
  }

  function start(host, port) {
    return new Promise((resolve, reject) => {
      if (server) {
        resolve(server.address())
        return
      }
      const srv = http.createServer((req, res) => {
        handle(req, res).catch((err) => {
          console.error('[lite-llm-gateway] HTTP handler failure:', err)
          if (!res.headersSent) {
            try {
              res.writeHead(500, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify(formatErrorBody('openai', 500, 'internal_error', '网关内部错误')))
            } catch {
              // ignore
            }
          } else {
            try {
              res.end()
            } catch {
              // ignore
            }
          }
        })
      })
      srv.__gatewayStartedAt = Date.now()
      srv.on('connection', (socket) => {
        sockets.add(socket)
        socket.on('close', () => sockets.delete(socket))
      })
      srv.on('error', (err) => {
        server = null
        reject(err)
      })
      srv.listen(port, host, () => {
        server = srv
        resolve(srv.address())
      })
    })
  }

  function stop() {
    return new Promise((resolve) => {
      if (!server) {
        resolve()
        return
      }
      const srv = server
      server = null
      for (const socket of sockets) {
        try {
          socket.destroy()
        } catch {
          // ignore
        }
      }
      sockets.clear()
      srv.close(() => resolve())
      // Ensure we resolve even if close callback is delayed.
      const t = setTimeout(resolve, 1500)
      if (t.unref) t.unref()
    })
  }

  function isRunning() {
    return !!server && server.listening
  }

  function activeConnections() {
    return sockets.size
  }

  return {
    start,
    stop,
    handle,
    isRunning,
    activeConnections,
  }
}

module.exports = {
  createIngressServer,
  readRequestBody,
  parseJsonBody,
  extractApiKeyFromRequest,
  sanitizeRequestHeaders,
  buildRequestPreview,
  protocolForPath,
}
