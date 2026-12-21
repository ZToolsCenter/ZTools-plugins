<script setup lang="ts">
/** 键盘按物理位置反馈，排序与分配使用逻辑键，两区的同名数字只占一个序号。 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { ASSIGNABLE_KEYS, KEYBOARD_LAYOUT, KEY_BY_CODE, keyFace, type Keycap } from '../core/keyboardLayout'
import { enabledQuickKeys, moveQuickKey, quickModifierKeyLabel, toggleQuickKey } from '../core/quickKeys'
import { DEFAULT_SETTINGS } from '../core/types'
import { t } from '../i18n'
import { platform } from '../platform'
import type { AppStore } from '../store/appStore'
import Icon from './Icon.vue'

const props = defineProps<{ store: AppStore }>()
defineEmits<{ back: [] }>()
const page = ref<HTMLElement | null>(null)
const settings = computed(() => props.store.state.settings)
const enabledKeys = computed(() => enabledQuickKeys(settings.value))
const positions = computed(() => new Map(enabledKeys.value.map((key, i) => [key, i + 1])))
const defaults = enabledQuickKeys(DEFAULT_SETTINGS)
const isDefault = computed(() => sameOrder(enabledKeys.value, defaults))
const modifierLabel = computed(() => quickModifierKeyLabel(settings.value.quickKeyModifier, platform.isMac))
const pressed = ref(new Set<string>())
const releaseTimers = new Map<string, number>()
const draggedKey = ref('')
const dropTarget = ref('')
const draggedIndex = computed(() => enabledKeys.value.indexOf(draggedKey.value))

/** 只比较可见顺序，禁用数字在存储数组中的位置不影响恢复默认按钮。 */
function sameOrder(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((key, i) => key === right[i])
}

/** 两页规则相同时合并预览，有冲突时分开展示实际可用的序号。 */
const previews = computed(() => {
  const list = props.store.computed.listQuickKeys.value
  const editor = props.store.computed.editorQuickKeys.value
  if (sameOrder(list, editor)) return [{ name: t('settingsPage.keyboardPreview'), keys: list }]
  return [
    { name: t('settingsPage.keyboardList'), keys: list },
    { name: t('settingsPage.keyboardEditor'), keys: editor }
  ]
})

/** 点击加入末尾或移出，顺序与禁用名单一次保存。 */
function toggleKey(key?: string): void {
  if (!key) return
  const next = toggleQuickKey(settings.value, key)
  props.store.actions.setQuickKeys(next.quickKeyOrder, next.disabledQuickKeys)
}

/** 单独记录每个物理键，快速重按时取消上一次松开的延时。 */
function onPhysicalKeyDown(event: KeyboardEvent): void {
  const { code } = event
  if (!KEY_BY_CODE.has(code)) return
  if (!event.ctrlKey && !event.metaKey && !event.altKey && /^F\d+$/.test(code)) event.preventDefault()
  if (event.repeat) return
  window.clearTimeout(releaseTimers.get(code))
  releaseTimers.delete(code)
  pressed.value.add(code)
}

/** 松开后保留短暂反馈，避免轻敲时一闪而过。 */
function onPhysicalKeyUp({ code }: KeyboardEvent): void {
  if (!pressed.value.has(code)) return
  window.clearTimeout(releaseTimers.get(code))
  releaseTimers.set(
    code,
    window.setTimeout(() => {
      pressed.value.delete(code)
      releaseTimers.delete(code)
    }, 120)
  )
}

/** 失焦或退出时可能收不到 keyup，清掉所有按下状态和延时。 */
function clearPressed(): void {
  cancelDrag()
  for (const timer of releaseTimers.values()) window.clearTimeout(timer)
  releaseTimers.clear()
  pressed.value.clear()
}

/** 将来源键放到目标原位置，越界、原地放下及外部拖入均不写设置。 */
function moveKey(source: string, target?: string): void {
  if (!target || !source || source === target) return
  const order = moveQuickKey(settings.value, source, target)
  if (order !== settings.value.quickKeyOrder)
    props.store.actions.setQuickKeys(order, settings.value.disabledQuickKeys)
}

/** 方向键调整一位，跨行移动后保持焦点跟随原键。 */
async function nudgeKey(event: KeyboardEvent, key: string, index: number): Promise<void> {
  const button = event.currentTarget as HTMLButtonElement
  moveKey(key, enabledKeys.value[index + (event.key === 'ArrowLeft' ? -1 : 1)])
  await nextTick()
  button.focus()
}

