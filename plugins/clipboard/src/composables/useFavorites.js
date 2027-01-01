import { ref, computed } from 'vue'
import { FAVORITE_STORAGE_KEY, FAVORITE_GROUPS_STORAGE_KEY } from '../constants/index.js'

/**
 * 生成唯一的分组 ID。
 * @returns {string} 唯一分组标识。
 */
function createGroupId() {
  return `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

/**
 * 管理收藏条目与自定义收藏分组，兼容旧版无分组字段的历史收藏数据。
 * @returns {object} 收藏列表、分组列表与增删改排序操作。
 */
export function useFavorites() {
  const favorites = ref([])
  const favoriteGroups = ref([])
  const activeGroupId = ref('all')

  let saveQueue = Promise.resolve()
  let groupSaveQueue = Promise.resolve()
  let mutationVersion = 0

  /**
   * 规范化分组列表，过滤无效条目。
   * @param {unknown} rawGroups 原始分组数组。
   * @returns {Array<{ id: string, name: string }>} 有效分组列表。
   */
  const normalizeGroups = (rawGroups) => {
    if (!Array.isArray(rawGroups)) return []
    return rawGroups
      .filter(group => group && typeof group.id === 'string' && typeof group.name === 'string' && group.name.trim())
      .map(group => ({ id: group.id, name: group.name.trim() }))
  }

  const groupIdSet = computed(() => new Set(favoriteGroups.value.map(group => group.id)))

  /**
   * 计算各分组下的收藏数量（未归类或分组已删除的归入 ungrouped）。
   */
  const groupCounts = computed(() => {
    const counts = { ungrouped: 0 }
    for (const group of favoriteGroups.value) {
      counts[group.id] = 0
    }
    for (const item of favorites.value) {
      const gid = item.groupId && groupIdSet.value.has(item.groupId) ? item.groupId : 'ungrouped'
      counts[gid] = (counts[gid] || 0) + 1
    }
    return counts
  })

  /**
   * 根据当前选中的分组返回可见收藏列表。
   */
  const visibleFavorites = computed(() => {
    if (activeGroupId.value === 'all') return favorites.value
    if (activeGroupId.value === 'ungrouped') {
      return favorites.value.filter(item => !item.groupId || !groupIdSet.value.has(item.groupId))
    }
    return favorites.value.filter(item => item.groupId === activeGroupId.value)
  })

  const loadFavorites = async () => {
    try {
      const [favData, groupData] = await Promise.all([
        window.ztools.db.promises.get(FAVORITE_STORAGE_KEY),
        window.ztools.db.promises.get(FAVORITE_GROUPS_STORAGE_KEY)
      ])
      if (favData && Array.isArray(favData.favorites)) {
        favorites.value = favData.favorites
      }
      if (groupData && Array.isArray(groupData.groups)) {
        favoriteGroups.value = normalizeGroups(groupData.groups)
      }
    } catch (error) {
      console.error('加载收藏列表失败:', error)
    }
  }

  const saveFavorites = async () => {
    const snapshot = JSON.parse(JSON.stringify(favorites.value))
    const saveOperation = saveQueue.then(async () => {
      const record = await window.ztools.db.promises.get(FAVORITE_STORAGE_KEY)
      await window.ztools.db.promises.put({
        _id: FAVORITE_STORAGE_KEY,
        _rev: record?._rev,
        favorites: snapshot
      })
    })

    // 某次写入失败时继续放行后续写入。
    saveQueue = saveOperation.catch(() => {})

    try {
      await saveOperation
      return true
    } catch (error) {
      console.error('保存收藏列表失败:', error)
      return false
    }
  }

  const saveFavoriteGroups = async () => {
    const snapshot = JSON.parse(JSON.stringify(favoriteGroups.value))
    const saveOperation = groupSaveQueue.then(async () => {
      const record = await window.ztools.db.promises.get(FAVORITE_GROUPS_STORAGE_KEY)
      await window.ztools.db.promises.put({
        _id: FAVORITE_GROUPS_STORAGE_KEY,
        _rev: record?._rev,
        groups: snapshot
      })
    })

    groupSaveQueue = saveOperation.catch(() => {})

    try {
      await saveOperation
      return true
    } catch (error) {
      console.error('保存收藏分组失败:', error)
      return false
    }
  }

  /**
   * 新增收藏，支持附带备注和分组 ID。
   * @param {object} item 剪贴板记录。
   * @param {string} remark 备注文本。
   * @param {string | null} [groupId] 所属分组 ID，空值表示未分组。
   * @returns {Promise<void>} 持久化完成后结束。
   */
  const addFavorite = async (item, remark = '', groupId = null) => {
    const validGroupId = groupId && groupIdSet.value.has(groupId) ? groupId : null
    const favoriteItem = {
      ...item,
      remark,
      groupId: validGroupId,
      favoriteTime: Date.now()
    }
    favorites.value.unshift(favoriteItem)
    mutationVersion++
    await saveFavorites()
  }

  /**
   * 编辑已有收藏的备注与所属分组。
   * @param {object} targetItem 要编辑的收藏对象引用。
   * @param {{ remark?: string, groupId?: string | null }} patch 更新字段。
   * @returns {Promise<boolean>} 保存是否成功。
   */
  const updateFavorite = async (targetItem, { remark, groupId }) => {
    const index = favorites.value.indexOf(targetItem)
    if (index < 0) return false

    const validGroupId = groupId && groupIdSet.value.has(groupId) ? groupId : null
    const previous = { ...favorites.value[index] }
    favorites.value[index] = {
      ...favorites.value[index],
      remark: typeof remark === 'string' ? remark.trim() : favorites.value[index].remark,
      groupId: validGroupId
    }
    const currentVersion = ++mutationVersion
    const saved = await saveFavorites()
    if (!saved && mutationVersion === currentVersion) {
      favorites.value[index] = previous
    }
    return saved
  }

  /**
   * 新建收藏分组；若同名分组已存在则直接返回该分组。
   * @param {string} name 分组名称。
   * @returns {Promise<{ id: string, name: string } | null>} 新建或命中的分组。
   */
  const createGroup = async (name) => {
    const trimmed = typeof name === 'string' ? name.trim() : ''
    if (!trimmed) return null

    const existing = favoriteGroups.value.find(group => group.name === trimmed)
    if (existing) return existing

    const group = { id: createGroupId(), name: trimmed }
    favoriteGroups.value.push(group)
    await saveFavoriteGroups()
    return group
  }

  /**
   * 重命名收藏分组。
   * @param {string} id 分组 ID。
   * @param {string} name 新分组名称。
   * @returns {Promise<boolean>} 是否重命名成功。
   */
  const renameGroup = async (id, name) => {
    const trimmed = typeof name === 'string' ? name.trim() : ''
    if (!trimmed) return false
    const group = favoriteGroups.value.find(item => item.id === id)
    if (!group || group.name === trimmed) return false
    if (favoriteGroups.value.some(item => item.id !== id && item.name === trimmed)) {
      return false
    }

    const previousName = group.name
    group.name = trimmed
    const saved = await saveFavoriteGroups()
    if (!saved) {
      group.name = previousName
    }
    return saved
  }

  /**
   * 删除收藏分组，并将原属该分组的收藏安全保留到「未分组」。
   * @param {string} id 要删除的分组 ID。
   * @returns {Promise<boolean>} 是否删除成功。
   */
  const deleteGroup = async (id) => {
    const index = favoriteGroups.value.findIndex(item => item.id === id)
    if (index < 0) return false

    favoriteGroups.value.splice(index, 1)
    if (activeGroupId.value === id) {
      activeGroupId.value = 'all'
    }

    let touchedFavorites = false
    for (const item of favorites.value) {
      if (item.groupId === id) {
        item.groupId = null
        touchedFavorites = true
      }
    }

    const savedGroups = await saveFavoriteGroups()
    if (touchedFavorites) {
      mutationVersion++
      await saveFavorites()
    }
    return savedGroups
  }

  const deleteFavorites = async (items) => {
    const targets = new Set(items)
    const previousItems = favorites.value.slice()
    const remainingItems = favorites.value.filter(item => !targets.has(item))
    if (remainingItems.length === favorites.value.length) return false

    favorites.value.splice(0, favorites.value.length, ...remainingItems)
    const currentVersion = ++mutationVersion
    const saved = await saveFavorites()

    if (!saved && mutationVersion === currentVersion) {
      favorites.value.splice(0, favorites.value.length, ...previousItems)
    }

    return saved
  }

  /**
   * 按当前可见列表下标或条目对象删除单条收藏。
   * @param {number | object} indexOrItem 可见列表下标或收藏对象。
   * @param {Array<object>} [sourceList] 可选：当前渲染的列表，用于下标映射。
   * @returns {Promise<boolean>} 删除是否成功。
   */
  const deleteFavorite = async (indexOrItem, sourceList = favorites.value) => {
    const item = typeof indexOrItem === 'number' ? sourceList[indexOrItem] : indexOrItem
    if (!item) return false
    return deleteFavorites([item])
  }

  /**
   * 拖拽重排收藏顺序，支持在分组过滤视图下映射回全局 favorites 数组。
   * @param {number} fromIndex 源位置（当前可见列表或总列表下标）。
   * @param {number} toIndex 目标位置（当前可见列表或总列表下标）。
   * @param {Array<object>} [visibleList] 可选：当前展示的收藏子集。
   * @returns {Promise<boolean>} 排序保存是否成功。
   */
  const moveFavorite = async (fromIndex, toIndex, visibleList = favorites.value) => {
    const list = Array.isArray(visibleList) ? visibleList : favorites.value
    const lastVisibleIndex = list.length - 1
    if (
      !Number.isInteger(fromIndex) ||
      !Number.isInteger(toIndex) ||
      fromIndex < 0 ||
      fromIndex > lastVisibleIndex ||
      toIndex < 0 ||
      toIndex > lastVisibleIndex ||
      fromIndex === toIndex
    ) {
      return false
    }

    const fromItem = list[fromIndex]
    const toItem = list[toIndex]
    const actualFrom = favorites.value.indexOf(fromItem)
    const actualTo = favorites.value.indexOf(toItem)
    if (actualFrom < 0 || actualTo < 0 || actualFrom === actualTo) {
      return false
    }

    const previousOrder = favorites.value.slice()
    const [movedItem] = favorites.value.splice(actualFrom, 1)
    favorites.value.splice(actualTo, 0, movedItem)
    const currentVersion = ++mutationVersion
    const saved = await saveFavorites()

    if (!saved && mutationVersion === currentVersion) {
      favorites.value.splice(0, favorites.value.length, ...previousOrder)
    }

    return saved
  }

  return {
    favorites,
    favoriteGroups,
    activeGroupId,
    groupCounts,
    visibleFavorites,
    loadFavorites,
    saveFavorites,
    addFavorite,
    updateFavorite,
    createGroup,
    renameGroup,
    deleteGroup,
    deleteFavorite,
    deleteFavorites,
    moveFavorite
  }
}
