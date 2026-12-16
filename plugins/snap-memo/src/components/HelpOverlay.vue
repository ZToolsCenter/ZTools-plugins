<script setup lang="ts">
/**
 * 快捷键帮助浮层（F1 键或分组栏按钮打开）：集中展示全部快捷键与触发词说明。
 * Esc / F1 / 点击背景关闭；Esc/F1 主路由在 App，这里处理按钮点击与自身按键。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { platform } from '../platform'
import type { AppStore } from '../store/appStore'
import { quickModifierKeyLabel } from '../core/quickKeys'
import Icon from './Icon.vue'
import { t } from '../i18n'

const props = defineProps<{ store: AppStore }>()

/** 帮助正文滚动容器：打开后聚焦它，方向键 / PgUp / PgDn / Home / End 才能滚动内容。 */
const bodyRef = ref<HTMLElement | null>(null)

const mod = platform.isMac ? '⌘' : 'Ctrl'

interface HelpRow {
  keys: string
  desc: string
}

/** 随当前修饰键更新帮助，选用 Shift 时说明正文中的序号优先规则。 */
const sections = computed(() => {
  const quickMod = quickModifierKeyLabel(
    props.store.state.settings.quickKeyModifier,
    platform.isMac
  )
  const sub = (s: string) => s.replaceAll('{mod}', mod).replaceAll('{quickMod}', quickMod)
  return [
    {
      title: t('help.sectionList'),
      rows: [
        { keys: sub(t('help.rowNav')), desc: sub(t('help.rowNavDesc')) },
        { keys: sub(t('help.rowExpand')), desc: sub(t('help.rowExpandDesc')) },
        { keys: sub(t('help.rowDrill')), desc: sub(t('help.rowDrillDesc')) },
        { keys: sub(t('help.rowHomeEnd')), desc: sub(t('help.rowHomeEndDesc')) },
        { keys: sub(t('help.rowPage')), desc: sub(t('help.rowPageDesc')) },
        { keys: sub(t('help.rowEnter')), desc: sub(t('help.rowEnterDesc')) },
        { keys: sub(t('help.rowQuickNum')), desc: sub(t('help.rowQuickNumDesc')) },
        { keys: sub(t('help.rowTab')), desc: sub(t('help.rowTabDesc')) },
        { keys: sub(t('help.rowSpace')), desc: sub(t('help.rowSpaceDesc')) },
        { keys: sub(t('help.rowDelete')), desc: sub(t('help.rowDeleteDesc')) },
        { keys: sub(t('help.rowAltArrow')), desc: sub(t('help.rowAltArrowDesc')) },
        { keys: sub(t('help.rowMenu')), desc: sub(t('help.rowMenuDesc')) }
      ] as HelpRow[],
      showKeysAsKbd: false
    },
    {
      title: t('help.sectionEdit'),
      rows: [
        { keys: sub(t('help.rowNew')), desc: t('help.rowNewDesc') },
        { keys: sub(t('help.rowEdit')), desc: t('help.rowEditDesc') },
        { keys: sub(t('help.rowCopy')), desc: t('help.rowCopyDesc') },
        { keys: sub(t('help.rowPin')), desc: t('help.rowPinDesc') },
        { keys: sub(t('help.rowSave')), desc: t('help.rowSaveDesc') },
        {
          keys: sub(t('help.rowEditorQuick')),
          desc: sub(t(props.store.state.settings.quickKeyModifier === 'shift' ? 'help.rowEditorQuickShift' : 'help.rowEditorQuickDesc'))
        },
        { keys: sub(t('help.rowImagePaste')), desc: t('help.rowImagePasteDesc') },
        { keys: sub(t('help.rowBold')), desc: sub(t('help.rowBoldDesc')) },
        { keys: sub(t('help.rowIndent')), desc: sub(t('help.rowIndentDesc')) },
        { keys: sub(t('help.rowSecret')), desc: sub(t('help.rowSecretDesc')) }
      ] as HelpRow[],
      showKeysAsKbd: true
    },
    {
      title: t('help.sectionGlobal'),
      rows: [
        { keys: sub(t('help.rowUndo')), desc: t('help.rowUndoDesc') },
        { keys: sub(t('help.rowBatch')), desc: t('help.rowBatchDesc') },
        { keys: t('help.rowHelp'), desc: t('help.rowHelpDesc') },
        { keys: sub(t('help.rowSettings')), desc: t('help.rowSettingsDesc') },
        { keys: sub(t('help.rowFocusSearch')), desc: t('help.rowFocusSearchDesc') },
        { keys: t('help.rowEsc'), desc: t('help.rowEscDesc') }
      ] as HelpRow[],
      showKeysAsKbd: false
    }
  ]
})

/**
 * 鼠标操作说明：与新手引导的「假鼠标」演示步骤互相呼应（引导看动画，这里查文字）。
 */
const mouseTips = computed(() => [
  t('help.mouseContextmenu'),
  t('help.mousePeek'),
  t('help.mouseChip'),
  t('help.mouseThumb'),
  t('help.mouseTag')
])

/**
 * 弹窗打开后聚焦滚动容器，让 ↑/↓、PgUp/PgDn、Home/End 走原生滚动，
 * 不受此前焦点在搜索框/列表的影响；preventScroll 避免聚焦时跳动。
 */
watch(
  () => props.store.state.helpVisible,
  async (visible) => {
    if (!visible) return
    await nextTick()
    bodyRef.value?.focus({ preventScroll: true })
  },
  { immediate: true }
)

