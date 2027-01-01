import { VIEW_PREFERENCES_STORAGE_KEY } from '../constants/index.js'

export const DEFAULT_VIEW_PREFERENCES = {
  dedupeHistory: true,
  includeImageFilesInImageTab: true
}

/**
 * 规范化视图偏好，缺省或无效字段回退默认值。
 * @param {object | null | undefined} raw 原始存储对象。
 * @returns {{ dedupeHistory: boolean, includeImageFilesInImageTab: boolean }} 规范化偏好。
 */
export function normalizeViewPreferences(raw) {
  return {
    dedupeHistory: typeof raw?.dedupeHistory === 'boolean'
      ? raw.dedupeHistory
      : DEFAULT_VIEW_PREFERENCES.dedupeHistory,
    includeImageFilesInImageTab: typeof raw?.includeImageFilesInImageTab === 'boolean'
      ? raw.includeImageFilesInImageTab
      : DEFAULT_VIEW_PREFERENCES.includeImageFilesInImageTab
  }
}

/**
 * 读取剪贴板插件的展示偏好（纯本地存储，不联网）。
 * @returns {Promise<{ dedupeHistory: boolean, includeImageFilesInImageTab: boolean }>} 当前偏好。
 */
export async function loadViewPreferences() {
  try {
    if (window.ztools?.db?.promises?.get) {
      const doc = await window.ztools.db.promises.get(VIEW_PREFERENCES_STORAGE_KEY)
      if (doc) return normalizeViewPreferences(doc)
    }
  } catch (error) {
    console.error('读取视图偏好失败:', error)
  }
  return { ...DEFAULT_VIEW_PREFERENCES }
}

/**
 * 保存剪贴板插件的展示偏好到本机数据库。
 * @param {{ dedupeHistory?: boolean, includeImageFilesInImageTab?: boolean }} patch 变更字段。
 * @param {{ dedupeHistory: boolean, includeImageFilesInImageTab: boolean }} current 当前偏好。
 * @returns {Promise<{ dedupeHistory: boolean, includeImageFilesInImageTab: boolean }>} 保存后的偏好。
 */
export async function saveViewPreferences(patch, current = DEFAULT_VIEW_PREFERENCES) {
  const next = normalizeViewPreferences({ ...current, ...patch })
  try {
    if (window.ztools?.db?.promises?.get && window.ztools?.db?.promises?.put) {
      const existing = await window.ztools.db.promises.get(VIEW_PREFERENCES_STORAGE_KEY)
      await window.ztools.db.promises.put({
        _id: VIEW_PREFERENCES_STORAGE_KEY,
        _rev: existing?._rev,
        ...next
      })
    }
  } catch (error) {
    console.error('保存视图偏好失败:', error)
  }
  return next
}
