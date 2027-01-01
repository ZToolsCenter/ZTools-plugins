<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { DEFAULT_SPLIT, MIN_SPLIT, MAX_SPLIT } from '@/composables/useViewPreferences'

const props = defineProps({ percent: { type: Number, required: true } })
const emit = defineEmits(['resize', 'change'])
const draft = ref(null)
let drag

function clamp(value) {
  return Math.max(MIN_SPLIT, Math.min(MAX_SPLIT, Math.round(value * 10) / 10))
}

function start(event) {
  if (drag || event.button !== 0 || !event.isPrimary) return
  const handle = event.currentTarget
  handle.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, x: event.clientX, width: handle.parentElement.clientWidth, initial: props.percent }
  draft.value = props.percent
}

function move(event) {
  if (event.pointerId !== drag?.id) return
  draft.value = clamp(drag.initial + (event.clientX - drag.x) * 100 / drag.width)
  emit('resize', draft.value)
}

function cancel() {
  if (!drag) return
  drag = null
  draft.value = null
  emit('resize', null)
}

// 拖动中只更新页面，松开时才写入偏好。失去捕获或切回单列则放弃草稿。
function finish(event) {
  if (event.pointerId !== drag?.id) return
  move(event)
  emit('change', draft.value)
  cancel()
}

onBeforeUnmount(cancel)
</script>

<template>
  <div class="split-handle" :class="{ dragging: draft !== null }" tabindex="0" role="separator"
    aria-label="调整列表宽度" aria-orientation="vertical" :aria-valuemin="MIN_SPLIT" :aria-valuemax="MAX_SPLIT"
    :aria-valuenow="draft ?? percent" :aria-valuetext="`列表占 ${draft ?? percent}%`"
    title="拖动或按左右方向键调整分栏，双击或按回车恢复 40:60"
    @pointerdown.prevent="start" @pointermove="move" @pointerup="finish"
    @pointercancel="cancel" @lostpointercapture="cancel"
    @dblclick="emit('change', DEFAULT_SPLIT)"
    @keydown.left.stop.prevent="emit('change', clamp(percent - 2))"
    @keydown.right.stop.prevent="emit('change', clamp(percent + 2))"
    @keydown.enter.stop.prevent="emit('change', DEFAULT_SPLIT)"
  ></div>
</template>

<style scoped>
.split-handle {
  position: absolute;
  inset: 0 auto 0 var(--list-width);
  width: 12px;
  margin-left: -6px;
  z-index: 1;
  display: grid;
  place-items: center;
  outline: none;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
}

.split-handle::before, .split-handle::after {
  content: '';
  grid-area: 1 / 1;
  width: 1px;
  height: 100%;
  background: var(--border-color);
  transition: background-color var(--motion-fast), scale var(--motion-fast) var(--ease-out);
}

.split-handle::after {
  width: 3px;
  height: 32px;
  border-radius: 3px;
  background: var(--text-tertiary);
}

.split-handle:is(:hover, :focus-visible, .dragging)::before {
  background: color-mix(in srgb, var(--primary-color) 50%, transparent);
}

.split-handle:is(:hover, :focus-visible, .dragging)::after {
  background: var(--primary-color);
  scale: 1.3 1.25;
}
</style>
