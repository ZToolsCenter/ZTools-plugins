<script setup>
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { TAB_DEFINITIONS } from '@/constants'
import { useFavorites } from '@/composables/useFavorites'
import { useClipboardData } from '@/composables/useClipboardData'
import { useSelection } from '@/composables/useSelection'
import { useContextMenu } from '@/composables/useContextMenu'
import { useFavoriteDialog } from '@/composables/useFavoriteDialog'
import { supportsMultiSelectClipboard } from '@/utils/appVersion'
import { buildClipboardPayload } from '@/utils/clipboardPayload'
import { getImagePreviewPayload, isImageFile } from '@/utils/imageFile'
import {
  DEFAULT_VIEW_PREFERENCES,
  loadViewPreferences,
  saveViewPreferences
} from '@/utils/viewPreferences'
import TabBar from '@/components/TabBar.vue'
import FavoriteGroupBar from '@/components/FavoriteGroupBar.vue'
import ClipboardList from '@/components/ClipboardList.vue'
import SideBar from '@/components/SideBar.vue'
import ContextMenu from '@/components/ContextMenu.vue'
import FavoriteDialog from '@/components/FavoriteDialog.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SettingsDialog from '@/components/SettingsDialog.vue'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'

// ---- 状态 ----
const activeTab = ref('all')
const searchText = ref('')
const actionPreferences = ref(null)
const viewPreferences = ref({ ...DEFAULT_VIEW_PREFERENCES })
const showSettings = ref(false)
const settingsError = ref('')

// 搜索重置保护，避免退出/重入插件时宿主残留的旧异步输入回调覆盖清空状态。
let ignoreStaleSubInputUntil = 0
let lastClearedSearchText = ''
let isLocating = false

// 定位高亮状态
const highlightedItemId = ref(null)
let highlightTimer = null

// 大图预览状态
const imagePreview = ref({
  show: false,
  items: [],
  currentIndex: 0
})

const getCurrentAppVersion = () => {
  try {
    return window.ztools.getAppVersion()
  } catch (error) {
    console.error('获取 ZTools 版本失败:', error)
    return ''
  }
}

const appVersion = ref(getCurrentAppVersion())
const supportsMultiSelect = computed(() => supportsMultiSelectClipboard(appVersion.value))
let lastUpgradeNoticeTime = 0

const showToastMessage = (message, type = 'info') => {
  if (typeof window.ztools.showToast === 'function') {
    window.ztools.showToast(message, { type, duration: 3000 })
  } else if (typeof window.ztools.showNotification === 'function') {
    window.ztools.showNotification(message)
  } else {
    console.warn(message)
  }
}

const showMultiSelectUpgradeNotice = () => {
  const now = Date.now()
  if (now - lastUpgradeNoticeTime < 2000) return
  lastUpgradeNoticeTime = now

  const currentVersion = appVersion.value ? `（当前版本 ${appVersion.value}）` : ''
  const message = `多选复制需要 ZTools 3.0.2 或 3.0.2-beta.x 及更高版本${currentVersion}，请升级后使用。`
  showToastMessage(message, 'warning')
}

// ---- Composables ----
const {
  favorites,
  favoriteGroups,
  activeGroupId,
  groupCounts,
  visibleFavorites,
  loadFavorites,
  addFavorite,
  updateFavorite,
  createGroup,
  renameGroup,
  deleteGroup,
  deleteFavorite,
  deleteFavorites,
  moveFavorite
} = useFavorites()

const {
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
} = useClipboardData(activeTab, searchText, visibleFavorites, viewPreferences)

const favoriteGroupMap = computed(() => {
  const map = {}
  for (const group of favoriteGroups.value) {
    map[group.id] = group.name
  }
  return map
})

// tabs 计算属性（带收藏数量）
const tabs = computed(() =>
  TAB_DEFINITIONS.map(tab =>
    tab.key === 'favorite' ? { ...tab, count: favorites.value.length } : tab
  )
)

const isSuccessfulWrite = (result) => result === true || result?.success === true

