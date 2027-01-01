<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { TEXT_CATEGORY_LABELS } from '@/constants'
import { useListLayout } from '@/composables/useListLayout'
import RecordSummary from './RecordSummary.vue'

const props = defineProps({
  favorites: Array,
  query: String,
  items: { type: Array, required: true },
  loading: { type: Boolean, default: false },
  loadingMore: { type: Boolean, default: false },
  historyDirty: { type: Boolean, default: false },
  hasMore: { type: Boolean, default: true },
  pauseReason: { type: String, default: '' },
  unconfirmedEmpty: { type: Boolean, default: false },
  activeIndex: { type: Number, default: -1 },
  selectedItems: { type: Set, default: () => new Set() },
  activeTab: { type: String, required: true },
  hoverPreview: Boolean,
  split: { type: Boolean, default: false }
})

const emit = defineEmits([
  'quick', 'edit', 'pin', 'hover',
  'select',
  'dblclick',
  'contextmenu',
  'load-more',
  'continue-search',
  'show-text',
  'delete-favorite',
  'toggle-selection',
  'reorder-favorite'
])

const stars = computed(() => {
  const saved = new Set(props.favorites.map(starKey).filter(Boolean))
  return new Set(props.items.filter(item => saved.has(starKey(item))))
})
function starKey(item) {
  if (item.type === 'text') return typeof item.content === 'string' ? 't' + item.content : null
  if (item.type === 'image') return item.imagePath && 'i' + item.imagePath
  const paths = item.files?.map(f => f.path) || [item.filePath]
  return paths.length && paths.every(Boolean) ? 'f' + JSON.stringify(paths) : null
}
const listRef = ref(null)
const statusRef = ref(null)
const categoryLabel = computed(() => TEXT_CATEGORY_LABELS[props.activeTab])
const { isRestoredScroll, lastVisibleId } = useListLayout(listRef, props)
// 未选中为 undefined，单选为 0，多选从 1 编号。每行只比较自己的值，避免整组选区变动使所有行失效。
const selectionOrder = computed(() => {
  const order = new Map()
  const multiple = props.selectedItems.size > 1
  for (const item of props.selectedItems) order.set(item, multiple ? order.size + 1 : 0)
  return order
})
let listResizeObserver

// 代码、链接以实际记录是否填满可视区为准，忽略下方的查找状态栏。
function needsMore() {
  const list = listRef.value
  if (!list?.clientHeight) return false
  const threshold = categoryLabel.value ? (statusRef.value?.offsetHeight ?? 0) : 100
  return list.scrollHeight - list.scrollTop - list.clientHeight <= threshold
}

defineExpose({ needsMore, lastVisibleId })

const canLoadMore = computed(() => props.hasMore && !props.historyDirty && !props.loading && !props.loadingMore && !props.pauseReason)

// 首屏未填满或追加后仍在底部时继续补页。
function checkLoadMore() {
  if (!canLoadMore.value) return
  if (needsMore()) emit('load-more')
}

// 切换行高或调整窗口时只补未满一屏的记录，不使用滚动预取阈值。
function checkFill() {
  const list = listRef.value
  if (!canLoadMore.value || !list?.clientHeight) return
  const last = list.children[props.items.length - 1]
  if (!last || last.offsetTop + last.offsetHeight < list.clientHeight) emit('load-more')
}

function handleScroll() {
  if (!isRestoredScroll()) checkLoadMore()
}

// 分栏切回紧凑时可能正好被限制在底部，此时继续向下滚不会再产生 scroll。
function handleWheel(event) {
  if (event.deltaY > 0 && !event.ctrlKey && canLoadMore.value && isRestoredScroll()) checkLoadMore()
}

