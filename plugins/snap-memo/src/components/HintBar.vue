<script setup lang="ts">
/**
 * 底部精简提示栏：按当前视图给一组可发现的快捷键提示（键符按平台显示 ⌘/Ctrl）。
 * 列表视图只列高频项（导航/粘贴/快贴/新建/多选/帮助，9→7 项）：
 * 展开收起、Tab 切分组与删除在引导、帮助浮层与列表交互里各自有入口，不再常驻占宽。
 * 空间不足时横向滚动 + 两端渐隐（GroupBar 同款 mask 方案），不再静默裁切；
 * 帮助浮层的「?」按钮入口在分组栏，键盘入口为 F1。
 */
import { computed, ref } from 'vue'
import { platform } from '../platform'
import type { AppStore } from '../store/appStore'
import { quickModifierKeyLabel } from '../core/quickKeys'
import { t } from '../i18n'

const props = defineProps<{ store: AppStore }>()

const mod = platform.isMac ? '⌘' : 'Ctrl'

interface Hint {
  key: string
  label: string
  compactLabel?: string
}

/** 按视图提供提示。编辑页的保存、取消快捷键由右侧按钮显示。 */
const hints = computed<Hint[]>(() => {
  switch (props.store.state.view) {
    case 'list':
      return [
        { key: '↑↓', label: t('hints.nav') },
        { key: '↵', label: t('hints.enter') },
        {
          key: quickModifierKeyLabel(props.store.state.settings.quickKeyModifier, platform.isMac),
          label: t('hints.quickPaste')
        },
        { key: `${mod}+N`, label: t('hints.new') },
        { key: `${mod}+A`, label: t('hints.batch') },
        { key: `${mod}+⇧+D`, label: t('hints.duplicate') },
        { key: 'F1', label: t('hints.help') }
      ]
    case 'editor':
      return [
        { key: `${mod}+V`, label: t('editor.imageHintPaste'), compactLabel: t('hints.enter') },
        { key: '', label: t('editor.imageHintDrop') },
        { key: 'Tab', label: t('editor.imageHintIndent') }
      ]
    default:
      return [{ key: 'Esc', label: t('hints.close') }]
  }
})

// ---- 两端渐隐（GroupBar 同款）：滚到头的那端不渐隐，两端都到头时不渐隐 ----

const barRef = ref<HTMLElement | null>(null)
const scrollTick = ref(0)
const scrollState = computed(() => {
  void scrollTick.value
  const el = barRef.value
  if (!el) return { start: true, end: true }
  return { start: el.scrollLeft <= 2, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 }
})

function onScroll(): void {
  scrollTick.value += 1
}
</script>

<template>
  <footer
    ref="barRef"
    class="hint-bar"
    data-tour="hint"
    aria-hidden="true"
    :class="{ 'at-start': scrollState.start, 'at-end': scrollState.end }"
    @scroll.passive="onScroll"
  >
    <!-- 视图切换时提示项淡入淡出 + 平移补位（fade 预设含 move 规则） -->
    <TransitionGroup name="fade">
      <span v-for="hint in hints" :key="hint.key + hint.label" class="hint">
        <span v-if="hint.key" class="kbd">{{ hint.key }}</span>
        <span class="hint-label" :class="{ 'full-label': hint.compactLabel }">{{ hint.label }}</span>
        <span v-if="hint.compactLabel" class="hint-label compact-label" :title="hint.label">{{ hint.compactLabel }}</span>
      </span>
    </TransitionGroup>
  </footer>
</template>

<style scoped>
.hint-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 12px;
  border-top: 1px solid var(--sm-border);
  background: var(--sm-surface);
  color: var(--sm-text-3);
  overflow-x: auto;
  overflow-y: hidden;
  flex: none;
  scrollbar-width: none;
  white-space: nowrap;
  /* 窄宽度下的两端渐隐（GroupBar 同款 mask）：裁切可见而非静默消失 */
  --edge-fade: 16px;
  mask-image: linear-gradient(to right, transparent 0, #000 var(--edge-fade), #000 calc(100% - var(--edge-fade)), transparent 100%);
  -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--edge-fade), #000 calc(100% - var(--edge-fade)), transparent 100%);
}

/* 滚到端点的那一侧不渐隐；两端都到头（无溢出）时整体取消渐隐 */
.hint-bar.at-start {
  mask-image: linear-gradient(to right, #000 0, #000 calc(100% - var(--edge-fade)), transparent 100%);
  -webkit-mask-image: linear-gradient(to right, #000 0, #000 calc(100% - var(--edge-fade)), transparent 100%);
}

.hint-bar.at-end {
  mask-image: linear-gradient(to right, transparent 0, #000 var(--edge-fade), #000 100%);
  -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--edge-fade), #000 100%);
}

.hint-bar.at-start.at-end {
  mask-image: none;
  -webkit-mask-image: none;
}

.hint-bar::-webkit-scrollbar {
  display: none;
}

.hint {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  flex: none;
}

.hint-label {
  font-size: var(--sm-font-xs);
}

.compact-label {
  display: none;
}

@media (max-width: 440px) {
  .full-label {
    display: none;
  }

  .compact-label {
    display: inline;
  }
}

@media (max-width: 659px) {
  .hint-bar {
    gap: 9px;
    padding: 5px 10px;
  }
}
</style>
