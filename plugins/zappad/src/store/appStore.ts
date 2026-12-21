/**
 * 应用数据存储层
 * 使用 Vue 3 reactive 管理状态，数据持久化到 ztools.dbStorage
 */
import { reactive, watch } from 'vue'
import { pinyin } from 'pinyin-pro'
import type { LaunchItem, Category, HistoryEntry, AppSettings } from '../types'
import { storage, getWinLaunchApi } from '../composables/useZTools'
import { guessCategoryForItem } from '../composables/autoCategory'

// 默认分类
const DEFAULT_CATEGORIES: Category[] = [
  { id: 'all', name: '全部', isDefault: true, order: 0 },
  { id: 'favorites', name: '收藏', isDefault: true, order: 1 },
  { id: 'recent', name: '最近使用', isDefault: true, order: 2 },
  { id: 'office', name: '办公工具', isDefault: true, order: 3 },
  { id: 'dev', name: '开发工具', isDefault: true, order: 4 },
  { id: 'design', name: '设计工具', isDefault: true, order: 5 },
  { id: 'system', name: '系统工具', isDefault: true, order: 6 },
  { id: 'entertainment', name: '娱乐工具', isDefault: true, order: 7 },
  { id: 'ai', name: 'AI 工具', isDefault: true, order: 8 },
  { id: 'other', name: '其他', isDefault: true, order: 9 },
]

// 置顶的虚拟分组，不参与拖动排序
const PINNED_CATEGORY_IDS = new Set(['all', 'favorites', 'recent'])

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'auto',
  gridSize: 'medium',
  showFavoritesFirst: true,
  iconCacheEnabled: true,
  dataVersion: 1,
}

const STORAGE_KEYS = {
  items: 'winlaunch_items',
  categories: 'winlaunch_categories',
  history: 'winlaunch_history',
  settings: 'winlaunch_settings',
}

