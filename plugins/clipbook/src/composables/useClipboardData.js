import { nextTick, ref } from 'vue'
import { getTextCategory } from '../utils/classifyText.js'
import { PAGE_SIZE, TEXT_CATEGORY_LABELS, TEXT_CATEGORY_PAGE_LIMIT } from '../constants/index.js'

const SEARCH_DELAY_MS = 80

/**
 * 转换API数据为显示格式
 */
const transformClipboardItem = (item) => {
  const baseItem = {
    id: item.id,
    type: item.type,
    timestamp: item.timestamp,
    appName: item.appName?.trim() || item.bundleId || null
  }

  if (item.type === 'text') {
    // 摘要仅供展示，不能用于分类、收藏或合并写回。
    if (typeof item.content !== 'string') return { ...baseItem, preview: item.preview ?? '' }
    return { ...baseItem, content: item.content, charCount: item.content.length }
  }

  if (item.type === 'image') {
    return {
      ...baseItem,
      content: item.imagePath ? 'file://' + item.imagePath : '',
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
          ...(Number.isFinite(file.size) ? { size: file.size } : {}),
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

// 普通查询和原位刷新共用宿主参数、混合页过滤和本地分类规则。
function historyQuery(tab, keyword, pins, stillCurrent) {
  const localFilter = Object.hasOwn(TEXT_CATEGORY_LABELS, tab)
  const type = localFilter ? 'text' : tab === 'all' ? undefined : tab
  const readPage = (page, size) => window.ztools.clipboard.getHistory(
    page, size, keyword || undefined, type ? { type } : undefined
  )
  const read = page => page === 1 && pins?.size ? readPinned() : readPage(page, PAGE_SIZE)
  async function readPinned() {
    const result = await readPage(1, PAGE_SIZE)
    if (!Array.isArray(result?.items) || !result.items.length || !Number.isSafeInteger(result.total) ||
        result.success === false || result.ok === false || result.error) return result

    // 只持久化置顶 ID。宿主不能按 ID 查询，用相同搜索条件找回跨页的置顶记录。
    const found = new Map()
    const collect = items => {
      for (const item of items) if (pins.has(item?.id)) found.set(item.id, item)
    }
    collect(result.items)
    const size = 200
    if (result.total > PAGE_SIZE) {
      for (let offset = 0; offset < result.total && found.size < pins.size; offset += size) {
        if (!stillCurrent()) return result
        const extra = await readPage(offset / size + 1, size)
        if (extra?.total !== result.total || extra.error || extra.ok === false || extra.success === false ||
            extra.items?.length !== Math.min(size, result.total - offset)) throw new Error('置顶记录读取失败')
        collect(extra.items)
      }
    }
    return { ...result, pinnedItems: [...pins].map(id => found.get(id)).filter(Boolean) }
  }
  const filter = (result, page) => {
    // 仅在上一页明确还有记录时才会翻页。先校验整页，再提交记录和页码。
    if (!Array.isArray(result?.items) || result.success === false || result.ok === false || result.error ||
        !Number.isSafeInteger(result.total) || result.total < (page - 1) * PAGE_SIZE + result.items.length ||
        (!result.items.length && (page > 1 || result.total > 0))) {
      throw new Error('历史记录读取失败')
    }
    const items = []
    const rows = pins?.size
      ? [...(result.pinnedItems ?? []), ...result.items.filter(item => !pins.has(item?.id))]
      : result.items
    for (const item of rows) {
      if (typeof item?.type !== 'string' || !item.type) throw new Error('历史记录读取失败')
      if (type && item.type !== type) continue
      const record = transformClipboardItem(item)
      if (pins?.has(item.id)) record.pinned = true
      if (!localFilter || getTextCategory(record).kind === tab) items.push(record)
    }
    return items
  }
  return { localFilter, read, filter }
}

const hasNextPage = (result, page) => result.items.length > 0 && page * PAGE_SIZE < result.total

// ZTools 3.3.0 在内部异常时也可能返回与真实空列表相同的第一页。
const isUnconfirmedEmpty = result => result.total === 0 && result.success !== true && result.ok !== true

/**
 * @param {import('vue').Ref<string>} activeTab
 * @param {import('vue').Ref<string>} searchText
 * @param {import('vue').Ref<Array>} favorites
 * @param {(count: number) => boolean} needsMore 渲染后是否还需补页，未提供视口时按一页估算。
 */
export function useClipboardData(activeTab, searchText, favorites, needsMore = count => count < PAGE_SIZE, pinIds) {
  const filteredData = ref([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  const pauseReason = ref('')
  const unconfirmedEmpty = ref(false)
  const expandedItems = ref(new Set())
  let generation = 0
  let nextPage = 1
  let lastTotal = 0
  let searchTimer

  // 切换展开/收起
  const toggleExpand = (id) => {
    if (expandedItems.value.has(id)) {
      expandedItems.value.delete(id)
    } else {
      expandedItems.value.add(id)
    }
  }

  // 输入一变就作废上一轮，包括尚未发出的查询和正在补页的请求。
  const cancelQuery = () => {
    clearTimeout(searchTimer)
    searchTimer = undefined
    generation++
    loading.value = false
    loadingMore.value = false
    hasMore.value = false
    pauseReason.value = ''
    unconfirmedEmpty.value = false
  }

  // 旧宿主会忽略类型参数，按实际读取的混合页数继续翻页。
  const fetchClipboardHistory = async () => {
    const request = generation
    const tab = activeTab.value
    const { localFilter, read, filter } = historyQuery(tab, searchText.value, pinIds?.value, () => request === generation)
    try {
      if (tab === 'favorite') {
        filteredData.value = favorites.value
        return
      }

      let pagesRead = 0
      do {
        const page = nextPage
        const result = await read(page)
        if (request !== generation) return

        // 先过滤旧宿主的混合页，再按文本内容筛选。每页独立提交，重试时保留前面的命中。
        const items = filter(result, page)
        if (items.length) filteredData.value.push(...items)
        unconfirmedEmpty.value = isUnconfirmedEmpty(result)
        nextPage = page + 1
        lastTotal = result.total
        hasMore.value = hasNextPage(result, page)
        if (!hasMore.value) break
        if (!localFilter) {
          if (items.length) break
          continue
        }

        // 稀疏命中也计入同一轮，避免列表和 ResizeObserver 不断启动新一轮查询。
        pagesRead++
        if (items.length) {
          await nextTick()
          if (request !== generation || !needsMore(filteredData.value.length)) return
        }
        if (pagesRead >= TEXT_CATEGORY_PAGE_LIMIT) {
          pauseReason.value = 'limit'
          break
        }
      } while (hasMore.value)
    } catch {
      // 异常和返回值可能包含关键词、正文或文件路径，界面只接收失败状态。
      if (request !== generation) return
      hasMore.value = true
      pauseReason.value = 'error'
    } finally {
      if (request === generation) {
        loading.value = false
        loadingMore.value = false
      }
    }
  }

  // 页号相对最新一条记录计算，变更前发出的追加请求可能返回重复行。
  const stopAppending = () => {
    if (!loadingMore.value) return
    generation++
    loadingMore.value = false
  }

  // 在旧列表之外读取，失败或操作状态变化时保留原记录、页码和滚动位置。
  const refreshHistory = async (isCurrent, mode, protectedIds) => {
    if (activeTab.value === 'favorite' || searchTimer !== undefined) return false
    const request = ++generation
    loading.value = false
    loadingMore.value = false
    const { localFilter, read, filter } = historyQuery(activeTab.value, searchText.value, pinIds?.value,
      () => request === generation && isCurrent())
    const items = []
    const pages = Math.max(1, nextPage - 1)
    const ids = new Set()
    let page = 0
    let more
    let pageLimit
    let result
    do {
      result = await read(++page)
      if (request !== generation || !isCurrent()) return false
      for (const item of filter(result, page)) {
        ids.add(item.id)
        items.push(item)
      }
      more = hasNextPage(result, page)
      if (!more) break

      // 空闲通知最多读一页，无法确认选区时保留旧列表，等待用户手动刷新。
      if (mode === 'auto') {
        if (!items.length || !protectedIds().every(id => ids.has(id))) return false
        break
      }
      // 重读已浏览的原始页。若选区或视口末行被挤到下一页，按新增量限定补读范围。
      if (page === 1) pageLimit = pages + Math.max(1, Math.ceil((result.total - lastTotal) / PAGE_SIZE))
      if (page < pages) continue
      if (mode === 'mutation' || page >= pageLimit || protectedIds().every(id => ids.has(id))) break
    } while (more)

    nextPage = page + 1
    lastTotal = result.total
    hasMore.value = more
    pauseReason.value = ''
    unconfirmedEmpty.value = isUnconfirmedEmpty(result)
    filteredData.value = items
    if (more && (mode === 'auto' || (localFilter && page >= TEXT_CATEGORY_PAGE_LIMIT))) {
      await nextTick()
      if (request === generation && needsMore(items.length)) pauseReason.value = 'limit'
    }
    return true
  }

  const loadMore = () => {
    if (loading.value || loadingMore.value || !hasMore.value || pauseReason.value) return
    loadingMore.value = true
    return fetchClipboardHistory()
  }

  const continueSearch = () => {
    if (unconfirmedEmpty.value || (pauseReason.value === 'error' && nextPage === 1)) return reload()
    if (!pauseReason.value) return
    pauseReason.value = ''
    return loadMore()
  }

  const beginQuery = (clipboardListRef) => {
    cancelQuery()
    nextPage = 1
    lastTotal = 0
    loading.value = true
    filteredData.value = []
    if (clipboardListRef?.value) {
      const el = clipboardListRef.value.$el || clipboardListRef.value
      el.scrollTop = 0
    }
  }

  const reload = (clipboardListRef) => {
    beginQuery(clipboardListRef)
    return fetchClipboardHistory()
  }

  const scheduleSearch = (clipboardListRef) => {
    beginQuery(clipboardListRef)
    searchTimer = setTimeout(() => {
      searchTimer = undefined
      fetchClipboardHistory()
    }, SEARCH_DELAY_MS)
  }

  return {
    loading,
    loadingMore,
    hasMore,
    pauseReason,
    unconfirmedEmpty,
    expandedItems,
    filteredData,
    toggleExpand,
    scheduleSearch,
    isSearchScheduled: () => searchTimer !== undefined,
    cancelQuery,
    stopAppending,
    refreshHistory,
    loadMore,
    continueSearch,
    reload
  }
}