let pointer: { id: number; key: string; x: number; y: number; button: HTMLElement } | null = null

/** 捕获主指针，即使跨行或移出排序区也能收到松手事件。 */
function startDrag(event: PointerEvent, key: string): void {
  if (pointer || event.button !== 0 || !event.isPrimary || enabledKeys.value.length < 2) return
  const button = event.currentTarget as HTMLElement
  button.setPointerCapture(event.pointerId)
  pointer = { id: event.pointerId, key, x: event.clientX, y: event.clientY, button }
}

/** 移动超过 4px 才进入拖动。用实际坐标查找落点，跨行时不依赖键帽宽度。 */
function trackDrag(event: PointerEvent): void {
  if (!pointer || event.pointerId !== pointer.id) return
  const dx = event.clientX - pointer.x
  const dy = event.clientY - pointer.y
  if (!draggedKey.value && Math.hypot(dx, dy) < 4) return
  draggedKey.value = pointer.key
  const hit = document.elementFromPoint(event.clientX, event.clientY)
  dropTarget.value = hit?.closest<HTMLElement>('.sequence-keys li')?.dataset.key ?? ''
  pointer.button.style.transform = `translate(${dx}px, ${dy}px)`
}

/** 失焦、Esc 或失去捕获时撤销预览，返回是否拦截了正在进行的拖动。 */
function cancelDrag(): boolean {
  if (!pointer) return false
  const { id, button } = pointer
  pointer = null
  if (button.hasPointerCapture(id)) button.releasePointerCapture(id)
  button.style.removeProperty('transform')
  draggedKey.value = ''
  dropTarget.value = ''
  return true
}

/** 只在排序区内松手时写入一次配置。 */
function finishDrag(event: PointerEvent): void {
  if (!pointer || event.pointerId !== pointer.id) return
  trackDrag(event)
  const source = draggedKey.value
  const target = dropTarget.value
  cancelDrag()
  moveKey(source, target)
}

defineExpose({ cancelDrag })

/** 恢复默认参与键与顺序，不改变用户选定的修饰键。 */
function resetKeys(): void {
  props.store.actions.setQuickKeys(
    [...DEFAULT_SETTINGS.quickKeyOrder],
    [...DEFAULT_SETTINGS.disabledQuickKeys]
  )
}

/** 同名数字区分来源，在提示中说明当前序号与点击效果。 */
function keyTitle(cap: Keycap): string {
  const label = cap.code.startsWith('Numpad')
    ? t('settingsPage.keyboardNumpad', { key: cap.label })
    : cap.label
  if (!cap.key) return `${label} · ${t('settingsPage.keyboardModifier')}`
  const index = positions.value.get(cap.key)
  return `${label} · ${index ? t('settingsPage.keyboardRemove', { index }) : t('settingsPage.keyboardAdd')}`
}