watch(
  () => [props.items.length, props.loading, props.loadingMore, props.hasMore],
  checkLoadMore,
  { flush: 'post' }
)
watch(() => props.split, checkFill, { flush: 'post' })
watch(() => props.historyDirty, checkFill, { flush: 'post' })
onMounted(() => {
  listResizeObserver = new ResizeObserver(checkFill)
  listResizeObserver.observe(listRef.value)
})
onBeforeUnmount(() => listResizeObserver?.disconnect())

/**
 * 双击记录正文时执行动作，行内按钮和复选框保留自己的行为。
 * @param {MouseEvent} event 列表项内的双击事件。
 * @param {number} index 记录在当前列表中的位置。
 * @returns {void} 无返回值。
 */
function handleRecordDoubleClick(event, index) {
  if (event.target?.closest?.('button, input')) return
  emit('dblclick', index)
}
const draggedIndex = ref(null)
const dropTargetIndex = ref(null)
const dropPosition = ref(null)
const canReorder = computed(() => props.activeTab === 'favorite' && props.items.length > 1)

let autoScrollFrame = null
let autoScrollDirection = 0
let favoriteKeySeed = 0
const favoriteKeys = new WeakMap()

const getItemKey = (item, index) => {
  if (props.activeTab === 'favorite') {
    if (!favoriteKeys.has(item)) {
      favoriteKeys.set(item, `favorite-${favoriteKeySeed++}`)
    }
    return favoriteKeys.get(item)
  }
  return item.id ?? index
}

const stopAutoScroll = () => {
  autoScrollDirection = 0
  if (autoScrollFrame !== null) {
    cancelAnimationFrame(autoScrollFrame)
    autoScrollFrame = null
  }
}

const runAutoScroll = () => {
  if (!autoScrollDirection || !listRef.value) {
    autoScrollFrame = null
    return
  }

  listRef.value.scrollTop += autoScrollDirection * 10
  autoScrollFrame = requestAnimationFrame(runAutoScroll)
}

const updateAutoScroll = (clientY) => {
  if (!listRef.value) return

  const rect = listRef.value.getBoundingClientRect()
  const threshold = Math.min(48, rect.height / 4)
  let nextDirection = 0

  if (clientY < rect.top + threshold) {
    nextDirection = -1
  } else if (clientY > rect.bottom - threshold) {
    nextDirection = 1
  }

  if (nextDirection === autoScrollDirection) return
  stopAutoScroll()
  autoScrollDirection = nextDirection

  if (autoScrollDirection) {
    autoScrollFrame = requestAnimationFrame(runAutoScroll)
  }
}

const resetDragState = () => {
  draggedIndex.value = null
  dropTargetIndex.value = null
  dropPosition.value = null
  stopAutoScroll()
}

const handleDragStart = (event, index) => {
  if (!canReorder.value) {
    event.preventDefault()
    return
  }

  draggedIndex.value = index
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', String(index))

  const itemElement = event.currentTarget.closest('.clipboard-item')
  if (itemElement) {
    event.dataTransfer.setDragImage(itemElement, 20, 20)
  }
}

