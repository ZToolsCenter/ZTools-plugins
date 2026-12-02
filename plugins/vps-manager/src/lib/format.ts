export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let idx = 0
  let val = bytes
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`
}

export function formatMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return '0 MB'
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`
  return `${Math.round(mb)} MB`
}

export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0m'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours > 0) parts.push(`${hours}h`)
  parts.push(`${mins}m`)
  return parts.join(' ')
}

export function getDelayBadgeClass(delay: number | null | undefined): string {
  if (delay === null || delay === undefined || delay <= 0) return 'badge-danger'
  if (delay < 140) return 'badge-success'
  if (delay < 320) return 'badge-warning'
  return 'badge-danger'
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (window.ztools?.copyText) {
      return Boolean(window.ztools.copyText(text))
    }
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function createId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

const KNOWN_RULE_PREFIXES = new Set([
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'IP-CIDR',
  'IP-CIDR6',
  'GEOIP',
  'GEOSITE',
  'PROCESS-NAME',
  'DST-PORT',
  'SRC-IP-CIDR'
])

export function inferRuleType(rawInput: string): { type: string; value: string; noResolve: boolean } {
  const clean = String(rawInput || '').trim()
  if (!clean) {
    return { type: 'DOMAIN-SUFFIX', value: '', noResolve: false }
  }

  if (clean.includes(',')) {
    const parts = clean.split(',').map((p) => p.trim()).filter(Boolean)
    const maybePrefix = (parts[0] || '').toUpperCase()
    if (KNOWN_RULE_PREFIXES.has(maybePrefix) && parts[1]) {
      const noResolve = parts.slice(2).some((p) => p.toLowerCase() === 'no-resolve') || maybePrefix.startsWith('IP-') || maybePrefix === 'GEOIP'
      return {
        type: maybePrefix,
        value: parts[1],
        noResolve
      }
    }
  }

  if (/^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(clean)) {
    return { type: 'IP-CIDR', value: clean, noResolve: true }
  }

  if (clean.includes(':') && clean.includes('/')) {
    return { type: 'IP-CIDR6', value: clean, noResolve: true }
  }

  if (clean.toUpperCase() === 'LAN' || /^[A-Za-z]{2}$/.test(clean)) {
    return { type: 'GEOIP', value: clean.toUpperCase(), noResolve: true }
  }

  if (clean.includes('.')) {
    return { type: 'DOMAIN-SUFFIX', value: clean.replace(/^\*\./, ''), noResolve: false }
  }

  return { type: 'DOMAIN-KEYWORD', value: clean, noResolve: false }
}

export type RuleCategoryId = 'all' | 'ai' | 'streaming' | 'dev' | 'direct' | 'reject' | 'other'

export const RULE_CATEGORIES: Array<{ id: RuleCategoryId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'ai', label: '🤖 AI 服务' },
  { id: 'streaming', label: '🎬 流媒体' },
  { id: 'dev', label: '💻 开发工具' },
  { id: 'direct', label: '🇨🇳 国内直连' },
  { id: 'reject', label: '🚫 广告拦截' },
  { id: 'other', label: '🌐 其他代理' }
]

const AI_RULE_HINTS = ['openai', 'chatgpt', 'oaistatic', 'oaiusercontent', 'anthropic', 'claude', 'gemini', 'generativelanguage', 'perplexity', 'copilot', 'cursor']
const STREAM_RULE_HINTS = ['youtube', 'googlevideo', 'ytimg', 'netflix', 'nflx', 'spotify', 'disney', 'hulu', 'twitch', 'tiktok', 'bahamut']
const DEV_RULE_HINTS = ['github', 'githubusercontent', 'githubassets', 'docker', 'npmjs', 'huggingface', 'stackoverflow', 'vercel', 'cloudflare']

export function classifyRule(rule: { type: string; value: string; policy: string }): Exclude<RuleCategoryId, 'all'> {
  const policy = String(rule.policy || '').toUpperCase()
  const value = String(rule.value || '').toLowerCase()
  const type = String(rule.type || '').toUpperCase()

  if (policy.includes('REJECT') || policy.includes('BLOCK') || policy.includes('拦截') || policy.includes('广告')) {
    return 'reject'
  }
  if (
    policy === 'DIRECT' ||
    policy.includes('直连') ||
    (type === 'GEOIP' && (value === 'cn' || value === 'lan')) ||
    value === 'cn'
  ) {
    return 'direct'
  }
  if (policy.includes('AI') || AI_RULE_HINTS.some((h) => value.includes(h))) {
    return 'ai'
  }
  if (policy.includes('流媒体') || policy.includes('MEDIA') || STREAM_RULE_HINTS.some((h) => value.includes(h))) {
    return 'streaming'
  }
  if (DEV_RULE_HINTS.some((h) => value.includes(h))) {
    return 'dev'
  }
  return 'other'
}

export function isRemoteEndpoint(endpoint: { baseUrl?: string; tunnelId?: string } | null | undefined): boolean {
  if (!endpoint) return false
  if (endpoint.tunnelId) return true
  const raw = String(endpoint.baseUrl || '').trim()
  if (!raw) return false
  try {
    const urlObj = new URL(raw.includes('://') ? raw : `http://${raw}`)
    const host = urlObj.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return host !== '127.0.0.1' && host !== 'localhost' && host !== '::1'
  } catch {
    return true
  }
}

export interface DerivedRuleGroup {
  name: string
  type: string
  totalCount: number
  enabledCount: number
}

export function deriveRuleGroups(
  proxyGroups: Array<{ name: string; type?: string }>,
  parsedRules: Array<{ policy: string; enabled: boolean }>
): DerivedRuleGroup[] {
  const map = new Map<string, DerivedRuleGroup>()

  for (const g of proxyGroups || []) {
    const name = String(g?.name || '').trim()
    if (!name || map.has(name)) continue
    map.set(name, {
      name,
      type: String(g?.type || 'select'),
      totalCount: 0,
      enabledCount: 0
    })
  }

  for (const rule of parsedRules || []) {
    const policy = String(rule?.policy || '').trim() || 'DIRECT'
    let entry = map.get(policy)
    if (!entry) {
      entry = {
        name: policy,
        type: policy === 'DIRECT' || policy === 'REJECT' ? '内置策略' : '规则策略',
        totalCount: 0,
        enabledCount: 0
      }
      map.set(policy, entry)
    }
    entry.totalCount += 1
    if (rule?.enabled) {
      entry.enabledCount += 1
    }
  }

  return Array.from(map.values())
}
