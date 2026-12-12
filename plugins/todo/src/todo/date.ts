import type { DoneSection } from './types'

/** 近三天的毫秒窗口。 */
const RECENT_WINDOW_MS = 3 * 24 * 60 * 60 * 1000

/**
 * 判断时间戳是否落在近三天窗口内（含今天与未来时间，容忍时钟漂移）。
 * @param timestamp 毫秒时间戳。
 * @param now 当前时间戳，默认取系统时间。
 * @returns 是否属于近三天。
 */
export function isRecent(timestamp: number | null, now: number = Date.now()): boolean {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return false
  return timestamp >= now - RECENT_WINDOW_MS
}

/**
 * 计算已完成任务所属分区；旧数据缺少完成时间时归入「更早」。
 * @param completedAt 完成时间戳。
 * @param now 当前时间戳。
 * @returns 分区标识。
 */
export function doneSectionOf(completedAt: number | null, now: number = Date.now()): DoneSection {
  return isRecent(completedAt, now) ? 'recent' : 'older'
}

/**
 * 把时间戳格式化为紧凑的中文日期文本。
 * @param timestamp 毫秒时间戳。
 * @param now 当前时间戳。
 * @returns 例如「今天 14:08」「昨天 09:12」「12月3日 18:40」；无效值返回空串。
 */
export function formatDateLabel(timestamp: number | null, now: number = Date.now()): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return ''
  const date = new Date(timestamp)
  const current = new Date(now)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const startOfDay = (value: Date): number =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(current) - startOfDay(date)) / 86400000)
  if (dayDiff === 0) return `今天 ${time}`
  if (dayDiff === 1) return `昨天 ${time}`
  const sameYear = date.getFullYear() === current.getFullYear()
  const datePart = sameYear
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
  return `${datePart} ${time}`
}