// 将当前选择写入剪贴板
const writeClipboardItems = async (items, shouldPaste = true) => {
  if (!items.length) return
  if (items.length > 1 && !supportsMultiSelect.value) {
    showMultiSelectUpgradeNotice()
    return
  }

  try {
    let result
    if (items.length === 1 && activeTab.value !== 'favorite') {
      result = await window.ztools.clipboard.write(items[0].id, shouldPaste)
    } else {
      const payload = buildClipboardPayload(items)
      if (!payload) {
        console.error('无法合并选中的剪贴板内容')
        return
      }
      result = await window.ztools.clipboard.writeContent(payload, shouldPaste)
    }

    if (!isSuccessfulWrite(result)) {
      console.error('写入剪贴板失败:', result)
    }
  } catch (error) {
    console.error('复制失败:', error)
  }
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
  activeIndex,
  selectedItemSet,
  selectedCount,
  clipboardListRef,
  resetSelection,
  handleItemClick,
  handleContextSelection,
  handleDoubleClick,
  handleKeydown,
  handleToggleClick,
  copySelected,
  pasteSelected
} = useSelection(
  filteredData,
  tabs,
  activeTab,
  writeClipboardItems,
  handleDeleteSelected,
  actionPreferences
)

watch(selectedCount, (count, previousCount = 0) => {
  if (count > 1 && previousCount <= 1 && !supportsMultiSelect.value) {
    showMultiSelectUpgradeNotice()
  }
})

const { contextMenu, showContextMenu, hideContextMenu } = useContextMenu()
const {
  favoriteDialog,
  openFavoriteDialog,
  confirmFavorite,
  cancelFavoriteDialog
} = useFavoriteDialog()

// ---- 图片预览 ----
const collectPreviewPayloads = () => {
  const list = []
  for (const item of filteredData.value) {
    const direct = getImagePreviewPayload(item)
    if (direct) {
      list.push(direct)
      continue
    }
    if (item.type === 'file' && Array.isArray(item.files)) {
      for (const file of item.files) {
        if (isImageFile(file) && file.exists !== false && file.path) {
          const payload = getImagePreviewPayload(item, file)
          if (payload) list.push(payload)
        }
      }
    }
  }
  return list
}

/**
 * 打开大图预览灯箱，并定位到当前点击的图片。
 * @param {object} item 剪贴板记录项。
 * @param {object | null} [specificFile] 可选：多文件项中指定的图片文件。
 * @returns {void} 无返回值。
 */
const openImagePreview = (item, specificFile = null) => {
  const targetPayload = getImagePreviewPayload(item, specificFile)
  if (!targetPayload) return

  const payloads = collectPreviewPayloads()
  let index = payloads.findIndex(entry => entry.src === targetPayload.src && entry.item === item)
  if (index < 0) {
    payloads.unshift(targetPayload)
    index = 0
  }

  imagePreview.value = {
    show: true,
    items: payloads,
    currentIndex: index
  }
}

const closeImagePreview = () => {
  imagePreview.value.show = false
  focusSearchInput()
}

const handlePreviewCopy = async (item) => {
  await writeClipboardItems([item], false)
  showToastMessage('已复制到剪贴板', 'success')
}

// ---- 定位附近记录 ----
const triggerLocateHighlight = (itemId) => {
  highlightedItemId.value = itemId
  if (highlightTimer) clearTimeout(highlightTimer)
  highlightTimer = setTimeout(() => {
    highlightedItemId.value = null
    highlightTimer = null
  }, 2600)
}

/**
 * 清空当前搜索与分类筛选，加载全部历史并定位到目标记录的前后上下文。
 * @param {object} targetItem 要定位的历史记录。
 * @returns {Promise<void>} 定位与滚动完成后结束。
 */
const handleLocateItem = async (targetItem) => {
  if (!targetItem) return
  hideContextMenu()

  isLocating = true
  try {
    lastClearedSearchText = searchText.value
    ignoreStaleSubInputUntil = Date.now() + 300
    searchText.value = ''
    activeTab.value = 'all'

    try {
      await window.ztools.setSubInputValue('')
    } catch (error) {
      console.error('清空搜索框失败:', error)
    }

    const { foundIndex, foundItem } = await locateItemInAllHistory(targetItem)
    if (foundIndex >= 0 && foundItem) {
      handleContextSelection(foundIndex)
      triggerLocateHighlight(foundItem.id)
      await nextTick()
      clipboardListRef.value?.scrollToIndex?.(foundIndex)
    } else {
      showToastMessage('未在最近历史中找到该记录，可能已被清理', 'warning')
    }
  } finally {
    isLocating = false
  }
}

// ---- 右键菜单与收藏事件 ----
const handleContextMenu = (event, item, index) => {
  handleContextSelection(index)
  showContextMenu(event, item, activeTab.value)
}

