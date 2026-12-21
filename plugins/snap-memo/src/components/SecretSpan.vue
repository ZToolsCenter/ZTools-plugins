<script setup lang="ts">
/**
 * 敏感标记片段（span.sm-secret）在列表与预览里的展示：
 * - 默认遮罩：只露出「这里藏了一段内容」与字数，不显示明文——周围文字照常可读，
 *   所以一眼能看出这条备忘是什么、敏感值落在哪一处；
 * - 设置「敏感内容自动作为可复制项」开启时（默认开启），它同时是一个可复制项：
 *   点击复制明文（快贴修饰键+点击 / 序号键帽直达粘贴），与其他可复制内容一起编号；
 *   关闭时它只是隐藏信息，点击改为展开。
 * - 右侧眼睛按钮按条目临时展开 / 收起（与右键菜单「显示敏感内容」共用 store.revealSensitive）。
 * 复制输出恒为明文：遮罩只是展示层的替换，不改变正文与投影。
 */
import { computed } from 'vue'
import type { AppStore } from '../store/appStore'
import { copyOrPasteSnippet } from './snippetCopy'
import type { ModifierState } from '../core/quickKeys'
import Icon from './Icon.vue'
import { t } from '../i18n'

const props = defineProps<{
  store: AppStore
  /** 所属条目 ID：临时展开状态按条目记录。 */
  memoId: string
  /** 被标记的明文。 */
  text: string
}>()

/** 是否把敏感片段当作可复制项（设置项，默认开启）。 */
const copyable = computed(() => props.store.state.settings.sensitiveCopyable)

const revealed = computed(() => props.store.state.revealSensitive.has(props.memoId))

/** 字数提示：遮罩态只透露长度，不透露内容。 */
const length = computed(() => props.text.replace(/\s+/g, '').length)

const hint = computed(() => {
  const count = length.value
  if (revealed.value) return copyable.value ? t('secret.copyHint', { count }) : t('secret.hideHint', { count })
  return copyable.value ? t('secret.copyHint', { count }) : t('secret.revealHint', { count })
})

/** 点主体：可复制项就复制明文（与代码片同一路径），否则展开/收起。 */
function onMain(e: ModifierState): void {
  if (!copyable.value) {
    toggle()
    return
  }
  void copyOrPasteSnippet(props.store, props.text, e, t('secret.copied'))
}

function toggle(): void {
  props.store.actions.toggleReveal(props.memoId)
}
</script>

<template>
  <span class="secret-span" :class="{ masked: !revealed, copyable }">
    <button
      type="button"
      class="secret-main"
      :data-copyable="copyable ? 'text' : undefined"
      :data-copy-text="copyable ? text : undefined"
      :title="hint"
      :aria-label="hint"
      @click.stop="onMain"
      @keydown.enter.stop.prevent="onMain"
      @keydown.space.stop.prevent="onMain"
    >
      <Icon name="shield" :size="11" class="secret-icon" />
      <span v-if="revealed" class="secret-body">{{ text }}</span>
      <span v-else class="secret-dots" aria-hidden="true">••••••</span>
    </button>
    <button
      type="button"
      class="secret-eye"
      :title="revealed ? t('secret.hide') : t('secret.reveal')"
      :aria-label="revealed ? t('secret.hide') : t('secret.reveal')"
      @click.stop="toggle"
      @keydown.enter.stop.prevent="toggle"
      @keydown.space.stop.prevent="toggle"
    >
      <Icon :name="revealed ? 'eye-off' : 'eye'" :size="11" />
    </button>
  </span>
</template>

<style scoped>
/* 遮罩片段：淡色底 + 虚线边，与代码片（实心 chip）和智能片段（下划线）区分开 */
.secret-span {
  display: inline-flex;
  align-items: baseline;
  gap: 1px;
  border-radius: var(--sm-radius-xs);
  background: color-mix(in srgb, var(--sm-danger) 10%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--sm-danger) 32%, transparent);
  vertical-align: baseline;
}

.secret-main,
.secret-eye {
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0 2px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border-radius: var(--sm-radius-xs);
}

.secret-main {
  color: var(--sm-text-2);
}

.secret-span.masked .secret-main {
  letter-spacing: 0.5px;
  color: color-mix(in srgb, var(--sm-danger) 70%, var(--sm-text));
}

.secret-span.copyable .secret-main {
  cursor: copy;
}

.secret-main:hover,
.secret-main:focus-visible,
.secret-eye:hover,
.secret-eye:focus-visible {
  background: color-mix(in srgb, var(--sm-danger) 14%, transparent);
  outline: none;
}

.secret-main:active,
.secret-eye:active {
  background: color-mix(in srgb, var(--sm-danger) 20%, transparent);
}

.secret-icon {
  flex: none;
  opacity: 0.75;
  transform: translateY(1px);
}

/* 展开态：明文照常排版，虚线提示这里原本是隐藏内容 */
.secret-body {
  white-space: pre-wrap;
  word-break: break-all;
  border-bottom: 1px dashed color-mix(in srgb, var(--sm-danger) 45%, transparent);
}

.secret-eye {
  padding: 0 3px;
  color: var(--sm-text-3);
}
</style>