const handleDragOver = (event, index) => {
  if (draggedIndex.value === null) return

  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'

  const rect = event.currentTarget.getBoundingClientRect()
  dropTargetIndex.value = index
  dropPosition.value = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

const handleListDragOver = (event) => {
  if (draggedIndex.value === null) return
  event.preventDefault()
  updateAutoScroll(event.clientY)
}

const handleListDragLeave = (event) => {
  if (!event.currentTarget.contains(event.relatedTarget)) {
    stopAutoScroll()
  }
}

const moveWithKeyboard = (index, offset) => {
  const toIndex = index + offset
  if (!canReorder.value || toIndex < 0 || toIndex >= props.items.length) return
  emit('reorder-favorite', { fromIndex: index, toIndex })
}

const handleDrop = (event) => {
  event.preventDefault()
  event.stopPropagation()

  const fromIndex = draggedIndex.value
  if (fromIndex === null || dropTargetIndex.value === null) {
    resetDragState()
    return
  }

  let toIndex = dropTargetIndex.value + (dropPosition.value === 'after' ? 1 : 0)
  if (fromIndex < toIndex) {
    toIndex--
  }
  toIndex = Math.max(0, Math.min(props.items.length - 1, toIndex))

  if (fromIndex !== toIndex) {
    emit('reorder-favorite', { fromIndex, toIndex })
  }

  resetDragState()
}

watch(() => props.activeTab, resetDragState)
onBeforeUnmount(resetDragState)
</script>

<template>
  <div
    ref="listRef"
    class="clipboard-list"
    :class="{ split, multi: selectedItems.size > 1 }"
    role="listbox"
    aria-multiselectable="true"
    @mousedown.capture="hoverPreview && emit('hover', null)"
    @scroll="handleScroll"
    @wheel.passive="handleWheel"
    @dragover="handleListDragOver"
    @dragleave="handleListDragLeave"
    @drop="handleDrop"
  >
    <!-- 空状态 -->
    <div v-if="!loading && !loadingMore && !pauseReason && !hasMore && !items.length" class="empty-state">
      <div class="empty-icon">
        <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"
            stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          <rect x="8" y="2" width="8" height="4" rx="1" ry="1"
            stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          <line x1="9" y1="12" x2="15" y2="12"
            stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          <line x1="9" y1="16" x2="13" y2="16"
            stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      </div>
      <div v-if="unconfirmedEmpty" class="empty-text" role="status">本次未读取到记录</div>
      <div v-else class="empty-text">{{ categoryLabel ? `未找到${categoryLabel}` : activeTab === 'favorite' ? '没有匹配的收藏' : '暂无剪贴板记录' }}</div>
      <button v-if="unconfirmedEmpty" class="search-action" type="button" :disabled="historyDirty" @click="emit('continue-search')">
        重试
      </button>
      <button v-else-if="categoryLabel" class="search-action" type="button" @click="emit('show-text')">
        查看全部文本
      </button>
    </div>

    <!-- 同 ID 刷新可能替换记录，重排会改变事件下标；两者都要更新行。 -->
    <div
      v-for="(item, index) in items"
      :key="getItemKey(item, index)"
      v-memo="[
        item, index, query, stars.has(item), activeIndex === index, selectionOrder.get(item),
        activeTab, canReorder, hoverPreview, draggedIndex === index,
        dropTargetIndex === index ? dropPosition : null
      ]"
      class="clipboard-item"
      :class="{
        'image-row': item.type === 'image',
        selected: selectionOrder.has(item),
        active: activeIndex === index,
        'is-sortable': canReorder,
        'is-dragging': draggedIndex === index,
        'drop-before': dropTargetIndex === index && dropPosition === 'before',
        'drop-after': dropTargetIndex === index && dropPosition === 'after'
      }"
      role="option"
      :aria-selected="selectionOrder.has(item)"
      @mousemove="hoverPreview && !$event.buttons && emit('hover', item)"
      @mouseleave="hoverPreview && emit('hover', null)"
      @click="emit('select', $event, index)"
      @dblclick="handleRecordDoubleClick($event, index)"
      @contextmenu="emit('contextmenu', $event, item, index)"
      @dragover="handleDragOver($event, index)"
      @drop="handleDrop"
    >
      <input
        class="selection-checkbox"
        type="checkbox"
        :checked="selectionOrder.has(item)"
        :aria-label="`选择第 ${index + 1} 条记录`"
        @click.stop="emit('toggle-selection', $event, index)"
        @dblclick.stop
        @keydown.space.stop
      />
      <span v-if="selectionOrder.get(item)" class="selection-order" aria-hidden="true">
        {{ selectionOrder.get(item) }}
      </span>
      <button
        v-if="canReorder"
        class="drag-handle"
        draggable="true"
        type="button"
        title="拖动排序"
        aria-label="拖动排序"
        @click.stop
        @dblclick.stop
        @dragstart.stop="handleDragStart($event, index)"
        @dragend.stop="resetDragState"
        @keydown.up.prevent.stop="moveWithKeyboard(index, -1)"
        @keydown.down.prevent.stop="moveWithKeyboard(index, 1)"
      >
        <svg viewBox="0 0 16 20" aria-hidden="true">
          <circle cx="5" cy="4" r="1.2" fill="currentColor" />
          <circle cx="11" cy="4" r="1.2" fill="currentColor" />
          <circle cx="5" cy="10" r="1.2" fill="currentColor" />
          <circle cx="11" cy="10" r="1.2" fill="currentColor" />
          <circle cx="5" cy="16" r="1.2" fill="currentColor" />
          <circle cx="11" cy="16" r="1.2" fill="currentColor" />
        </svg>
      </button>
      <RecordSummary :item="item" :query="query" />
      <div class="row-actions" @click.stop @dblclick.stop @mousedown.prevent>
        <button v-if="activeTab === 'favorite'" title="编辑收藏" aria-label="编辑收藏" @click="emit('edit', item)">✎</button>
        <template v-else>
          <button class="star" :class="{ saved: stars.has(item) }" :title="stars.has(item) ? '已收藏' : '快速收藏'" @click="emit('quick', item)">{{ stars.has(item) ? '★' : '☆' }}</button>
          <button :title="item.pinned ? '取消置顶' : '置顶'" @click="emit('pin', item)">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 3h10m-9 0 1 8-4 4h14l-4-4 1-8M12 15v6"/></svg>
          </button>
          <button title="更多" @click="emit('contextmenu', $event, item, index)">···</button>
        </template>
      </div>
      <button v-if="activeTab === 'favorite'" class="delete-btn" type="button"
        title="删除收藏" aria-label="删除收藏" @click.stop="emit('delete-favorite', index)">
        <svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>

    <!-- 加载更多状态 -->
    <div
      v-if="loading || loadingMore || pauseReason || (categoryLabel && items.length)"
      ref="statusRef"
      class="loading-more"
      :class="{ 'load-error': pauseReason === 'error', 'first-page': !items.length }"
      :role="pauseReason === 'error' ? 'alert' : 'status'"
    >
      <template v-if="loading || loadingMore">
        <div class="loading-more-spinner"></div>
        <span class="loading-more-text">{{ categoryLabel ? `正在查找${categoryLabel}…` : loading ? '正在更新…' : '加载更多...' }}</span>
      </template>
      <template v-else>
        <span v-if="pauseReason === 'error'" class="loading-more-text">
          {{ items.length ? '加载更多记录失败' : '读取剪贴板历史失败' }}
        </span>
        <span v-else-if="categoryLabel" class="loading-more-text">已找到 {{ items.length }} 条</span>
        <button v-if="pauseReason" class="search-action" type="button" :disabled="historyDirty" @click="emit('continue-search')">
          {{ pauseReason === 'error' ? '重试' : '继续查找' }}
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.clipboard-list {
  position: relative;
  flex: 1;
  min-width: 0;
  container-type: inline-size;
  overflow-y: auto;
  overflow-x: hidden;
  overflow-anchor: none;
  padding: 0 6px;
}

