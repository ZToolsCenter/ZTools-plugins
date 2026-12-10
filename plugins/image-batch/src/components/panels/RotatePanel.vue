<script setup lang="ts">
import { computed, ref } from 'vue'
import { state, angleDialPoint, setRotateAngle } from '../../store'
import SegmentedField from '../SegmentedField.vue'

const dial = computed(() => angleDialPoint(state.params.rotate.angle))

const anglePresets = [
  { label: '-180°', value: -180 },
  { label: '-90°', value: -90 },
  { label: '-45°', value: -45 },
  { label: '0°', value: 0 },
  { label: '45°', value: 45 },
  { label: '90°', value: 90 },
  { label: '180°', value: 180 },
]

const editorRef = ref<HTMLElement | null>(null)
const dragging = ref(false)

function angleFromEvent(e: PointerEvent) {
  const el = editorRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const dx = e.clientX - (rect.left + rect.width / 2)
  const dy = e.clientY - (rect.top + rect.height / 2)
  const deg = (Math.atan2(dx, -dy) * 180) / Math.PI
  setRotateAngle(deg)
}

function onPointerDown(e: PointerEvent) {
  dragging.value = true
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  angleFromEvent(e)
}

function onPointerMove(e: PointerEvent) {
  if (dragging.value) angleFromEvent(e)
}

function onPointerUp() {
  dragging.value = false
}
</script>

<template>
  <div class="content-form content-short" data-tool="rotate">
    <div class="form-flex-row" style="justify-content: flex-start">
      <div
        id="angleEditor"
        ref="editorRef"
        class="common-angle-editor"
        style="flex: 0 0 auto"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <svg width="100" height="100">
          <circle class="angle-editor-circle" cx="50" cy="50" r="40" />
          <polyline id="angleLine" class="angle-editor-polyline" :points="dial.line" />
        </svg>
        <div class="angle-editor-box">
          <div
            id="angleKnob"
            class="angle-editor-knob"
            :style="{ left: dial.x + 'px', top: dial.y + 'px' }"
          />
        </div>
      </div>
      <div style="flex: 1; min-width: 0">
        <div class="form-control">
          <div>图片旋转角度</div>
          <div>
            <el-input-number
              v-model="state.params.rotate.angle"
              :min="-360"
              :max="360"
              controls-position="right"
              style="width: 120px"
            />
          </div>
        </div>
        <div class="form-hint">拖动圆盘上的白点调角度，也可直接输入数字或点下面的常用角度</div>
      </div>
    </div>
    <div class="form-control">
      <div>常用角度</div>
      <div>
        <SegmentedField v-model="state.params.rotate.angle" compact :options="anglePresets" />
      </div>
    </div>
    <div class="form-row-line">
      <el-switch id="rotateFlipH" v-model="state.params.rotate.flipH" aria-label="左右翻转" />
      <label>左右翻转</label>
      <el-switch id="rotateFlipV" v-model="state.params.rotate.flipV" aria-label="上下翻转" />
      <label>上下翻转</label>
    </div>
  </div>
</template>
