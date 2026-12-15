<script setup>
import { computed } from 'vue'
import { getHostname } from '@/utils/collectionUtils'

const props = defineProps({
  item: { type: Object, required: true },
  listIndex: { type: Number, required: true },
  isCollectionTab: { type: Boolean, default: false }
})

const emit = defineEmits(['copy-item', 'edit-item', 'delete-item'])

const hostname = computed(() => getHostname(props.item.url || props.item.content || ''))
</script>

<template>
  <div class="item-content">
    <div class="website-head">
      <svg class="website-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.7" />
        <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"
          stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
      </svg>
      <span class="website-name" :title="item.name">{{ item.name }}</span>
      <span v-if="isCollectionTab" class="kind-badge">常用网站</span>
      <span v-if="hostname" class="website-host">{{ hostname }}</span>
    </div>
    <div class="website-url" :title="item.url">{{ item.url }}</div>
    <div class="item-meta">
      <span class="meta-time">{{ item.time }}</span>
      <span
        v-for="tag in item.tags || []"
        :key="tag"
        class="meta-tag"
      >{{ tag }}</span>
      <span v-if="item.remark" class="meta-remark" :title="item.remark">{{ item.remark }}</span>
      <button class="inline-btn" title="复制网址" @click.stop="emit('copy-item', listIndex)">复制</button>
      <button v-if="isCollectionTab" class="inline-btn" title="编辑" @click.stop="emit('edit-item', listIndex)">编辑</button>
      <button v-if="isCollectionTab" class="inline-btn inline-btn--danger" title="删除" @click.stop="emit('delete-item', listIndex)">删除</button>
    </div>
  </div>
</template>

<style scoped>
.item-content {
  padding: 7px 10px;
}

.website-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.website-icon {
  width: 15px;
  height: 15px;
  color: var(--primary-color);
  flex-shrink: 0;
}

.website-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kind-badge {
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: 4px;
  background: var(--brand-web-color);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
}

.website-host {
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--primary-color);
  background: var(--bg-accent-light);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.website-url {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-tertiary);
}

.meta-time {
  margin-right: auto;
}

.meta-tag {
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--primary-color);
  background: var(--bg-accent-light);
}

.meta-remark {
  max-width: 220px;
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-warning);
  background: var(--bg-warning-light);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inline-btn {
  padding: 1px 7px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--primary-color);
  font-size: 12px;
  cursor: pointer;
}

.inline-btn:hover {
  background: var(--bg-accent-light);
}

.inline-btn--danger {
  color: var(--text-danger);
}

.inline-btn--danger:hover {
  background: var(--bg-danger-light);
}
</style>
