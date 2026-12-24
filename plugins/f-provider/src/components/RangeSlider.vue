<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  label: string
  min: number
  max: number
  value: number
  preview: number | null
  unit?: string
}>(), { unit: 'px' })

const emit = defineEmits<{
  'update:preview': [value: number | null]
  commit: [value: number]
}>()

const ratio = computed(() => (props.value - props.min) / (props.max - props.min))
const slider = ref<HTMLInputElement>()
const origin = ref({ x: 0, y: 0 })
const radius = 7
let drag: { id: number; start: number; travel: number } | undefined

/** 固定按下时的轨道坐标，宿主变高、滚动条消失时也不会引起滑块跳动。 */
function begin(event: PointerEvent) {
  const input = slider.value
  if (!input || drag || !event.isPrimary || event.button !== 0) return
  input.focus({ preventScroll: true })
  input.setPointerCapture(event.pointerId)
  const rect = input.getBoundingClientRect()
  const travel = Math.max(1, rect.width - 2 * radius)
  const center = rect.left + radius + travel * ratio.value
  const offset = Math.abs(event.clientX - center) <= radius ? event.clientX - center : 0
  origin.value = { x: center - window.innerWidth / 2, y: rect.top + rect.height / 2 - 24 }
  drag = { id: event.pointerId, start: rect.left + radius + offset, travel }
  move(event)
}

/** 使用横向位移更新预览，指针移出轨道时限制到两端。 */
function move(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.id) return
  emit('update:preview', props.min + (event.clientX - drag.start) / drag.travel * (props.max - props.min))
}

/** 仅正常松手保存，取消、离开插件或失焦时回到上次保存的值。 */
function finish(event?: PointerEvent) {
  if (!drag || (event && event.pointerId !== drag.id)) return
  if (event?.type === 'pointerup' && props.preview !== null) emit('commit', props.preview)
  const { id } = drag
  drag = undefined
  emit('update:preview', null)
  if (slider.value?.hasPointerCapture(id)) slider.value.releasePointerCapture(id)
}

/** 键盘微调和松手共用提交逻辑，拖动中不写入同步存储。 */
function onInput(event: Event) {
  if (drag) return
  emit('commit', (event.target as HTMLInputElement).valueAsNumber)
}

/** 宿主退出也可能中断拖动，清掉指针捕获和临时失焦监听。 */
watch(() => props.preview !== null, (active, _, cleanup) => {
  if (!active) return finish()
  const cancel = () => finish()
  window.addEventListener('blur', cancel)
  cleanup(() => window.removeEventListener('blur', cancel))
})
onBeforeUnmount(() => finish())
</script>

<template>
  <span class="range-control">
    <input ref="slider" type="range" :aria-label="label" :aria-valuetext="`${value} ${unit}`"
      :min="min" :max="max" step="1" :value="value" :style="{ '--radius': `${radius}px` }"
      @pointerdown.prevent="begin" @pointermove="move" @pointerup="finish" @pointercancel="finish"
      @lostpointercapture="finish" @blur="finish()" @keydown.esc.stop.prevent="finish()"
      @input="onInput">
    <span class="value" aria-hidden="true">{{ value }} {{ unit }}</span>
  </span>
  <Teleport to="body">
    <Transition name="dock">
      <div v-if="preview !== null" class="range-chip" aria-hidden="true"
        :style="{ '--x': `${origin.x}px`, '--y': `${origin.y}px` }">
        <span class="track"><span :style="{ left: `${ratio * 100}%` }" /></span>
        <span class="value">{{ value }} {{ unit }}</span>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.range-control { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--fp-sub); }
.value { min-width: 7ch; text-align: right; white-space: nowrap; font: 12px/20px var(--fp-mono); font-variant-numeric: tabular-nums; }
input[type=range] {
  width: clamp(112px, 26vw, 200px); min-width: 0; height: 28px; margin: 0; padding: 0;
  appearance: none; background: transparent; cursor: default; touch-action: none; border-radius: var(--fp-radius);
}
input::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: var(--fp-line); }
input::-webkit-slider-thumb {
  appearance: none; width: calc(2 * var(--radius)); height: calc(2 * var(--radius));
  margin-top: calc(2px - var(--radius)); border-radius: 50%; background: var(--fp-mark);
  transition: box-shadow var(--fp-ease);
}
input:hover::-webkit-slider-thumb { box-shadow: 0 0 0 4px var(--fp-hover); }
input:focus-visible { outline-offset: 2px; }
.range-chip {
  position: fixed; z-index: 31; display: flex; align-items: center; gap: 8px; pointer-events: none;
  top: 8px; left: 50%; height: 32px; transform: translateX(-50%); padding: 0 12px;
  color: var(--fp-sheet); background: var(--fp-mark); border-radius: 16px;
  box-shadow: 0 0 0 4px var(--fp-base);
}
.track { position: relative; width: 40px; height: 4px; margin-inline: 4px; border-radius: 2px; background: color-mix(in srgb, currentColor 36%, transparent); }
.track span { position: absolute; top: 50%; width: 12px; height: 12px; border-radius: 50%; background: currentColor; transform: translate(-50%, -50%); }
.dock-enter-active, .dock-leave-active { transition: transform var(--fp-enter), opacity var(--fp-ease); }
.dock-enter-from, .dock-leave-to { transform: translate(calc(-50% + var(--x)), var(--y)) scale(.6); opacity: 0; }
@media (max-width: 640px) { .range-chip { top: 52px; } }
@media (forced-colors: active) { input[type=range] { appearance: auto; } }
</style>
