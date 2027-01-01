<script setup>
import { nextTick, ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useAppearance } from '@/composables/useAppearance'
import { useFavorites } from '@/composables/useFavorites'
import { useClipboardData } from '@/composables/useClipboardData'
import { useClipboardChanges } from '@/composables/useClipboardChanges'
import { useClipboardActions } from '@/composables/useClipboardActions'
import { useHistoryCleanup } from '@/composables/useHistoryCleanup'
import { useSearchInput } from '@/composables/useSearchInput'
import { isCompositionKey, useSelection } from '@/composables/useSelection'
import { useViewPreferences } from '@/composables/useViewPreferences'
import { provideRecordClock } from '@/composables/useRecordTime'
import { useContextMenu } from '@/composables/useContextMenu'
import { useFavoriteDialog } from '@/composables/useFavoriteDialog'
import { supportsMultiSelectClipboard } from '@/utils/appVersion'
import { hasNativeTextSelection } from '@/utils/nativeCopy'
import TabBar from '@/components/TabBar.vue'
import ClipboardList from '@/components/ClipboardList.vue'
import SplitHandle from '@/components/SplitHandle.vue'
import RecordPreview from '@/components/RecordPreview.vue'
import SideBar from '@/components/SideBar.vue'
import ContextMenu from '@/components/ContextMenu.vue'
import FavoriteDialog from '@/components/FavoriteDialog.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SettingsDialog from '@/components/SettingsDialog.vue'
import CleanupDialog from '@/components/CleanupDialog.vue'

// ---- 状态 ----
const activeTab = ref('all')
const searchText = ref('')
const actionPreferences = ref(null)
const showSettings = ref(false)
const settingsError = ref('')
const appRoot = ref(null)
const showPreview = ref(false)
const historyPreferences = window.clipbookHistoryPreferences
const pins = ref(new Set())
const motion = ref('system')
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
const reducedMotion = ref(motionQuery.matches)
function syncMotion() {
  reducedMotion.value = motionQuery.matches
}
const effectiveMotion = computed(() => {
  if (motion.value !== 'system') return motion.value
  return reducedMotion.value ? 'off' : 'standard'
})
const { startClock, stopClock } = provideRecordClock()
const dragPercent = ref(null)
const {
  layout, narrow, split, splitPercent, hoverPreview, layoutError,
  resize, loadLayout, chooseLayout, chooseHoverPreview, chooseSplitPercent
} = useViewPreferences(window.clipbookViewPreferences)
const { theme, tabs, colors, error: appearanceError, loadAppearance, chooseTheme, reorder } =
  useAppearance(window.clipbookViewPreferences)
const layoutNotice = computed(() => appearanceError.value || layoutError.value ||
  (narrow.value && layout.value === 'split' ? '窗口较窄，已暂用单列' : ''))
let appResizeObserver
let pluginActive = true
let disposed = false
let favoritesLoaded = false
let awaitingFirstEnter = true
let composing = false

const getCurrentAppVersion = () => {
  try {
    return window.ztools.getAppVersion()
  } catch {
    console.error('获取 ZTools 版本失败')
    return ''
  }
}

const appVersion = ref(getCurrentAppVersion())
const supportsMultiSelect = computed(() => supportsMultiSelectClipboard(appVersion.value))
let lastUpgradeNoticeTime = 0

const showMultiSelectUpgradeNotice = () => {
  const now = Date.now()
  if (now - lastUpgradeNoticeTime < 2000) return
  lastUpgradeNoticeTime = now

  const currentVersion = appVersion.value ? `（当前版本 ${appVersion.value}）` : ''
  const message = `多选复制需要 ZTools 3.0.2 或 3.0.2-beta.x 及更高版本${currentVersion}，请升级后使用。`

  if (typeof window.ztools.showToast === 'function') {
    window.ztools.showToast(message, { type: 'warning', duration: 4500 })
  } else if (typeof window.ztools.showNotification === 'function') {
    window.ztools.showNotification(message)
  } else {
    console.warn('多选复制需要升级 ZTools')
  }
}

