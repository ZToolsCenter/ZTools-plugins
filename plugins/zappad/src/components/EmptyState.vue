<script setup lang="ts">
/**
 * 空状态组件
 */
defineProps<{
  hasItems: boolean
}>()

defineEmits<{
  (e: 'add'): void
}>()
</script>

<template>
  <div class="empty-state animate-fadeIn">
    <!-- 图标 -->
    <div class="empty-icon">
      <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <path d="M9 9h6v6H9z" opacity="0.3" />
        <path d="M9 9h6" />
        <path d="M9 15h6" />
      </svg>
    </div>

    <!-- 文案 -->
    <h3 v-if="!hasItems" class="empty-title">开始收集常用应用</h3>
    <h3 v-else class="empty-title">没有找到匹配的应用</h3>

    <p class="empty-desc">
      <template v-if="!hasItems">
        添加您的第一个应用、文件或网站，让启动更高效。
      </template>
      <template v-else>
        尝试调整分类或清除搜索关键词。
      </template>
    </p>

    <!-- 添加按钮 -->
    <button v-if="!hasItems" class="add-first-btn" @click="$emit('add')">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M12 5v14M5 12h14" />
      </svg>
      添加第一个应用
    </button>
  </div>
</template>

<style scoped>
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 48px 20px;
  text-align: center;
  gap: 12px;
  color: var(--text-tertiary);
}

.empty-icon {
  width: 96px;
  height: 96px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 30px;
  background: linear-gradient(150deg, var(--accent-light), var(--bg-secondary));
  color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--border-color), var(--shadow-sm);
  margin-bottom: 6px;
}

.empty-title {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.empty-desc {
  font-size: 12.5px;
  max-width: 300px;
  line-height: 1.6;
}

.add-first-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 22px;
  background: var(--gradient-accent);
  color: #fff;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 500;
  margin-top: 10px;
  box-shadow: var(--shadow-glow);
  transition:
    transform var(--transition-fast),
    box-shadow var(--transition-fast),
    filter var(--transition-fast);
}

.add-first-btn:hover {
  filter: brightness(1.08);
  transform: translateY(-1px);
  box-shadow: 0 8px 24px rgba(99, 102, 241, 0.4);
}
</style>
