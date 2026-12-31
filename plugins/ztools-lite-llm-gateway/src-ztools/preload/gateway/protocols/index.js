'use strict'

const openai = require('./openai')
const anthropic = require('./anthropic')
const gemini = require('./gemini')

const ADAPTERS = { openai, anthropic, gemini }

const PROTOCOL_LABELS = {
  openai: 'OpenAI Compatible',
  anthropic: 'Anthropic Messages',
  gemini: 'Google Gemini',
}

function getAdapter(protocol) {
  const adapter = ADAPTERS[protocol]
  if (!adapter) throw new Error(`不支持的协议: ${protocol}`)
  return adapter
}

function joinUrl(base, path) {
  const normalizedBase = String(base || '').replace(/\/+$/, '')
  const normalizedPath = String(path || '').startsWith('/') ? path : '/' + path
  return normalizedBase + normalizedPath
}

function baseHasVersion(base, version) {
  try {
    const pathname = new URL(base).pathname.replace(/\/+$/, '')
    return pathname.endsWith('/' + version) || pathname === '/' + version
  } catch {
    return String(base).replace(/\/+$/, '').endsWith('/' + version)
  }
}

function joinVersioned(base, version, path) {
  const normalizedBase = String(base || '').replace(/\/+$/, '')
  const normalizedPath = String(path || '').startsWith('/') ? path : '/' + path
  if (baseHasVersion(normalizedBase, version)) return normalizedBase + normalizedPath
  return normalizedBase + '/' + version + normalizedPath
}

function encodeGeminiModel(model) {
  // Preserve slashes used by namespaced model ids (e.g. anthropic/claude-...).
  return String(model || '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

/**
 * Resolve the upstream URL for a target protocol and endpoint type.
 * @param {object} provider
 * @param {string} endpoint - chat | embeddings | models
 * @param {string} modelId
 * @param {boolean} stream
 */
function buildUpstreamUrl(provider, endpoint, modelId, stream) {
  const base = String(provider.apiBase || '').replace(/\/+$/, '')
  if (provider.protocol === 'openai') {
    if (endpoint === 'chat') return joinUrl(base, '/chat/completions')
    if (endpoint === 'embeddings') return joinUrl(base, '/embeddings')
    if (endpoint === 'models') return joinUrl(base, '/models')
    throw new Error(`OpenAI 协议不支持端点: ${endpoint}`)
  }
  if (provider.protocol === 'anthropic') {
    if (endpoint === 'chat') return joinVersioned(base, 'v1', '/messages')
    if (endpoint === 'models') return joinVersioned(base, 'v1', '/models')
    throw new Error(`Anthropic 协议不支持端点: ${endpoint}`)
  }
  if (provider.protocol === 'gemini') {
    if (endpoint === 'chat') {
      const suffix = stream ? ':streamGenerateContent' : ':generateContent'
      const url = joinVersioned(base, 'v1beta', `/models/${encodeGeminiModel(modelId)}${suffix}`)
      return stream ? url + '?alt=sse' : url
    }
    if (endpoint === 'models') return joinVersioned(base, 'v1beta', '/models')
    throw new Error(`Gemini 协议不支持端点: ${endpoint}`)
  }
  throw new Error(`未知协议: ${provider.protocol}`)
}

function parseGeminiPath(pathname) {
  // Match both /v1beta/models/<model>:<method> and /v1/models/<model>:<method>.
  const match = /^\/(v1beta|v1)\/models\/(.+):(generateContent|streamGenerateContent|embedContent|countTokens)$/.exec(
    pathname
  )
  if (!match) return null
  let model
  try {
    model = decodeURIComponent(match[2])
  } catch {
    model = match[2]
  }
  return {
    version: match[1],
    model,
    method: match[3],
    stream: match[3] === 'streamGenerateContent',
  }
}

function formatErrorBody(protocol, status, code, message) {
  const msg = message || 'request failed'
  if (protocol === 'anthropic') {
    let type = 'api_error'
    if (status === 400) type = 'invalid_request_error'
    else if (status === 401) type = 'authentication_error'
    else if (status === 403) type = 'permission_error'
    else if (status === 404) type = 'not_found_error'
    else if (status === 413) type = 'request_too_large'
    else if (status === 429) type = 'rate_limit_error'
    else if (status === 503 || status === 529) type = 'overloaded_error'
    return { type: 'error', error: { type, message: msg } }
  }
  if (protocol === 'gemini') {
    const statusMap = {
      400: 'INVALID_ARGUMENT',
      401: 'UNAUTHENTICATED',
      403: 'PERMISSION_DENIED',
      404: 'NOT_FOUND',
      413: 'INVALID_ARGUMENT',
      429: 'RESOURCE_EXHAUSTED',
      500: 'INTERNAL',
      502: 'INTERNAL',
      503: 'UNAVAILABLE',
      504: 'DEADLINE_EXCEEDED',
    }
    return {
      error: {
        code: status,
        message: msg,
        status: statusMap[status] || 'INTERNAL',
      },
    }
  }
  // OpenAI-compatible default
  let type = 'api_error'
  if (status === 400 || status === 404 || status === 413) type = 'invalid_request_error'
  else if (status === 401) type = 'authentication_error'
  else if (status === 403) type = 'permission_error'
  else if (status === 429) type = 'rate_limit_error'
  else if (status === 503) type = 'server_error'
  return {
    error: {
      message: msg,
      type,
      param: null,
      code: code || null,
    },
  }
}

function extractUpstreamError(protocol, status, bodyText) {
  let parsed = null
  if (typeof bodyText === 'string' && bodyText.trim()) {
    try {
      parsed = JSON.parse(bodyText)
    } catch {
      parsed = null
    }
  }
  let message = ''
  let code = ''
  if (parsed && typeof parsed === 'object') {
    if (parsed.error && typeof parsed.error === 'object') {
      const err = parsed.error
      message = typeof err.message === 'string' ? err.message : ''
      code = err.status || err.code || err.type || ''
    } else if (typeof parsed.error === 'string') {
      message = parsed.error
    } else if (typeof parsed.message === 'string') {
      message = parsed.message
      code = parsed.code || parsed.type || ''
    } else if (typeof parsed.detail === 'string') {
      message = parsed.detail
    }
  }
  if (!message && typeof bodyText === 'string') {
    message = bodyText.replace(/\s+/g, ' ').trim().slice(0, 500)
  }
  if (!message) message = `HTTP ${status}`
  return { message, code: code ? String(code) : String(status) }
}

module.exports = {
  ADAPTERS,
  PROTOCOL_LABELS,
  getAdapter,
  buildUpstreamUrl,
  parseGeminiPath,
  formatErrorBody,
  extractUpstreamError,
  joinUrl,
  joinVersioned,
  encodeGeminiModel,
}
