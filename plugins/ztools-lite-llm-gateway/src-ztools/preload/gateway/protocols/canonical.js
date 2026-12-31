'use strict'

const FINISH_REASONS = ['stop', 'length', 'tool_calls', 'content_filter']

function emptyUsage() {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }
}

function normalizeUsage(raw) {
  const out = emptyUsage()
  if (!raw || typeof raw !== 'object') return out
  const pick = (...keys) => {
    for (const key of keys) {
      const value = raw[key]
      if (Number.isFinite(Number(value))) return Number(value)
    }
    return 0
  }
  out.promptTokens = pick('promptTokens', 'prompt_tokens', 'inputTokens', 'input_tokens', 'promptTokenCount')
  out.completionTokens = pick(
    'completionTokens',
    'completion_tokens',
    'outputTokens',
    'output_tokens',
    'candidatesTokenCount'
  )
  out.totalTokens = pick('totalTokens', 'total_tokens', 'totalTokenCount')
  out.reasoningTokens = pick(
    'reasoningTokens',
    'reasoning_tokens',
    'thoughtsTokenCount',
    'thoughtTokens'
  )
  out.cacheReadTokens = pick(
    'cacheReadTokens',
    'cache_read_tokens',
    'cache_read_input_tokens',
    'cached_tokens',
    'cachedContentTokenCount',
    'cacheRead'
  )
  out.cacheWriteTokens = pick(
    'cacheWriteTokens',
    'cache_write_tokens',
    'cache_creation_input_tokens',
    'cacheWrite'
  )
  if (!out.totalTokens) {
    out.totalTokens =
      out.promptTokens + out.completionTokens + (out.reasoningTokens || 0)
  }
  if (!out.totalTokens && !out.promptTokens && !out.completionTokens) return emptyUsage()
  return out
}

function mergeUsage(base, next) {
  const a = base || emptyUsage()
  const b = next || emptyUsage()
  const merged = {
    promptTokens: Math.max(a.promptTokens || 0, b.promptTokens || 0),
    completionTokens: Math.max(a.completionTokens || 0, b.completionTokens || 0),
    reasoningTokens: Math.max(a.reasoningTokens || 0, b.reasoningTokens || 0),
    cacheReadTokens: Math.max(a.cacheReadTokens || 0, b.cacheReadTokens || 0),
    cacheWriteTokens: Math.max(a.cacheWriteTokens || 0, b.cacheWriteTokens || 0),
    totalTokens: 0,
  }
  merged.totalTokens = Math.max(
    a.totalTokens || 0,
    b.totalTokens || 0,
    merged.promptTokens + merged.completionTokens + merged.reasoningTokens
  )
  return merged
}

function hasUsage(usage) {
  if (!usage) return false
  return Boolean(
    usage.promptTokens ||
      usage.completionTokens ||
      usage.totalTokens ||
      usage.reasoningTokens ||
      usage.cacheReadTokens ||
      usage.cacheWriteTokens
  )
}

function normalizeFinishReason(reason, content) {
  const raw = reason == null ? '' : String(reason).toLowerCase()
  if (raw === 'length' || raw === 'max_tokens' || raw === 'max_tokens_reached') return 'length'
  if (raw === 'tool_calls' || raw === 'tool_use' || raw === 'function_call') return 'tool_calls'
  if (
    raw === 'content_filter' ||
    raw === 'safety' ||
    raw === 'recitation' ||
    raw === 'blocklist' ||
    raw === 'prohibited_content' ||
    raw === 'spii' ||
    raw === 'refusal'
  ) {
    return 'content_filter'
  }
  if (raw === 'stop' || raw === 'end_turn' || raw === 'stop_sequence' || raw === 'complete') return 'stop'
  if (Array.isArray(content) && content.some((p) => p && p.type === 'tool_call')) return 'tool_calls'
  return 'stop'
}

function textPart(text) {
  return { type: 'text', text: text == null ? '' : String(text) }
}

function contentToText(parts) {
  if (typeof parts === 'string') return parts
  if (!Array.isArray(parts)) return ''
  return parts
    .filter((p) => p && p.type === 'text')
    .map((p) => p.text || '')
    .join('')
}

function parseArgumentsObject(args) {
  if (args && typeof args === 'object') return args
  if (typeof args !== 'string' || !args.trim()) return {}
  try {
    const parsed = JSON.parse(args)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function stringifyArguments(args) {
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args == null ? {} : args)
  } catch {
    return '{}'
  }
}

function parseDataUrl(url) {
  if (typeof url !== 'string') return null
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/is.exec(url)
  if (!match) return null
  const mediaType = match[1] || 'application/octet-stream'
  const isBase64 = /^data:[^,]*;base64,/i.test(url)
  return { mediaType, data: match[2], isBase64 }
}

function guessMediaType(url) {
  const lower = String(url || '').toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/jpeg'
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return null
  return Math.min(max, Math.max(min, value))
}

function createCanonicalRequest() {
  return {
    messages: [],
    maxTokens: null,
    temperature: null,
    topP: null,
    stop: null,
    stream: false,
    tools: [],
    toolChoice: null,
  }
}

module.exports = {
  FINISH_REASONS,
  emptyUsage,
  normalizeUsage,
  mergeUsage,
  hasUsage,
  normalizeFinishReason,
  textPart,
  contentToText,
  parseArgumentsObject,
  stringifyArguments,
  parseDataUrl,
  guessMediaType,
  clamp,
  createCanonicalRequest,
}
