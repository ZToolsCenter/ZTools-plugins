<script setup lang="ts">
/**
 * 备忘里的行内图片（列表展示），两种形态：
 * - chip：与文字等高的小徽标（摘要行用），提示此处有图，点击复制图片本体；
 * - inline：全尺寸行内图（展开区 / 完整模式用，限高由使用方按场景放开），单击全屏查看，
 *   悬浮右下角出现「悬浮窗查看 / 系统打开」按钮；像素缺失时渲染占位提示。
 * chip 带 data-copyable 标记——按住快贴修饰键时由 core/quickKeyBadges 统一编号并显示序号键帽，
 * 修饰键+点击（或+序号）直接把图片贴到前台应用。
 */
import { computed } from 'vue'
import { platform } from '../platform'
import type { AppStore } from '../store/appStore'
import { isQuickModifierHeld, type ModifierState } from '../core/quickKeys'
import Icon from './Icon.vue'
import { t } from '../i18n'

const props = defineProps<{
  store: AppStore
  /** 图片槽 ID。 */
  id: string
  mode: 'chip' | 'inline'
}>()

/** 全尺寸展示 URL（Blob URL，store 内 LRU 缓存）；像素缺失返回空串，渲染占位。 */
const src = computed<string>(() =>
  props.mode === 'inline' ? props.store.actions.memoImageDisplay(props.id) : ''
)

/** 点击徽标：复制图片本体并提示（混排条目回车只贴文字，图片按张取用）。 */
async function copyImage(e: ModifierState): Promise<void> {
  if (isQuickModifierHeld(e, props.store.state.settings.quickKeyModifier)) {
    props.store.actions.queueQuickPaste(() => void props.store.actions.pasteImageSlot(props.id))
    return
  }
  const dataUrl = props.store.actions.memoImage(props.id)
  if (!dataUrl) {
    props.store.actions.toast(t('toasts.imageMissing'), { kind: 'error' })
    return
  }
  const ok = await platform.copyImage(dataUrl)
  props.store.actions.toast(ok ? t('toasts.imageCopied') : t('toasts.pasteFailed'), {
    kind: ok ? 'success' : 'error',
    duration: 1400
  })
}

/** 点击行内图片：进入全屏查看（←/→ 在全部图片间翻页）。 */
function openLightbox(): void {
  const memo = props.store.state.memos.find((m) => m.images?.some((img) => img.id === props.id))
  if (memo) props.store.actions.openLightboxForMemo(memo.id, props.id)
}
</script>

<template>
  <button
    v-if="mode !== 'inline'"
    class="img-chip"
    data-copyable="image"
    :data-copy-image="id"
    :title="t('richText.copyImage')"
    role="button"
    tabindex="0"
    @click.stop="copyImage($event)"
    @keydown.enter.prevent="copyImage($event)"
    @keydown.space.prevent="copyImage($event)"
  >
    <Icon name="image" :size="11" />
  </button>
  <template v-else>
    <span v-if="src" class="inline-wrap">
      <img
        class="inline-img"
        :src="src"
        :title="t('image.fullscreen')"
        alt=""
        draggable="false"
        @click.stop="openLightbox"
      />
      <span class="inline-bar" @click.stop>
        <button
          class="inline-btn"
          :title="t('image.floatWindow')"
          :aria-label="t('image.floatWindow')"
          @click.stop="store.actions.openImageFloat(id)"
        >
          <Icon name="pip" :size="13" />
        </button>
        <button
          class="inline-btn"
          :title="t('image.openSystem')"
          :aria-label="t('image.openSystem')"
          @click.stop="store.actions.openMemoImageExternal(id)"
        >
          <Icon name="external" :size="13" />
        </button>
      </span>
    </span>
    <span v-else class="inline-img-missing">{{ t('item.imageMissing') }}</span>
  </template>
</template>

<style scoped>
/* 摘要行图片徽标：与文字等高的小胶囊，提示此处有图、点击即复制 */
.img-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 16px;
  margin: 0 1px;
  padding: 0;
  vertical-align: -3px;
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface-2);
  color: var(--sm-text-3);
  cursor: copy;
  transition:
    border-color var(--sm-dur-fast) var(--sm-ease-out),
    color var(--sm-dur-fast) var(--sm-ease-out);
}

.img-chip:hover,
.img-chip:focus-visible {
  border-color: var(--sm-accent);
  color: var(--sm-text);
  outline: none;
}

/* 行内图片：随文字流排版（限高由使用方按场景放开，见 MemoItem 的 :deep），
   外层包定位容器承载悬浮操作条 */
.inline-wrap {
  position: relative;
  display: inline-block;
  vertical-align: text-bottom;
}

.inline-img {
  display: inline-block;
  vertical-align: text-bottom;
  max-height: 260px;
  max-width: 100%;
  margin: 2px 2px;
  border-radius: var(--sm-radius-xs);
  border: var(--sm-control-border-w) solid var(--sm-border);
}

/* 行内图悬浮操作条：右下角（独立悬浮窗 / 系统打开），触屏常显 */
.inline-bar {
  position: absolute;
  right: 5px;
  bottom: 5px;
  display: flex;
  gap: 3px;
  opacity: 0;
  transition: opacity var(--sm-dur-fast) var(--sm-ease-out);
}

.inline-wrap:hover .inline-bar,
.inline-bar:focus-within {
  opacity: 1;
}

@media (pointer: coarse) {
  .inline-bar {
    opacity: 1;
  }
}

.inline-btn {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: var(--sm-radius-xs);
  background: rgba(15, 19, 28, 0.86);
  color: #fff;
  padding: 0;
  transition: background var(--sm-dur-fast) var(--sm-ease-out);
}

.inline-btn:hover {
  background: rgba(15, 19, 28, 0.97);
}

.inline-btn:active {
  transform: translateY(0.5px);
}

.inline-img-missing {
  display: inline-block;
  font-size: var(--sm-font-xs);
  line-height: 1;
  padding: 5px 8px;
  margin: 0 2px;
  border: 1px dashed var(--sm-border-strong);
  border-radius: var(--sm-radius-xs);
  color: var(--sm-text-3);
}
</style>
