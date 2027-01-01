<script setup>
defineProps({
  show: { type: Boolean, default: false },
  x: { type: Number, default: 0 },
  y: { type: Number, default: 0 },
  canFavorite: { type: Boolean, default: false },
  pinned: Boolean
})

const emit = defineEmits(['favorite', 'pin', 'delete'])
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
      <span>收藏并备注</span>
    </div>
    <button type="button" class="context-menu-item pin-action" @click="emit('pin')">
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"
        stroke-linecap="round" stroke-linejoin="round">
        <path d="M7 3h10m-9 0 1 8-4 4h14l-4-4 1-8M12 15v6" />
      </svg>
      <span>{{ pinned ? '取消置顶' : '置顶' }}</span>
    </button>
    <div class="context-menu-item context-menu-item--danger" @click="emit('delete')">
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

.pin-action { width: 100%; background: none; border: none; font-family: inherit; }
.pin-action svg { color: var(--primary-color); }

.context-menu-item--danger:hover {
  background: var(--bg-danger-light);
}
</style>
