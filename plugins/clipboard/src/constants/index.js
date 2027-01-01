// 收藏数据持久化 key
export const FAVORITE_STORAGE_KEY = 'clipboard_favorites'

// 收藏分组持久化 key
export const FAVORITE_GROUPS_STORAGE_KEY = 'clipboard_favorite_groups'

// 插件视图偏好持久化 key
export const VIEW_PREFERENCES_STORAGE_KEY = 'clipboard_view_preferences'

// 每页数量
export const PAGE_SIZE = 20

// Tab 基础定义（不含动态 count）
export const TAB_DEFINITIONS = [
  { key: 'all', label: '全部' },
  { key: 'text', label: '文本' },
  { key: 'image', label: '图像' },
  { key: 'file', label: '文件' },
  { key: 'favorite', label: '收藏' }
]