.clipboard-list.split {
  flex: 0 0 var(--list-width);
  /* 给拖动热区留出空间，避免覆盖列表滚动条。 */
  border-right: 6px solid transparent;
  padding-right: 0;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 80px 20px;
  background: var(--bg-surface);
}

.empty-icon {
  width: 48px;
  height: 48px;
  color: var(--text-tertiary);
  opacity: 0.3;
  margin-bottom: 16px;
}

.empty-icon svg {
  width: 100%;
  height: 100%;
}

.empty-text {
  color: var(--text-secondary);
  font-size: 14px;
}

.empty-state .search-action {
  margin-top: 12px;
}

.search-action {
  border: 1px solid var(--border-color);
  background: var(--bg-accent-light);
  color: var(--primary-color);
  padding: 6px 12px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
}

.search-action:hover,
.search-action:focus-visible {
  border-color: currentColor;
}

.clipboard-item {
  position: relative;
  display: flex;
  align-items: center;
  height: 44px;
  padding: 0 10px 0 36px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-color);
  cursor: pointer;
}

.split .clipboard-item { height: 52px; }
.clipboard-list .clipboard-item.image-row { height: 104px; }

.delete-btn {
  flex: none;
  width: 26px;
  height: 26px;
  margin-left: 4px;
  padding: 5px;
  border: none;
  border-radius: 5px;
  color: var(--text-secondary);
  background: transparent;
  cursor: pointer;
}

