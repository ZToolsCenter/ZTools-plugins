// 收藏数据持久化 key
export const FAVORITE_STORAGE_KEY = 'clipbook_favorites'

// 每页数量
export const PAGE_SIZE = 20

// 仅在页面筛选，宿主仍按 text 查询。
export const TEXT_CATEGORY_LABELS = { code: '代码', link: '链接' }
export const TEXT_CATEGORY_PAGE_LIMIT = 3

// Tab 基础定义（不含动态 count）
export const TAB_DEFINITIONS = [
  { key: 'all', label: '全部' },
  { key: 'text', label: '文本' },
  { key: 'code', label: TEXT_CATEGORY_LABELS.code },
  { key: 'link', label: TEXT_CATEGORY_LABELS.link },
  { key: 'image', label: '图像' },
  { key: 'file', label: '文件' },
  { key: 'favorite', label: '收藏' }
]
