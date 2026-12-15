/**
 * 极简浮窗的展示辅助函数（纯函数，便于单测）。
 */

export const MINI_PAGE_SIZE = 30

/** 把历史条目转成浮窗用的紧凑展示对象。 */
export function toMiniItem(item) {
  if (!item || !item.id) return null
  const type = item.type === 'image' || item.type === 'file' ? item.type : 'text'
  let text = ''
  if (type === 'text') {
    text = item.content || item.preview || ''
  } else if (type === 'image') {
    text = item.preview || item.imagePath || '[图片]'
  } else {
    text = item.preview || '[文件]'
  }
  return {
    id: item.id,
    type,
    text: String(text),
    label: String(text).replace(/\s+/g, ' ').trim() || (type === 'image' ? '[图片]' : '[文件]')
  }
}

/** 过滤历史条目：关键词匹配内容，类型限定。 */
export function filterMiniItems(items, keyword, activeType) {
  const query = (keyword || '').trim().toLowerCase()
  return (items || []).filter((item) => {
    if (!item) return false
    if (activeType && activeType !== 'all' && item.type !== activeType) return false
    if (!query) return true
    return item.label.toLowerCase().includes(query)
  })
}
