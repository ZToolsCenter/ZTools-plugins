<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { filterMiniItems, MINI_PAGE_SIZE, toMiniItem } from '@/utils/miniFormat'

const items = ref([])
const keyword = ref('')
const activeType = ref('all')
const loading = ref(false)
const statusText = ref('')
let statusTimer = null
let listenerBound = false

const visibleItems = computed(() =>
  filterMiniItems(items.value, keyword.value, activeType.value)
)

const types = [
  { key: 'all', label: '全部' },
  { key: 'text', label: '文本' },
  { key: 'image', label: '图片' },
  { key: 'file', label: '文件' }
]

const flash = (message) => {
  statusText.value = message
  if (statusTimer) clearTimeout(statusTimer)
  statusTimer = setTimeout(() => { statusText.value = '' }, 1400)
}

const fetchItems = async () => {
  loading.value = true
  try {
    const result = await window.ztools.clipboard.getHistory(1, MINI_PAGE_SIZE)
    items.value = (result.items || []).map(toMiniItem).filter(Boolean)
  } catch (error) {
    console.error('浮窗读取剪贴板历史失败:', error)
    items.value = []
  } finally {
    loading.value = false
  }
}

const chooseItem = async (item) => {
  try {
    await window.ztools.clipboard.write(item.id, true)
    flash('已复制并粘贴')
  } catch (error) {
    console.error('浮窗复制失败:', error)
    flash('复制失败')
  }
}

const copyOnly = async (item) => {
  try {
    await window.ztools.clipboard.write(item.id, false)
    flash('仅复制到剪贴板')
  } catch (error) {
    console.error('浮窗复制失败:', error)
    flash('复制失败')
  }
}

const closeWindow = () => {
  try {
    if (window.zclipboardCloseWindow) window.zclipboardCloseWindow()
    else window.close()
  } catch (error) {
    console.error('关闭浮窗失败:', error)
  }
}

const handleKeydown = (event) => {
  if (event.key === 'Escape') closeWindow()
}

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  await fetchItems()
  try {
    window.ztools.clipboard.onChange(() => fetchItems())
    listenerBound = true
  } catch (error) {
    console.error('浮窗监听剪贴板变化失败:', error)
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
  if (statusTimer) clearTimeout(statusTimer)
})
</script>

<template>
  <div class="mini-panel">
    <header class="mini-head">
      <div class="mini-brand">
        <span class="mini-logo">Z</span>
        <span class="mini-title">z剪切板</span>
        <span class="mini-badge">置顶</span>
      </div>
      <div class="mini-head-actions">
        <button type="button" class="mini-icon-btn" title="刷新" @click="fetchItems">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" />
          </svg>
        </button>
        <button type="button" class="mini-icon-btn mini-close" title="关闭 (Esc)" @click="closeWindow">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
    </header>

    <div class="mini-search">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
      </svg>
      <input v-model="keyword" type="text" placeholder="筛选剪贴板内容..." />
    </div>

    <div class="mini-types">
      <button
        v-for="type in types"
        :key="type.key"
        type="button"
        :class="['mini-type', { active: activeType === type.key }]"
        @click="activeType = type.key"
      >{{ type.label }}</button>
    </div>

    <div class="mini-list">
      <div v-if="loading && items.length === 0" class="mini-empty">加载中...</div>
      <div v-else-if="visibleItems.length === 0" class="mini-empty">
        {{ items.length === 0 ? '暂无剪贴板记录' : '没有匹配的内容' }}
      </div>
      <div
        v-for="item in visibleItems"
        :key="item.id"
        class="mini-item"
        :class="`mini-item--${item.type}`"
        :title="item.label"
        @click="chooseItem(item)"
      >
        <span class="mini-item-dot" />
        <span class="mini-item-text">{{ item.label }}</span>
        <button type="button" class="mini-copy-only" title="仅复制" @click.stop="copyOnly(item)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
          </svg>
        </button>
      </div>
    </div>

    <footer class="mini-foot">
      <span v-if="statusText" class="mini-status">{{ statusText }}</span>
      <span v-else>点击条目复制并粘贴 · 右侧按钮仅复制</span>
      <span class="mini-count">{{ visibleItems.length }} 条</span>
    </footer>
  </div>
</template>

<style scoped>
.mini-panel {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: rgba(28, 30, 40, 0.92);
  color: #f2f3f7;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 12px;
  box-shadow: 0 10px 32px rgba(0, 0, 0, 0.36);
  font-size: 13px;
  backdrop-filter: blur(12px);
}

.mini-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px 8px 12px;
  background: rgba(255, 255, 255, 0.05);
  -webkit-app-region: drag;
  cursor: move;
}

.mini-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.mini-logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  background: linear-gradient(135deg, #1a73e8, #7c4dff);
  color: #fff;
  font-weight: 700;
  font-size: 12px;
}

.mini-title {
  font-weight: 600;
  font-size: 13px;
}

.mini-badge {
  padding: 1px 6px;
  border-radius: 8px;
  background: rgba(124, 77, 255, 0.25);
  color: #c4b5ff;
  font-size: 10px;
}

.mini-head-actions {
  display: flex;
  gap: 2px;
  -webkit-app-region: no-drag;
}

.mini-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: rgba(255, 255, 255, 0.72);
  cursor: pointer;
}

.mini-icon-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
}

.mini-icon-btn svg {
  width: 14px;
  height: 14px;
}

.mini-close:hover {
  background: #e5484d;
}

.mini-search {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 10px 4px;
  padding: 5px 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.2);
}

.mini-search svg {
  width: 14px;
  height: 14px;
  color: rgba(255, 255, 255, 0.5);
  flex-shrink: 0;
}

.mini-search input {
  width: 100%;
  border: 0;
  outline: 0;
  background: transparent;
  color: #fff;
  font: inherit;
  font-size: 12px;
}

.mini-search input::placeholder {
  color: rgba(255, 255, 255, 0.4);
}

.mini-types {
  display: flex;
  gap: 4px;
  padding: 4px 10px 6px;
}

.mini-type {
  padding: 3px 9px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.7);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.mini-type:hover {
  color: #fff;
}

.mini-type.active {
  background: linear-gradient(135deg, #1a73e8, #7c4dff);
  color: #fff;
}

.mini-list {
  flex: 1;
  overflow-y: auto;
  padding: 0 6px 6px;
}

.mini-list::-webkit-scrollbar {
  width: 6px;
}

.mini-list::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.18);
  border-radius: 3px;
}

.mini-empty {
  padding: 28px 8px;
  text-align: center;
  color: rgba(255, 255, 255, 0.45);
}

.mini-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.15s;
}

.mini-item:hover {
  background: rgba(255, 255, 255, 0.09);
}

.mini-item-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #8ab4f8;
  flex-shrink: 0;
}

.mini-item--image .mini-item-dot {
  background: #81c995;
}

.mini-item--file .mini-item-dot {
  background: #fdd663;
}

.mini-item-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: rgba(255, 255, 255, 0.9);
}

.mini-copy-only {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: rgba(255, 255, 255, 0.55);
  cursor: pointer;
  opacity: 0;
  flex-shrink: 0;
}

.mini-item:hover .mini-copy-only {
  opacity: 1;
}

.mini-copy-only:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
}

.mini-copy-only svg {
  width: 13px;
  height: 13px;
}

.mini-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.45);
  font-size: 10px;
}

.mini-status {
  color: #8ab4f8;
}

.mini-count {
  flex-shrink: 0;
}
</style>
