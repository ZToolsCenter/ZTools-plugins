import type { CapKey } from './types'

export const MODALITY_META: Record<string, { short: string; label: string; cls: string }> = {
  text: { short: '文', label: '文本', cls: 'm-text' },
  image: { short: '图', label: '图像', cls: 'm-image' },
  audio: { short: '音', label: '音频', cls: 'm-audio' },
  video: { short: '视', label: '视频', cls: 'm-video' },
  pdf: { short: 'PDF', label: 'PDF', cls: 'm-pdf' }
}

export function modalityMeta(m: string) {
  return MODALITY_META[m] || { short: m, label: m, cls: 'm-other' }
}

export const MODALITY_OPTIONS = [
  { value: 'text', label: '文本' },
  { value: 'image', label: '图像' },
  { value: 'audio', label: '音频' },
  { value: 'video', label: '视频' },
  { value: 'pdf', label: 'PDF' }
]

export const CAPABILITIES: { key: CapKey; short: string; label: string }[] = [
  { key: 'r', short: '推理', label: '推理' },
  { key: 't', short: '工具', label: '工具调用' },
  { key: 'w', short: '开放', label: '开放权重' },
  { key: 'a', short: '附件', label: '附件（多模态附件）' }
]

export function formatTokens(n: number): string {
  if (!n || n <= 0) return '—'
  if (n % 1_000_000 === 0) return `${n / 1_000_000}M`
  if (n % 1_048_576 === 0) return `${n / 1_048_576}M`
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`
  if (n % 1000 === 0) return `${n / 1000}K`
  if (n % 1024 === 0) return `${n / 1024}K`
  if (n >= 10_000) return `${Number((n / 1000).toFixed(1))}K`
  return String(n)
}

export function formatExact(n: number): string {
  return n.toLocaleString('en-US')
}

export function formatPrice(v: number | null | undefined): string {
  if (v == null) return '—'
  if (v === 0) return '$0.00'
  const s = String(v)
  return '$' + (s.includes('.') && s.split('.')[1].length === 1 ? s + '0' : s)
}

export function statusLabel(st: string): string {
  if (st === 'deprecated') return '已弃用'
  if (st === 'beta') return 'Beta'
  if (st === 'alpha') return 'Alpha'
  return st
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
