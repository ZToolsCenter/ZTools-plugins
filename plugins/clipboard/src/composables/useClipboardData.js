import { ref } from 'vue'
import { formatTime } from '../utils/format.js'
import { PAGE_SIZE } from '../constants/index.js'
import {
  getClipboardDedupeKey,
  isImageLikeItem,
  toFileUrl
} from '../utils/imageFile.js'

/**
 * 转换 API 数据为显示格式。
 * @param {object} item 宿主返回的原始剪贴板记录。
 * @returns {object} 适配列表组件展示的记录对象。
 */
export const transformClipboardItem = (item) => {
  const baseItem = {
    id: item.id,
    type: item.type,
    hash: item.hash || null,
    time: formatTime(item.timestamp),
    timestamp: item.timestamp,
    appName: item.appName || null
  }

  if (item.type === 'text') {
    return {
      ...baseItem,
      content: item.content || item.preview || '',
      charCount: (item.content || item.preview || '').length
    }
  }

  if (item.type === 'image') {
    return {
      ...baseItem,
      content: item.imagePath ? toFileUrl(item.imagePath) : '',
      imagePath: item.imagePath,
      preview: item.preview,
      size: item.resolution
    }
  }

  if (item.type === 'file') {
    if (item.files && Array.isArray(item.files)) {
      return {
        ...baseItem,
        content: item.preview || '',
        files: item.files.map(file => ({
          name: file.name,
          path: file.path,
          isDirectory: file.isDirectory,
          exists: file.exists
        })),
        fileCount: item.files.length,
        preview: item.preview
      }
    }
    if (item.fileName) {
      return {
        ...baseItem,
        content: item.preview || '',
        files: [{
          name: item.fileName,
          path: item.filePath,
          exists: item.fileExists
        }],
        fileCount: 1,
        filePath: item.filePath
      }
    }
    return baseItem
  }

  return baseItem
}

/**
 * 检查收藏条目是否匹配搜索关键词。
 * @param {object} item 收藏条目。
 * @param {string} keyword 小写关键词。
 * @returns {boolean} 是否匹配。
 */
function matchesFavoriteKeyword(item, keyword) {
  if (!keyword) return true
  if (typeof item.remark === 'string' && item.remark.toLowerCase().includes(keyword)) return true
  if (typeof item.content === 'string' && item.content.toLowerCase().includes(keyword)) return true
  if (typeof item.preview === 'string' && item.preview.toLowerCase().includes(keyword)) return true
  if (Array.isArray(item.files)) {
    return item.files.some(file => typeof file.name === 'string' && file.name.toLowerCase().includes(keyword))
  }
  return false
}

/**
 * 管理剪贴板历史分页、分类筛选、去重展示以及从搜索结果定位上下文。
 * @param {import('vue').Ref<string>} activeTab 当前选中的分类 Tab。
 * @param {import('vue').Ref<string>} searchText 当前搜索关键词。
 * @param {import('vue').Ref<Array>} favorites 当前可见的收藏列表（已按分组过滤）。
 * @param {import('vue').Ref<{ dedupeHistory?: boolean, includeImageFilesInImageTab?: boolean } | null>} [viewPreferences] 可选视图偏好。
 * @returns {object} 列表数据状态与加载控制方法。
 */