// ---- Composables ----
const {
  favorites, loadFavorites, addFavorite, editFavorite, deleteFavorites, moveFavorite
} = useFavorites()

const {
  loading, loadingMore, hasMore, pauseReason, unconfirmedEmpty, expandedItems, filteredData: historyRows,
  toggleExpand, scheduleSearch, isSearchScheduled, cancelQuery, stopAppending, loadMore, continueSearch, reload, refreshHistory
} = useClipboardData(activeTab, searchText, favorites, () => clipboardListRef.value?.needsMore(), pins)

const group = ref('')
const tag = ref('')
const templatesOnly = ref(false)
const groups = computed(() => [...new Set(favorites.value.map(r => r.group).filter(Boolean))])
const tags = computed(() => [...new Set(favorites.value.flatMap(r => r.tags || []))])
watch(groups, names => { if (group.value && !names.includes(group.value)) group.value = '' })
watch(tags, names => { if (!names.includes(tag.value)) tag.value = '' })
const filteredData = computed(() => {
  if (activeTab.value !== 'favorite') return historyRows.value
  const query = searchText.value.trim().toLowerCase()
  return favorites.value.filter(r => (!templatesOnly.value || r.template) &&
    (group.value === '' || (r.group || null) === group.value) &&
    (!tag.value || r.tags?.includes(tag.value)) &&
    (!query || [r.remark, r.content, r.group, ...(r.tags || []), ...(r.files || []).map(f => f.name)]
      .some(str => str?.toLowerCase().includes(query))))
})
const separator = ref('\n')
const templateBody = ref('')
const feedback = ref('')
const undoItem = ref(null)
let feedbackTimer
function notify(message, item = null) {
  if (!pluginActive || disposed) return
  clearTimeout(feedbackTimer)
  feedback.value = message
  undoItem.value = item
  feedbackTimer = setTimeout(clearFeedback, 4200)
}
function clearFeedback() {
  clearTimeout(feedbackTimer)
  feedback.value = ''
  undoItem.value = null
}
async function quickSave(item) {
  if (!item || activeTab.value === 'favorite') return
  if (item.type === 'text' && typeof item.content !== 'string') return notify('仅有摘要，无法收藏')
  const favoriteId = crypto.randomUUID()
  const result = await addFavorite(item, '', { favoriteId })
  if (result === true) notify('已加入收藏', favorites.value.find(r => r.favoriteId === favoriteId))
  else notify(result === 'duplicate' ? '该内容已收藏' : result === 'unavailable' ? '无法核对内容，请检查文件' : '收藏保存失败')
}
async function undoFavorite() {
  const item = favorites.value.find(r => r.favoriteId === undoItem.value?.favoriteId)
  clearFeedback()
  notify(item && await deleteFavorites([item]) ? '已撤销收藏' : '撤销失败，请检查收藏')
}
function newTemplate() {
  templateBody.value = ''
  openFavoriteDialog({ type: 'text', id: 'template-' + crypto.randomUUID() }, 'create')
}
function editEntry(item) {
  templateBody.value = item.content ?? ''
  openFavoriteDialog(item, 'edit')
}
function saveEntry(item, remark) {
  const d = favoriteDialog.value
  const meta = { group: d.group, tags: [...new Set(d.tags.split(/[,，]/).map(s => s.trim()).filter(Boolean))], template: d.template }
  if (d.editing) {
    if (item.template && item.type === 'text') {
      if (!templateBody.value.trim()) return false
      meta.content = templateBody.value
      meta.charCount = templateBody.value.length
    }
    return editFavorite(item, { ...meta, remark })
  }
  if (d.creating && !templateBody.value.trim()) return false
  return addFavorite(d.creating ? { ...item, content: templateBody.value } : item, remark, meta)
}
function pinItem(item) {
  if (!item || activeTab.value === 'favorite') return
  contextMenu.value.item = item
  togglePin()
}

const { write, deleteHistory, actionError, resetActionNotice } = useClipboardActions(window.ztools.clipboard)

