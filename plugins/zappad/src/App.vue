<script setup lang="ts">
/**
 * ZapPad 主布局
 * 左侧分类边栏 + 顶部搜索栏 + 主内容区
 */
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { state, getFilteredItems, removeLegacySamples, reorderItems, removeItems, moveItemsToCategory, organizeItems } from './store/appStore'
import { isDarkTheme, safeNotify, getZTools } from './composables/useZTools'
import CategoryTabs from './components/CategoryTabs.vue'
import SearchBar from './components/SearchBar.vue'
import AppGrid from './components/AppGrid.vue'
import AppCard from './components/AppCard.vue'
import AddEditModal from './components/AddEditModal.vue'
import ContextMenu from './components/ContextMenu.vue'
import EmptyState from './components/EmptyState.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import ScanAppsModal from './components/ScanAppsModal.vue'
import type { LaunchItem } from './types'

// 主题
const currentTheme = ref<'light' | 'dark'>('light')

function applyTheme() {
  const autoDark = isDarkTheme()
  const theme = state.settings.theme === 'auto'
    ? (autoDark ? 'dark' : 'light')
    : state.settings.theme
  currentTheme.value = theme
  document.documentElement.setAttribute('data-theme', theme)
}

watch(() => state.settings.theme, applyTheme, { immediate: true })

// 选中的卡片索引（键盘导航）
const selectedIndex = ref(0)

const filteredItems = computed(() => getFilteredItems())

// 新建应用时默认归入当前选中的分组（虚拟分组除外）
const VIRTUAL_CATEGORIES = new Set(['all', 'favorites', 'recent'])
const defaultCategory = computed(() =>
  VIRTUAL_CATEGORIES.has(state.currentCategory) ? 'other' : state.currentCategory
)

// 当前分组名称（用于内容区标题）
const currentCategoryName = computed(() => {
  const cat = state.categories.find(c => c.id === state.currentCategory)
  return cat ? cat.name : ''
})

// 内容分区：首页拆成「收藏」+「全部应用」，其他分组/搜索时只显示一个分区
const sections = computed(() => {
  const searching = !!state.searchQuery.trim()
  const isHomeAll = state.currentCategory === 'all' && !searching
  const splitFavorites = isHomeAll && state.settings.showFavoritesFirst !== false

  if (splitFavorites) {
    const favorites = filteredItems.value.filter(i => i.favorite)
    if (favorites.length > 0) {
      const rest = filteredItems.value.filter(i => !i.favorite)
      return [
        { title: '收藏', items: favorites },
        { title: '全部应用', items: rest },
      ]
    }
    return [{ title: '全部应用', items: filteredItems.value }]
  }

  return [{
    title: searching ? '搜索结果' : currentCategoryName.value,
    items: filteredItems.value,
  }]
})

const hasContent = computed(() => filteredItems.value.length > 0)

// 卡片在扁平列表中的序号（用于键盘选中态）
function cardIndex(sectionIndex: number, itemIndex: number): number {
  let offset = 0
  for (let i = 0; i < sectionIndex; i++) offset += sections.value[i].items.length
  return offset + itemIndex
}

// 弹窗/菜单状态
const showAddModal = ref(false)
const showEditModal = ref(false)
const editingItem = ref<LaunchItem | null>(null)
const showSettings = ref(false)
const showScanModal = ref(false)

const contextMenu = ref<{
  visible: boolean
  x: number
  y: number
  item: LaunchItem | null
}>({ visible: false, x: 0, y: 0, item: null })

// 启动应用（asAdmin 为 true 时触发 UAC 提权）
async function handleLaunch(item: LaunchItem, asAdmin = false) {
  // Windows 商店应用：通过 AUMID 启动
  if (item.type === 'uwp') {
    if (window.winlaunchApi && typeof window.winlaunchApi.launchShellApp === 'function') {
      const result = await window.winlaunchApi.launchShellApp(item.path)
      safeNotify(result.success ? `正在启动 ${item.name}` : `启动失败: ${result.error || '未知错误'}`)
    } else {
      safeNotify('未检测到 ZTools 原生能力')
    }
    return
  }

  if (window.winlaunchApi) {
    const args = item.arguments && item.arguments.trim() ? item.arguments : undefined

    if (asAdmin && typeof window.winlaunchApi.launchAsAdmin === 'function') {
      const result = await window.winlaunchApi.launchAsAdmin(item.path, args, item.workingDirectory)
      safeNotify(result.success ? `正在以管理员身份启动 ${item.name}` : `启动失败: ${result.error || '未知错误'}`)
      return
    }

    if (typeof window.winlaunchApi.launchTarget === 'function') {
      const result = await window.winlaunchApi.launchTarget(item.path, args, item.workingDirectory)
      if (result.success) {
        safeNotify(`正在启动 ${item.name}`)
      } else {
        safeNotify(`启动失败: ${result.error || '未知错误'}`)
      }
      return
    }
  }

  safeNotify('未检测到 ZTools 原生能力')
}

