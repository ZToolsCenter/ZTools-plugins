import { FAVORITE_STORAGE_KEY } from '../constants/index.js'

const DAY = 86400000
const PAGE_SIZE = 200
const validId = id => Number.isSafeInteger(id) || (typeof id === 'string' && !!id.trim())
const failed = result => result === false || result?.success === false || result?.ok === false || result?.error

// 左闭右开，日期按本地自然日计算（包括夏令时切换当天）。
export function timeRange(key, start, end, now = Date.now()) {
  switch (key) {
    case 'hour': return [now - DAY / 24, now + 1]
    case 'today': return [new Date(now).setHours(0, 0, 0, 0), now + 1]
    case 'day': return [now - DAY, now + 1]
    case 'week': return [now - 7 * DAY, now + 1]
    case 'olderWeek': return [0, now - 7 * DAY]
    case 'olderMonth': return [0, now - 30 * DAY]
    case 'all': return [0, Infinity]
    case 'custom': {
      const from = new Date(`${start}T00:00:00`)
      const to = new Date(`${end}T00:00:00`)
      if (from <= to) return [+from, to.setDate(to.getDate() + 1)]
    }
  }
  return null
}

// 入参只含普通记录，先去除过期项，再按时间从新到旧保留限额内的记录。
export function retentionTargets(items, { days, limit }, now = Date.now()) {
  const cutoff = days ? now - days * DAY : 0
  return [...items].sort((a, b) => b.timestamp - a.timestamp)
    .filter((item, index) => item.timestamp < cutoff || (limit > 0 && index >= limit))
}

export async function readProtection(host, preferences, favorites, pins) {
  const data = await host.db.promises.get(FAVORITE_STORAGE_KEY)
  if (failed(data) || (data !== null && !Array.isArray(data?.favorites))) throw new Error('无法确认收藏')
  // 同时保护其他窗口刚写入的收藏和当前窗口尚未保存完成的收藏。
  const ids = new Set([...preferences.readPins(), ...pins.value])
  const images = new Set()
  for (const item of [...(data?.favorites ?? []), ...favorites.value]) {
    if (!validId(item?.id)) throw new Error('无法确认收藏')
    ids.add(item.id)
    // 宿主删除图片历史时会删除对应的图片文件。
    if (item.imagePath) images.add(item.imagePath)
  }
  return item => ids.has(item.id) || images.has(item.imagePath)
}

// 先完整读取元数据再删除，避免删除造成分页偏移。任何一页不一致都放弃本轮。
export async function readCandidates(clipboard, isProtected) {
  const ids = new Set()
  const items = []
  let total
  for (let page = 1; ; page++) {
    const result = await clipboard.getHistory(page, PAGE_SIZE)
    if (page === 1) total = result?.total
    if (failed(result) || !Number.isSafeInteger(total) || total < 0 || result.total !== total ||
        !Array.isArray(result.items) || result.items.length !== Math.min(PAGE_SIZE, total - ids.size)) {
      throw new Error('无法确认历史范围')
    }
    for (const item of result.items) {
      if (!validId(item?.id) || ids.has(item.id)) throw new Error('无法确认历史记录')
      ids.add(item.id)
      if (item.pinned || item.isPinned || item.favorite || item.isFavorite || isProtected(item)) continue
      const { id, timestamp, imagePath } = item
      if (Number.isSafeInteger(timestamp) && timestamp > 0) items.push({ id, timestamp, imagePath })
    }
    if (ids.size === total) return { items, skipped: total - items.length }
  }
}
