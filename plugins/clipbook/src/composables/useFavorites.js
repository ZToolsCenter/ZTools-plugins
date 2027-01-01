import { reactive, ref } from 'vue'
import { FAVORITE_STORAGE_KEY } from '../constants/index.js'
import { sameFavorite } from '../utils/favoriteIdentity.js'

const failed = result => result === false || result?.ok === false || result?.success === false || !!result?.error
const conflict = error => error?.status === 409 || error?.statusCode === 409 || error?.name === 'conflict' || error?.error === 'conflict'
const validRecord = record => record === null || (!!record && !failed(record) && Array.isArray(record.favorites))

export function useFavorites() {
  const favorites = ref([])
  let saveQueue = Promise.resolve()
  let mutationVersion = 0
  const pending = new Map()
  let confirmed = []
  let loaded = false
  let loading

  const loadFavorites = () => {
    if (loaded) return Promise.resolve(true)
    if (loading) return loading
    loading = (async () => {
      try {
        const data = await window.ztools.db.promises.get(FAVORITE_STORAGE_KEY)
        if (!validRecord(data)) throw new Error('收藏数据无效')
        favorites.value.splice(0, favorites.value.length, ...(data?.favorites ?? []))
        loaded = true
        return true
      } catch {
        console.error('加载收藏列表失败')
        return false
      }
    })().finally(() => { loading = null })
    return loading
  }

  // 将数据库中的旧记录匹配回本窗口对象，使排队的删除和排序仍以对象为目标。
  // 相同的旧收藏按出现顺序匹配；其他窗口新增的记录保留在数据库列表中。
  const reconcile = (remote, local) => {
    const available = local.map(item => ({ item, value: JSON.stringify(item), used: false }))
    return remote.map(item => {
      const value = JSON.stringify(item)
      const match = available.find(entry => !entry.used && entry.value === value)
      if (!match) return reactive(item)
      match.used = true
      return match.item
    })
  }

  const persist = async (apply, candidate) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const record = await window.ztools.db.promises.get(FAVORITE_STORAGE_KEY)
        if (!validRecord(record)) return null
        const next = reconcile(record?.favorites ?? [], confirmed)
        if (candidate) {
          let uncertain = false
          for (const existing of next) {
            const same = await sameFavorite(existing, candidate)
            if (same === true) return { status: 'duplicate', next }
            if (same === null) uncertain = true
          }
          if (uncertain) return { status: 'unavailable', next }
        }
        if (apply(next) === false) return { status: false, next }
        const result = await window.ztools.db.promises.put({
          _id: FAVORITE_STORAGE_KEY,
          _rev: record?._rev,
          favorites: JSON.parse(JSON.stringify(next))
        })
        if (conflict(result)) continue
        if (!failed(result) && (result === true || result?.ok === true || result?.success === true || result?._rev)) return { status: true, next }
        return null
      } catch (error) {
        if (conflict(error)) continue
        // 宿主错误可能包含剪贴板正文或备注。
        console.error('保存收藏列表失败')
        return null
      }
    }
    return null
  }

  // 界面即时更新，写库只在最近一次成功的列表上应用本次变更。
  const saveFavorites = (apply = () => {}, candidate = null) => {
    if (!loaded) return loadFavorites().then(ok => ok ? saveFavorites(apply, candidate) : false)
    const version = ++mutationVersion
    if (!pending.size) confirmed = favorites.value.slice()
    pending.set(version, apply)
    apply(favorites.value)

    saveQueue = saveQueue.then(async () => {
      const result = await persist(apply, candidate)
      pending.delete(version)
      if (result?.next) confirmed = result.next
      // 重放后续操作，也同步其他窗口已保存的记录。
      const restored = confirmed.slice()
      for (const later of pending.values()) later(restored)
      favorites.value.splice(0, favorites.value.length, ...restored)
      return result?.status ?? false
    })
    return saveQueue
  }

  // 编辑时只替换目标对象，保留旧版重复收藏和其他窗口的变更。
  const editFavorite = (item, metadata) => {
    const edited = reactive({ ...item, ...metadata })
    const changed = edited.content !== item.content
    return saveFavorites(list => {
      const index = list.indexOf(item)
      if (index < 0) return false
      list.splice(index, 1, edited)
    }, changed ? edited : null)
  }

  const addFavorite = (item, remark, metadata = {}) => {
    const favoriteItem = reactive({ ...item, ...metadata, remark, favoriteTime: Date.now() })
    delete favoriteItem.pinned
    return saveFavorites(list => list.unshift(favoriteItem), favoriteItem)
  }

  const deleteFavorites = async (items) => {
    const targets = new Set(items)
    if (!favorites.value.some(item => targets.has(item))) return false
    return saveFavorites(list => {
      const remaining = list.filter(item => !targets.has(item))
      list.splice(0, list.length, ...remaining)
    })
  }

  const deleteFavorite = async (index) => {
    const item = favorites.value[index]
    if (!item) return false
    return deleteFavorites([item])
  }

  const moveFavorite = async (fromIndex, toIndex) => {
    const lastIndex = favorites.value.length - 1
    if (
      !Number.isInteger(fromIndex) ||
      !Number.isInteger(toIndex) ||
      fromIndex < 0 ||
      fromIndex > lastIndex ||
      toIndex < 0 ||
      toIndex > lastIndex ||
      fromIndex === toIndex
    ) {
      return false
    }

    const moved = favorites.value[fromIndex]
    const target = favorites.value[toIndex]
    return saveFavorites(list => {
      const from = list.indexOf(moved)
      if (from < 0) return
      list.splice(from, 1)
      const anchor = list.indexOf(target)
      const to = anchor < 0 ? toIndex : anchor + (fromIndex < toIndex ? 1 : 0)
      list.splice(to, 0, moved)
    })
  }

  return {
    favorites,
    loadFavorites,
    saveFavorites,
    addFavorite,
    editFavorite,
    deleteFavorite,
    deleteFavorites,
    moveFavorite
  }
}
