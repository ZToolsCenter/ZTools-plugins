/**
 * 常用信息 / 常用网站的纯数据处理工具，不依赖 Vue 和宿主 API，便于单独测试。
 */

const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'，。；！？）】]+/i
const TRAILING_PUNCTUATION = /[.,;:!?、，。；！？）)}\]]+$/

/**
 * 为新增的常用条目生成唯一 id。
 * @param {string} prefix id 前缀。
 * @returns {string} 唯一 id。
 */
export const createCollectionId = (prefix) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`

/**
 * 从文本中提取第一个网址，兼容不带协议的 www 地址。
 * @param {string} text 剪贴板文本内容。
 * @returns {string} 提取到的网址，未找到时返回空字符串。
 */
export const extractFirstUrl = (text) => {
  const match = String(text || '').match(URL_PATTERN)
  if (!match) return ''
  return normalizeUrl(match[0].replace(TRAILING_PUNCTUATION, ''))
}

/**
 * 补全网址协议，非法或空网址返回原值。
 * @param {string} value 输入的网址。
 * @returns {string} 规范化后的网址。
 */
export const normalizeUrl = (value) => {
  const url = String(value || '').trim()
  if (!url) return ''
  if (/^https?:\/\//i.test(url)) return url
  if (/^www\./i.test(url)) return `https://${url}`
  return url
}

/**
 * 获取网址的主机名，失败时返回空字符串。
 * @param {string} url 网址。
 * @returns {string} 主机名。
 */
export const getHostname = (url) => {
  try {
    return new URL(normalizeUrl(url)).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/**
 * 解析逗号、空格或换行分隔的标签，去重后返回。
 * @param {string | string[]} value 标签输入。
 * @returns {string[]} 规范化标签数组。
 */
export const normalizeTags = (value) => {
  const parts = Array.isArray(value)
    ? value
    : String(value || '').split(/[,，\s]+/)
  const tags = []
  for (const part of parts) {
    const tag = String(part || '').trim()
    if (tag && !tags.includes(tag)) tags.push(tag)
  }
  return tags.slice(0, 10)
}

/**
 * 生成常用信息条目。
 * @param {Object | null} sourceItem 来源剪贴板记录。
 * @param {{ remark?: string, tags?: string | string[], content?: string }} fields 表单输入。
 * @returns {Object} 可持久化的常用信息条目。
 */
export const buildQuickInfoItem = (sourceItem, fields = {}) => {
  const content = fields.content !== undefined
    ? String(fields.content || '')
    : String(sourceItem?.content || sourceItem?.preview || '')
  const source = sourceItem ? { ...sourceItem } : null

  return {
    id: createCollectionId('info'),
    kind: 'info',
    type: source?.type || 'text',
    content,
    sourceItem: source,
    remark: String(fields.remark || '').trim(),
    tags: normalizeTags(fields.tags),
    createdAt: Date.now()
  }
}

/**
 * 生成常用网站条目。
 * @param {Object | null} sourceItem 来源剪贴板记录。
 * @param {{ name?: string, url?: string, remark?: string, tags?: string | string[] }} fields 表单输入。
 * @returns {Object | null} 网址为空时返回 null，否则返回可持久化的条目。
 */
export const buildQuickWebsiteItem = (sourceItem, fields = {}) => {
  const url = normalizeUrl(fields.url)
  if (!url) return null

  const hostname = getHostname(url)
  return {
    id: createCollectionId('web'),
    kind: 'website',
    type: 'text',
    content: url,
    url,
    name: String(fields.name || '').trim() || hostname || '未命名网站',
    remark: String(fields.remark || '').trim(),
    tags: normalizeTags(fields.tags),
    createdAt: Date.now(),
    sourceType: sourceItem?.type || null
  }
}

/**
 * 按关键词筛选常用条目，匹配标题、网址、正文、备注和标签。
 * @param {Array} items 常用条目列表。
 * @param {string} keyword 搜索关键词。
 * @returns {Array} 匹配到的条目。
 */
export const filterCollectionItems = (items, keyword) => {
  const query = String(keyword || '').trim().toLowerCase()
  if (!query) return Array.isArray(items) ? items.slice() : []

  return (Array.isArray(items) ? items : []).filter(item => {
    const haystack = [
      item.name,
      item.url,
      item.content,
      item.remark,
      ...(Array.isArray(item.tags) ? item.tags : [])
    ].filter(Boolean).join(' ').toLowerCase()
    return haystack.includes(query)
  })
}

/**
 * 汇总常用条目中出现过的全部标签。
 * @param {Array} items 常用条目列表。
 * @returns {string[]} 去重并排序后的标签。
 */
export const collectCollectionTags = (items) => {
  const tags = new Set()
  for (const item of Array.isArray(items) ? items : []) {
    for (const tag of Array.isArray(item.tags) ? item.tags : []) {
      if (tag) tags.add(tag)
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b, 'zh-CN'))
}