.delete-btn:hover { background: var(--bg-danger-light); color: var(--text-danger); }

.clipboard-item.is-sortable {
  padding-left: 56px;
}

.clipboard-item.is-dragging {
  opacity: 0.4;
}

.clipboard-item.drop-before::before,
.clipboard-item.drop-after::after {
  content: '';
  position: absolute;
  left: 4px;
  right: 4px;
  height: 2px;
  background: var(--primary-color);
  z-index: 2;
  pointer-events: none;
}

.clipboard-item.drop-before::before {
  top: -1px;
}

.clipboard-item.drop-after::after {
  bottom: -1px;
}

.drag-handle {
  position: absolute;
  top: 50%;
  left: 30px;
  width: 24px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  transform: translateY(-50%);
  padding: 0;
  color: var(--text-tertiary);
  background: transparent;
  border: 0;
  border-radius: 4px;
  cursor: grab;
  z-index: 1;
}

.drag-handle:hover {
  color: var(--primary-color);
  background: var(--bg-accent-light);
}

.drag-handle:active {
  cursor: grabbing;
}

.drag-handle:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 1px;
}

.drag-handle svg {
  width: 16px;
  height: 20px;
}

.selection-checkbox, .selection-order {
  position: absolute;
  top: 50%;
  left: 9px;
  width: 16px;
  height: 16px;
  margin: 0;
  transform: translateY(-50%);
  accent-color: var(--primary-color);
  cursor: pointer;
  z-index: 2;
}

.selection-order {
  display: grid;
  place-items: center;
  left: 7px;
  min-width: 20px;
  width: auto;
  height: 20px;
  border-radius: 6px;
  background: var(--primary-color);
  color: var(--text-white);
  font-size: 11px;
  font-weight: 600;
  pointer-events: none;
}

.selection-checkbox:focus-visible + .selection-order {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}

.clipboard-item:hover {
  background: var(--bg-hover);
}

@media (prefers-color-scheme: dark) {
  .clipboard-item:hover {
    background: rgba(72, 72, 72, 0.72);
  }
}

.clipboard-item.selected {
  background: var(--bg-accent-light);
}

.clipboard-item.selected:hover {
  background: var(--bg-accent-light);
}

.clipboard-item.active {
  box-shadow: inset 0 0 0 1.5px var(--primary-color);
  border-radius: 9px;
}

.loading-more {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 20px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-color);
}

.load-error.first-page {
  flex-direction: column;
  padding: 80px 20px;
  border-bottom: 0;
}

/* 预取可能在距列表末尾 100 px 时失败，重试入口应在当前视口可见。 */
.load-error:not(.first-page) {
  position: sticky;
  bottom: 0;
  z-index: 1;
  padding: 8px 12px;
  border-top: 1px solid var(--border-color);
}

.loading-more-spinner {
  width: 20px;
  height: 20px;
  border: 2px solid var(--spinner-bg);
  border-top: 2px solid var(--primary-color);
  border-radius: 50%;
  animation: spin 1s linear infinite;
}

@keyframes spin {
  0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }
}

.loading-more-text {
  color: var(--text-secondary);
  font-size: 14px;
}
</style>