/**
 * 焦点在弹窗内其他控件（如 Tab 到关闭按钮）时的兜底：滚动键手动滚动帮助正文。
 * 滚动统一 behavior: 'smooth'（与全局 scroll-behavior: smooth 的节奏一致），
 * preventDefault 抑制原生滚动，保证不会和聚焦容器的原生行为叠加；其余按键放行。
 */
function onMaskKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  const body = bodyRef.value
  if (!body) return
  switch (e.key) {
    case 'ArrowUp':
      body.scrollBy({ top: -56, behavior: 'smooth' })
      break
    case 'ArrowDown':
      body.scrollBy({ top: 56, behavior: 'smooth' })
      break
    case 'PageUp':
      body.scrollBy({ top: -body.clientHeight * 0.85, behavior: 'smooth' })
      break
    case 'PageDown':
      body.scrollBy({ top: body.clientHeight * 0.85, behavior: 'smooth' })
      break
    case 'Home':
      body.scrollTo({ top: 0, behavior: 'smooth' })
      break
    case 'End':
      body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' })
      break
    default:
      return
  }
  e.preventDefault()
}

/** 重播新手引导：startTour 会先关掉本浮层并回到列表页。 */
function replayTour(): void {
  props.store.actions.startTour()
}
</script>

<template>
  <Transition name="pop">
    <div v-if="props.store.state.helpVisible" class="help-mask" @click.self="store.actions.toggleHelp(false)" @keydown="onMaskKeydown">
      <div class="modal help" role="dialog" aria-modal="true" :aria-label="t('help.title')">
        <header class="help-head">
          <span>{{ t('help.title') }}</span>
          <button class="sm-icon-btn" :aria-label="t('help.close')" @click="store.actions.toggleHelp(false)">
            <Icon name="close" />
          </button>
        </header>
        <div ref="bodyRef" class="help-body" tabindex="-1">
          <!-- 引导入口放在正文最上方：不用滚到一长串快捷键末尾才找得到 -->
          <button class="help-tour" @click="replayTour">
            <Icon name="bolt" :size="13" />
            <span>{{ t('tour.replay') }}</span>
            <Icon name="chevron-right" :size="13" class="help-tour-go" />
          </button>
          <section v-for="group in sections" :key="group.title" class="help-section">
            <h4>{{ group.title }}</h4>
            <div v-for="row in group.rows" :key="row.keys" class="help-row">
              <span class="help-keys"><span class="help-key">{{ row.keys }}</span></span>
              <span class="help-desc">{{ row.desc }}</span>
            </div>
          </section>
          <!-- 鼠标操作：与引导里的假鼠标演示互为对照 -->
          <section class="help-section">
            <h4>{{ t('help.sectionMouse') }}</h4>
            <p v-for="tip in mouseTips" :key="tip" class="help-mouse-tip">{{ tip }}</p>
          </section>
          <div class="help-tips">
            <p>{{ t('help.searchHint') }}</p>
            <p>{{ t('help.triggerWordHint') }}</p>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.help-mask {
  position: absolute;
  inset: 0;
  background: var(--sm-mask);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 52;
}

.help {
  width: min(600px, calc(100% - 32px));
  max-height: 82vh;
  background: var(--sm-surface);
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-l);
  box-shadow: var(--sm-shadow-2);
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.help-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: var(--sm-font-l);
  font-weight: 600;
}

.help-body {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
  outline: none;
}

.help-section h4 {
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
  font-weight: 600;
  margin-bottom: 4px;
}

.help-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 4px 0;
  font-size: var(--sm-font-s);
}

/* 键名用键帽形状呈现，和底栏、列表编号、保存按钮保持同一语言 */
.help-keys {
  flex: none;
  width: 144px;
}

.help-key {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 0 6px;
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-bottom-width: 2px;
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface-2);
  color: var(--sm-text-2);
  font-family: var(--sm-font-mono);
  font-size: var(--sm-font-xs);
  font-variant-numeric: tabular-nums;
  line-height: 18px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.help-desc {
  color: var(--sm-text);
}

/* 鼠标操作说明：无键位的圆点列表，节奏与快捷键行区分开 */
.help-mouse-tip {
  margin: 0;
  padding: 3px 0 3px 14px;
  position: relative;
  font-size: var(--sm-font-s);
  line-height: 1.5;
  color: var(--sm-text);
}

.help-mouse-tip::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 11px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--sm-text-3);
}

.help-tips {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-top: 1px dashed var(--sm-border);
  padding-top: 10px;
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
  line-height: 1.6;
}

/* 重播入口：安静的一行，排在快捷键之前——它是「第一次用」最先需要的动作 */
.help-tour {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-s);
  background: var(--sm-surface-2);
  color: var(--sm-text-2);
  font-size: var(--sm-font-s);
  text-align: left;
  transition: background var(--sm-dur-fast) var(--sm-ease-out), border-color var(--sm-dur-fast) var(--sm-ease-out),
    color var(--sm-dur-fast) var(--sm-ease-out);
}

.help-tour:hover {
  background: var(--sm-hover);
  border-color: var(--sm-border-strong);
  color: var(--sm-text);
}

.help-tour:active {
  background: var(--sm-active);
  transform: translateY(0.5px);
}

.help-tour-go {
  margin-left: auto;
  color: var(--sm-text-3);
}
</style>
