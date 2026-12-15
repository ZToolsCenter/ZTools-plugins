import { ref, computed } from 'vue'
import { formatTime } from '@/utils/format'
import { filterCollectionItems } from '@/utils/collectionUtils'
import {
  PAGE_SIZE,
  QUICK_INFO_TAB,
  QUICK_WEBSITE_TAB
} from '@/constants'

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
 * @param {import('vue').Ref<Array>} quickInfos 常用信息列表
 * @param {import('vue').Ref<Array>} quickWebsites 常用网站列表
 * @param {import('vue').Ref<string>} activeInfoTag 常用信息当前标签
 * @param {import('vue').Ref<string>} activeWebsiteTag 常用网站当前标签
 */
export function useClipboardData(
  activeTab,
  searchText,
  favorites,
  quickInfos,
  quickWebsites,
  activeInfoTag,
  activeWebsiteTag
) {
  const clipboardData = ref([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const total = ref(0)
  const currentPage = ref(1)
  const hasMore = ref(true)
  const expandedItems = ref(new Set())

  const isQuickTab = computed(() =>
    activeTab.value === QUICK_INFO_TAB || activeTab.value === QUICK_WEBSITE_TAB
  )

  // 根据当前tab筛选数据
  const filteredData = computed(() => {
    if (
      isQuickTab.value ||
      activeTab.value === 'all' ||
      activeTab.value === 'favorite'
    ) {
      return clipboardData.value
    }
    return clipboardData.value.filter(item => item.type === activeTab.value)
  })

  /**
   * 把持久化的常用条目转换成列表展示数据。
   * @param {Array} items 常用条目。
   * @returns {Array} 展示用条目。
   */
  const toDisplayItems = (items) => items.map(item => ({
    ...item,
    time: formatTime(item.createdAt || Date.now()),
    charCount: String(item.content || '').length
  }))

  // 切换展开/收起
  const toggleExpand = (id) => {
    if (expandedItems.value.has(id)) {
      expandedItems.value.delete(id)
    } else {
      expandedItems.value.add(id)
    }
  }

  const isExpanded = (id) => {
    return expandedItems.value.has(id)
  }

  // 获取剪贴板历史
  const fetchClipboardHistory = async (append = false) => {
    if (append) {
      if (loadingMore.value || !hasMore.value) return
      loadingMore.value = true
    } else {
      loading.value = true
    }

    try {
      if (activeTab.value === 'favorite') {
        clipboardData.value = favorites.value
        total.value = favorites.value.length
        hasMore.value = false
        return
      }

      if (isQuickTab.value) {
        const isInfo = activeTab.value === QUICK_INFO_TAB
        const source = isInfo ? quickInfos.value : quickWebsites.value
        const activeTag = isInfo ? activeInfoTag.value : activeWebsiteTag.value
        const keywordMatched = filterCollectionItems(source, searchText.value)
        const tagMatched = activeTag
          ? keywordMatched.filter(item => (item.tags || []).includes(activeTag))
          : keywordMatched

        clipboardData.value = toDisplayItems(tagMatched)
        total.value = tagMatched.length
        hasMore.value = false
        return
      }

      const result = await window.ztools.clipboard.getHistory(
        currentPage.value,
        PAGE_SIZE,
        searchText.value || undefined
      )

      const newItems = result.items.map(transformClipboardItem)

      if (append) {
        clipboardData.value = [...clipboardData.value, ...newItems]
      } else {
        clipboardData.value = newItems
      }

      total.value = result.total
      hasMore.value = clipboardData.value.length < result.total
    } catch (error) {
      console.error('获取剪贴板历史失败:', error)
      if (!append) {
        clipboardData.value = []
      }
      hasMore.value = false
    } finally {
      loading.value = false
      loadingMore.value = false
    }
  }

  const loadMore = () => {
    if (!hasMore.value || loadingMore.value) return
    currentPage.value++
    fetchClipboardHistory(true)
  }

  const reload = (clipboardListRef) => {
    if (clipboardListRef?.value) {
      // 支持组件实例（通过 $el）和原生 DOM 元素
      const el = clipboardListRef.value.$el || clipboardListRef.value
      el.scrollTop = 0
    }
    currentPage.value = 1
    hasMore.value = true
    fetchClipboardHistory()
  }

  return {
    clipboardData,
    loading,
    loadingMore,
    total,
    hasMore,
    expandedItems,
    filteredData,
    toggleExpand,
    isExpanded,
    fetchClipboardHistory,
    loadMore,
    reload
  }
}
