<script setup>
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { createCodeSegment, createTextPreview } from '@/utils/textPreview'

import { languages, language, prettyJson } from '@/utils/previewCode'

const props = defineProps({
  item: { type: Object, required: true },
  isCode: { type: Boolean, default: false },
  wrap: { type: Boolean, default: false },
  isExpanded: { type: Boolean, default: false }
})
const emit = defineEmits(['toggle-expand'])
const text = computed(() => props.item.content ?? props.item.preview ?? '')
const preview = computed(() => createTextPreview(text.value))

// 只记下已读各段的起点，不预扫全文或缓存已读正文。
const pretty = computed(() => props.isCode ? prettyJson(text.value) : '')
const mode = ref('原文')
const display = computed(() => mode.value === '格式化' ? pretty.value : text.value)
const override = ref('')
const detected = computed(() => pretty.value ? 'json' : language(text.value))
const syntax = shallowRef(null)
watch(() => props.isCode, async enabled => {
  if (!enabled || syntax.value) return
  try { syntax.value = (await import('@/utils/syntax')).highlight } catch { /* 离线加载失败仍显示原文 */ }
}, { immediate: true })
const rows = computed(() => {
  try {
    if (syntax.value) return syntax.value(segment.value, override.value || detected.value)
  } catch { /* 部分语法无法解析时回退到原文 */ }
  return (segment.value.match(/[^\r\n]*(?:\r\n?|\n|$)/g) || []).filter(Boolean).map(value => [{ value }])
})
watch(() => props.item, () => {
  mode.value = '原文'
  override.value = ''
})
const starts = ref([{ offset: 0, line: 1 }])
const start = computed(() => starts.value.at(-1).offset)
const firstLine = computed(() => starts.value.at(-1).line)
function nextPage() {
  if (!hasNext.value) return
  const breaks = segment.value.match(/\r\n?|\n/g)?.length || 0
  starts.value.push({ offset: end.value, line: firstLine.value + breaks })
}
const segment = computed(() => createCodeSegment(display.value, start.value))
const end = computed(() => start.value + segment.value.length)
const hasNext = computed(() => end.value < display.value.length)
const hasPrevious = computed(() => starts.value.length > 1)
const paged = computed(() => hasPrevious.value || hasNext.value)
const block = ref(null)

watch([() => props.item, display], () => {
  starts.value = [{ offset: 0, line: 1 }]
  if (props.isCode) nextTick(() => block.value?.scrollTo(0, 0))
})
</script>

<template>
  <template v-if="isCode">
    <div class="syntax-bar">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/></svg>
      <select v-model="override" aria-label="代码语言">
        <option value="">自动 · {{ languages[detected] }}</option>
        <option v-for="(name, id) in languages" :key="id" :value="id">{{ name }}</option>
      </select>
      <template v-if="pretty">
        <button class="tool" v-for="name in ['原文','格式化','折叠']" :key="name" :aria-pressed="mode === name" @click="mode = name">{{ name }}</button>
      </template>
      <span v-else class="line-count">{{ paged ? '本段 ' : '' }}{{ rows.length }} 行</span>
    </div>
    <button v-if="mode === '折叠'" class="tool" @click="mode = '格式化'">{{ pretty.startsWith('{') ? '{ … }' : '[ … ]' }} 展开</button>
    <pre v-else ref="block" :key="start" class="code-block" :class="{ wrap, paged }" tabindex="0" role="region"
      aria-label="代码内容" @keydown.up.stop @keydown.down.stop @keydown.left.stop @keydown.right.stop
    ><code class="preview-text"><span v-for="(line,i) in rows" :key="i" class="line" :data-no="firstLine+i"><span v-for="(part,j) in line" :key="j" :class="part.color">{{ part.value }}</span></span></code></pre>
    <div v-if="paged && mode !== '折叠'" class="code-pages">
      <p>仅预览部分内容，复制整条将保留全文</p>
      <span role="status">第 {{ starts.length }} 段</span>
      <!-- 到达边界仍保留按钮焦点，避免连续按回车触发列表粘贴。 -->
      <button type="button" :aria-disabled="!hasPrevious" @click="hasPrevious && starts.pop()">上一段</button>
      <button type="button" :aria-disabled="!hasNext" @click="nextPage">
        {{ hasNext ? '继续查看' : '已到末段' }}
      </button>
    </div>
  </template>
  <template v-else>
    <p class="preview-text">{{ isExpanded ? text : preview.text }}</p>
    <button v-if="preview.truncated" type="button" class="expand-btn" :aria-expanded="isExpanded"
      @click="emit('toggle-expand')">
      {{ isExpanded ? '收起' : '展开全文' }}
    </button>
  </template>
