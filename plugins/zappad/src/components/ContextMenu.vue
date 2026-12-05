<script setup lang="ts">
/**
 * 右键上下文菜单
 */
import { computed } from 'vue'
import type { LaunchItem } from '../types'
import { toggleFavorite, removeItem } from '../store/appStore'
import { safeNotify } from '../composables/useZTools'

const props = defineProps<{
  visible: boolean
  x: number
  y: number
  item: LaunchItem | null
}>()

const emit = defineEmits<{
  (e: 'launch'): void
  (e: 'launch-admin'): void
  (e: 'edit'): void
}>()

const menuStyle = computed(() => {
  if (!props.visible) return { display: 'none' }
  return {
    left: `${props.x}px`,
    top: `${props.y}px`,
  }
})

function handleFavorite() {
  if (props.item) {
    toggleFavorite(props.item.id)
  }
}

function handleRemove() {
  if (!props.item) return
  if (confirm(`确定删除 "${props.item.name}"？`)) {
    removeItem(props.item.id)
    safeNotify('已删除')
  }
}

function handleCopyPath() {
  if (!props.item) return
  navigator.clipboard?.writeText(props.item.path)
  safeNotify('路径已复制')
}
</script>

<template>
  <div class="context-menu animate-scaleIn" :style="menuStyle" @click.stop>
    <button class="menu-item" @click="emit('launch')">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="5 3 19 12 5 21 5 3" />
      </svg>
      启动
    </button>

    <button
      v-if="item && item.type !== 'url' && item.type !== 'uwp'"
      class="menu-item"
      @click="emit('launch-admin')"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        <path d="M9 12l2 2 4-4" />
      </svg>
      以管理员身份运行
    </button>

    <div class="menu-divider"></div>

    <button class="menu-item" @click="handleFavorite">
      <svg width="14" height="14" viewBox="0 0 24 24" :fill="item?.favorite ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2">
        <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
      </svg>
      {{ item?.favorite ? '取消收藏' : '加入收藏' }}
    </button>

    <button class="menu-item" @click="emit('edit')">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
      </svg>
      编辑
    </button>

    <button class="menu-item" @click="handleCopyPath">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
        <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
      </svg>
      复制路径
    </button>

    <div class="menu-divider"></div>

    <button class="menu-item danger" @click="handleRemove">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 6h18" />
        <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
        <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
      </svg>
      删除
    </button>
  </div>
</template>

<style scoped>
.context-menu {
  position: fixed;
  z-index: 2000;
  min-width: 160px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
  padding: 6px;
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  color: var(--text-primary);
  text-align: left;
  transition: background var(--transition-fast);
}

.menu-item:hover {
  background: var(--bg-hover);
}

.menu-item.danger {
  color: var(--danger);
}

.menu-item.danger:hover {
  background: rgba(239, 68, 68, 0.1);
}

.menu-divider {
  height: 1px;
  background: var(--border-color);
  margin: 6px 8px;
}
</style>
