/**
 * 极简浮窗的展示辅助函数（纯函数，便于单测）。
 */
import { buildClipboardPayload } from './clipboardPayload.js'

export const MINI_PAGE_SIZE = 30

// 常用栏目 tab key（与 constants 中的 QUICK_INFO_TAB / QUICK_WEBSITE_TAB 保持一致）
export const MINI_QUICK_INFO_TAB = 'quickInfo'
export const MINI_QUICK_WEBSITE_TAB = 'quickWebsite'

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
    const searchText = typeof item.searchText === 'string'
      ? item.searchText
      : String(item.label || '').toLowerCase()
    return searchText.includes(query)
  })
}

/**
 * 把常用信息 / 常用网站条目转成浮窗展示对象。
 * @param {Object} item 常用条目。
 * @param {'info'|'website'} kind 栏目类型。
 * @returns {Object|null} 展示对象，含复制所需的原始引用。
 */
export function toMiniCollectionItem(item, kind) {
  if (!item || !item.id) return null

  const tags = Array.isArray(item.tags) ? item.tags.filter(Boolean) : []
  const isWebsite = kind === 'website'
  const label = isWebsite
    ? String(item.name || item.url || item.content || '[常用网站]')
    : String(item.remark || item.content || '[常用信息]')
  const sub = isWebsite
    ? String(item.url || item.content || '')
    : String(item.content || '')

  return {
    id: item.id,
    kind,
    type: 'text',
    label: label.replace(/\s+/g, ' ').trim(),
    sub: sub.replace(/\s+/g, ' ').trim(),
    tags,
    searchText: [label, sub, ...tags].join(' ').toLowerCase(),
    raw: item
  }
}

/**
 * 为常用条目生成剪贴板写入内容（website 写网址，info 按来源还原）。
 * @param {Object} miniItem toMiniCollectionItem 的结果。
 * @returns {Object|null} 传给 clipboard.writeContent 的 payload。
 */
export function buildMiniCollectionPayload(miniItem) {
  const raw = miniItem && miniItem.raw
  if (!raw) return null

  if (miniItem.kind === 'website') {
    const url = String(raw.url || raw.content || '')
    return url ? { type: 'text', content: url } : null
  }

  if (raw.sourceItem) {
    return buildClipboardPayload([raw.sourceItem])
  }

  const content = String(raw.content || '')
  return content ? { type: 'text', content } : null
}