onMounted(() => {
  window.addEventListener('keydown', onPhysicalKeyDown, true)
  window.addEventListener('keyup', onPhysicalKeyUp, true)
  window.addEventListener('blur', clearPressed)
  // 初始焦点放在页面，试按回车或空格不会激活返回按钮。
  page.value?.focus({ preventScroll: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onPhysicalKeyDown, true)
  window.removeEventListener('keyup', onPhysicalKeyUp, true)
  window.removeEventListener('blur', clearPressed)
  clearPressed()
})
</script>

<template>
  <section ref="page" class="key-settings" tabindex="-1" aria-labelledby="key-settings-title">
    <header class="key-header">
      <button
        type="button"
        class="sm-icon-btn"
        :aria-label="t('settingsPage.backToSettings')"
        :title="t('settingsPage.backToSettings')"
        @click="$emit('back')"
      >
        <Icon name="chevron-left" :size="16" />
      </button>
      <h2 id="key-settings-title">{{ t('settingsPage.disabledQuickKeys') }}</h2>
      <button type="button" class="sm-btn small" :disabled="isDefault" @click="resetKeys">
        {{ t('settingsPage.resetKeys') }}
      </button>
    </header>
    <div class="key-content">
      <p class="key-description">{{ t('settingsPage.keyboardHint') }}</p>
      <div class="keyboard-scroll">
        <div class="keyboard" role="group" :aria-label="t('settingsPage.keyboardLabel')">
          <button
            v-for="cap in KEYBOARD_LAYOUT"
            :key="cap.code"
            type="button"
            class="keycap"
            :data-code="cap.code"
            :class="{ pressed: pressed.has(cap.code), wide: cap.label.length > 1 }"
            :disabled="!cap.key"
            :aria-pressed="cap.key ? positions.has(cap.key) : undefined"
            :aria-label="keyTitle(cap)"
            :title="keyTitle(cap)"
            :style="{
              gridColumn: `${1 + cap.x * 4} / span ${cap.width * 4}`,
              gridRow: `${cap.row === 0 ? 1 : cap.row + 2} / span ${cap.height}`
            }"
            @mousedown.prevent
            @click="toggleKey(cap.key)"
          >
            {{ cap.label }}
          </button>
        </div>
      </div>
      <div class="key-legend">
        <span><i class="sample on" />{{ t('settingsPage.keyboardEnabled') }}</span>
        <span><i class="sample" />{{ t('settingsPage.keyboardDisabled') }}</span>
        <span><i class="sample fixed" />{{ t('settingsPage.keyboardFixed') }}</span>
        <span class="key-count" role="status">{{
          t('settingsPage.keyboardCount', { count: enabledKeys.length, total: ASSIGNABLE_KEYS.size })
        }}</span>
      </div>
      <section class="sequence-order" aria-labelledby="sequence-title">
        <div class="order-header">
          <h3 id="sequence-title">{{ t('settingsPage.keyboardOrder') }}</h3>
          <span v-if="enabledKeys.length > 1">{{ t('settingsPage.keyboardOrderHint') }}</span>
        </div>
        <ol v-if="enabledKeys.length" class="sequence-keys">
          <li
            v-for="(key, index) in enabledKeys"
            :key="key"
            :class="{
              dragging: draggedKey === key,
              'drop-before': dropTarget === key && draggedIndex > index,
              'drop-after': dropTarget === key && draggedIndex >= 0 && draggedIndex < index
            }"
            :data-key="key"
          >
            <button
              type="button"
              class="sequence-key"
              :aria-label="
                t('settingsPage.keyboardOrderItem', { key: keyFace(key).toUpperCase(), index: index + 1 })
              "
              @pointerdown="startDrag($event, key)"
              @pointermove="trackDrag"
              @pointerup="finishDrag"
              @lostpointercapture="cancelDrag"
              @pointercancel="cancelDrag"
              @keydown.left.exact.prevent="nudgeKey($event, key, index)"
              @keydown.right.exact.prevent="nudgeKey($event, key, index)"
            >
              <span>{{ index + 1 }}</span
              ><kbd>{{ keyFace(key) }}</kbd>
            </button>
          </li>
        </ol>
        <p v-else>{{ t('settingsPage.keyboardEmpty') }}</p>
      </section>
      <div v-if="enabledKeys.length" class="sequences">
        <div v-for="preview in previews" :key="preview.name" class="sequence">
          <span>{{ preview.name }}</span>
          <template v-if="preview.keys.length">
            <kbd class="kbd">{{ modifierLabel }}</kbd
            ><span>+</span>
            <code>{{ preview.keys.map(keyFace).join(' ') }}</code>
          </template>
          <span v-else>{{ t('settingsPage.keyboardEmpty') }}</span>
        </div>
        <p v-if="previews.some((preview) => preview.keys.length < enabledKeys.length)">
          {{ t('settingsPage.keyboardReserved') }}
        </p>
        <p v-if="settings.quickKeyModifier === 'shift'">{{ t('settingsPage.keyboardShift') }}</p>
        <p v-if="enabledKeys.some((key) => key.length > 1)">{{ t('settingsPage.keyboardSystem') }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.key-settings {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  padding: 16px 20px 24px;
  outline: none;
}
.key-header,
.key-legend,
.key-legend span,
.sequence,
.order-header {
  display: flex;
  align-items: center;
  gap: 8px;
}
.key-header h2 {
  flex: 1;
  font-size: var(--sm-font-l);
  font-weight: 600;
}
.key-content {
  max-width: 1120px;
  margin: 16px auto 0;
}
.key-description {
  color: var(--sm-text-2);
  font-size: var(--sm-font-s);
}
.keyboard-scroll {
  margin: 8px -4px;
  padding: 4px;
  overflow-x: auto;
  container-type: inline-size;
}
/* 标准键宽拆为四列，支持错行与双行键。功能行后留出 0.4 行。 */
.keyboard {
  display: grid;
  width: 100%;
  min-width: 552px;
  aspect-ratio: 23 / 6.4;
  grid-template-columns: repeat(92, minmax(0, 1fr));
  grid-template-rows: 1fr 0.4fr repeat(5, 1fr);
}
.keycap,
.sample {
  background: var(--sm-surface);
  color: var(--sm-text-2);
  border: 1px solid var(--sm-border-strong);
  border-bottom-width: 2px;
  border-radius: var(--sm-radius-s);
}
.keycap {
  min-width: 0;
  min-height: 0;
  margin: 2px;
  padding: 0;
  white-space: nowrap;
  cursor: pointer;
  font: 500 clamp(12px, 1.9cqw, var(--sm-font-m)) / 1 var(--sm-font-mono);
  transition:
    background-color var(--sm-dur-fast) var(--sm-ease-out),
    color var(--sm-dur-fast) var(--sm-ease-out),
    border-color var(--sm-dur-fast) var(--sm-ease-out),
    transform var(--sm-dur-fast) var(--sm-ease-out);
}
.keycap.wide {
  font: 500 clamp(10px, 1.5cqw, 13px) / 1 var(--sm-font-ui);
}
.keycap:disabled,
.sample.fixed {
  background: var(--sm-surface-2);
  color: var(--sm-text-3);
  border-color: var(--sm-border);
  opacity: 0.65;
  cursor: default;
}
.keycap[aria-pressed='true'],
.sample.on {
  color: var(--sm-accent-text);
  background: var(--sm-accent-soft);
  border-color: var(--sm-select-border);
  font-weight: 600;
}
.keycap:enabled:hover,
.keycap:focus-visible,
.sequence-key:hover {
  border-color: var(--sm-accent);
  background: var(--sm-select-bg);
}
.keyboard .keycap.pressed,
.keyboard .keycap:enabled:active {
  opacity: 1;
  color: #fff;
  background: var(--sm-accent-fill);
  border-color: var(--sm-accent);
  transform: translateY(2px);
  transition-duration: 0s;
}
.key-legend,
.sequence-order,
.sequences {
  color: var(--sm-text-2);
  font-size: var(--sm-font-xs);
}
.key-legend,
.order-header {
  flex-wrap: wrap;
  column-gap: 16px;
}
.sample {
  width: 16px;
  height: 16px;
}
.key-count {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.sequence-order {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--sm-border);
}
.order-header {
  margin-bottom: 8px;
}
.order-header h3 {
  font-size: var(--sm-font-m);
  font-weight: 600;
  color: var(--sm-text);
}
.sequence-keys {
  display: flex;
  flex-wrap: wrap;
  margin: -2px;
  padding: 0;
  list-style: none;
}
.sequence-keys li {
  position: relative;
  padding: 2px;
}
.sequence-key {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 40px;
  height: 28px;
  padding: 0 6px;
  border: 1px solid var(--sm-border);
  border-radius: var(--sm-radius-s);
  background: var(--sm-surface);
  color: var(--sm-text-3);
  font: 11px / 1 var(--sm-font-mono);
  user-select: none;
}
.sequence-keys li:not(:only-child) .sequence-key {
  cursor: grab;
  touch-action: none;
}
.sequence-keys:has(.dragging) { cursor: grabbing; }
.sequence-key > * {
  pointer-events: none;
}
.sequence-key kbd {
  color: var(--sm-text);
  font: 600 var(--sm-font-s) / 1 var(--sm-font-mono);
  text-transform: uppercase;
}
.dragging .sequence-key {
  position: relative;
  z-index: 1;
  pointer-events: none;
  border-color: var(--sm-accent);
  box-shadow: var(--sm-shadow-1);
  opacity: 0.85;
}
.drop-before::before,
.drop-after::after {
  content: '';
  position: absolute;
  inset-block: 2px;
  width: 2px;
  background: var(--sm-accent);
  pointer-events: none;
}
.drop-before::before {
  left: -1px;
}
.drop-after::after {
  right: -1px;
}
.sequences {
  display: grid;
  gap: 8px;
  margin-top: 12px;
}
.sequence > span:first-child {
  min-width: 4em;
}
.sequence code {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--sm-text);
  font: 500 var(--sm-font-s) / 1.6 var(--sm-font-mono);
  text-transform: uppercase;
}
@container (max-width: 720px) {
  .keycap {
    margin: 1px;
  }
  .keycap.wide {
    font-family: Arial, sans-serif;
  }
}
@media (max-width: 600px) {
  .key-settings {
    padding: 12px;
  }
}
</style>
