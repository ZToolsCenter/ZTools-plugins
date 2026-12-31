export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function localDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0)
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date.getTime())
  d.setDate(d.getDate() + days)
  return d
}

export function rangeForDays(days: number): { since: string; until: string } {
  const now = new Date()
  if (days <= 1) {
    const start = startOfDay(now)
    return { since: start.toISOString(), until: now.toISOString() }
  }
  const start = addDays(startOfDay(now), -(days - 1))
  return { since: start.toISOString(), until: now.toISOString() }
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export function fmtFullTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export function fmtDateTimeFromMs(ms: number | null | undefined): string {
  if (ms == null) return '—'
  return fmtFullTime(new Date(ms).toISOString())
}

export function fmtNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '0'
  return new Intl.NumberFormat('zh-CN').format(Math.round(value))
}

export function fmtTokens(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '0'
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(value >= 10_000_000 ? 1 : 2) + 'M'
  if (value >= 10_000) return (value / 1_000).toFixed(1) + 'K'
  return fmtNumber(value)
}

export function fmtMs(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return '—'
  if (value < 1000) return `${Math.round(value)} ms`
  return `${(value / 1000).toFixed(value >= 10000 ? 1 : 2)} s`
}

export function fmtTps(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return '—'
  return `${value.toFixed(1)} t/s`
}

export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '0s'
  const totalSec = Math.floor(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins < 60) return `${mins}m ${secs}s`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) return `${hours}h ${remMins}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

export function fmtUptime(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '—'
  return fmtDuration(ms)
}

export function truncate(text: string | null | undefined, max = 60): string {
  if (!text) return ''
  if (text.length <= max) return text
  return text.slice(0, max - 1) + '…'
}

export const STRATEGY_LABELS: Record<string, string> = {
  priority: '优先级',
  weighted: '加权随机',
  cooldown: '冷却优先',
  latency: '延迟优先',
}

export const STRATEGY_DESCRIPTIONS: Record<string, string> = {
  priority: '按权重从高到低依次尝试，适合主备分层。',
  weighted: '按权重随机排序（权重越大越常排在第一位），适合按比例分流。',
  cooldown: '优先尝试健康的服务商，冷却中/熔断的目标排后。',
  latency: '优先选择健康且 EWMA 延迟最低的目标，新目标会先被探测采样。',
}

export const PROTOCOL_LABELS: Record<string, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic Messages',
  gemini: 'Google Gemini',
}

export const PROTOCOL_SHORT: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
}

export const ERROR_CLASS_LABELS: Record<string, string> = {
  route_not_found: '未找到虚拟模型',
  no_available_target: '无可用目标',
  provider_unavailable: '服务商不可用',
  capability_mismatch: '协议能力不匹配',
  bad_request: '上游返回 400',
  model_not_found: '上游模型不存在',
  auth_missing: '缺少 API Key',
  auth_invalid: 'API Key 无效',
  auth_disabled: 'API Key 已禁用',
  model_access_denied: '模型访问被拒绝',
  quota_exceeded: '配额超限',
  payload_too_large: '请求体过大',
  invalid_request: '请求不合法',
  not_found: '路径不存在',
  not_implemented: '暂未支持',
  client_cancelled: '客户端断开',
  internal_error: '内部错误',
  upstream_exhausted: '上游全部失败',
  upstream_auth_failed: '上游认证失败',
  upstream_auth: '上游认证失败',
  rate_limited: '上游限流',
  rate_limit_exceeded: '限流',
  overloaded: '上游过载',
  upstream_overloaded: '上游过载',
  deadline_exceeded: '请求超时',
  transient: '上游瞬时错误',
  stream_error: '流式响应中断',
  missing_api_key: '未配置上游 Key',
  provider_not_found: '服务商不存在',
  provider_disabled: '服务商已禁用',
  bad_request_error: '请求错误',
}

export function errorClassLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return ERROR_CLASS_LABELS[value] || value
}

export const STATUS_LABELS: Record<string, string> = {
  success: '成功',
  error: '失败',
  cancelled: '已取消',
}

export function statusLabel(value: string): string {
  return STATUS_LABELS[value] || value
}

export function healthStateLabel(state: string): string {
  if (state === 'cooling') return '冷却中'
  if (state === 'circuit_broken') return '熔断中'
  return '健康'
}

export function enabledModelsSummary(allowedModels: string[] | null): string {
  if (allowedModels === null) return '全部模型'
  if (allowedModels.length === 0) return '禁止全部'
  return allowedModels.join('、')
}

export function parseHeaderLines(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  for (const line of lines) {
    const idx = line.indexOf(':')
    if (idx <= 0) throw new Error(`请求头格式应为 "名称: 值"，无法解析: ${line}`)
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()
    if (!key) throw new Error(`请求头名称不能为空: ${line}`)
    if (value) out[key] = value
  }
  return out
}

export function formatHeaderLines(headers: Record<string, string> | null | undefined): string {
  if (!headers) return ''
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')
}

export function parseHeaderNameList(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const tokens = String(text || '')
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  for (const name of tokens) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) {
      throw new Error(`请求头名称不合法: ${name}`)
    }
    const lower = name.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push(name)
  }
  return out
}

export function formatHeaderNameList(names: string[] | null | undefined): string {
  return (names || []).join('\n')
}