const contextMenuCanPreview = computed(() => Boolean(getImagePreviewPayload(contextMenu.value.item)))
const contextMenuCanLocate = computed(() =>
  contextMenu.value.activeTab !== 'favorite' &&
  Boolean(contextMenu.value.item) &&
  (Boolean(searchText.value) || activeTab.value !== 'all')
)
const contextMenuCanFavorite = computed(() =>
  contextMenu.value.activeTab !== 'favorite' &&
  ['text', 'image', 'file'].includes(contextMenu.value.item?.type)
)
const contextMenuCanEditFavorite = computed(() =>
  contextMenu.value.activeTab === 'favorite' && Boolean(contextMenu.value.item)
)

const handleContextPreview = () => {
  const item = contextMenu.value.item
  hideContextMenu()
  if (item) openImagePreview(item)
}

const handleContextLocate = () => {
  const item = contextMenu.value.item
  hideContextMenu()
  if (item) handleLocateItem(item)
}

const handleFavoriteConfirm = async (payload) => {
  await confirmFavorite(async (item, normalized, mode) => {
    if (mode === 'edit') {
      await updateFavorite(item, normalized)
      if (activeTab.value === 'favorite') {
        fetchClipboardHistory()
      }
    } else {
      await addFavorite(item, normalized.remark, normalized.groupId)
    }
  }, payload)
}

const handleCreateGroupFromDialog = async (name, onCreated) => {
  const group = await createGroup(name)
  if (typeof onCreated === 'function') {
    onCreated(group)
  }
}

const handleCreateGroup = async (name) => {
  const group = await createGroup(name)
  if (group) {
    activeGroupId.value = group.id
  }
}

const handleRenameGroup = async ({ id, name }) => {
  await renameGroup(id, name)
}

const handleDeleteGroup = async (groupId) => {
  await deleteGroup(groupId)
  if (activeTab.value === 'favorite') {
    fetchClipboardHistory()
  }
}

const handleDeleteItem = () => {
  deleteTargetItems.value = [contextMenu.value.item]
  deleteFromFavorites.value = contextMenu.value.activeTab === 'favorite'
  hideContextMenu()
  showDeleteConfirm.value = true
}

const handleDeleteConfirm = async () => {
  showDeleteConfirm.value = false
  if (deleteTargetItems.value.length === 0) return

  try {
    if (deleteFromFavorites.value) {
      await deleteFavorites(deleteTargetItems.value)
    } else {
      await Promise.all(
        deleteTargetItems.value.map(item => window.ztools.clipboard.delete(item.id))
      )
    }
    doReload()
  } catch (error) {
    console.error('删除失败:', error)
  }
  deleteTargetItems.value = []
  deleteFromFavorites.value = false
}

const handleDeleteCancel = () => {
  showDeleteConfirm.value = false
  deleteTargetItems.value = []
  deleteFromFavorites.value = false
}

const handleOpenFavoriteDialog = () => {
  const defaultGroupId =
    activeGroupId.value !== 'all' && activeGroupId.value !== 'ungrouped'
      ? activeGroupId.value
      : null
  openFavoriteDialog(contextMenu.value.item, { mode: 'add', defaultGroupId })
  hideContextMenu()
}

const handleEditFavoriteDialog = () => {
  openFavoriteDialog(contextMenu.value.item, { mode: 'edit' })
  hideContextMenu()
}

const handleDeleteFavorite = async (index) => {
  await deleteFavorite(index, filteredData.value)
  if (activeTab.value === 'favorite') {
    fetchClipboardHistory()
  }
}

/**
 * 保存收藏排序，支持在自定义分组筛选视图下正确映射全局下标。
 * @param {{ fromIndex: number, toIndex: number }} indices 收藏的原位置和目标位置。
 * @returns {Promise<void>} 收藏排序处理完成后结束的 Promise。
 */
