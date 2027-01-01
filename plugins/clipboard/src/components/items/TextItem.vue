<script setup>
import { computed } from 'vue'
import { createTextPreview } from '@/utils/textPreview'

const props = defineProps({
  item: { type: Object, required: true },
  listIndex: { type: Number, required: true },
  isExpanded: { type: Boolean, default: false },
  needsExpand: { type: Boolean, default: false },
  isFavoriteTab: { type: Boolean, default: false },
  canLocate: { type: Boolean, default: false },
  groupName: { type: String, default: '' }
})

const emit = defineEmits(['toggle-expand', 'delete-favorite', 'locate'])
const preview = computed(() => createTextPreview(props.item.content ?? ''))
</script>

<template>
  <div class="item-content">
    <div
      class="content-text"
      :data-text-id="item.id"
      :data-overflow-index="!isExpanded && !preview.truncated ? listIndex : null"
      :class="{
        'text-collapsed': !isExpanded,
        'text-expanded': isExpanded
      }"
    >
      {{ isExpanded ? item.content : preview.text }}
    </div>
    <div class="item-meta">
      <span class="meta-time">{{ item.time }}</span>
      <span v-if="groupName" class="meta-group" :title="`分组: ${groupName}`">{{ groupName }}</span>
      <span v-if="item.remark" class="meta-remark" :title="item.remark">{{ item.remark }}</span>
      <span v-if="item.appName" class="meta-app">{{ item.appName }}</span>
      <button
        v-if="canLocate"
        type="button"
        class="locate-btn"
        title="清空搜索并定位到该记录前后的剪贴板上下文"
        @click.stop="emit('locate', item)"
        @dblclick.stop
      >
        定位附近
      </button>
      <button
        v-if="isExpanded || preview.truncated || needsExpand"
        class="expand-btn"
        @click.stop="emit('toggle-expand')"
      >
        <span class="expand-icon">{{ isExpanded ? '▲' : '▼' }}</span>
        <span>{{ isExpanded ? '收起' : '展开' }}</span>
      </button>
      <button
        v-if="isFavoriteTab"
        class="delete-btn"
        @click.stop="emit('delete-favorite')"
        title="删除收藏"
      >
        ✕
      </button>
      <span class="meta-count">{{ item.charCount }} 字符</span>
    </div>
  </div>
</template>

<style scoped>
.item-content {
  padding: 5px 10px;
}

.content-text {
  color: var(--text-primary);
  font-size: 14px;
  line-height: 1.4;
  word-break: break-all;
  white-space: pre-wrap;
}

.text-collapsed {
  max-height: 8lh;
  overflow: hidden;
  position: relative;
}

.text-expanded {
  max-height: none;
}

.item-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-tertiary);
  font-size: 12px;
  position: relative;
  margin-top: 4px;
}

.meta-time {
  flex: 1;
}

.meta-group {
  display: inline-flex;
  align-items: center;
  max-width: 120px;
  padding: 2px 7px;
  background: var(--bg-hover);
  color: var(--text-secondary);
  border-radius: 4px;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta-app {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  background: var(--bg-accent-light);
  color: var(--primary-color);
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
}

.meta-remark {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 220px;
  padding: 2px 8px;
  background: var(--bg-warning-light);
  color: var(--text-warning);
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.locate-btn {
  border: 1px solid var(--border-color);
  background: var(--bg-surface);
  color: var(--primary-color);
  border-radius: 4px;
  padding: 2px 7px;
  font-size: 11px;
  cursor: pointer;
  transition: background 0.18s, border-color 0.18s;
}

.locate-btn:hover {
  background: var(--bg-accent-light);
  border-color: var(--primary-color);
}

.expand-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  background: none;
  border: none;
  color: var(--primary-color);
  cursor: pointer;
  font-size: 12px;
  padding: 4px 8px;
  border-radius: 4px;
  transition: background 0.2s;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
}

.expand-btn:hover {
  background: var(--bg-accent-light);
}

.expand-icon {
  font-size: 10px;
}

.delete-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  color: var(--text-tertiary);
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 4px;
  transition: all 0.2s;
  font-size: 16px;
}

.delete-btn:hover {
  color: var(--text-danger);
  background: var(--bg-danger-light);
}

.meta-count {
  color: var(--text-secondary);
}
</style>
