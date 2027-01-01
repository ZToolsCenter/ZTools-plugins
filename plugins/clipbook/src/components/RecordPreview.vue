<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { TEXT_CATEGORY_LABELS } from '@/constants'
import { useRecordTime } from '@/composables/useRecordTime'
import { getTextCategory } from '@/utils/classifyText'
import { shouldUseNativeCopy } from '@/utils/nativeCopy'
import TextItem from './items/TextItem.vue'
import ImageItem from './items/ImageItem.vue'
import FileItem from './items/FileItem.vue'

const props = defineProps({
  item: { type: Object, default: null },
  writeBlocked: { type: Boolean, default: false },
  split: { type: Boolean, default: false },
  hovering: Boolean,
  expanded: { type: Boolean, default: false }
})
const emit = defineEmits(['close', 'toggle-expand', 'copy-item'])
const surface = ref(null)
const body = ref(null)
const wrap = ref(false)
const time = useRecordTime(props)
const source = computed(() => props.item?.appName || props.item?.bundleId)
const category = computed(() => props.item && getTextCategory(props.item))
const isCode = computed(() => category.value?.kind === 'code')
const label = computed(() => {
  const item = props.item
  if (item.type === 'image') return '图像'
  if (item.type === 'file') return '文件'
  return TEXT_CATEGORY_LABELS[category.value.kind] || '文本'
})

// 弹窗打开时全局快捷键暂停；分栏仍由列表处理有序多选复制。
async function openLink() {
  try {
    if (category.value.kind !== 'link') return
    const url = new URL(props.item.content.trim())
    if (!['http:', 'https:'].includes(url.protocol)) return
    await window.ztools.shellOpenExternal(url.href)
  } catch { window.ztools.showToast?.('无法打开链接') }
}

function copyCode(event) {
  if (props.split || !isCode.value || shouldUseNativeCopy(event)) return
  event.preventDefault()
  emit('copy-item', props.item)
}

onMounted(() => {
  if (!props.split) surface.value.showModal()
})
watch(() => props.item, () => {
  wrap.value = false
  // 等选择编号、预览正文和底栏一起更新完，避免在渲染中途强制布局。
  nextTick(() => body.value?.scrollTo(0, 0))
})
</script>

<template>
  <component :is="split ? 'aside' : 'dialog'" ref="surface" class="record-preview" aria-label="记录预览"
    @keydown.ctrl.c.exact="copyCode" @keydown.meta.c.exact="copyCode"
    @cancel.prevent="emit('close')" @click.self="!split && emit('close')">
    <div v-if="item" class="preview-content">
      <header :class="{ 'code-header': isCode }">
        <h2>{{ label }}</h2>
        <span v-if="hovering" class="hover-label">悬停预览 · 未选中</span>
        <span v-if="item.type === 'text'">{{ item.content == null ? '仅摘要' : `${item.content.length} 字符` }}</span>
        <span v-else-if="item.type === 'file'">{{ item.files?.length || 0 }} 个项目</span>
        <template v-if="isCode && !hovering">
          <button type="button" class="code-action" :aria-pressed="wrap" @click="wrap = !wrap">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 5h18M3 11h14a4 4 0 1 1 0 8h-4m3-3-3 3 3 3M3 18h5" />
            </svg>
            自动换行
          </button>
          <button type="button" class="code-action" :disabled="writeBlocked"
            :title="writeBlocked ? '请先刷新历史或重新选择记录' : undefined" @click="emit('copy-item', item)">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="8" y="8" width="13" height="13" rx="2" /><path d="M15 5V3H3v12h2" />
            </svg>
            复制整条
          </button>
        </template>
        <button v-if="!split" type="button" aria-label="关闭预览" autofocus @click="emit('close')">
          <svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <div ref="body" class="preview-body" :class="{ 'code-body': isCode, 'image-body': item.type === 'image', 'link-body': category.kind === 'link' }">
        <p v-if="item.remark" class="remark">{{ item.remark }}</p>
        <div v-if="category.kind === 'link'" class="link-heading">
          <svg class="site-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <ellipse cx="12" cy="12" rx="4" ry="9" />
            <path d="M3 12h18" />
          </svg>
          <span class="domain" dir="ltr">{{ category.host }}</span>
          <button type="button" class="open-link" aria-label="打开链接" title="打开链接" @click="openLink">
            <span>打开链接</span>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 18 18 6M7 6h11v11" />
            </svg>
          </button>
        </div>
        <ImageItem v-if="item.type === 'image'" :item="item" />
        <FileItem v-else-if="item.type === 'file'" :item="item" :is-expanded="expanded"
          @toggle-expand="emit('toggle-expand')" />
        <TextItem v-else :item="item" :is-code="isCode" :wrap="wrap"
          :is-expanded="expanded" @toggle-expand="emit('toggle-expand')" />
      </div>
      <footer v-if="source || time" :class="{ 'image-footer': item.type === 'image' }">
        <span v-if="source" class="source" :title="source">{{ source }}</span>
        <time v-if="time">{{ time }}</time>
      </footer>
    </div>
    <p v-else class="empty-preview">选择记录后在此预览</p>
    <!-- 模态预览打开时，提示也需位于对话框内。 -->
    <slot v-if="!split" />
  </component>
