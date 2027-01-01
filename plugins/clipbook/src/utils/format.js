const twoDigits = value => String(value).padStart(2, '0')

// 只比较本地年月日，避免夏令时切换导致一天有 23 或 25 个小时。
const calendarDay = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())

export function formatTime(timestamp, now = Date.now()) {
  if (!Number.isFinite(timestamp)) return ''
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const days = (calendarDay(new Date(now)) - calendarDay(date)) / 86400000
  if (days === 0) return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`
  if (days === 1) return '一天前'
  if (days >= 2 && days < 7) return `${days}天前`
  return `${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`
}