// 右键菜单
function handleContextMenu(e: MouseEvent, item: LaunchItem) {
  e.preventDefault()
  contextMenu.value = {
    visible: true,
    x: e.clientX,
    y: e.clientY,
    item,
  }
}

function closeContextMenu() {
  contextMenu.value.visible = false
  contextMenu.value.item = null
}

function handleEditItem(item: LaunchItem) {
  editingItem.value = item
  showEditModal.value = true
  closeContextMenu()
}

// --------------------------------------------------------------
// 批量选择
// --------------------------------------------------------------
const batchMode = ref(false)
const batchSelected = ref<string[]>([])
const batchCategory = ref('other')

const movableCategories = computed(() =>
  state.categories.filter(c => !VIRTUAL_CATEGORIES.has(c.id))
)

function toggleBatchMode(force?: boolean) {
  const next = typeof force === 'boolean' ? force : !batchMode.value
  batchMode.value = next
  if (!next) batchSelected.value = []
}

// --------------------------------------------------------------
// 一键整理：自动分类 + 按分类重排
// --------------------------------------------------------------
function handleOrganize() {
  if (state.items.length === 0) {
    safeNotify('启动台还没有应用')
    return
  }
  const ok = confirm(
    '一键整理将会：\n' +
    '• 根据应用名称和类型自动归入合适的分类\n' +
    '• 按分类顺序重新排列图标\n\n' +
    '自建分类中的应用不会被改动。是否继续？'
  )
  if (!ok) return

  const result = organizeItems()
  safeNotify(
    result.recategorized > 0
      ? `整理完成：${result.recategorized} 个应用已重新归类`
      : '整理完成：图标已按分类重新排列'
  )
}

function toggleBatchItem(id: string) {
  const idx = batchSelected.value.indexOf(id)
  if (idx >= 0) batchSelected.value.splice(idx, 1)
  else batchSelected.value.push(id)
}

function selectAllVisible() {
  batchSelected.value = filteredItems.value.map(i => i.id)
}

function clearBatchSelection() {
  batchSelected.value = []
}

function handleBatchMove(categoryId: string) {
  if (batchSelected.value.length === 0) return
  moveItemsToCategory(batchSelected.value, categoryId)
  safeNotify(`已移动 ${batchSelected.value.length} 个应用到新分类`)
  toggleBatchMode(false)
}

function handleBatchDelete() {
  if (batchSelected.value.length === 0) return
  if (!confirm(`确定删除选中的 ${batchSelected.value.length} 个应用？`)) return
  removeItems(batchSelected.value)
  safeNotify('已删除')
  toggleBatchMode(false)
}

// --------------------------------------------------------------
// 拖拽排序（仅在真实分组、非搜索、非批量模式下启用）
// --------------------------------------------------------------
const draggingId = ref<string | null>(null)
const dropTarget = ref<{ id: string; position: 'before' | 'after' } | null>(null)

const allowDrag = computed(() =>
  !batchMode.value &&
  !state.searchQuery.trim() &&
  state.currentCategory !== 'recent' &&
  state.currentCategory !== 'favorites'
)

let suppressClick = false

function onCardDragStart(e: DragEvent, item: LaunchItem) {
  if (!allowDrag.value) {
    e.preventDefault()
    return
  }
  draggingId.value = item.id
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', item.id)
  }
}

function onCardDragOver(e: DragEvent, item: LaunchItem) {
  if (!draggingId.value || draggingId.value === item.id) return

  // 只允许在同一分区内拖动
  const section = sections.value.find(s => s.items.some(i => i.id === item.id))
  if (!section || !section.items.some(i => i.id === draggingId.value)) return

  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'

  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  dropTarget.value = {
    id: item.id,
    position: e.clientY < rect.top + rect.height / 2 ? 'before' : 'after',
  }
}

