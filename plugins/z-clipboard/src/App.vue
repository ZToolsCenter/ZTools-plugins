<script setup>
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import {
  TAB_DEFINITIONS,
  QUICK_INFO_TAB,
  QUICK_WEBSITE_TAB
} from '@/constants'
import { useFavorites } from '@/composables/useFavorites'
import { useCollections } from '@/composables/useCollections'
import { useClipboardData } from '@/composables/useClipboardData'
import { useSelection } from '@/composables/useSelection'
import { useContextMenu } from '@/composables/useContextMenu'
import { useFavoriteDialog } from '@/composables/useFavoriteDialog'
import { supportsMultiSelectClipboard } from '@/utils/appVersion'
import { buildClipboardPayload } from '@/utils/clipboardPayload'
import {
  buildQuickInfoItem,
  buildQuickWebsiteItem,
  collectCollectionTags,
  normalizeUrl
} from '@/utils/collectionUtils'
import AppHeader from '@/components/AppHeader.vue'
import TabBar from '@/components/TabBar.vue'
import ClipboardList from '@/components/ClipboardList.vue'
import CollectionFilterBar from '@/components/CollectionFilterBar.vue'
import SideBar from '@/components/SideBar.vue'
import ContextMenu from '@/components/ContextMenu.vue'
import FavoriteDialog from '@/components/FavoriteDialog.vue'
import CollectionDialog from '@/components/CollectionDialog.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SettingsDialog from '@/components/SettingsDialog.vue'

// ---- 状态 ----
const activeTab = ref('all')
const searchText = ref('')
const actionPreferences = ref(null)
const showSettings = ref(false)
const settingsError = ref('')
const activeInfoTag = ref('')
const activeWebsiteTag = ref('')
const collectionDialog = ref({
  show: false,
  mode: 'info',
  item: null,
  sourceItem: null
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
    console.warn(message)
  }
}

// ---- Composables ----
const {
  favorites, loadFavorites, addFavorite, deleteFavorite, deleteFavorites, moveFavorite
} = useFavorites()

const {
  quickInfos, quickWebsites, loadCollections,
  addQuickInfo, updateQuickInfo, deleteQuickInfos,
  addQuickWebsite, updateQuickWebsite, deleteQuickWebsites
} = useCollections()

const {
  loading, loadingMore, hasMore, expandedItems, filteredData, total,
  toggleExpand, fetchClipboardHistory, loadMore, reload
} = useClipboardData(
  activeTab,
  searchText,
  favorites,
  quickInfos,
  quickWebsites,
  activeInfoTag,
  activeWebsiteTag
)

const isQuickInfoTab = computed(() => activeTab.value === QUICK_INFO_TAB)
const isQuickWebsiteTab = computed(() => activeTab.value === QUICK_WEBSITE_TAB)
const isCollectionTab = computed(() => isQuickInfoTab.value || isQuickWebsiteTab.value)

// tabs 计算属性（带收藏和常用栏目数量）
const tabs = computed(() => TAB_DEFINITIONS.map(tab => {
  const count = tab.key === 'favorite'
    ? favorites.value.length
    : tab.key === QUICK_INFO_TAB
      ? quickInfos.value.length
      : tab.key === QUICK_WEBSITE_TAB
        ? quickWebsites.value.length
        : 0
  return count ? { ...tab, count } : tab
}))

const tabCounts = computed(() => Object.fromEntries(
  tabs.value.filter(tab => tab.count).map(tab => [tab.key, tab.count])
))