</template>

<style scoped>
.syntax-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 6px 10px;
  color: var(--code-muted);
  background: var(--code-bg);
  border-radius: 10px 10px 0 0;
  border-bottom: 1px solid #ffffff15;
  font-size: 12px;
  user-select: none;
}
.syntax-bar svg {
  stroke: var(--code-accent);
  stroke-width: 1.8;
  stroke-linecap: round;
  fill: none;
  width: 16px;
  height: 16px;
}
.syntax-bar select {
  color-scheme: dark;
  color: var(--code-fg);
  background: var(--code-bg);
  border: none;
  max-width: min(145px, 80%);
  margin-right: auto;
  cursor: pointer;
}
.syntax-bar .tool {
  background: transparent;
  color: var(--code-muted);
  padding: 3px 6px;
}
.syntax-bar .tool[aria-pressed=true], .syntax-bar .tool:hover {
  color: var(--code-fg);
  background: #ffffff18;
}
.line-count { padding-right: 3px; font-size: 11px; }
.line::before {
  content: attr(data-no);
  display: inline-block;
  width: 3.5ch;
  padding-right: 1ch;
  margin-right: 1.2ch;
  border-right: 1px solid #ffffff16;
  text-align: right;
  color: #8a99b0;
  user-select: none;
}
.line:hover { background: #ffffff08; }
.hljs-keyword, .hljs-selector-tag, .hljs-meta { color: #cfadff; }
.hljs-string, .hljs-regexp, .hljs-addition { color: #a4e4bf; }
.hljs-number, .hljs-literal, .hljs-attr, .hljs-attribute { color: #ffc48c; }
.hljs-title, .hljs-name, .hljs-built_in, .hljs-selector-class { color: #86c9ff; }
.hljs-type, .hljs-variable, .hljs-symbol { color: #7adbdc; }
.hljs-comment, .hljs-doctag { color: #97a6bf; font-style: italic; }
.hljs-deletion { color: #ff9ba5; }
p.preview-text { white-space: pre-wrap; }

.code-block {
  flex: 1;
  min-height: 80px;
  padding: 11px 12px 14px 3px;
  overflow: auto;
  border-radius: 0 0 10px 10px;
  background: var(--code-bg);
  color: var(--code-fg);
  font: 13px/22px var(--code-font);
  tab-size: 4;
  white-space: pre;
  user-select: text;
}

code { font: inherit; }
.code-block.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
.code-block.paged { border-radius: 8px 8px 0 0; }
.code-block::-webkit-scrollbar { height: 8px; width: 8px; }
.code-block::-webkit-scrollbar-thumb { background: var(--code-muted); }

.code-pages {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  padding: 8px 14px;
  border-top: 1px solid rgb(255 255 255 / 12%);
  border-radius: 0 0 8px 8px;
  background: var(--code-bg);
  color: var(--code-muted);
  font-size: 12px;
  user-select: none;
}

.code-pages p { flex-basis: 100%; }
.code-pages span { margin-right: auto; font-variant-numeric: tabular-nums; }
.code-pages button {
  padding: 4px 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--code-accent);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.code-pages button[aria-disabled="false"]:hover { background: var(--bg-accent-light); }
.code-pages button[aria-disabled="true"] { color: inherit; font-weight: 400; cursor: default; }
.code-block:focus-visible, .code-pages button:focus-visible {
  outline: 2px solid var(--code-accent);
  outline-offset: -2px;
}
</style>