export function useClipboardData(activeTab, searchText, favorites, viewPreferences = null) {
  const filteredData = ref([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  const expandedItems = ref(new Set())
  let generation = 0
  let nextPage = 1
  let seenDedupeKeys = new Set()

  // 切换展开/收起
  const toggleExpand = (id) => {
    if (expandedItems.value.has(id)) {
      expandedItems.value.delete(id)
    } else {
      expandedItems.value.add(id)
    }
  }

  /**
   * 对本批次记录执行展示去重，仅保留时间最新的一条。
   * @param {Array<object>} batch 待追加的已转换记录。
   * @param {boolean} dedupeEnabled 是否启用去重。
   * @returns {Array<object>} 去重后的记录。
   */
  const applyDedupe = (batch, dedupeEnabled) => {
    if (!dedupeEnabled) return batch
    const output = []
    for (const item of batch) {
      const key = getClipboardDedupeKey(item)
      if (key && seenDedupeKeys.has(key)) continue
      if (key) seenDedupeKeys.add(key)
      output.push(item)
    }
    return output
  }

  /**
   * 加载当前分类的历史。旧宿主会忽略类型参数，按实际读取的混合页数继续翻页。
   * @param {boolean} append 是否追加到当前列表。
   * @returns {Promise<void>} 当前请求结束或被新查询替代后完成。
   */
  const fetchClipboardHistory = async (append = false) => {
    if (append) {
      if (loading.value || loadingMore.value || !hasMore.value) return
      loadingMore.value = true
    } else {
      // 切换分类、关键词或刷新后，上一轮请求不得再提交数据和加载状态。
      generation++
      nextPage = 1
      seenDedupeKeys = new Set()
      hasMore.value = false
      loadingMore.value = false
      loading.value = true
      filteredData.value = []
    }

    const request = generation
    const tab = activeTab.value
    const keyword = searchText.value || undefined
    const dedupeEnabled = Boolean(viewPreferences?.value?.dedupeHistory)
    const includeImageFiles = Boolean(viewPreferences?.value?.includeImageFilesInImageTab)
    // 仅在启用“图像栏兼容图片文件”且位于图像 Tab 时，向宿主请求全量分页再按图像特征过滤。
    const queryType = tab === 'all' || (tab === 'image' && includeImageFiles) ? undefined : tab

    try {
      if (tab === 'favorite') {
        const lowerKeyword = (searchText.value || '').trim().toLowerCase()
        filteredData.value = lowerKeyword
          ? favorites.value.filter(item => matchesFavoriteKeyword(item, lowerKeyword))
          : favorites.value
        return
      }

      const items = []
      let more
      do {
        const page = nextPage
        const result = await window.ztools.clipboard.getHistory(
          page, PAGE_SIZE, keyword, queryType ? { type: queryType } : undefined
        )
        if (request !== generation) return

        const pageMatched = []
        for (const rawItem of result.items) {
          const transformed = transformClipboardItem(rawItem)
          if (tab === 'image' && includeImageFiles) {
            if (isImageLikeItem(transformed)) pageMatched.push(transformed)
          } else if (!queryType || rawItem.type === queryType) {
            pageMatched.push(transformed)
          }
        }

        items.push(...applyDedupe(pageMatched, dedupeEnabled))
        nextPage = page + 1
        more = result.items.length > 0 && page * PAGE_SIZE < result.total
      } while (more && items.length === 0)

      if (append) filteredData.value.push(...items)
      else filteredData.value = items
      hasMore.value = more
    } catch (error) {
      if (request !== generation) return
      console.error('获取剪贴板历史失败:', error)
      hasMore.value = false
    } finally {
      if (request === generation) {
        loading.value = false
        loadingMore.value = false
      }
    }
  }

  /**
   * 在「全部」无搜索历史中连续翻页定位指定记录，并多加载一页以便查看前后上下文。
   * @param {object} targetItem 需要定位的目标记录。
   * @param {number} [maxPages=40] 最大向后扫描页数，避免超大历史阻塞。
   * @returns {Promise<{ foundIndex: number, foundItem: object | null }>} 定位结果。
   */
  const locateItemInAllHistory = async (targetItem, maxPages = 40) => {
    generation++
    const request = generation
    nextPage = 1
    seenDedupeKeys = new Set()
    hasMore.value = false
    loadingMore.value = false
    loading.value = true
    filteredData.value = []

    const dedupeEnabled = Boolean(viewPreferences?.value?.dedupeHistory)
    const targetId = targetItem?.id
    const targetDedupeKey = getClipboardDedupeKey(targetItem)
    const accumulated = []
    let foundIndex = -1
    let more = false

    try {
      for (let scanned = 0; scanned < maxPages; scanned++) {
        const page = nextPage
        const result = await window.ztools.clipboard.getHistory(page, PAGE_SIZE, undefined, undefined)
        if (request !== generation) return { foundIndex: -1, foundItem: null }

        const transformed = result.items.map(transformClipboardItem)
        const deduped = applyDedupe(transformed, dedupeEnabled)
        for (const candidate of deduped) {
          accumulated.push(candidate)
          if (
            foundIndex < 0 &&
            ((targetId && candidate.id === targetId) ||
              (targetDedupeKey && getClipboardDedupeKey(candidate) === targetDedupeKey))
          ) {
            foundIndex = accumulated.length - 1
          }
        }

        nextPage = page + 1
        more = result.items.length > 0 && page * PAGE_SIZE < result.total

        if (!more) break
        // 找到目标后，再多加载一页确保目标下方也有足够的相邻记录可供查看。
        if (foundIndex >= 0 && accumulated.length - 1 >= foundIndex + Math.ceil(PAGE_SIZE / 2)) {
          break
        }
      }

      filteredData.value = accumulated
      hasMore.value = more
      return {
        foundIndex,
        foundItem: foundIndex >= 0 ? accumulated[foundIndex] : null
      }
    } catch (error) {
      if (request !== generation) return { foundIndex: -1, foundItem: null }
      console.error('定位剪贴板历史失败:', error)
      hasMore.value = false
      return { foundIndex: -1, foundItem: null }
    } finally {
      if (request === generation) {
        loading.value = false
        loadingMore.value = false
      }
    }
  }

  const loadMore = () => fetchClipboardHistory(true)

  /**
   * 回到列表顶部并从第一页重新加载。
   * @param {import('vue').Ref} clipboardListRef 列表组件或滚动容器。
   * @returns {Promise<void>} 首批记录加载完成后结束。
   */
  const reload = (clipboardListRef) => {
    if (clipboardListRef?.value) {
      const el = clipboardListRef.value.$el || clipboardListRef.value
      el.scrollTop = 0
    }
    return fetchClipboardHistory()
  }

  return {
    loading,
    loadingMore,
    hasMore,
    expandedItems,
    filteredData,
    toggleExpand,
    fetchClipboardHistory,
    locateItemInAllHistory,
    loadMore,
    reload
  }
}