function onCardDrop(e: DragEvent, item: LaunchItem) {
  e.preventDefault()
  const from = draggingId.value
  const target = dropTarget.value
  draggingId.value = null
  dropTarget.value = null

  if (!from || !target || from === item.id) return

  const section = sections.value.find(s => s.items.some(i => i.id === item.id))
  if (!section || !section.items.some(i => i.id === from)) return

  const ids = section.items.map(i => i.id).filter(id => id !== from)
  const targetIndex = ids.indexOf(item.id)
  const insertAt = target.position === 'before' ? targetIndex : targetIndex + 1
  ids.splice(insertAt, 0, from)
  reorderItems(ids)

  // 防止拖拽结束后触发一次点击启动
  suppressClick = true
  setTimeout(() => { suppressClick = false }, 250)
}

function onCardDragEnd() {
  draggingId.value = null
  dropTarget.value = null
}

// 卡片点击：批量模式下切换选中，否则正常启动
function handleCardLaunch(item: LaunchItem) {
  if (suppressClick) return
  handleLaunch(item)
}

// 键盘导航
function handleKeydown(e: KeyboardEvent) {
  if (showAddModal.value || showEditModal.value || showSettings.value || showScanModal.value) return

  const items = filteredItems.value

  // 批量模式下的键盘操作
  if (batchMode.value) {
    if (e.key === 'Escape') {
      e.preventDefault()
      toggleBatchMode(false)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      selectAllVisible()
      return
    }
    if (e.key === 'Enter' && items[selectedIndex.value]) {
      e.preventDefault()
      toggleBatchItem(items[selectedIndex.value].id)
      return
    }
  }

  if (items.length === 0) return

  if (e.key === 'ArrowRight') {
    e.preventDefault()
    selectedIndex.value = Math.min(selectedIndex.value + 1, items.length - 1)
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault()
    selectedIndex.value = Math.max(selectedIndex.value - 1, 0)
  } else if (e.key === 'ArrowDown') {
    e.preventDefault()
    selectedIndex.value = Math.min(selectedIndex.value + 4, items.length - 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    selectedIndex.value = Math.max(selectedIndex.value - 4, 0)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    if (items[selectedIndex.value]) {
      handleLaunch(items[selectedIndex.value])
    }
  } else if (e.key === 'Escape') {
    if (contextMenu.value.visible) {
      closeContextMenu()
    }
  } else if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
    e.preventDefault()
    // 聚焦搜索框
  }
}

// 生命周期
onMounted(() => {
  applyTheme()
  // 清理早期版本自动注入的示例应用
  removeLegacySamples()

  // 监听 ZTools 插件进入
  const ztools = getZTools()
  if (ztools?.onPluginEnter) {
    ztools.onPluginEnter((param) => {
      // 如果有搜索 payload，自动填入搜索框
      if (param?.payload && typeof param.payload === 'string') {
        state.searchQuery = param.payload
      }
    })
  }

  document.addEventListener('keydown', handleKeydown)
  document.addEventListener('click', closeContextMenu)
})

onUnmounted(() => {
  document.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('click', closeContextMenu)
})

// 监听搜索变化重置选中
watch(() => state.searchQuery, () => {
  selectedIndex.value = 0
})
watch(() => state.currentCategory, () => {
  selectedIndex.value = 0
})
</script>

