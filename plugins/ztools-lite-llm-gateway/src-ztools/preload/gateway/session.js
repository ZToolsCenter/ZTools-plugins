'use strict'

/**
 * Heuristic session-id extraction from inbound agent/client request headers.
 *
 * Different coding agents and clients name their conversation/session header
 * differently (Claude Code, CommandCode, Codex, OpenCode, custom agents...).
 * We check the best-known names first, then fall back to generic names that
 * look like a session id (e.g. `x-my-agent-session-id`).
 */

// Normalized (lowercase, alphanumeric only) explicit header names in priority order.
const EXPLICIT_SESSION_HEADERS = [
  'x-claude-code-session-id',
  'commandcode-session-id',
  'x-commandcode-session-id',
  'claude-code-session-id',
  'x-codex-session-id',
  'codex-session-id',
  'x-opencode-session',
  'x-opencode-session-id',
  'x-session-id',
  'session-id',
  'sessionid',
  'x-sessionid',
  'x-agent-session-id',
  'x-request-session-id',
  'x-client-session-id',
  'x-chat-session-id',
  'chat-session-id',
  'x-conversation-session-id',
].map((name) => name.replace(/[^a-z0-9]/g, ''))

const CONVERSATION_FALLBACK_HEADERS = [
  'x-conversation-id',
  'conversation-id',
  'conversationid',
  'x-thread-id',
  'thread-id',
  'threadid',
  'x-chat-id',
  'chat-id',
].map((name) => name.replace(/[^a-z0-9]/g, ''))

function normalizeHeaderName(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function extractHeaderValue(rawValue) {
  if (Array.isArray(rawValue)) {
    for (const item of rawValue) {
      const value = extractHeaderValue(item)
      if (value) return value
    }
    return null
  }
  if (rawValue == null) return null
  const text = String(rawValue).trim()
  if (!text) return null
  // Repeated headers are sometimes joined with commas; use the first segment.
  const segments = text.includes(',') ? text.split(',') : [text]
  for (const rawSegment of segments) {
    let segment = rawSegment.trim()
    if (segment.length >= 2 && ((segment.startsWith('"') && segment.endsWith('"')) || (segment.startsWith("'") && segment.endsWith("'")))) {
      segment = segment.slice(1, -1).trim()
    }
    if (!segment) continue
    if (segment.length > 512) continue
    // Header-safe, single-token identifier (printable ASCII, no whitespace/control chars).
    if (!/^[\x21-\x7E]+$/.test(segment)) continue
    return segment
  }
  return null
}

function collectHeaders(input) {
  if (!input || typeof input !== 'object') return []
  if (Array.isArray(input)) {
    // Raw header list: [name, value, name, value, ...]
    const out = []
    for (let i = 0; i + 1 < input.length; i += 2) {
      out.push({ normalized: normalizeHeaderName(input[i]), rawName: String(input[i]).toLowerCase(), value: input[i + 1] })
    }
    return out
  }
  return Object.entries(input).map(([rawName, value]) => ({
    normalized: normalizeHeaderName(rawName),
    rawName: String(rawName).toLowerCase(),
    value,
  }))
}

function extractSessionId(headers) {
  const entries = collectHeaders(headers)
  if (entries.length === 0) return null

  // 1. Well-known explicit session header names, in priority order.
  for (const candidate of EXPLICIT_SESSION_HEADERS) {
    for (const entry of entries) {
      if (entry.normalized !== candidate) continue
      const value = extractHeaderValue(entry.value)
      if (value) return value
    }
  }

  // 2. Generic heuristic: any header whose normalized name looks like a session id
  //    (e.g. x-my-agent-session-id, x-foo-session_id, x-session-id-v2).
  for (const entry of entries) {
    if (!entry.normalized.includes('sessionid')) continue
    const value = extractHeaderValue(entry.value)
    if (value) return value
  }

  // 3. Conversation / thread ids often act as cache-friendly session identities.
  for (const candidate of CONVERSATION_FALLBACK_HEADERS) {
    for (const entry of entries) {
      if (entry.normalized !== candidate) continue
      const value = extractHeaderValue(entry.value)
      if (value) return value
    }
  }
  for (const entry of entries) {
    if (!entry.normalized.includes('conversationid') && !entry.normalized.includes('threadid')) continue
    const value = extractHeaderValue(entry.value)
    if (value) return value
  }

  return null
}

module.exports = { extractSessionId, extractHeaderValue, normalizeHeaderName }