const currentCollection = computed(() =>
  isQuickWebsiteTab.value ? quickWebsites.value : quickInfos.value
)
const currentTags = computed(() => collectCollectionTags(currentCollection.value))
const currentTag = computed(() =>
  isQuickWebsiteTab.value ? activeWebsiteTag.value : activeInfoTag.value
)
const setCurrentTag = (tag) => {
  if (isQuickWebsiteTab.value) {
    activeWebsiteTag.value = tag
  } else {
    activeInfoTag.value = tag
  }
}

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
    // 常用条目不在剪贴板历史中，需要通过内容写入；其余单条历史记录可按 id 写入。
    const hasCollectionItem = items.some(item => item.kind)
    const useHistoryWrite = items.length === 1 && !hasCollectionItem && activeTab.value !== 'favorite'

    if (useHistoryWrite) {
      result = await window.ztools.clipboard.write(items[0].id, shouldPaste)
    } else {
      const payloadItems = items.map(item => {
        if (item.kind === 'website') {
          return { type: 'text', content: item.url || item.content || '' }
        }
        if (item.kind === 'info' && item.sourceItem) {
          return item.sourceItem
        }
        return item
      })
      const payload = buildClipboardPayload(payloadItems)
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
// null 表示剪贴板历史，其余取值对应收藏或常用栏目。
const deleteSource = ref(null)

const resolveDeleteSource = () => {
  if (activeTab.value === 'favorite') return 'favorite'
  if (isCollectionTab.value) return activeTab.value
  return null
}

const handleDeleteSelected = (items) => {
  deleteTargetItems.value = items.slice()
  deleteSource.value = resolveDeleteSource()
  showDeleteConfirm.value = true
}

const {
  activeIndex, selectedItemSet, selectedCount, clipboardListRef, resetSelection,
  handleItemClick, handleContextSelection, handleDoubleClick,
  handleKeydown, handleToggleClick, copySelected, pasteSelected
} = useSelection(filteredData, tabs, activeTab, writeClipboardItems, handleDeleteSelected, actionPreferences)

watch(selectedCount, (count, previousCount = 0) => {
  if (count > 1 && previousCount <= 1 && !supportsMultiSelect.value) {
    showMultiSelectUpgradeNotice()
  }
})

const { contextMenu, showContextMenu, hideContextMenu } = useContextMenu()
const { favoriteDialog, openFavoriteDialog, confirmFavorite, cancelFavoriteDialog } = useFavoriteDialog()

// ---- 事件处理 ----
const handleContextMenu = (event, item, index) => {
  handleContextSelection(index)
  showContextMenu(event, item, activeTab.value)
}

const handleFavoriteConfirm = async (remark) => {
  await confirmFavorite(addFavorite, remark)
}

const handleDeleteItem = () => {
  deleteTargetItems.value = [contextMenu.value.item]
  deleteSource.value = resolveDeleteSource()
  hideContextMenu()
  showDeleteConfirm.value = true
}

const handleDeleteCollectionItem = (target) => {
  const item = typeof target === 'number' ? filteredData.value[target] : target
  if (!item) return
  deleteTargetItems.value = [item]
  deleteSource.value = activeTab.value
  showDeleteConfirm.value = true
}

const handleDeleteConfirm = async () => {
  showDeleteConfirm.value = false
  if (deleteTargetItems.value.length === 0) return

  try {
    if (deleteSource.value === 'favorite') {
      await deleteFavorites(deleteTargetItems.value)
    } else if (deleteSource.value === QUICK_INFO_TAB) {
      await deleteQuickInfos(deleteTargetItems.value)
    } else if (deleteSource.value === QUICK_WEBSITE_TAB) {
      await deleteQuickWebsites(deleteTargetItems.value)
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
  deleteSource.value = null
}

const handleDeleteCancel = () => {
  showDeleteConfirm.value = false
  deleteTargetItems.value = []
  deleteSource.value = null
}

const handleOpenFavoriteDialog = () => {
  openFavoriteDialog(contextMenu.value.item)
  hideContextMenu()
}

const showToast = (message) => {
  try {
    if (typeof window.ztools.showToast === 'function') {
      window.ztools.showToast(message, { type: 'success', duration: 2000 })
    }
  } catch {
    // 宿主不支持 toast 时静默忽略。
  }
}

/**
 * 打开常用栏目新增或编辑对话框。
 * @param {'info' | 'website'} mode 栏目类型。
 * @param {{ item?: Object | null, sourceItem?: Object | null }} options 编辑对象或来源剪贴板记录。
 * @returns {void} 无返回值。
 */
const openCollectionDialog = (mode, options = {}) => {
  collectionDialog.value = {
    show: true,
    mode,
    item: options.item || null,
    sourceItem: options.sourceItem || null
  }
  hideContextMenu()
}

const handleAddToCollection = (mode) => {
  openCollectionDialog(mode, { sourceItem: contextMenu.value.item })
}

const handleSidebarAdd = (mode) => {
  openCollectionDialog(mode)
}

const handleEditCollectionItem = (target) => {
  const item = typeof target === 'number' ? filteredData.value[target] : (target || contextMenu.value.item)
  if (!item) return
  const source = item.kind === 'website' ? quickWebsites.value : quickInfos.value
  const original = source.find(candidate => candidate.id === item.id) || item
  openCollectionDialog(original.kind === 'website' ? 'website' : 'info', { item: original })
}

const handleCancelCollectionDialog = () => {
  collectionDialog.value = { ...collectionDialog.value, show: false }
}

const handleCollectionConfirm = async (payload) => {
  const dialogState = collectionDialog.value
  collectionDialog.value = { ...dialogState, show: false }
  const { mode, id } = payload
  const fields = mode === 'website'
    ? { ...payload.fields, url: normalizeUrl(payload.fields.url), content: normalizeUrl(payload.fields.url) }
    : payload.fields

  try {
    if (mode === 'website') {
      if (id) {
        await updateQuickWebsite(id, fields)
      } else {
        const item = buildQuickWebsiteItem(dialogState.sourceItem, fields)
        if (item) await addQuickWebsite(item)
      }
      showToast(id ? '常用网站已更新' : '已添加到常用网站')
    } else {
      if (id) {
        await updateQuickInfo(id, fields)
      } else {
        await addQuickInfo(buildQuickInfoItem(dialogState.sourceItem, fields))
      }
      showToast(id ? '常用信息已更新' : '已添加到常用信息')
    }
    doReload()
  } catch (error) {
    console.error('保存常用条目失败:', error)
  }
}

const handleCopyCollectionItem = (index) => {
  const item = filteredData.value[index]
  if (item) writeClipboardItems([item], false)
}

const handleDeleteFavorite = async (index) => {
  await deleteFavorite(index)
  if (activeTab.value === 'favorite') {
    fetchClipboardHistory()
  }
}

/**
 * 保存收藏排序，尺寸检测随列表重排更新。
 * @param {{ fromIndex: number, toIndex: number }} indices 收藏的原位置和目标位置。
 * @returns {Promise<void>} 收藏排序处理完成后结束的 Promise。
 */
const handleReorderFavorite = async ({ fromIndex, toIndex }) => {
  await moveFavorite(fromIndex, toIndex)
}

const deleteLabels = {
  favorite: ['删除收藏', '收藏'],
  [QUICK_INFO_TAB]: ['删除常用信息', '常用信息'],
  [QUICK_WEBSITE_TAB]: ['删除常用网站', '常用网站']
}

const deleteConfirmTitle = computed(() =>
  deleteLabels[deleteSource.value]?.[0] || '删除记录'
)

const deleteConfirmMessage = computed(() => {
  const count = deleteTargetItems.value.length
  const label = deleteLabels[deleteSource.value]?.[1] || '剪贴板记录'
  return count > 1
    ? `确定要删除选中的 ${count} 条${label}吗？`
    : `确定要删除这条${label}吗？`
})

const handleScroll = (event) => {
  const container = event.target
  if (container.scrollTop + container.clientHeight >= container.scrollHeight - 100) {
    loadMore()
  }
}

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

/**
 * 从插件存储同步设置，读取失败时保留上一次可用的设置。
 * @returns {void} 无返回值。
 */
const loadActionPreferences = () => {
  try {
    actionPreferences.value = window.clipboardActionPreferences.read()
  } catch (error) {
    console.error('读取剪贴板设置失败:', error)
    settingsError.value = '无法读取剪贴板设置。'
  }
}

/**
 * 打开设置前读取最新偏好，兼容从其他插件窗口修改设置。
 * @returns {void} 无返回值。
 */
const openSettings = () => {
  settingsError.value = ''
  loadActionPreferences()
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
    actionPreferences.value = window.clipboardActionPreferences.save(trigger, action)
  } catch (error) {
    console.error('保存剪贴板设置失败:', error)
    settingsError.value = '设置保存失败，请重试。'
  }
}

/**
 * 跳转宿主的全局快捷键编辑器，并预选剪贴板指令。
 * @returns {void} 无返回值。
 */
const openHotkeySetting = () => {
  try {
    if (window.ztools.redirectHotKeySetting?.('z-clipboard/z剪切板')) {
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

/**
 * 关闭设置后把键盘交回剪贴板搜索框。
 * @returns {void} 无返回值。
 */
const closeSettings = () => {
  showSettings.value = false
  focusSearchInput()
}

const resetSearchAndFocus = async () => {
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
  // 切换到别的栏目后清掉已不存在的标签筛选。
  if (isQuickInfoTab.value && activeInfoTag.value && !collectCollectionTags(quickInfos.value).includes(activeInfoTag.value)) {
    activeInfoTag.value = ''
  }
  if (isQuickWebsiteTab.value && activeWebsiteTag.value && !collectCollectionTags(quickWebsites.value).includes(activeWebsiteTag.value)) {
    activeWebsiteTag.value = ''
  }
  hideContextMenu()
  doReload()
})

// 当对话框打开时，阻止全局键盘快捷键（如 Enter 粘贴）
const isAnyModalOpen = computed(() =>
  showSettings.value ||
  showDeleteConfirm.value ||
  showClearConfirm.value ||
  favoriteDialog.value.show ||
  collectionDialog.value.show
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

  handleKeydown(event)
}

onMounted(async () => {
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('click', hideContextMenu)

  // 优先加载动作偏好，使首条记录出现时双击和回车已按用户设置运行。
  loadActionPreferences()
  await Promise.all([loadFavorites(), loadCollections()])
  fetchClipboardHistory()

  await window.ztools.setSubInput((text) => {
    searchText.value = text.text
    doReload()
  }, '搜索或筛选内容...', true)

  window.ztools.clipboard.onChange(() => doReload())
  window.ztools.onPluginEnter(() => {
    loadActionPreferences()
    resetSearchAndFocus()
  })
  window.ztools.onPluginOut(() => {
    showSettings.value = false
  })
  focusSearchInput()
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('click', hideContextMenu)
})
</script>

<template>
  <div class="clipboard-app">
    <div class="main-content">
      <AppHeader version="1.0.0" />
      <TabBar
        :active-tab="activeTab"
        :counts="tabCounts"
        @update:active-tab="activeTab = $event"
      />
      <CollectionFilterBar
        v-if="isCollectionTab"
        :tags="currentTags"
        :active-tag="currentTag"
        :total="total"
        @update:active-tag="setCurrentTag"
      />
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
        @select="handleItemClick"
        @toggle-selection="handleToggleClick"
        @dblclick="handleDoubleClick"
        @contextmenu="handleContextMenu"
        @toggle-expand="toggleExpand"
        @delete-favorite="handleDeleteFavorite"
        @reorder-favorite="handleReorderFavorite"
        @copy-item="handleCopyCollectionItem"
        @edit-item="handleEditCollectionItem($event)"
        @delete-item="handleDeleteCollectionItem($event)"
        @scroll="handleScroll"
      />
    </div>

    <SideBar
      :selected-count="selectedCount"
      @copy="copySelected"
      @paste="pasteSelected"
      @add-info="handleSidebarAdd('info')"
      @add-website="handleSidebarAdd('website')"
      @settings="openSettings"
      @clear="handleClearClick"
    />

    <SettingsDialog
      :show="showSettings"
      :preferences="actionPreferences"
      :error="settingsError"
      @close="closeSettings"
      @save-action="saveActionPreference"
      @open-hotkey="openHotkeySetting"
    />

    <ContextMenu
      :show="contextMenu.show"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :item="contextMenu.item"
      :active-tab="activeTab"
      :can-favorite="!isCollectionTab && ['text', 'image', 'file'].includes(contextMenu.item?.type)"
      @favorite="handleOpenFavoriteDialog"
      @delete="handleDeleteItem"
      @add-info="handleAddToCollection('info')"
      @add-website="handleAddToCollection('website')"
      @edit="handleEditCollectionItem()"
      @remove="handleDeleteItem"
    />

    <FavoriteDialog
      :show="favoriteDialog.show"
      :item="favoriteDialog.item"
      @confirm="handleFavoriteConfirm"
      @cancel="cancelFavoriteDialog"
    />

    <CollectionDialog
      :show="collectionDialog.show"
      :mode="collectionDialog.mode"
      :item="collectionDialog.item"
      :source-item="collectionDialog.sourceItem"
      @confirm="handleCollectionConfirm"
      @cancel="handleCancelCollectionDialog"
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
</style>
