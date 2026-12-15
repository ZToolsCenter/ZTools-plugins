<script setup>
import { TAB_DEFINITIONS } from '@/constants'

defineProps({
  activeTab: { type: String, required: true },
  counts: { type: Object, default: () => ({}) }
})

const emit = defineEmits(['update:activeTab'])
</script>

<template>
  <div class="tab-bar">
    <div
      v-for="tab in TAB_DEFINITIONS"
      :key="tab.key"
      class="tab-item"
      :class="{ active: activeTab === tab.key }"
      @click="emit('update:activeTab', tab.key)"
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
        <!-- 常用信息图标 -->
        <svg v-else-if="tab.key === 'quickInfo'" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M4 5h16M4 10h16M4 15h10M4 20h7"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"/>
        </svg>
        <!-- 常用网站图标 -->
        <svg v-else-if="tab.key === 'quickWebsite'" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <circle cx="12" cy="12" r="9"
            stroke="currentColor"
            stroke-width="2"/>
          <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"/>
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
      <span v-if="counts[tab.key]" class="tab-count">({{ counts[tab.key] }})</span>
    </div>
  </div>
</template>

<style scoped>
.tab-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 12px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-color);
  overflow-x: auto;
  scrollbar-width: none;
}

.tab-bar::-webkit-scrollbar {
  display: none;
}

.tab-item {
  position: relative;
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 5px;
  padding: 7px 11px;
  border-radius: 9px;
  cursor: pointer;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  transition: color 0.2s, background 0.2s, box-shadow 0.2s;
}

.tab-item:hover {
  color: var(--text-primary);
  background: var(--bg-hover-light);
}

.tab-item.active {
  color: var(--primary-color);
  background: var(--bg-accent-light);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary-color) 35%, transparent);
}

.tab-item.active .tab-icon svg {
  filter: drop-shadow(0 1px 3px color-mix(in srgb, var(--primary-color) 40%, transparent));
}

.tab-icon {
  display: flex;
  align-items: center;
  justify-content: center;
}

.tab-icon svg {
  width: 15px;
  height: 15px;
}

.tab-count {
  color: var(--primary-color);
  font-size: 11px;
  font-weight: 600;
}
</style>
