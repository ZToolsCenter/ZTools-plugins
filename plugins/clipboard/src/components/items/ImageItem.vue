<script setup>
defineProps({
  item: { type: Object, required: true },
  isFavoriteTab: { type: Boolean, default: false },
  canLocate: { type: Boolean, default: false },
  groupName: { type: String, default: '' }
})

const emit = defineEmits(['delete-favorite', 'preview-image', 'locate'])
</script>

<template>
  <div class="item-content">
    <div class="image-preview">
      <img :src="item.content" :alt="`图片 ${item.id}`" />
      <button
        type="button"
        class="preview-trigger-btn"
        title="预览大图 (Space)"
        @click.stop="emit('preview-image', item)"
        @dblclick.stop
      >
        预览大图
      </button>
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
        v-if="isFavoriteTab"
        class="delete-btn"
        @click.stop="emit('delete-favorite')"
        title="删除收藏"
      >
        ✕
      </button>
      <span class="meta-count">{{ item.size }}</span>
    </div>
  </div>
</template>

<style scoped>
.item-content {
  padding: 5px 10px;
}

.image-preview {
  position: relative;
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-app);
}

.image-preview img {
  width: 100%;
  max-height: 160px;
  object-fit: contain;
  display: block;
}

.preview-trigger-btn {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 4px 10px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.18s, background 0.18s;
}

.image-preview:hover .preview-trigger-btn,
.preview-trigger-btn:focus-visible {
  opacity: 1;
}

.preview-trigger-btn:hover {
  background: rgba(0, 0, 0, 0.82);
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