// 生成唯一 ID
function generateId(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`
}

// 应用状态
interface AppState {
  items: LaunchItem[]
  categories: Category[]
  history: HistoryEntry[]
  settings: AppSettings
  currentCategory: string
  searchQuery: string
}

// ========== 外部数据文件 ==========
// ztools.dbStorage 位于插件目录内，覆盖安装插件时会被清空，
// 因此同时在 %APPDATA%\WinLaunch\data.json 保存一份，启动时优先读取。
// 外部备份路径保持 WinLaunch 不变，不随品牌改名而变化。

interface PersistedData {
  version?: number
  savedAt?: number
  items?: LaunchItem[]
  categories?: Category[]
  history?: HistoryEntry[]
  settings?: AppSettings
}

let persistFailCount = 0
// 只有用户主动清空数据（删除全部 / 重置 / 导入空数据）时才允许用空数据覆盖已有备份，
// 避免「加载失败 → 内存为空 → 回写覆盖唯一备份」造成的数据永久丢失。
let allowEmptyOverwrite = false

/** 允许下一次持久化写入空数据（用户主动清空时调用） */
export function allowEmptyDataPersist(): void {
  allowEmptyOverwrite = true
}

function readExternalData(): PersistedData | null {
  const api = getWinLaunchApi()
  if (!api || typeof api.readUserData !== 'function') return null
  try {
    const text = api.readUserData()
    if (!text) return null
    const data = JSON.parse(text)
    return data && typeof data === 'object' ? (data as PersistedData) : null
  } catch {
    return null
  }
}

/** 同步写入外部数据文件。每次状态变更后立即调用，保证不丢数据。 */
function persistExternal(): void {
  const api = getWinLaunchApi()
  if (!api || typeof api.writeUserData !== 'function') {
    console.warn('[ZapPad] persistExternal: winlaunchApi.writeUserData 不可用')
    return
  }
  try {
    // 防护：state 为空时先看备份里是否还有数据，有则不覆盖
    if (!allowEmptyOverwrite && state.items.length === 0) {
      const existing = readExternalData()
      if ((existing?.items?.length ?? 0) > 0) {
        console.warn('[ZapPad] persistExternal: 当前为空数据，跳过写入以避免覆盖已有备份')
        return
      }
    }

    const result = api.writeUserData(JSON.stringify({
      version: 1,
      savedAt: Date.now(),
      items: state.items,
      categories: state.categories,
      history: state.history,
      settings: state.settings,
    }))
    if (result && !result.success) {
      persistFailCount++
      if (persistFailCount <= 3) {
        console.error('[ZapPad] persistExternal 写入失败:', result.error || result)
      }
    } else {
      persistFailCount = 0
      // 空数据已成功落盘，防护标记复位
      allowEmptyOverwrite = false
    }
  } catch (e: any) {
    persistFailCount++
    if (persistFailCount <= 3) {
      console.error('[ZapPad] persistExternal 异常:', e?.message || e)
    }
  }
}

// ========== 从存储加载数据 ==========
function loadState(): AppState {
  // 1) 优先读外部备份（最可靠，跨插件名/版本持久）
  const external = readExternalData()

  const itemsFromExt = Array.isArray(external?.items) ? external!.items : null
  const catsFromExt = Array.isArray(external?.categories) ? external!.categories : null
  const histFromExt = Array.isArray(external?.history) ? external!.history : null
  const settingsFromExt = external?.settings && typeof external.settings === 'object'
    ? external.settings : null

  // 2) dbStorage 作为第二来源，两边都可用时取条目更多的一份，最大程度恢复数据
  const itemsFromDb = storage.get<LaunchItem[]>(STORAGE_KEYS.items)
  const extCount = itemsFromExt?.length ?? 0
  const dbCount = Array.isArray(itemsFromDb) ? itemsFromDb.length : 0
  const useExternal = extCount > 0 && extCount >= dbCount

  const savedItems = useExternal ? itemsFromExt : itemsFromDb
  const savedCategories = useExternal ? catsFromExt : storage.get<Category[]>(STORAGE_KEYS.categories)
  const savedHistory = useExternal ? histFromExt : storage.get<HistoryEntry[]>(STORAGE_KEYS.history)
  const savedSettings = useExternal ? settingsFromExt : storage.get<AppSettings>(STORAGE_KEYS.settings)

  // 3) 合并默认分类与用户自定义分类
  let categories = DEFAULT_CATEGORIES
  if (savedCategories && savedCategories.length > 0) {
    const defaultIds = new Set(DEFAULT_CATEGORIES.map(c => c.id))
    const userCategories = savedCategories.filter(c => !defaultIds.has(c.id))
    categories = [...DEFAULT_CATEGORIES, ...userCategories]
  }

  const loaded: AppState = {
    items: Array.isArray(savedItems) ? savedItems : [],
    categories,
    history: Array.isArray(savedHistory) ? savedHistory : [],
    settings: { ...DEFAULT_SETTINGS, ...(savedSettings || {}) },
    currentCategory: 'all',
    searchQuery: '',
  }

  console.log('[ZapPad] loadState: external=', useExternal,
    'extCount=', extCount, 'dbCount=', dbCount,
    'items=', loaded.items.length,
    'history=', loaded.history.length)

  return loaded
}

// 创建响应式状态
export const state = reactive<AppState>(loadState())

// 启动时把当前状态同步到外部文件（persistExternal 内部有防空覆盖保护）。
persistExternal()

// 自动持久化：每次变更立即写外部文件 + dbStorage。
// 先写外部文件，再写 dbStorage——dbStorage 可能因 IPC 落盘失败，
// 不能让它挡住最可靠的本地备份。
watch(
  () => state.items,
  (val) => {
    persistExternal()
    storage.set(STORAGE_KEYS.items, val)
  },
  { deep: true }
)
watch(
  () => state.categories,
  (val) => {
    persistExternal()
    storage.set(STORAGE_KEYS.categories, val)
  },
  { deep: true }
)
watch(
  () => state.history,
  (val) => {
    persistExternal()
    storage.set(STORAGE_KEYS.history, val)
  },
  { deep: true }
)
watch(
  () => state.settings,
  (val) => {
    persistExternal()
    storage.set(STORAGE_KEYS.settings, val)
  },
  { deep: true }
)

// 窗口隐藏 / 关闭前再补写一次，确保最后一次变更已落盘
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => persistExternal())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistExternal()
  })
}

// ========== 启动项操作 ==========

export function addItem(itemData: Omit<LaunchItem, 'id' | 'createdAt' | 'useCount' | 'order'>): LaunchItem {
  const maxOrder = state.items.reduce((max, i) => Math.max(max, i.order), -1)
  const newItem: LaunchItem = {
    ...itemData,
    id: generateId(),
    createdAt: Date.now(),
    useCount: 0,
    order: maxOrder + 1,
  }
  state.items.push(newItem)
  return newItem
}

export function updateItem(id: string, updates: Partial<LaunchItem>): void {
  const idx = state.items.findIndex(i => i.id === id)
  if (idx !== -1) {
    state.items[idx] = { ...state.items[idx], ...updates }
  }
}

export function removeItem(id: string): void {
  const idx = state.items.findIndex(i => i.id === id)
  if (idx !== -1) {
    state.items.splice(idx, 1)
  }
  // 清理相关历史
  state.history = state.history.filter(h => h.itemId !== id)
  if (state.items.length === 0) allowEmptyDataPersist()
}

export function getItemById(id: string): LaunchItem | undefined {
  return state.items.find(i => i.id === id)
}

// 批量删除
export function removeItems(ids: string[]): void {
  const idSet = new Set(ids)
  state.items = state.items.filter(i => !idSet.has(i.id))
  state.history = state.history.filter(h => !idSet.has(h.itemId))
  if (state.items.length === 0) allowEmptyDataPersist()
}

// 批量移动分类
export function moveItemsToCategory(ids: string[], category: string): void {
  const idSet = new Set(ids)
  for (const item of state.items) {
    if (idSet.has(item.id)) item.category = category
  }
}

// 按给定顺序重排（写入 order）
export function reorderItems(orderedIds: string[]): void {
  orderedIds.forEach((id, index) => {
    const item = state.items.find(i => i.id === id)
    if (item) item.order = index
  })
}

// ========== 一键整理 ==========
// 只处理「默认大类」中的应用；用户自建分类里的应用保持原样，避免打乱手动整理结果
const AUTO_CATEGORY_IDS = new Set([
  'office', 'dev', 'design', 'system', 'entertainment', 'ai', 'other',
])

export interface OrganizeResult {
  total: number
  /** 分类发生变化的应用数量 */
  recategorized: number
  /** 各分类新增数量，如 { dev: 3, ai: 2 } */
  moved: Record<string, number>
}

/**
 * 一键整理：按名称/类型自动归类，再按分类顺序重排 order
 */
export function organizeItems(): OrganizeResult {
  const moved: Record<string, number> = {}
  let recategorized = 0

  for (const item of state.items) {
    if (!AUTO_CATEGORY_IDS.has(item.category)) continue
    const next = guessCategoryForItem(item)
    if (next && next !== item.category) {
      item.category = next
      recategorized++
      moved[next] = (moved[next] || 0) + 1
    }
  }

  // 按分类顺序归并，同分类内保持原有相对顺序
  const categoryOrder = [...state.categories].sort((a, b) => a.order - b.order)
  const catIndex = new Map(categoryOrder.map((c, i) => [c.id, i]))
  const sorted = [...state.items].sort((a, b) => {
    const ai = catIndex.get(a.category) ?? Number.MAX_SAFE_INTEGER
    const bi = catIndex.get(b.category) ?? Number.MAX_SAFE_INTEGER
    if (ai !== bi) return ai - bi
    return a.order - b.order
  })
  sorted.forEach((item, index) => {
    item.order = index
  })

  return { total: state.items.length, recategorized, moved }
}

export function toggleFavorite(id: string): void {
  const item = getItemById(id)
  if (item) {
    item.favorite = !item.favorite
  }
}

export function recordUsage(id: string): void {
  const item = getItemById(id)
  if (!item) return

  const now = Date.now()
  item.lastUsed = now
  item.useCount++

  // 添加历史记录
  state.history.unshift({
    id: generateId(),
    itemId: item.id,
    itemName: item.name,
    itemPath: item.path,
    launchedAt: now,
  })

  // 只保留最近 100 条历史
  if (state.history.length > 100) {
    state.history = state.history.slice(0, 100)
  }
}

export function clearHistory(): void {
  state.history = []
}

// ========== 分类操作 ==========

export function addCategory(name: string, icon?: string): Category {
  // 新分类排在可拖动分组末尾（置顶分组不参与排序）
  const maxOrder = state.categories
    .filter(c => !PINNED_CATEGORY_IDS.has(c.id))
    .reduce((max, c) => Math.max(max, c.order), 9)

  const newCat: Category = {
    id: generateId(),
    name,
    icon,
    isDefault: false,
    order: maxOrder + 1,
  }
  state.categories.push(newCat)
  return newCat
}

/**
 * 按给定顺序重排分类（置顶分组保持不变）
 * @param orderedIds 可拖动分组的 id，按期望顺序排列
 */
export function reorderCategories(orderedIds: string[]): void {
  const movableIds = new Set(
    state.categories.filter(c => !PINNED_CATEGORY_IDS.has(c.id)).map(c => c.id)
  )
  const valid = orderedIds.filter(id => movableIds.has(id))
  if (valid.length === 0) return

  valid.forEach((id, index) => {
    const cat = state.categories.find(c => c.id === id)
    if (cat) cat.order = 10 + index
  })
}

export function updateCategory(id: string, name: string, icon?: string): void {
  const cat = state.categories.find(c => c.id === id)
  if (cat && !cat.isDefault) {
    cat.name = name
    if (icon !== undefined) cat.icon = icon
  }
}

export function removeCategory(id: string): void {
  const cat = state.categories.find(c => c.id === id)
  if (!cat || cat.isDefault) return

  state.categories = state.categories.filter(c => c.id !== id)
  // 将该分类下的项目移到 "其他"
  state.items.forEach(item => {
    if (item.category === id) {
      item.category = 'other'
    }
  })
  if (state.currentCategory === id) {
    state.currentCategory = 'all'
  }
}

// ========== 查询/过滤 ==========

// 搜索索引缓存：名称变化时重建拼音
interface SearchEntry {
  name: string
  pyFull: string
  pyFirst: string
}

const searchCache = new Map<string, SearchEntry>()

function getSearchEntry(item: LaunchItem): SearchEntry {
  const cached = searchCache.get(item.id)
  if (cached && cached.name === item.name) return cached

  let pyFull = ''
  let pyFirst = ''
  if (/[\u4e00-\u9fa5]/.test(item.name)) {
    try {
      pyFull = pinyin(item.name, { toneType: 'none', type: 'array' }).join('').toLowerCase()
      pyFirst = pinyin(item.name, { pattern: 'first', toneType: 'none', type: 'array' }).join('').toLowerCase()
    } catch {
      // 拼音库异常时退化为原文匹配
    }
  }

  const entry: SearchEntry = { name: item.name, pyFull, pyFirst }
  searchCache.set(item.id, entry)
  return entry
}

// 打分：名称 > 拼音首字母 > 全拼 > 描述 > 路径，命中越多越靠前
function searchScore(item: LaunchItem, q: string): number {
  const name = item.name.toLowerCase()
  const entry = getSearchEntry(item)
  let score = 0

  if (name === q) score = 120
  else if (name.startsWith(q)) score = 100
  else if (name.includes(q)) score = 80
  else if (entry.pyFirst.startsWith(q)) score = 70
  else if (entry.pyFirst.includes(q)) score = 62
  else if (entry.pyFull.startsWith(q)) score = 56
  else if (entry.pyFull.includes(q)) score = 50
  else if (item.description && item.description.toLowerCase().includes(q)) score = 30
  else if (item.path.toLowerCase().includes(q)) score = 20

  if (score > 0) score += Math.min(item.useCount, 10)
  return score
}

export function getFilteredItems(): LaunchItem[] {
  let items = [...state.items]

  // 分类过滤
  const cat = state.currentCategory
  if (cat === 'favorites') {
    items = items.filter(i => i.favorite)
  } else if (cat === 'recent') {
    const recentIds = new Set(state.history.slice(0, 20).map(h => h.itemId))
    items = items.filter(i => recentIds.has(i.id))
  } else if (cat !== 'all') {
    items = items.filter(i => i.category === cat)
  }

  const query = state.searchQuery.trim().toLowerCase()

  // 搜索：模糊 + 拼音首字母 + 全拼
  if (query) {
    const scored = items
      .map(item => ({ item, score: searchScore(item, query) }))
      .filter(x => x.score > 0)

    scored.sort((a, b) => {
      if (state.settings.showFavoritesFirst && a.item.favorite !== b.item.favorite) {
        return a.item.favorite ? -1 : 1
      }
      if (b.score !== a.score) return b.score - a.score
      return a.item.order - b.item.order
    })

    return scored.map(x => x.item)
  }

  // 非搜索：收藏优先，然后按 order/名称
  items.sort((a, b) => {
    if (state.settings.showFavoritesFirst && a.favorite !== b.favorite) {
      return a.favorite ? -1 : 1
    }
    if (cat === 'recent') {
      return (b.lastUsed ?? 0) - (a.lastUsed ?? 0)
    }
    return a.order - b.order || a.name.localeCompare(b.name)
  })

  return items
}

export function getRecentItems(): LaunchItem[] {
  const recentIds = new Set(state.history.slice(0, 12).map(h => h.itemId))
  return state.items.filter(i => recentIds.has(i.id))
}

export function getFavoriteItems(): LaunchItem[] {
  return state.items.filter(i => i.favorite)
}

// ========== 设置 ==========

export function updateSettings(updates: Partial<AppSettings>): void {
  Object.assign(state.settings, updates)
}

// ========== 导入导出 ==========

export function exportData(): {
  version: number
  exportedAt: number
  items: LaunchItem[]
  categories: Category[]
  settings: AppSettings
} {
  return {
    version: state.settings.dataVersion,
    exportedAt: Date.now(),
    items: state.items,
    categories: state.categories.filter(c => !c.isDefault),
    settings: state.settings,
  }
}

export function importData(data: any): { success: boolean; message: string } {
  try {
    if (!data || typeof data !== 'object') {
      return { success: false, message: '数据格式无效' }
    }

    // 版本兼容
    const version = data.version ?? 0

    if (Array.isArray(data.items)) {
      // 验证每项
      const validItems = data.items.filter((item: any) =>
        item && item.id && item.name && item.path && item.type
      )
      state.items = validItems
      if (validItems.length === 0) allowEmptyDataPersist()
    }

    if (Array.isArray(data.categories)) {
      const defaultIds = new Set(DEFAULT_CATEGORIES.map(c => c.id))
      const userCategories = data.categories.filter(
        (c: Category) => c && c.id && c.name && !defaultIds.has(c.id)
      )
      state.categories = [...DEFAULT_CATEGORIES, ...userCategories]
    }

    if (data.settings && typeof data.settings === 'object') {
      state.settings = { ...DEFAULT_SETTINGS, ...data.settings }
    }

    return {
      success: true,
      message: `成功导入 ${state.items.length} 个启动项${version ? ` (版本 ${version})` : ''}`,
    }
  } catch (e: any) {
    return { success: false, message: `导入失败: ${e.message || '未知错误'}` }
  }
}

// ========== 重置所有数据 ==========

/**
 * 清空全部数据（应用、分类、历史、设置），同时删除外部备份文件。
 * 需要在用户二次确认后调用。
 */
export function resetAllData(): void {
  allowEmptyDataPersist()

  const api = getWinLaunchApi()
  if (api && typeof (api as any).clearUserData === 'function') {
    try {
      ;(api as any).clearUserData()
    } catch {
      // 删除备份失败不阻塞重置流程
    }
  }

  state.items = []
  state.categories = DEFAULT_CATEGORIES.map(c => ({ ...c }))
  state.history = []
  state.settings = { ...DEFAULT_SETTINGS }
  state.currentCategory = 'all'
  state.searchQuery = ''

  storage.remove(STORAGE_KEYS.items)
  storage.remove(STORAGE_KEYS.categories)
  storage.remove(STORAGE_KEYS.history)
  storage.remove(STORAGE_KEYS.settings)

  persistExternal()
}

// ========== 清理历史版本的示例数据 ==========
// 早期版本首次启动会注入 5 条示例应用，这里按「名称 + 路径 + 描述」精确匹配删除，
// 避免误删用户自己添加的同名应用。
const LEGACY_SAMPLE_ITEMS: Array<{ name: string; path: string; description: string }> = [
  { name: 'Chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', description: 'Google 浏览器' },
  { name: 'VS Code', path: 'C:\\Users\\<YourUser>\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe', description: '代码编辑器' },
  { name: 'GitHub', path: 'https://github.com', description: 'GitHub 代码托管' },
  { name: '系统设置', path: 'C:\\Windows\\System32\\control.exe', description: 'Windows 控制面板' },
  { name: '文档文件夹', path: 'C:\\Users\\<YourUser>\\Documents', description: '我的文档' },
]

export function removeLegacySamples(): void {
  const keys = new Set(
    LEGACY_SAMPLE_ITEMS.map(s => `${s.name}|${s.path}|${s.description}`)
  )

  const removedIds = state.items
    .filter(i => keys.has(`${i.name}|${i.path}|${i.description || ''}`))
    .map(i => i.id)

  if (removedIds.length === 0) return

  const removed = new Set(removedIds)
  state.items = state.items.filter(i => !removed.has(i.id))
  state.history = state.history.filter(h => !removed.has(h.itemId))
  // 示例数据是唯一数据时，允许把空状态落盘
  if (state.items.length === 0) allowEmptyDataPersist()
}