// 将当前选择写入剪贴板
const writeClipboardItems = async (items, shouldPaste = true) => {
  if (!pluginActive || loading.value || !items.length) return
  const visible = new Set(filteredData.value)
  if (writeBlocked.value || items.some(item => !visible.has(item))) {
    window.ztools.showToast?.(historyDirty.value ? '历史已变更，请先刷新。' : '记录已失效，请重新选择。', { type: 'warning' })
    return
  }
  if (items.length > 1 && !supportsMultiSelect.value) {
    showMultiSelectUpgradeNotice()
    return
  }

  await write(items, { fromFavorites: activeTab.value === 'favorite', shouldPaste, separator: separator.value })
}

const showDeleteConfirm = ref(false)
const deleteTargetItems = ref([])
const deleteFromFavorites = ref(false)

const handleDeleteSelected = (items) => {
  deleteTargetItems.value = items.slice()
  deleteFromFavorites.value = activeTab.value === 'favorite'
  showDeleteConfirm.value = true
}

const {
  activeIndex, selectedItems, selectedItemSet, selectedCount, selectionInvalid, clipboardListRef, resetSelection,
  handleItemClick, handleContextSelection, handleDoubleClick,
  handleKeydown, handleToggleClick, copySelected, pasteSelected
} = useSelection(filteredData, tabs, activeTab, writeClipboardItems, handleDeleteSelected, actionPreferences)

const activeRecord = computed(() => filteredData.value[activeIndex.value])
const selectionLabel = computed(() => {
  if (selectedCount.value !== 1) return ''
  const item = selectedItems.value[0]
  if (item.type === 'text') return (item.content ?? item.preview ?? '').slice(0, 48).trim() || '文本'
  if (item.type === 'file') return item.files?.[0]?.name || '文件'
  return item.remark || '图像'
})
const hoveredRecord = ref(null)
const previewRecord = computed(() => hoveredRecord.value ?? activeRecord.value)

function clearHover() {
  hoveredRecord.value = null
}

function previewOnHover(item) {
  if (!item) return clearHover()
  if (!pluginActive || isAnyModalOpen.value || contextMenu.value.show || hoveredRecord.value === item) return
  // 保留在预览区拖选的文字，避免鼠标经过列表时使原生复制失效。
  if (!hasNativeTextSelection()) hoveredRecord.value = item
}

let closingPreview
watch([split, activeRecord], () => {
  closingPreview?.finish()
  showPreview.value = false
})

// 先解除原生模态和焦点约束，淡出期间仅保留画面。布局切换和退出插件立即卸载。
function leavePreview(surface, done) {
  if (!surface.open || split.value || !pluginActive) return done()
  surface.close()
  surface.inert = true
  surface.setAttribute('aria-hidden', 'true')
  const fade = surface.getAnimations().find(animation => animation.transitionProperty === 'opacity')
  if (!fade) return done()
  closingPreview = fade
  const finish = () => {
    if (closingPreview === fade) closingPreview = null
    done()
  }
  fade.finished.then(finish, finish)
}

watch(selectedCount, (count, previousCount = 0) => {
  if (count > 1 && previousCount <= 1 && !supportsMultiSelect.value) {
    showMultiSelectUpgradeNotice()
  }
})

const { contextMenu, showContextMenu, hideContextMenu } = useContextMenu()
const canFavorite = computed(() => {
  const item = contextMenu.value.item
  return item?.type === 'text' ? typeof item.content === 'string' : ['image', 'file'].includes(item?.type)
})
const { favoriteDialog, openFavoriteDialog, confirmFavorite, cancelFavoriteDialog } = useFavoriteDialog()

// ---- 事件处理 ----
const handleContextMenu = (event, item, index) => {
  handleContextSelection(index)
  showContextMenu(event, item, activeTab.value)
}

const handleDeleteItem = () => {
  deleteTargetItems.value = [contextMenu.value.item]
  deleteFromFavorites.value = false
  hideContextMenu()
  showDeleteConfirm.value = true
}

