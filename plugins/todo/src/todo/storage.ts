import type { TodoItem, TodoSettings, TodoState } from './types'

/** 存储键；与 v1.0.0 保持一致，保证旧数据可迁移。 */
export const STORAGE_KEY = 'todo-plugin-state-v1'
const MAX_ITEMS = 1000
const MAX_TEXT_LENGTH = 4000
const SAVE_DEBOUNCE_MS = 250

/**
 * 生成默认状态，用于首次加载和数据损坏时的兜底。
 * @returns 规范化的默认状态。
 */
export function createDefaultState(): TodoState {
  return {
    version: 2,
    items: [],
    settings: {
      renderMarkdown: false,
      showCreatedAt: false,
      showCompletedAt: true,
      groupDoneByDate: true,
      copySubtreeMultiline: true,
    },
  }
}

/**
 * 读取布尔值，缺失或类型不符时回退到默认值。
 * @param raw 原始值。
 * @param fallback 默认值。
 * @returns 规范化后的布尔值。
 */
function toBoolean(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback
}

/**
 * 规范化设置对象，过滤未知字段并为新设置补默认值。
 * @param raw 原始设置。
 * @returns 可用的设置对象。
 */
function sanitizeSettings(raw: unknown): TodoSettings {
  const defaults = createDefaultState().settings
  if (!raw || typeof raw !== 'object') return defaults
  const source = raw as Record<string, unknown>
  return {
    renderMarkdown: toBoolean(source.renderMarkdown, defaults.renderMarkdown),
    showCreatedAt: toBoolean(source.showCreatedAt, defaults.showCreatedAt),
    showCompletedAt: toBoolean(source.showCompletedAt, defaults.showCompletedAt),
    groupDoneByDate: toBoolean(source.groupDoneByDate, defaults.groupDoneByDate),
    copySubtreeMultiline: toBoolean(source.copySubtreeMultiline, defaults.copySubtreeMultiline),
  }
}

/**
 * 规范化单条任务，非法记录直接丢弃；保留原有换行与 id。
 * @param raw 原始记录。
 * @returns 合法任务或 null。
 */
function sanitizeItem(raw: unknown): TodoItem | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  const id = typeof source.id === 'string' ? source.id.trim() : ''
  const text = typeof source.text === 'string' ? source.text.trim() : ''
  if (!id || !text || text.length > MAX_TEXT_LENGTH) return null
  const createdAt =
    typeof source.createdAt === 'number' && Number.isFinite(source.createdAt)
      ? source.createdAt
      : Date.now()
  const done = source.done === true
  const completedAt =
    done && typeof source.completedAt === 'number' && Number.isFinite(source.completedAt)
      ? source.completedAt
      : null
  const parentId =
    typeof source.parentId === 'string' && source.parentId.trim() ? source.parentId.trim() : null
  return { id, text, done, createdAt, completedAt, parentId }
}

/**
 * 清理无效或成环的父子关系，保证任务树可遍历；不改变任务顺序。
 * @param items 已规范化的任务数组。
 * @returns 无返回值。
 */
function normalizeParents(items: TodoItem[]): void {
  const byId = new Map(items.map((item) => [item.id, item]))
  for (const item of items) {
    if (!item.parentId) continue
    if (item.parentId === item.id || !byId.has(item.parentId)) item.parentId = null
  }
  for (const item of items) {
    if (!item.parentId) continue
    const visited = new Set<string>([item.id])
    let parentId: string | null = item.parentId
    while (parentId) {
      if (visited.has(parentId)) {
        item.parentId = null
        break
      }
      visited.add(parentId)
      parentId = byId.get(parentId)?.parentId ?? null
    }
  }
}

/**
 * 将任意输入规范化为完整状态；旧数据补齐 completedAt / parentId，不丢条目、不改顺序。
 * @param raw 原始状态。
 * @returns 规范化后的状态。
 */
export function sanitizeState(raw: unknown): TodoState {
  if (!raw || typeof raw !== 'object') return createDefaultState()
  const source = raw as Record<string, unknown>
  const list = Array.isArray(source.items) ? source.items : []
  const items: TodoItem[] = []
  const seen = new Set<string>()
  for (const entry of list) {
    const item = sanitizeItem(entry)
    if (!item) continue
    if (seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
    if (items.length >= MAX_ITEMS) break
  }
  normalizeParents(items)
  return {
    version: 2,
    items,
    settings: sanitizeSettings(source.settings),
  }
}

/**
 * 读取原始存储值，优先使用宿主 dbStorage，开发预览时回退 localStorage。
 * @returns 原始值，无数据时返回 null。
 */
function readRaw(): unknown {
  if (typeof window.ztools !== 'undefined' && window.ztools && window.ztools.dbStorage) {
    try {
      const value = window.ztools.dbStorage.getItem(STORAGE_KEY)
      if (value !== undefined && value !== null) return value
    } catch (error) {
      console.warn('[todo] 读取宿主存储失败，尝试本地回退', error)
    }
  }
  try {
    const value = window.localStorage.getItem(STORAGE_KEY)
    return value === null ? null : JSON.parse(value)
  } catch {
    return null
  }
}

/**
 * 读取并规范化待办状态。
 * @returns 当前状态；无数据或数据损坏时返回默认状态。
 */
export function loadState(): TodoState {
  try {
    const raw = readRaw()
    if (raw === null || raw === undefined) return createDefaultState()
    const normalized = typeof raw === 'string' ? JSON.parse(raw) : raw
    return sanitizeState(normalized)
  } catch (error) {
    console.warn('[todo] 待办数据解析失败，已回退默认状态', error)
    return createDefaultState()
  }
}

/**
 * 立即写入存储；写入失败时记录警告但不中断交互。
 * @param state 待保存的状态。
 * @returns 是否写入成功。
 */
export function saveStateNow(state: TodoState): boolean {
  const payload = sanitizeState(state)
  if (typeof window.ztools !== 'undefined' && window.ztools && window.ztools.dbStorage) {
    try {
      window.ztools.dbStorage.setItem(STORAGE_KEY, payload)
      return true
    } catch (error) {
      console.warn('[todo] 写入宿主存储失败，尝试本地回退', error)
    }
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    return true
  } catch (error) {
    console.warn('[todo] 写入本地存储失败', error)
    return false
  }
}

let saveTimer: number | null = null
let pendingState: TodoState | null = null

/**
 * 冲刷挂起的写入；退出插件或页面卸载时调用。
 * @returns 无返回值。
 */
export function flushSave(): void {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  if (!pendingState) return
  const snapshot = pendingState
  pendingState = null
  saveStateNow(snapshot)
}

/**
 * 防抖持久化：连续操作只在静默后写一次，避免同步 IPC 阻塞渲染。
 * @param state 待保存的状态。
 * @returns 无返回值。
 */
export function scheduleSave(state: TodoState): void {
  pendingState = state
  if (saveTimer !== null) return
  saveTimer = window.setTimeout(() => {
    saveTimer = null
    flushSave()
  }, SAVE_DEBOUNCE_MS)
}
