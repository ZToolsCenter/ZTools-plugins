<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import TextCategoryIcon from './TextCategoryIcon.vue'
import LayoutSwitch from './LayoutSwitch.vue'

const props = defineProps({
  tabs: { type: Array, required: true },
  activeTab: { type: String, required: true },
  layout: { type: String, required: true },
  narrow: { type: Boolean, default: false },
  favoriteCount: { type: Number, default: 0 }
})

const emit = defineEmits(['update:activeTab', 'choose-layout', 'reorder'])
const bar = ref(null)
const indicator = ref(null)
let observer
const dragged = ref(null)
const target = ref(null)

function move(from, to) {
  if (from == null || from === to || to < 0 || to >= props.tabs.length) return
  const keys = props.tabs.map(tab => tab.key)
  keys.splice(to, 0, ...keys.splice(from, 1))
  emit('reorder', keys)
}

function startDrag(event, index) {
  dragged.value = index
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', props.tabs[index].label)
}

function endDrag() {
  dragged.value = target.value = null
}

function revealActiveTab() {
  const active = bar.value?.querySelector('.active')
  if (!active || !indicator.value) return
  active.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  indicator.value.style.width = `${active.offsetWidth}px`
  indicator.value.style.transform = `translateX(${active.offsetLeft}px)`
}

watch(() => [props.tabs, props.activeTab, props.favoriteCount], revealActiveTab, { flush: 'post' })
onMounted(() => {
  observer = new ResizeObserver(revealActiveTab)
  observer.observe(bar.value)
  revealActiveTab()
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <header class="tab-header">
  <div ref="bar" class="tab-bar" role="group" aria-label="剪贴簿分类">
    <span ref="indicator" class="tab-indicator" aria-hidden="true"></span>
    <button
      v-for="(tab, index) in tabs"
      :key="tab.key"
      type="button"
      class="tab-item"
      :class="{ active: activeTab === tab.key, dragging: dragged === index,
        before: target === index && dragged > index, after: target === index && dragged < index }"
      :aria-pressed="activeTab === tab.key"
      draggable="true"
      :title="tab.label + ' · Ctrl / ⌘ ' + (index + 1) + ' · 拖动排序'"
      @dragstart="startDrag($event, index)"
      @dragover="dragged != null && ($event.preventDefault(), target = index)"
      @drop.prevent="move(dragged, index); endDrag()"
      @dragend="endDrag"
      @keydown.alt.left.prevent.stop="move(index, index - 1)"
      @keydown.alt.right.prevent.stop="move(index, index + 1)"
      @click="$event.detail && $event.currentTarget.blur(); emit('update:activeTab', tab.key)"
    >
      <span class="tab-icon">
        <!-- 全部图标 -->
        <svg v-if="tab.key === 'all'" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"/>
        </svg>
        <!-- 文本图标 -->
        <svg v-else-if="tab.key === 'text'" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6z"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"/>
          <path d="M14 2v6h6M16 13H8M16 17H8M10 9H8"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"/>
        </svg>
        <TextCategoryIcon v-else-if="tab.key === 'code' || tab.key === 'link'" :kind="tab.key" />
        <!-- 图像图标 -->
        <svg v-else-if="tab.key === 'image'" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"/>
          <circle cx="8.5" cy="8.5" r="1.5"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"/>
          <path d="M21 15l-5-5L5 21"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"/>
        </svg>
        <!-- 文件图标 -->
        <svg v-else-if="tab.key === 'file'" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"/>
        </svg>
        <!-- 收藏图标 -->
        <svg v-else-if="tab.key === 'favorite'" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"/>
        </svg>
      </span>
      <span class="tab-label">{{ tab.label }}</span>
      <span v-if="tab.key === 'favorite' && favoriteCount" class="tab-count">({{ favoriteCount }})</span>
    </button>
  </div>
  <LayoutSwitch v-if="!narrow" :layout="layout" @choose="emit('choose-layout', $event)" />
  </header>
</template>

<style scoped>
.tab-header {
  display: flex;
  align-items: center;
  flex: none;
  gap: 8px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border-color);
}

.tab-bar {
  position: relative;
  flex: 1;
  display: flex;
  overflow-x: auto;
  background: var(--bg-surface);
  height: 47px;
}

[data-motion='standard'] .tab-bar { scroll-behavior: smooth; }

.tab-indicator {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 2px;
  pointer-events: none;
  border-radius: 9px;
  background: var(--primary-color);
  transition: transform var(--motion-surface) cubic-bezier(.2, .85, .25, 1.06), width var(--motion-surface) var(--ease-out);
}

.tab-bar::-webkit-scrollbar {
  height: 4px;
}

.tab-item {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  white-space: nowrap;
  gap: 4px;
  padding: 0 clamp(7px, calc(4vw - 22px), 16px);
  user-select: none;
  cursor: pointer;
  background: transparent;
  border: none;
  font-family: inherit;
  font-weight: 500;
  color: var(--text-secondary);
  font-size: 14px;
  border-radius: 9px;
  height: 33px;
  margin-top: 7px;
}

.tab-item.dragging { opacity: .4 }
.tab-item.before { box-shadow: inset 2px 0 var(--primary-color) }
.tab-item.after { box-shadow: inset -2px 0 var(--primary-color) }
.tab-item:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: -3px;
}

.tab-item:hover {
  color: var(--text-primary);
  background: var(--bg-hover-light);
}

.tab-item.active {
  color: var(--primary-color);
  background: transparent;
}

.tab-icon {
  display: none;
  align-items: center;
  justify-content: center;
}

.tab-icon svg {
  width: 16px;
  height: 16px;
}

.tab-count {
  color: var(--text-tertiary);
  font-size: 12px;
}
</style>