const handleDeleteConfirm = async () => {
  showDeleteConfirm.value = false
  const targets = deleteTargetItems.value
  const fromFavorites = deleteFromFavorites.value
  deleteTargetItems.value = []
  deleteFromFavorites.value = false
  if (!targets.length) return

  if (fromFavorites) {
    await deleteFavorites(targets)
    if (activeTab.value === 'favorite') doReload()
  } else {
    await changes.mutate(() => deleteHistory(targets))
  }
}

const handleDeleteCancel = () => {
  showDeleteConfirm.value = false
  deleteTargetItems.value = []
  deleteFromFavorites.value = false
}

const handleOpenFavoriteDialog = () => {
  openFavoriteDialog(contextMenu.value.item)
  hideContextMenu()
}

const handleDeleteFavorite = async (index) => {
  await deleteFavorites([filteredData.value[index]])
  if (activeTab.value === 'favorite') {
    reload()
  }
}

/**
 * 保存收藏排序，尺寸检测随列表重排更新。
 * @param {{ fromIndex: number, toIndex: number }} indices 收藏的原位置和目标位置。
 * @returns {Promise<void>} 收藏排序处理完成后结束的 Promise。
 */
const handleReorderFavorite = async ({ fromIndex, toIndex }) => {
  await moveFavorite(favorites.value.indexOf(filteredData.value[fromIndex]), favorites.value.indexOf(filteredData.value[toIndex]))
}

const deleteConfirmTitle = computed(() =>
  deleteFromFavorites.value ? '删除收藏' : '删除记录'
)

const deleteConfirmMessage = computed(() => {
  const count = deleteTargetItems.value.length
  if (deleteFromFavorites.value) {
    return count > 1
      ? `确定要删除选中的 ${count} 条收藏吗？`
      : '确定要删除这条收藏吗？'
  }
  return count > 1
    ? `确定要删除选中的 ${count} 条剪贴板记录吗？`
    : '确定要删除这条剪贴板记录吗？'
})

function loadHistoryPreferences() {
  if (!historyPreferences) return
  try {
    pins.value = new Set(historyPreferences.readPins())
    motion.value = historyPreferences.readMotion()
  } catch {
    settingsError.value = '置顶或动画设置读取失败。'
  }
}

function togglePin() {
  const item = contextMenu.value.item
  hideContextMenu()
  try {
    pins.value = new Set(historyPreferences.togglePin(item.id))
    doReload()
    cleanup.schedule()
  } catch {
    window.ztools.showToast?.('置顶设置保存失败，请重试。', { type: 'warning' })
  }
}

function chooseMotion(next) {
  try {
    motion.value = historyPreferences.saveMotion(next)
    settingsError.value = ''
  } catch {
    settingsError.value = '动画设置保存失败，请重试。'
  }
}

/**
 * 从插件存储同步设置，读取失败时保留上一次可用的设置。
 * @returns {void} 无返回值。
 */
const loadActionPreferences = () => {
  try {
    actionPreferences.value = window.clipbookActionPreferences.read()
  } catch {
    console.error('读取剪贴簿设置失败')
    settingsError.value = '无法读取剪贴簿设置。'
  }
}

/**
 * 打开设置前读取最新偏好，兼容从其他插件窗口修改设置。
 * @returns {void} 无返回值。
 */
const openSettings = () => {
  hideContextMenu()
  settingsError.value = ''
  loadActionPreferences()
  loadAppearance()
  loadLayout({ keepUnsaved: true })
  cleanup.loadRules()
  loadHistoryPreferences()
  showSettings.value = true
}

/**
 * 保存并立即应用单个触发方式的偏好。
 * @param {'doubleClick' | 'enter'} trigger 设置的触发方式。
 * @param {'copy' | 'paste'} action 选择的动作。
 * @returns {void} 无返回值。
 */
const saveActionPreference = (trigger, action) => {
  settingsError.value = ''
  try {
    actionPreferences.value = window.clipbookActionPreferences.save(trigger, action)
  } catch {
    console.error('保存剪贴簿设置失败')
    settingsError.value = '设置保存失败，请重试。'
  }
}