const handleReorderFavorite = async ({ fromIndex, toIndex }) => {
  await moveFavorite(fromIndex, toIndex, filteredData.value)
  if (activeTab.value === 'favorite') {
    fetchClipboardHistory()
  }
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

const showClearConfirm = ref(false)

const clearClipboard = async () => {
  try {
    await window.ztools.clipboard.clear()
    doReload()
  } catch (error) {
    console.error('清空失败:', error)
  }
}

const handleClearClick = () => {
  showClearConfirm.value = true
}

const handleClearConfirm = async () => {
  showClearConfirm.value = false
  await clearClipboard()
}

const handleClearCancel = () => {
  showClearConfirm.value = false
}

// ---- 设置读写 ----
const loadActionPreferences = () => {
  try {
    actionPreferences.value = window.clipboardActionPreferences.read()
  } catch (error) {
    console.error('读取剪贴板设置失败:', error)
    settingsError.value = '无法读取剪贴板设置。'
  }
}

const openSettings = async () => {
  settingsError.value = ''
  loadActionPreferences()
  viewPreferences.value = await loadViewPreferences()
  showSettings.value = true
}

const saveActionPreference = (trigger, action) => {
  settingsError.value = ''
  try {
    actionPreferences.value = window.clipboardActionPreferences.save(trigger, action)
  } catch (error) {
    console.error('保存剪贴板设置失败:', error)
    settingsError.value = '设置保存失败，请重试。'
  }
}

const handleSaveViewPreference = async (key, value) => {
  settingsError.value = ''
  viewPreferences.value = await saveViewPreferences({ [key]: value }, viewPreferences.value)
  doReload()
}

const openHotkeySetting = () => {
  try {
    if (window.ztools.redirectHotKeySetting?.('clipboard/剪贴板')) {
      showSettings.value = false
      return
    }
  } catch (error) {
    console.error('打开全局快捷键设置失败:', error)
  }
  settingsError.value = '无法直接打开。请在 ZTools 设置的「快捷键」中选择剪贴板。'
}

const doReload = () => {
  resetSelection()
  reload(clipboardListRef)
}

const focusSearchInput = () => {
  nextTick(() => {
    try {
      window.ztools.subInputFocus()
    } catch (error) {
      console.error('聚焦搜索框失败:', error)
    }
  })
}

const closeSettings = () => {
  showSettings.value = false
  focusSearchInput()
}

/**
 * 彻底清空搜索关键词并刷新全部记录，同时屏蔽短暂的旧异步子输入框回写。
 * @returns {Promise<void>} 清空与重载完成后结束。
 */
const resetSearchAndFocus = async () => {
  lastClearedSearchText = searchText.value
  ignoreStaleSubInputUntil = Date.now() + 220
  searchText.value = ''
  try {
    await window.ztools.setSubInputValue('')
  } catch (error) {
    console.error('清空搜索框失败:', error)
  }
  doReload()
  focusSearchInput()
}

// ---- 监听 & 生命周期 ----
watch(activeTab, () => {
  if (isLocating) return
  doReload()
})

watch(activeGroupId, () => {
  if (activeTab.value === 'favorite') {
    doReload()
  }
})

// 当对话框或图片预览打开时，阻止全局列表快捷键
const isAnyModalOpen = computed(() =>
  showSettings.value ||
  showDeleteConfirm.value ||
  showClearConfirm.value ||
  favoriteDialog.value.show ||
  imagePreview.value.show
)

const handleGlobalKeydown = (event) => {
  if (isAnyModalOpen.value) return

  if (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'f'
  ) {
    event.preventDefault()
    focusSearchInput()
    return
  }

  // 选中图片或单张图片文件时按空格键打开大图预览。
  if (
    event.key === ' ' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.target?.closest?.('input, textarea, select, button')
  ) {
    const activeItem = filteredData.value[activeIndex.value]
    if (getImagePreviewPayload(activeItem)) {
      event.preventDefault()
      openImagePreview(activeItem)
      return
    }
  }

  handleKeydown(event)
}

onMounted(async () => {
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('click', hideContextMenu)

  loadActionPreferences()
  viewPreferences.value = await loadViewPreferences()
  await loadFavorites()
  fetchClipboardHistory()

  await window.ztools.setSubInput((payload) => {
    const nextText = typeof payload === 'string' ? payload : (payload?.text ?? '')
    if (isLocating) return
    // 刚清空搜索后若收到延迟回传的旧搜索词，跳过避免重新卡死在旧搜索结果。
    if (
      Date.now() < ignoreStaleSubInputUntil &&
      nextText &&
      nextText === lastClearedSearchText
    ) {
      return
    }
    if (nextText === searchText.value && nextText !== '') return
    searchText.value = nextText
    doReload()
  }, '搜索剪贴板内容...', true)

  window.ztools.clipboard.onChange(() => {
    if (!isLocating) doReload()
  })
  window.ztools.onPluginEnter(() => {
    loadActionPreferences()
    resetSearchAndFocus()
  })
  window.ztools.onPluginOut(() => {
    showSettings.value = false
    imagePreview.value.show = false
    // 退出插件时主动清除残留搜索词，防止下次重新展示窗口时卡在上次搜索。
    if (searchText.value) {
      lastClearedSearchText = searchText.value
      ignoreStaleSubInputUntil = Date.now() + 220
      searchText.value = ''
      try {
        window.ztools.setSubInputValue('')
      } catch {
        // 退出时子输入框可能已销毁，忽略异常。
      }
    }
  })
  focusSearchInput()
})

onUnmounted(() => {
  if (highlightTimer) clearTimeout(highlightTimer)
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('click', hideContextMenu)
})
</script>

<template>
  <div class="clipboard-app">
    <div class="main-content">
      <TabBar
        :active-tab="activeTab"
        :favorite-count="favorites.length"
        @update:active-tab="activeTab = $event"
      />

      <FavoriteGroupBar
        v-if="activeTab === 'favorite'"
        :groups="favoriteGroups"
        :active-group-id="activeGroupId"
        :total-count="favorites.length"
        :group-counts="groupCounts"
        @update:active-group-id="activeGroupId = $event"
        @create-group="handleCreateGroup"
        @rename-group="handleRenameGroup"
        @delete-group="handleDeleteGroup"
      />

      <div v-if="searchText" class="search-status-bar">
        <span class="search-status-text">
          当前筛选：<strong>{{ searchText }}</strong>
          <template v-if="!loading">（已显示 {{ filteredData.length }} 条）</template>
        </span>
        <button type="button" class="clear-search-btn" @click="resetSearchAndFocus">
          显示全部
        </button>
      </div>

      <ClipboardList
        ref="clipboardListRef"
        :items="filteredData"
        :loading="loading"
        :loading-more="loadingMore"
        :has-more="hasMore"
        :active-index="activeIndex"
        :selected-items="selectedItemSet"
        :active-tab="activeTab"
        :expanded-items="expandedItems"
        :is-searching="Boolean(searchText)"
        :highlighted-item-id="highlightedItemId"
        :group-map="favoriteGroupMap"
        @select="handleItemClick"
        @toggle-selection="handleToggleClick"
        @dblclick="handleDoubleClick"
        @contextmenu="handleContextMenu"
        @toggle-expand="toggleExpand"
        @delete-favorite="handleDeleteFavorite"
        @reorder-favorite="handleReorderFavorite"
        @preview-image="openImagePreview"
        @locate-item="handleLocateItem"
        @load-more="loadMore"
      />
    </div>

    <SideBar
      :selected-count="selectedCount"
      @copy="copySelected"
      @paste="pasteSelected"
      @settings="openSettings"
      @clear="handleClearClick"
    />

    <SettingsDialog
      :show="showSettings"
      :preferences="actionPreferences"
      :view-preferences="viewPreferences"
      :error="settingsError"
      @close="closeSettings"
      @save-action="saveActionPreference"
      @save-view-preference="handleSaveViewPreference"
      @open-hotkey="openHotkeySetting"
    />

    <ContextMenu
      :show="contextMenu.show"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :can-preview="contextMenuCanPreview"
      :can-locate="contextMenuCanLocate"
      :can-favorite="contextMenuCanFavorite"
      :can-edit-favorite="contextMenuCanEditFavorite"
      @preview="handleContextPreview"
      @locate="handleContextLocate"
      @favorite="handleOpenFavoriteDialog"
      @edit-favorite="handleEditFavoriteDialog"
      @delete="handleDeleteItem"
    />

    <FavoriteDialog
      :show="favoriteDialog.show"
      :mode="favoriteDialog.mode"
      :item="favoriteDialog.item"
      :initial-remark="favoriteDialog.remark"
      :initial-group-id="favoriteDialog.groupId"
      :groups="favoriteGroups"
      @create-group="handleCreateGroupFromDialog"
      @confirm="handleFavoriteConfirm"
      @cancel="cancelFavoriteDialog"
    />

    <ImagePreviewModal
      :show="imagePreview.show"
      :items="imagePreview.items"
      :current-index="imagePreview.currentIndex"
      @close="closeImagePreview"
      @navigate="imagePreview.currentIndex = $event"
      @copy="handlePreviewCopy"
    />

    <ConfirmDialog
      :show="showClearConfirm"
      title="清空剪贴板"
      message="确定要清空所有剪贴板记录吗？此操作不可撤销。"
      @confirm="handleClearConfirm"
      @cancel="handleClearCancel"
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
  width: 100%;
  min-height: 100vh;
  background: var(--bg-app);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  color: var(--text-primary);
}

.main-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
}

.search-status-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 20px;
  background: var(--bg-accent-light);
  border-bottom: 1px solid var(--border-color);
  font-size: 12px;
  color: var(--text-secondary);
}

.search-status-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-status-text strong {
  color: var(--primary-color);
}

.clear-search-btn {
  flex-shrink: 0;
  padding: 3px 10px;
  border: 1px solid var(--primary-color);
  border-radius: 4px;
  background: var(--bg-surface);
  color: var(--primary-color);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.18s, color 0.18s;
}

.clear-search-btn:hover {
  background: var(--primary-color);
  color: var(--text-white);
}
</style>
