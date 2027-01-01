<script setup>
import { computed, ref, watch } from 'vue'
import { useRecordTime } from '@/composables/useRecordTime'
import { getTextCategory, TEXT_SCAN_LIMIT } from '@/utils/classifyText'
import { createTextPreview } from '@/utils/textPreview'
import TextCategoryIcon from './TextCategoryIcon.vue'

const props = defineProps({ query: String, item: { type: Object, required: true } })
const time = useRecordTime(props)
const failed = ref(false)
watch(() => props.item, () => { failed.value = false })
const category = computed(() => getTextCategory(props.item))
const summary = computed(() => {
  const item = props.item
  if (item.type === 'image') return failed.value || !item.content ? '图像不可用' : ''
  if (item.type === 'file') {
    const name = item.files?.[0]?.name || item.preview || '文件'
    return item.fileCount > 1 ? `${name} 等 ${item.fileCount} 项` : name
  }
  const content = item.content ?? item.preview ?? ''
  // 识别时会跳过开头的空白，代码首行可能在普通摘要的八行之外。
  const start = category.value.kind === 'code' ? content.slice(0, TEXT_SCAN_LIMIT).search(/\S/) : 0
  const { text } = createTextPreview(content, start)
  if (category.value.kind === 'link') return text.trim().replace(/^https?:\/\/[^/?#]+/i, '')
  return text.trim().split(/\r|\n/, 1)[0] || '空白文本'
})
function highlight(text) {
  const term = props.query?.trim()
  if (!term) return [text]
  const at = text.toLowerCase().indexOf(term.toLowerCase())
  return at < 0 ? [text] : [text.slice(0, at), text.slice(at, at + term.length), text.slice(at + term.length)]
}
const parts = computed(() => highlight(String(summary.value)))
const hostParts = computed(() => highlight(category.value.host || ''))
</script>

<template>
  <div class="item-content" :class="{ 'code-summary': category.kind === 'code', 'link-summary': category.kind === 'link' }">
    <img v-if="item.type === 'image' && item.content && !failed" :key="item.content" class="thumbnail"
      @error="failed = true" draggable="false" :src="item.content" loading="lazy" decoding="async" alt="图像缩略图" />
    <TextCategoryIcon v-else-if="category.kind !== 'text'" class="record-icon" :kind="category.kind" />
    <svg v-else class="record-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path v-if="item.type === 'file'" d="M3 5h7l2 3h9v12H3z" />
      <path v-else-if="item.type === 'image'" d="M3 4h18v16H3zM3 17l5-5 3 3 5-6 5 6M8 8h.1" />
      <path v-else d="M5 7V5h14v2m-7-2v14m-3 0h6" />
    </svg>
    <div class="summary">
      <svg v-if="item.pinned" class="pin-icon" viewBox="0 0 24 24" aria-label="已置顶" role="img"
        fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M7 3h10m-9 0 1 8-4 4h14l-4-4 1-8M12 15v6" />
      </svg>
      <span v-if="item.remark" class="meta-remark" :title="item.remark">{{ item.remark }}</span>
      <span v-if="category.kind === 'code'" class="meta-category">代码</span>
      <span v-if="item.type === 'text' && item.content == null" class="meta-count">仅摘要</span>
      <span v-if="summary || category.host" class="content-text" :data-text-id="item.id">
        <span v-if="category.host" class="meta-category" :title="category.host">{{ hostParts[0] }}<mark v-if="hostParts.length > 1">{{ hostParts[1] }}</mark>{{ hostParts[2] }}</span>{{ parts[0] }}<mark v-if="parts.length > 1">{{ parts[1] }}</mark>{{ parts[2] }}
      </span>
      <span class="badges" v-if="item.group || item.template || item.tags?.length">{{ [item.template && '模板', item.group, ...(item.tags || []).map(t => '#' + t)].filter(Boolean).join(' · ') }}</span>
    </div>
    <span class="meta-time">{{ time }}</span>
  </div>
</template>

<style scoped>
.item-content {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  line-height: 22px;
}

.record-icon, .thumbnail {
  width: 18px;
  height: 18px;
  justify-self: center;
  color: var(--primary-color);
}

.item-content:has(.thumbnail) {
  grid-template-columns: clamp(82px, 36cqi, 164px) minmax(0, 1fr) auto;
}

.thumbnail {
  width: 100%;
  height: 88px;
  object-fit: contain;
  border-radius: 6px;
  background: var(--soft);
  outline: 1px solid var(--border-color);
  outline-offset: -1px;
}

.badges {
  margin-left: auto;
  color: var(--text-secondary);
  font-size: 12px;
  max-width: 40%;
  flex: none;
}

@container (max-width: 300px) {
  .item-content:has(.thumbnail) {
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: 4px;
  }
  .item-content:has(.thumbnail) .summary { display: none; }
  .badges { display: none; }
}
.summary {
  display: flex;
  align-items: center;
  min-width: 0;
  overflow: hidden;
  gap: min(8px, 5%);
}

.pin-icon { flex: none; width: 15px; height: 15px; color: var(--primary-color); }

span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.meta-remark, .meta-category, .meta-count {
  flex: none;
  max-width: 42%;
  color: var(--primary-color);
  font-weight: 500;
  font-size: 12px;
}

.meta-remark {
  max-width: 32%;
  background: var(--bg-warning-light);
  color: var(--text-warning);
  padding: 0 5px;
  border-radius: 4px;
}

/* 域名和路径共用一条省略线，优先保留域名与端口。 */
.link-summary .content-text {
  font-size: 13px;
  color: var(--text-secondary);
  direction: ltr;
  unicode-bidi: isolate;
}
.link-summary .meta-category {
  color: var(--text-primary);
  margin-right: 2px;
  font-size: inherit;
  font-weight: 600;
}
.active .link-summary .meta-category { color: var(--primary-color); }
.code-summary .record-icon { color: var(--code-accent); }

/* 图标和色条标识代码，分类名称留给读屏软件。 */
.code-summary .meta-category {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
}

.code-summary .content-text {
  flex: 1;
  height: 24px;
  padding: 0 8px;
  border-left: 2px solid var(--code-accent);
  border-radius: 2px 5px 5px 2px;
  background: var(--code-bg);
  color: var(--code-fg);
  font: 13px/24px var(--code-font);
  white-space: pre;
  tab-size: 4;
}

.meta-time {
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  color: var(--text-secondary);
}

@container (max-width: 280px) {
  .item-content { gap: 6px; }
  .summary { gap: 4px; }
  .code-summary .content-text { padding-inline: 4px; }
}
</style>