/**
 * 跳转宿主的全局快捷键编辑器，并预选剪贴簿指令。
 * @returns {void} 无返回值。
 */
const openHotkeySetting = () => {
  try {
    if (window.ztools.redirectHotKeySetting?.('clipbook/剪贴簿')) {
      showSettings.value = false
      return
    }
  } catch {
    console.error('打开全局快捷键设置失败')
  }
  settingsError.value = '无法直接打开。请在 ZTools 设置的「快捷键」中选择剪贴簿。'
}

const doReload = () => {
  if (!pluginActive) return
  changes.reset()
  resetSelection()
  hideContextMenu()
  reload(clipboardListRef)
}

/**
 * 关闭设置后把键盘交回剪贴簿搜索框。
 * @returns {void} 无返回值。
 */
const closeSettings = () => {
  showSettings.value = false
  focusSearchInput()
}

const handlePluginEnter = () => {
  if (disposed) return
  const firstEnter = awaitingFirstEnter
  awaitingFirstEnter = false
  pluginActive = true
  startClock()
  loadActionPreferences()
  loadAppearance()
  loadLayout()
  loadHistoryPreferences()
  cleanup.loadRules()
  cleanup.schedule()
  // 首次进入可能在读取收藏期间回放，由挂载流程统一完成首次查询与聚焦。
  if (!favoritesLoaded) return
  if (firstEnter) return focusSearchInput()
  if (searchText.value) searchText.value = ''
  else if (historyDirty.value && filteredData.value.length) changes.refreshNow()
  else if (!loading.value) doReload()
  focusSearchInput({ clear: true })
}

const handlePluginOut = () => {
  if (disposed) return
  awaitingFirstEnter = false
  pluginActive = false
  stopClock()
  closingPreview?.finish()
  cancelFocus()
  resetActionNotice()
  changes.reset(historyDirty.value)
  endComposition()
  cancelQuery()
  showSettings.value = false
  showPreview.value = false
  clearHover()
  cleanup.dismiss()
  clearFeedback()
}

async function registerHostEvent(register) {
  try {
    await register()
  } catch {
    console.error('注册插件事件失败')
  }
}

// ---- 监听 & 生命周期 ----
watch([activeTab, searchText], resetActionNotice, { flush: 'sync' })
const tabSlide = ref('')
let pendingSlide = ''
watch(activeTab, (next, previous) => {
  const index = key => tabs.value.findIndex(tab => tab.key === key)
  pendingSlide = index(next) > index(previous) ? 'forward' : 'backward'
  tabSlide.value = ''
  doReload()
}, { flush: 'sync' })

// 等首批数据抵达再滑入，避免在慢查询的加载提示上提前播完动画。
watch([activeTab, loading, () => filteredData.value.length], () => {
  if (!pendingSlide || (loading.value && !filteredData.value.length)) return
  if (effectiveMotion.value !== 'off') {
    tabSlide.value = pendingSlide
  }
  pendingSlide = ''
})
watch(searchText, keyword => {
  pendingSlide = ''
  tabSlide.value = ''
  if (!keyword) return doReload()
  changes.reset()
  resetSelection()
  hideContextMenu()
  // 收藏在本地即时过滤。
  if (activeTab.value !== 'favorite') scheduleSearch(clipboardListRef)
}, { flush: 'sync' })

const startComposition = () => { composing = true }
const endComposition = () => { composing = false }

// 当对话框打开时，阻止全局键盘快捷键（如 Enter 粘贴）
const isAnyModalOpen = computed(() =>
  showPreview.value || showSettings.value || showDeleteConfirm.value || !!cleanupRequest.value || favoriteDialog.value.show
)
const { focusSearchInput, cancelFocus } = useSearchInput(window.ztools, searchText, {
  isActive: () => pluginActive,
  isModalOpen: () => isAnyModalOpen.value
})

