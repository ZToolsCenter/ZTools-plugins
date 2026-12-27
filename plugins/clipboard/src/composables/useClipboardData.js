import { ref } from 'vue'
import { formatTime } from '../utils/format.js'
import { PAGE_SIZE } from '../constants/index.js'

/**
 * 转换API数据为显示格式
 */
const transformClipboardItem = (item) => {
  const baseItem = {
    id: item.id,
    type: item.type,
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
      content: 'file://' + item.imagePath || '',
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
 * @param {import('vue').Ref<string>} activeTab
 * @param {import('vue').Ref<string>} searchText
 * @param {import('vue').Ref<Array>} favorites
 */
export function useClipboardData(activeTab, searchText, favorites) {
  const filteredData = ref([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  const expandedItems = ref(new Set())
  let generation = 0
  let nextPage = 1

  // 切换展开/收起
  const toggleExpand = (id) => {
    if (expandedItems.value.has(id)) {
      expandedItems.value.delete(id)
    } else {
      expandedItems.value.add(id)
    }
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
      hasMore.value = false
      loadingMore.value = false
      loading.value = true
      filteredData.value = []
    }

    const request = generation
    const tab = activeTab.value
    const keyword = searchText.value || undefined
    const type = tab === 'all' ? undefined : tab
    try {
      if (tab === 'favorite') {
        filteredData.value = favorites.value
        return
      }

      const items = []
      let more
      do {
        const page = nextPage
        const result = await window.ztools.clipboard.getHistory(
          page, PAGE_SIZE, keyword, type ? { type } : undefined
        )
        if (request !== generation) return

        // 以宿主原始分页为准，跳过旧宿主返回的其他类型和空分类页。
        for (const item of result.items) {
          if (!type || item.type === type) items.push(transformClipboardItem(item))
        }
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
    loadMore,
    reload
  }
}