<template>
  <div class="launchpad" @contextmenu.prevent>
    <!-- 顶部：品牌 + 操作 -->
    <header class="lp-header">
      <div class="brand">
        <img class="brand-logo" src="/logo-mark.svg" alt="ZapPad" draggable="false" />
        <div class="brand-text">
          <span class="brand-name">ZapPad</span>
          <span class="brand-meta">{{ currentCategoryName }} · {{ filteredItems.length }} 个应用</span>
        </div>
      </div>

      <!-- 顶部搜索（启动台的主入口） -->
      <div class="header-search">
        <SearchBar />
      </div>

      <div class="lp-actions">
        <button class="lp-btn" :class="{ active: batchMode }" title="批量选择" @click="toggleBatchMode()">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 11l3 3L22 4" />
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            </svg>
          </button>
        <button class="lp-btn" title="一键整理（自动分类）" @click="handleOrganize">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3l1.9 4.6L18.5 9.5 13.9 11.4 12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" />
              <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" />
            </svg>
          </button>
        <button class="lp-btn" title="扫描已安装应用" @click="showScanModal = true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
          <button class="lp-btn primary" title="添加应用" @click="showAddModal = true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 5v14M5 12h14" stroke-linecap="round" />
            </svg>
          </button>
          <button class="lp-btn" title="设置" @click="showSettings = true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
      </div>
    </header>

    <!-- 分类胶囊 -->
    <CategoryTabs />

    <!-- 应用网格 -->
    <main class="lp-content">
      <!-- 批量操作条 -->
      <div v-if="batchMode" class="batch-bar">
        <span class="batch-count">已选 {{ batchSelected.length }} 项</span>
        <button class="batch-link" @click="selectAllVisible">全选</button>
        <button class="batch-link" @click="clearBatchSelection">清空</button>
        <span class="batch-spacer"></span>
        <select v-model="batchCategory" class="batch-select">
          <option v-for="cat in movableCategories" :key="cat.id" :value="cat.id">{{ cat.name }}</option>
        </select>
        <button class="batch-btn" :disabled="batchSelected.length === 0" @click="handleBatchMove(batchCategory)">移入</button>
        <button class="batch-btn danger" :disabled="batchSelected.length === 0" @click="handleBatchDelete">删除</button>
        <button class="batch-btn ghost" @click="toggleBatchMode(false)">完成</button>
      </div>

      <template v-if="hasContent">
        <section v-for="(sec, secIndex) in sections" :key="sec.title" class="lp-section">
          <div class="sec-head">
            <h3 class="sec-title">{{ sec.title }}</h3>
            <span class="sec-count">{{ sec.items.length }}</span>
            <span class="sec-line"></span>
          </div>

          <AppGrid class="animate-fadeIn">
            <AppCard
              v-for="(item, index) in sec.items"
              :key="item.id"
              :item="item"
              :selected="cardIndex(secIndex, index) === selectedIndex"
              :batch-mode="batchMode"
              :batch-selected="batchSelected.includes(item.id)"
              :draggable="allowDrag"
              :class="{
                dragging: draggingId === item.id,
                'drop-before': dropTarget && dropTarget.id === item.id && dropTarget.position === 'before',
                'drop-after': dropTarget && dropTarget.id === item.id && dropTarget.position === 'after',
              }"
              @launch="handleCardLaunch(item)"
              @toggle-select="toggleBatchItem(item.id)"
              @dragstart="onCardDragStart($event, item)"
              @dragover="onCardDragOver($event, item)"
              @drop="onCardDrop($event, item)"
              @dragend="onCardDragEnd"
              @contextmenu="handleContextMenu($event, item)"
              @edit="handleEditItem(item)"
            />
          </AppGrid>
        </section>
      </template>

      <!-- 空状态 -->
      <EmptyState
        v-else
        :has-items="state.items.length > 0"
        @add="showAddModal = true"
      />
    </main>

    <!-- 底部快捷键提示 -->
    <div class="lp-hint">
      <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
      <span><kbd>Enter</kbd> 启动</span>
      <span><kbd>Esc</kbd> 清除</span>
    </div>

    <!-- 添加/编辑弹窗 -->
    <AddEditModal
      v-if="showAddModal || showEditModal"
      :item="editingItem"
      :default-category="defaultCategory"
      @close="showAddModal = false; showEditModal = false; editingItem = null"
    />

    <!-- 设置面板 -->
    <SettingsPanel
      v-if="showSettings"
      @close="showSettings = false"
    />

    <!-- 扫描已安装应用 -->
    <ScanAppsModal
      v-if="showScanModal"
      :default-category="defaultCategory"
      @close="showScanModal = false"
    />

    <!-- 右键菜单 -->
    <ContextMenu
      :visible="contextMenu.visible"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :item="contextMenu.item"
      @launch="contextMenu.item && handleLaunch(contextMenu.item)"
      @launch-admin="contextMenu.item && handleLaunch(contextMenu.item, true)"
      @edit="contextMenu.item && handleEditItem(contextMenu.item)"
    />
  </div>
</template>

<style scoped>
.launchpad {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  overflow: hidden;
  background:
    radial-gradient(900px 560px at 14% -12%, rgba(99, 102, 241, 0.16), transparent 62%),
    radial-gradient(820px 520px at 88% 4%, rgba(139, 92, 246, 0.14), transparent 62%),
    radial-gradient(760px 560px at 50% 112%, rgba(56, 189, 248, 0.10), transparent 60%),
    var(--bg-primary);
}