const changes = useClipboardChanges({
  isActive: () => pluginActive && activeTab.value !== 'favorite',
  isSearchScheduled,
  canAutoRefresh: () => !searchText.value && !composing && !loading.value && !loadingMore.value &&
    !pauseReason.value && selectedCount.value <= 1 && !selectionInvalid.value &&
    !isAnyModalOpen.value && !contextMenu.value.show && !(split.value && previewRecord.value) &&
    !hasNativeTextSelection() && clipboardListRef.value?.$el.scrollTop === 0,
  refresh: (isCurrent, mode) => refreshHistory(
    () => isCurrent() && !isAnyModalOpen.value && !contextMenu.value.show, mode, () => {
      const ids = selectedItems.value.map(item => item.id)
      const last = clipboardListRef.value?.lastVisibleId()
      if (last != null) ids.push(last)
      return ids
    }
  )
})
const historyDirty = computed(() => activeTab.value !== 'favorite' && changes.dirty.value)
const cleanup = useHistoryCleanup({
  host: window.ztools, preferences: historyPreferences, favorites, pins, changes,
  paused: () => pluginActive && (isAnyModalOpen.value || contextMenu.value.show)
})
const { request: cleanupRequest, snapshot, rules, busy: cleanupBusy, error: cleanupError, backgroundError } = cleanup
watch([split, hoverPreview, activeRecord, filteredData, searchText, isAnyModalOpen, () => contextMenu.value.show], clearHover)
watch(() => favorites.value.length, cleanup.schedule)
watch(historyDirty, dirty => { if (dirty) stopAppending() }, { flush: 'sync' })
const writeBlocked = computed(() => historyDirty.value || selectionInvalid.value)
const historyNotice = computed(() => {
  if (historyDirty.value) return changes.notice.value
  return selectionInvalid.value && filteredData.value.length ? '记录已失效，请重新选择' : ''
})

const handleGlobalKeydown = (event) => {
  if (!pluginActive || composing || isCompositionKey(event)) return
  clearHover()
  if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey &&
      !event.target?.closest?.('button, input, textarea, select, [contenteditable]') &&
      !split.value && activeRecord.value && (showPreview.value || !isAnyModalOpen.value)) {
    event.preventDefault()
    if (!event.repeat) showPreview.value = !showPreview.value
    return
  }
  if (isAnyModalOpen.value || event.target?.closest?.('input:not([type=checkbox]), textarea, select, [contenteditable]')) return
  const key = event.key.toLowerCase()
  if (key === 'escape' && contextMenu.value.show) return hideContextMenu()
  if (key === 'escape' && selectedCount.value <= 1 && searchText.value) {
    event.preventDefault()
    searchText.value = ''
    return focusSearchInput({ clear: true })
  }
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && /^[dpk1-7]$/.test(key)) {
    event.preventDefault()
    if (event.repeat) return
    if (key === 'k') return openSettings()
    if (key === 'p') return pinItem(activeRecord.value)
    if (key === 'd') return quickSave(activeRecord.value)
    activeTab.value = tabs.value[Number(key) - 1].key
    return
  }

  if (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'f'
  ) {
    event.preventDefault()
    if (!event.repeat) focusSearchInput()
    return
  }

  handleKeydown(event)
}

onMounted(async () => {
  motionQuery.addEventListener('change', syncMotion)
  startClock()
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('compositionstart', startComposition)
  window.addEventListener('compositionend', endComposition)
  window.addEventListener('blur', endComposition)
  window.addEventListener('blur', clearHover)
  window.addEventListener('click', hideContextMenu)
  resize(appRoot.value.clientWidth)
  appResizeObserver = new ResizeObserver(([entry]) => resize(entry.contentRect.width))
  appResizeObserver.observe(appRoot.value)
  loadAppearance()
  loadLayout()
  loadHistoryPreferences()

  // 优先加载动作偏好，使首条记录出现时双击和回车已按用户设置运行。
  loadActionPreferences()
  // 先接收进出事件，避免等待数据库或搜索框注册时漏掉退出。
  registerHostEvent(() => window.ztools.onPluginOut(handlePluginOut))
  registerHostEvent(() => window.ztools.onPluginEnter(handlePluginEnter))
  const favoritesReady = await loadFavorites()
  if (disposed) return
  if (!favoritesReady) window.ztools.showToast?.('收藏加载失败，新增收藏时将重新读取。', { type: 'warning' })
  favoritesLoaded = true
  cleanup.start()
  registerHostEvent(() => window.ztools.clipboard.onChange(() => {
    if (disposed) return
    cleanup.schedule()
    if (activeTab.value !== 'favorite') changes.onChange()
  }))
  if (!pluginActive) return
  reload()
  focusSearchInput({ waitForEnter: awaitingFirstEnter })
})

