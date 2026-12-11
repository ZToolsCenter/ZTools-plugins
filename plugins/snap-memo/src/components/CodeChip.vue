<script setup lang="ts">
/**
 * 行内代码片（列表展示）：等宽 + 底色边框的 chip，标识代码格式（与智能识别片段的淡色下划线有意区分）。
 * 鼠标点击即复制其内容（不含反引号）；快贴修饰键+点击（或+序号）直接粘贴到前台应用；
 * 片段里的搜索命中同样参与高亮（复制时仍是代码原文）。
 * 带 data-copyable 标记——按住快贴修饰键时由 core/quickKeyBadges 统一编号并显示序号键帽。
 */
import { computed } from 'vue'
import type { AppStore } from '../store/appStore'
import type { ModifierState } from '../core/quickKeys'
import { highlightPieces } from './textSegments'
import { copyOrPasteSnippet } from './snippetCopy'
import { t } from '../i18n/zh-CN'

const props = defineProps<{
  store: AppStore
  /** 代码原文（不含反引号）。 */
  text: string
  query: string
}>()

/** 命中高亮切片：没有命中时整段一片。 */
const pieces = computed(() => highlightPieces(props.text, props.query))

/** 点击代码片：复制代码内容并提示；快贴修饰键+点击（或+序号）直接粘贴到前台应用。 */
function onClick(e: ModifierState): Promise<void> {
  return copyOrPasteSnippet(props.store, props.text, e, t('toasts.copiedCode'))
}
</script>

<template>
  <code
    class="code-chip"
    data-copyable="text"
    :data-copy-text="text"
    :title="t('richText.copyCode')"
    role="button"
    tabindex="0"
    @click.stop="onClick($event)"
    @keydown.enter.prevent="onClick($event)"
    @keydown.space.prevent="onClick($event)"
  >
    <span v-for="(p, j) in pieces" :key="j" :class="{ hl: p.hit }">{{ p.text }}</span>
  </code>
</template>

<style scoped>
.code-chip {
  display: inline;
  font-family: var(--sm-font-mono);
  font-size: 0.92em;
  padding: 1px 6px;
  margin: 0 1px;
  border-radius: 5px;
  background: var(--sm-surface-2);
  border: var(--sm-control-border-w) solid var(--sm-border);
  color: var(--sm-text);
  cursor: copy;
  transition:
    border-color var(--sm-dur-fast) var(--sm-ease-out),
    background var(--sm-dur-fast) var(--sm-ease-out);
  word-break: break-all;
}

.code-chip:hover,
.code-chip:focus-visible {
  border-color: var(--sm-accent);
  background: var(--sm-hover);
  outline: none;
}

.code-chip:active {
  transform: translateY(0.5px);
}
</style>