[data-theme="dark"] .launchpad {
  background:
    radial-gradient(900px 560px at 14% -12%, rgba(99, 102, 241, 0.22), transparent 62%),
    radial-gradient(820px 520px at 88% 4%, rgba(139, 92, 246, 0.16), transparent 62%),
    radial-gradient(760px 560px at 50% 112%, rgba(56, 189, 248, 0.08), transparent 60%),
    var(--bg-primary);
}

/* 顶部品牌栏 */
.lp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 16px 24px 8px;
  flex-shrink: 0;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.brand-logo {
  width: 36px;
  height: 36px;
  border-radius: 12px;
  display: block;
  flex-shrink: 0;
  filter: drop-shadow(0 4px 10px rgba(99, 102, 241, 0.32));
}

.brand-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.brand-name {
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.brand-meta {
  font-size: 11.5px;
  color: var(--text-tertiary);
  margin-top: 1px;
}

.lp-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

/* 顶部搜索：居中、限制最大宽度 */
.header-search {
  flex: 1;
  display: flex;
  justify-content: center;
  min-width: 140px;
}

.header-search > * {
  width: 100%;
  max-width: 560px;
}

.lp-btn {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  background: rgba(255, 255, 255, 0.62);
  color: var(--text-secondary);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  transition:
    background var(--transition-fast),
    color var(--transition-fast),
    border-color var(--transition-fast),
    box-shadow var(--transition-fast),
    transform var(--transition-fast);
}

[data-theme="dark"] .lp-btn {
  background: rgba(255, 255, 255, 0.05);
}

.lp-btn:hover {
  background: var(--bg-card);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
  transform: translateY(-1px);
}

.lp-btn:active {
  transform: scale(0.95);
}

.lp-btn.primary {
  background: var(--gradient-accent);
  border-color: transparent;
  color: #fff;
  box-shadow: var(--shadow-glow);
}

.lp-btn.primary:hover {
  filter: brightness(1.08);
  color: #fff;
}

.lp-btn.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
}

/* 应用网格区域 */
.lp-content {
  flex: 1;
  overflow-y: auto;
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: 4px 24px 44px;
}

/* 内容分区 */
.lp-section {
  margin-bottom: 20px;
}

/* 批量操作条 */
.batch-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  margin-bottom: 12px;
  border-radius: var(--radius-md);
  background: var(--bg-card);
  border: 1px solid var(--accent);
  box-shadow: var(--shadow-sm);
  font-size: 12px;
  color: var(--text-secondary);
}

.batch-count {
  font-weight: 600;
  color: var(--text-primary);
}

.batch-link {
  font-size: 12px;
  color: var(--accent);
  padding: 2px 6px;
  border-radius: 4px;
  transition: background var(--transition-fast);
}

.batch-link:hover {
  background: var(--accent-soft);
}

.batch-spacer {
  flex: 1;
}

.batch-select {
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 12px;
  outline: none;
}

.batch-btn {
  height: 28px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: 12px;
  background: var(--bg-tertiary);
  color: var(--text-primary);
  transition: background var(--transition-fast);
}

.batch-btn:hover:not(:disabled) {
  background: var(--bg-hover);
}

.batch-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.batch-btn.danger {
  background: rgba(239, 68, 68, 0.1);
  color: var(--danger);
}

.batch-btn.ghost {
  background: transparent;
  border: 1px solid var(--border-color);
}

.sec-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 4px 10px;
}

.sec-title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-secondary);
}

.sec-count {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-tertiary);
  background: var(--bg-tertiary);
  padding: 1px 6px;
  border-radius: 999px;
  line-height: 1.5;
}

.sec-line {
  flex: 1;
  height: 1px;
  background: var(--border-color);
}

/* 底部快捷键提示 */
.lp-hint {
  position: absolute;
  left: 50%;
  bottom: 10px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 14px;
  font-size: 10.5px;
  color: var(--text-tertiary);
  pointer-events: none;
  white-space: nowrap;
  z-index: 10;
}

.lp-hint kbd {
  display: inline-block;
  min-width: 16px;
  padding: 1px 4px;
  margin-right: 3px;
  border-radius: 4px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  font-family: inherit;
  font-size: 10px;
  text-align: center;
}

@media (max-width: 720px) {
  .lp-hint {
    display: none;
  }
  .lp-header {
    padding: 12px 16px 6px;
    gap: 12px;
  }
  .lp-content {
    padding: 4px 16px 24px;
  }
  .brand-text {
    display: none;
  }
}
</style>