onUnmounted(() => {
  motionQuery.removeEventListener('change', syncMotion)
  clearFeedback()
  disposed = true
  pluginActive = false
  cancelFocus()
  resetActionNotice()
  changes.reset()
  cleanup.stop()
  cancelQuery()
  appResizeObserver?.disconnect()
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('compositionstart', startComposition)
  window.removeEventListener('compositionend', endComposition)
  window.removeEventListener('blur', endComposition)
  window.removeEventListener('blur', clearHover)
  window.removeEventListener('click', hideContextMenu)
})
</script>

<template>
  <div ref="appRoot" class="clipboard-app" :data-motion="effectiveMotion" :style="colors" :data-theme="theme">
    <TabBar
      :tabs="tabs"
      @reorder="reorder"
      :active-tab="activeTab"
      :favorite-count="favorites.length"
      :layout="layout"
      :narrow="narrow"
      @choose-layout="chooseLayout"
      @update:active-tab="activeTab = $event"
    />
    <p v-if="layoutNotice" class="layout-notice" role="status">{{ layoutNotice }}</p>
    <div class="collection" v-if="activeTab === 'favorite'">
      <select v-model="group" aria-label="筛选分组"><option value="">全部分组</option><option :value="null">未分组</option><option v-for="name in groups" :key="name">{{ name }}</option></select>
      <select v-model="tag" aria-label="筛选标签"><option value="">全部标签</option><option v-for="name in tags" :key="name">{{ name }}</option></select>
      <button :aria-pressed="templatesOnly" @click="templatesOnly = !templatesOnly">快捷模板</button>
      <button @click="newTemplate">＋ 新建模板</button>
    </div>
    <main class="main-content" :data-slide="tabSlide || null"
      :style="split ? { '--list-width': `${dragPercent ?? splitPercent}%` } : null">
      <ClipboardList
        ref="clipboardListRef"
        @animationend.self="tabSlide = ''"
        :split="split"
        :hover-preview="split && hoverPreview"
        :items="filteredData"
        :favorites="favorites" :query="searchText"
        @quick="quickSave" @pin="pinItem" @edit="editEntry"
        :loading="loading"
        :loading-more="loadingMore"
        :history-dirty="historyDirty"
        :has-more="hasMore"
        :pause-reason="pauseReason"
        :unconfirmed-empty="unconfirmedEmpty"
        :active-index="activeIndex"
        :selected-items="selectedItemSet"
        :active-tab="activeTab"
        @hover="previewOnHover"
        @select="handleItemClick"
        @toggle-selection="handleToggleClick"
        @dblclick="handleDoubleClick"
        @contextmenu="handleContextMenu"
        @delete-favorite="handleDeleteFavorite"
        @reorder-favorite="handleReorderFavorite"
        @load-more="loadMore"
        @continue-search="continueSearch"
        @show-text="activeTab = 'text'"
      />
      <SplitHandle v-if="split" :percent="splitPercent" @resize="dragPercent = $event" @change="chooseSplitPercent" />
      <Transition :css="false" @leave="leavePreview">
        <RecordPreview
          v-if="split || showPreview"
          :key="split"
          :split="split"
          :item="previewRecord"
          :hovering="previewRecord !== activeRecord"
          :write-blocked="writeBlocked"
          :expanded="expandedItems.has(previewRecord?.id)"
          @copy-item="writeClipboardItems([$event], false)"
          @toggle-expand="toggleExpand(previewRecord.id)"
          @close="showPreview = false"
        >
          <p v-if="actionError" class="action-notice" role="alert">{{ actionError }}</p>
        </RecordPreview>
      </Transition>
    </main>

    <p v-if="actionError && !showPreview" class="action-notice" role="alert">{{ actionError }}</p>

    <div v-if="feedback" role="status" class="flash">{{ feedback }} <button v-if="undoItem" @click="undoFavorite">撤销</button></div>
    <SideBar
      v-model:separator="separator" :merge-text="activeRecord?.type === 'text'"
      :target="selectionLabel"
      :enter-copy="actionPreferences?.enter === 'copy'"
      @settings="openSettings" @cancel-selection="handleItemClick({ ctrlKey: false }, activeIndex)"
      :selected-count="loading ? 0 : selectedCount"
      :write-blocked="writeBlocked"
      :notice="historyNotice"
      :can-refresh="changes.canRefresh.value && activeTab !== 'favorite'"
      @refresh="changes.refreshNow()"
      :split="split"
      @preview="showPreview = true"
      @copy="copySelected"
      @paste="pasteSelected"

    />

    <SettingsDialog
      :show="showSettings"
      :preferences="actionPreferences"
      :layout="layout"
      :hover-preview="hoverPreview"
      :layout-notice="layoutNotice"
      :motion="motion"
      :theme="theme"
      :tabs="tabs"
      :rules="rules"
      :cleanup-error="backgroundError"
      :busy="cleanupBusy"
      :error="settingsError"
      @theme="chooseTheme"
      @reorder="reorder"
      @motion="chooseMotion"
      @rules="cleanup.present"
      @cleanup="showSettings = false; cleanup.present()"
      @choose-layout="chooseLayout"
      @choose-hover-preview="chooseHoverPreview"
      @close="closeSettings"
      @save-action="saveActionPreference"
      @open-hotkey="openHotkeySetting"
    />

    <ContextMenu
      :show="contextMenu.show"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :can-favorite="canFavorite"
      :pinned="contextMenu.item?.pinned"
      @pin="togglePin"
      @favorite="handleOpenFavoriteDialog"
      @delete="handleDeleteItem"
    />

    <FavoriteDialog
      v-model:remark="favoriteDialog.remark"
      :show="favoriteDialog.show"
      :item="favoriteDialog.item"
      :saving="favoriteDialog.saving"
      :save-failed="favoriteDialog.saveFailed"
      :save-error="favoriteDialog.saveError"
      :editing="favoriteDialog.editing" :creating="favoriteDialog.creating" :groups="groups"
      v-model:body="templateBody" v-model:group="favoriteDialog.group"
      v-model:tags="favoriteDialog.tags" v-model:template-flag="favoriteDialog.template"
      @confirm="confirmFavorite(saveEntry)"
      @cancel="cancelFavoriteDialog"
    />

    <CleanupDialog
      v-if="cleanupRequest"
      :request="cleanupRequest"
      :snapshot="snapshot"
      :busy="cleanupBusy"
      :error="cleanupError"
      @confirm="cleanup.confirm"
      @retry="cleanup.present(cleanupRequest.rules)"
      @cancel="cleanup.dismiss"
    />

    <ConfirmDialog
      :show="showDeleteConfirm"
      :title="deleteConfirmTitle"
      :message="deleteConfirmMessage"
      @confirm="handleDeleteConfirm"
      @cancel="handleDeleteCancel"
    />
  </div>
</template>

<style scoped>
.clipboard-app {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100vh;
  background: var(--bg-app);
  font-family: 'Segoe UI Variable Text', 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans CJK SC', sans-serif;
  color: var(--text-primary);
}

.main-content {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.layout-notice {
  padding: 4px 12px;
  background: var(--bg-accent-light);
  color: var(--text-primary);
  font-size: 12px;
}

.action-notice {
  position: fixed;
  bottom: 60px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  width: max-content;
  max-width: calc(100% - 32px);
  padding: 8px 12px;
  border-radius: 8px;
  color: var(--tooltip-text);
  background: var(--tooltip-bg);
  font-size: 13px;
  line-height: 20px;
  pointer-events: none;
  user-select: none;
}
</style>
