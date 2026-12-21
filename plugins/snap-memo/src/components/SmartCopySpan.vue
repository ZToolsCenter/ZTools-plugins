<script setup lang="ts">
/**
 * 智能复制命中片段：淡色虚线下划线标记，点击即复制（Toast 反馈），
 * 快贴修饰键+点击（或+序号）直接粘贴到前台应用；
 * 右键弹出操作菜单（复制 / 忽略这条 / 此类型不再识别，走全局 ContextMenu）。
 * 纯展示层叠加——不修改便签原文；忽略/关类型经 store 持久化。
 */
import { computed } from 'vue'
import type { AppStore } from '../store/appStore'
import type { SmartMatch } from '../core/smartCopy/types'
import { SMART_COPY_TYPE_LABEL_KEY } from '../core/smartCopy/types'
import { highlightPieces } from './textSegments'
import { copyOrPasteSnippet } from './snippetCopy'
import type { ModifierState } from '../core/quickKeys'
import { t } from '../i18n'

const props = defineProps<{
  store: AppStore
  match: SmartMatch
  query: string
}>()

/** 类型标签（悬浮提示与右键菜单用）。 */
const typeLabel = computed(() => t(SMART_COPY_TYPE_LABEL_KEY[props.match.type]))

/** 搜索命中也参与高亮（复制时仍是原文）。 */
const pieces = computed(() => highlightPieces(props.match.text, props.query))

/** 点击复制：与代码片一致的轻提示（1.4s）；快贴修饰键+点击（或+序号）直接粘贴到前台应用。 */
function copy(e: ModifierState): Promise<void> {
  return copyOrPasteSnippet(props.store, props.match.text, e, t('smartCopy.copied', { type: typeLabel.value }))
}

/** 右键片段：打开片段操作菜单（复制 / 忽略这条 / 此类型不再识别）。 */
function onContextMenu(e: MouseEvent): void {
  props.store.actions.openSmartMatchMenu(e.clientX, e.clientY, props.match)
}
</script>

<template>
  <span
    class="smart-text"
    data-copyable="text"
    :data-copy-text="match.text"
    :title="t('smartCopy.copyHint', { type: typeLabel })"
    role="button"
    tabindex="0"
    @click.stop="copy($event)"
    @keydown.enter.prevent="copy($event)"
    @keydown.space.prevent="copy($event)"
    @contextmenu.prevent.stop="onContextMenu"
  >
    <span v-for="(p, i) in pieces" :key="i" :class="{ hl: p.hit }">{{ p.text }}</span>
  </span>
</template>

<style scoped>
/* 淡色虚线下划线：与代码 chip 区分（chip 有底色边框，这里只走下划线，不干扰正文阅读）；
   悬浮只做轻微底色反馈，不再弹操作条。下划线是纯装饰（内容本身可读），
   但过淡会在深底上发虚，掺入 text-2 保证虚线段落清晰可辨 */
.smart-text {
  cursor: copy;
  text-decoration: underline;
  text-decoration-style: dashed;
  text-decoration-color: color-mix(in srgb, var(--sm-accent) 55%, var(--sm-text-2));
  text-decoration-thickness: 1px;
  text-underline-offset: 3px;
  word-break: break-all;
  border-radius: var(--sm-radius-xs);
  transition: background var(--sm-dur-fast) var(--sm-ease-out);
}

.smart-text:hover,
.smart-text:focus-visible {
  background: var(--sm-hover);
  outline: none;
}
</style>
