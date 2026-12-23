<script setup>
import { computed } from 'vue'
import { QUICK_INFO_TAB, QUICK_WEBSITE_TAB } from '@/constants'

const props = defineProps({
  show: { type: Boolean, default: false },
  x: { type: Number, default: 0 },
  y: { type: Number, default: 0 },
  canFavorite: { type: Boolean, default: false },
  item: { type: Object, default: null },
  activeTab: { type: String, default: 'all' }
})

const emit = defineEmits([
  'favorite',
  'delete',
  'add-info',
  'add-website',
  'edit',
  'remove'
])

const isCollectionTab = computed(() =>
  props.activeTab === QUICK_INFO_TAB || props.activeTab === QUICK_WEBSITE_TAB
)
const canAdd = computed(() => !isCollectionTab.value && !!props.item)
const canAddWebsite = computed(() => canAdd.value && props.item?.type === 'text')
const canEditCollection = computed(() => isCollectionTab.value && !!props.item)
</script>

<template>
  <div
    v-if="show"
    class="context-menu"
    :style="{ left: x + 'px', top: y + 'px' }"
    @click.stop
  >
    <div v-if="canFavorite" class="context-menu-item" @click="emit('favorite')">
      <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"/>
      </svg>
      <span>收藏</span>
    </div>
    <div v-if="canAdd" class="context-menu-item" @click="emit('add-info')">
      <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <path d="M4 6h11M4 11h11M4 16h6M18 14v6M15 17h6"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"/>
      </svg>
      <span>添加到常用信息</span>
    </div>
    <div v-if="canAddWebsite" class="context-menu-item" @click="emit('add-website')">
      <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" />
        <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"/>
      </svg>
      <span>添加到常用网站</span>
    </div>
    <div v-if="canEditCollection" class="context-menu-item" @click="emit('edit')">
      <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <path d="M14 5l5 5M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20z"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"/>
      </svg>
      <span>编辑</span>
    </div>
    <div
      v-if="!isCollectionTab"
      class="context-menu-item context-menu-item--danger"
      @click="emit('delete')"
    >
      <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <path d="M3 6h18M8 6V4c0-1.1.9-2 2-2h4c1.1 0 2 .9 2 2v2m3 0v14c0 1.1-.9 2-2 2H7c-1.1 0-2-.9-2-2V6h14z"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"/>
        <path d="M10 11v6M14 11v6"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"/>
      </svg>
      <span>删除</span>
    </div>
    <div
      v-if="canEditCollection"
      class="context-menu-item context-menu-item--danger"
      @click="emit('remove')"
    >
      <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <path d="M3 6h18M8 6V4c0-1.1.9-2 2-2h4c1.1 0 2 .9 2 2v2m3 0v14c0 1.1-.9 2-2 2H7c-1.1 0-2-.9-2-2V6h14z"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"/>
        <path d="M10 11v6M14 11v6"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"/>
      </svg>
      <span>删除</span>
    </div>
  </div>
</template>

<style scoped>
.context-menu {
  position: fixed;
  background: rgba(255, 255, 255, 0.95);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border-radius: 8px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  padding: 4px;
  min-width: 120px;
  z-index: 2000;
  border: 1px solid var(--border-color);
}

@media (prefers-color-scheme: dark) {
  .context-menu {
    background: rgba(30, 30, 50, 0.95);
  }
}

.context-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  cursor: pointer;
  border-radius: 4px;
  transition: background 0.2s;
  color: var(--text-primary);
  font-size: 14px;
}

.context-menu-item:hover {
  background: var(--bg-hover);
}

.context-menu-item svg {
  width: 16px;
  height: 16px;
  color: var(--icon-warning);
}

.context-menu-item--danger svg {
  color: var(--text-danger);
}

.context-menu-item--danger:hover {
  background: var(--bg-danger-light);
}
</style>