</template>

<style scoped>
.record-preview {
  flex: 1;
  min-width: 0;
  color: var(--text-primary);
}

dialog {
  margin: auto;
  width: min(640px, calc(100% - 32px));
  height: min(520px, calc(100% - 48px));
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--panel-bg);
  box-shadow: var(--panel-shadow);
}

dialog::backdrop { background: var(--overlay-color); }
.preview-content { height: 100%; display: flex; flex-direction: column; }
.preview-content:has(.code-header) { container-type: inline-size; }

header, footer {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 18px;
  font-size: 12px;
  color: var(--text-secondary);
}

h2 { margin-right: auto; font-size: 15px; color: var(--text-primary); }
footer { justify-content: flex-end; border-top: 1px solid var(--border-color); }
.source { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: auto; }
time { flex: none; }
footer, header span { font-variant-numeric: tabular-nums; }

.preview-body {
  flex: 1;
  padding: 6px 18px 18px;
  overflow: auto;
  overflow-wrap: anywhere;
  user-select: text;
  font-size: 14px;
  line-height: 1.65;
}

.remark { margin-bottom: 12px; font-weight: 600; }
.link-body { container-type: inline-size; }
.link-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 2px 0 12px;
}
.link-heading svg {
  flex: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
  fill: none;
}
.site-icon {
  width: 32px;
  height: 32px;
  padding: 6px;
  border-radius: 9px;
  color: var(--primary-color);
  background: var(--bg-accent-light);
}
.domain {
  flex: 1;
  min-width: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
}
.open-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  width: auto;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  color: var(--primary-color);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  user-select: none;
}
.open-link svg { width: 14px; height: 14px; stroke-width: 2; }
.open-link:enabled:hover { background: var(--bg-accent-light); }
.link-body :deep(.preview-text) {
  border-radius: 9px;
  padding: 11px 13px;
  color: var(--text-secondary);
  background: var(--bg-hover);
  font-size: 13px;
  line-height: 1.7;
  direction: ltr;
}
@container (max-width: 280px) {
  .link-heading { gap: 6px; }
  .site-icon { display: none; }
  .domain { font-size: 14px; }
  .open-link { padding-inline: 7px; }
  .open-link span { display: none; }
}
.empty-preview { padding: 48px 0; text-align: center; font-size: 14px; color: var(--text-secondary); }

button {
  width: 28px;
  height: 28px;
  padding: 5px;
  border: 0;
  border-radius: 5px;
  color: inherit;
  background: transparent;
  cursor: pointer;
}

button:enabled:hover { background: var(--bg-hover); }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 1px; }

.code-header { flex-wrap: wrap; gap: 6px; }
header:has(.hover-label) { flex-wrap: wrap; }
.code-header h2 { margin-right: 0; }
.code-header span { margin-right: auto; }
.hover-label { color: var(--primary-color); }
.code-body, .image-body { display: flex; flex-direction: column; }
.code-body .remark, .image-body .remark { flex: none; }
.image-body { padding-bottom: 6px; }
.image-footer {
  padding-block: 6px 9px;
  border-top: 0;
  font-size: 11px;
  color: var(--text-tertiary);
}

/* 预览使用深色阅读区，摘要和顶部按钮仍跟随界面主题。 */
.code-body {
  --code-bg: #202734;
  --code-fg: #e6edf5;
  --code-muted: #a4b2c5;
  --code-accent: #c4b5fd;
}

@media (prefers-color-scheme: dark) {
  .code-body { --code-bg: #0d111a; }
}

.code-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: auto;
  padding: 0 8px;
  font: inherit;
  color: var(--text-primary);
}

.code-action svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.code-action[aria-pressed="true"] {
  background: var(--code-bg);
  color: var(--code-accent);
  box-shadow: inset 0 0 0 1px currentColor;
}

@container (max-width: 340px) {
  .code-header h2 { margin-right: auto; }
  .code-header span:not(.hover-label) { display: none; }
  .code-header { gap: 4px; padding-inline: 10px; }
  .code-action { padding-inline: 4px; }
  .code-action svg { display: none; }
}

.preview-body :deep(.expand-btn) {
  margin-top: 12px;
  padding: 6px 10px;
  border: 0;
  border-radius: 6px;
  background: var(--bg-accent-light);
  color: var(--primary-color);
  cursor: pointer;
}
</style>
