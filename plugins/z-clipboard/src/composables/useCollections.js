import { ref } from 'vue'
import {
  QUICK_INFO_STORAGE_KEY,
  QUICK_WEBSITE_STORAGE_KEY
} from '@/constants'

/**
 * 为单个常用栏目创建读写器，沿用收藏的队列写入和失败回滚策略。
 * @param {string} storageKey 插件数据库中的记录 key。
 * @param {string} field 记录中存放数组的字段名。
 * @returns {Object} 该栏目的状态和操作方法。
 */
function createCollectionStore(storageKey, field) {
  const items = ref([])
  let saveQueue = Promise.resolve()
  let mutationVersion = 0

  const load = async () => {
    try {
      const data = await window.ztools.db.promises.get(storageKey)
      if (data && Array.isArray(data[field])) {
        items.value = data[field]
      }
    } catch (error) {
      console.error(`加载常用栏目失败 (${storageKey}):`, error)
    }
  }

  const save = async () => {
    const snapshot = JSON.parse(JSON.stringify(items.value))
    const saveOperation = saveQueue.then(async () => {
      const record = await window.ztools.db.promises.get(storageKey)
      await window.ztools.db.promises.put({
        _id: storageKey,
        _rev: record?._rev,
        [field]: snapshot
      })
    })

    saveQueue = saveOperation.catch(() => {})

    try {
      await saveOperation
      return true
    } catch (error) {
      console.error(`保存常用栏目失败 (${storageKey}):`, error)
      return false
    }
  }

  const mutate = async (change) => {
    const previousItems = items.value.slice()
    change()
    const currentVersion = ++mutationVersion
    const saved = await save()
    if (!saved && mutationVersion === currentVersion) {
      items.value.splice(0, items.value.length, ...previousItems)
    }
    return saved
  }

  const addItem = (item) => mutate(() => {
    items.value.unshift(item)
  })

  const updateItem = (id, patch) => {
    const index = items.value.findIndex(item => item.id === id)
    if (index < 0) return Promise.resolve(false)
    return mutate(() => {
      items.value.splice(index, 1, { ...items.value[index], ...patch })
    })
  }

  const deleteItems = (targets) => {
    const ids = new Set(
      (Array.isArray(targets) ? targets : [targets])
        .map(target => (typeof target === 'string' ? target : target?.id))
        .filter(Boolean)
    )
    if (ids.size === 0) return Promise.resolve(false)

    const remaining = items.value.filter(item => !ids.has(item.id))
    if (remaining.length === items.value.length) return Promise.resolve(false)
    return mutate(() => {
      items.value.splice(0, items.value.length, ...remaining)
    })
  }

  return { items, load, save, addItem, updateItem, deleteItems }
}

/**
 * 常用信息与常用网站两个栏目的统一入口。
 * @returns {Object} 两个栏目的状态与操作方法。
 */
export function useCollections() {
  const infoStore = createCollectionStore(QUICK_INFO_STORAGE_KEY, 'items')
  const websiteStore = createCollectionStore(QUICK_WEBSITE_STORAGE_KEY, 'items')

  const quickInfos = infoStore.items
  const quickWebsites = websiteStore.items

  const loadCollections = async () => {
    await Promise.all([infoStore.load(), websiteStore.load()])
  }

  return {
    quickInfos,
    quickWebsites,
    loadCollections,
    addQuickInfo: infoStore.addItem,
    updateQuickInfo: infoStore.updateItem,
    deleteQuickInfos: infoStore.deleteItems,
    addQuickWebsite: websiteStore.addItem,
    updateQuickWebsite: websiteStore.updateItem,
    deleteQuickWebsites: websiteStore.deleteItems
  }
}
