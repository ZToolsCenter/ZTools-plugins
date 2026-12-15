// 收藏数据持久化 key
export const FAVORITE_STORAGE_KEY = 'clipboard_favorites'

// 常用栏目持久化 key
export const QUICK_INFO_STORAGE_KEY = 'clipboard_quick_info'
export const QUICK_WEBSITE_STORAGE_KEY = 'clipboard_quick_websites'

// 每页数量
export const PAGE_SIZE = 20

// 常用栏目 tab key
export const QUICK_INFO_TAB = 'quickInfo'
export const QUICK_WEBSITE_TAB = 'quickWebsite'
export const QUICK_TABS = [QUICK_INFO_TAB, QUICK_WEBSITE_TAB]

// Tab 基础定义（不含动态 count）
export const TAB_DEFINITIONS = [
  { key: 'all', label: '全部' },
  { key: 'text', label: '文本' },
  { key: 'image', label: '图像' },
  { key: 'file', label: '文件' },
  { key: 'favorite', label: '收藏' },
  { key: QUICK_INFO_TAB, label: '常用信息' },
  { key: QUICK_WEBSITE_TAB, label: '常用网站' }
]
