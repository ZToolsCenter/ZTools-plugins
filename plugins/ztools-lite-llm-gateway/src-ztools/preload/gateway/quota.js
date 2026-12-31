'use strict'

const WINDOW_MS = 60 * 1000

function createQuotaService(stats) {
  const windows = new Map()

  function getWindow(keyId) {
    let entry = windows.get(keyId)
    if (!entry) {
      entry = { requestTimes: [], tokenEvents: [] }
      windows.set(keyId, entry)
    }
    return entry
  }

  function prune(entry, now) {
    const cutoff = now - WINDOW_MS
    while (entry.requestTimes.length > 0 && entry.requestTimes[0] < cutoff) entry.requestTimes.shift()
    while (entry.tokenEvents.length > 0 && entry.tokenEvents[0].ts < cutoff) entry.tokenEvents.shift()
  }

  function tokenSum(entry) {
    let total = 0
    for (const e of entry.tokenEvents) total += e.tokens || 0
    return total
  }

  /**
   * Check quotas for an API key before forwarding. Records the request in the
   * per-minute window when admitted.
   * @returns {{allowed: boolean, errorClass?: string, message?: string}}
   */
  function check(keyRecord) {
    if (!keyRecord) return { allowed: true }
    const quota = keyRecord.quota || {}
    const now = Date.now()
    const entry = getWindow(keyRecord.id)
    prune(entry, now)

    if (quota.requestsPerMinute != null && entry.requestTimes.length >= quota.requestsPerMinute) {
      return {
        allowed: false,
        errorClass: 'quota_exceeded',
        message: `API Key 请求频率超过限制（每分钟 ${quota.requestsPerMinute} 次）`,
      }
    }
    if (quota.tokensPerMinute != null && tokenSum(entry) >= quota.tokensPerMinute) {
      return {
        allowed: false,
        errorClass: 'quota_exceeded',
        message: `API Key Token 用量超过限制（每分钟 ${quota.tokensPerMinute} tokens）`,
      }
    }
    if (quota.requestsPerDay != null || quota.tokensPerDay != null) {
      const usage = stats.getApiKeyDailyUsage(keyRecord.id)
      if (quota.requestsPerDay != null && usage.requestsToday >= quota.requestsPerDay) {
        return {
          allowed: false,
          errorClass: 'quota_exceeded',
          message: `API Key 请求次数超过今日限额（${quota.requestsPerDay} 次）`,
        }
      }
      if (quota.tokensPerDay != null && usage.tokensToday >= quota.tokensPerDay) {
        return {
          allowed: false,
          errorClass: 'quota_exceeded',
          message: `API Key Token 用量超过今日限额（${quota.tokensPerDay} tokens）`,
        }
      }
    }
    entry.requestTimes.push(now)
    return { allowed: true }
  }

  function recordTokens(keyId, usage) {
    if (!keyId || !usage) return
    const tokens = Number(usage.totalTokens) || 0
    if (tokens <= 0) return
    const entry = getWindow(keyId)
    entry.tokenEvents.push({ ts: Date.now(), tokens })
  }

  function getMinuteUsage(keyId) {
    if (!keyId) return { requestsPerMinute: 0, tokensPerMinute: 0 }
    const entry = windows.get(keyId)
    if (!entry) return { requestsPerMinute: 0, tokensPerMinute: 0 }
    prune(entry, Date.now())
    return { requestsPerMinute: entry.requestTimes.length, tokensPerMinute: tokenSum(entry) }
  }

  function reset() {
    windows.clear()
  }

  return { check, recordTokens, getMinuteUsage, reset }
}

module.exports = { createQuotaService }
