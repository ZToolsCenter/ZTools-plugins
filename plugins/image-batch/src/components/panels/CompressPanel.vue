<script setup lang="ts">
import { computed } from 'vue'
import { state } from '../../store'
import SliderField from '../SliderField.vue'
import SegmentedField from '../SegmentedField.vue'

// el-input-number cannot hold null, so the computed normalises
// undefined (empty input) to null for the store.
const maxSize = computed<number | null>({
  get: () => state.params.compress.maxSize ?? null,
  set: (v) => {
    state.params.compress.maxSize = v ?? null
  },
})

function onMaxSize(v: number | undefined) {
  maxSize.value = v ?? null
}

// Warn when the target size is far from the queued originals: the
// pipeline then re-encodes repeatedly (slow) and may hit the quality
// floor or simply cannot reach the target (large deviation).
const gapWarning = computed<{ count: number } | null>(() => {
  if (state.params.compress.mode !== 'target') return null
  const kb = state.params.compress.maxSize
  if (!kb || !state.items.length) return null
  const target = kb * 1024
  const bad = state.items.filter((it) => {
    if (!it.size) return false
    const r = target / it.size
    return r < 0.5 || r > 2
  })
  return bad.length ? { count: bad.length } : null
})
</script>

<template>
  <div class="content-form compress-box" data-tool="compress">
    <SegmentedField
      id="compressMode"
      v-model="state.params.compress.mode"
      :options="[
        { label: '按质量', value: 'quality' },
        { label: '按目标大小', value: 'target' },
      ]"
    />
    <SliderField
      v-model="state.params.compress.quality"
      label="压缩质量"
      :min="1"
      :max="100"
      :disabled="state.params.compress.mode !== 'quality'"
    />
    <div class="form-control">
      <div>目标文件大小</div>
      <div class="form-row-line">
        <el-input-number
          :model-value="maxSize"
          :min="1"
          :placeholder="state.params.compress.mode === 'target' ? '请输入目标大小' : '可选'"
          :disabled="state.params.compress.mode !== 'target'"
          style="width: 200px"
          @update:model-value="onMaxSize"
        />
        <span class="form-note">KB</span>
      </div>
    </div>
    <div v-if="state.params.compress.mode === 'quality'">值越高越清晰，文件也越大</div>
    <div v-else-if="!state.params.compress.maxSize" class="form-warning" id="compressTargetHint">
      请填写目标大小，否则将按质量压缩
    </div>
    <div v-else>按目标大小压缩时，会逐步降低质量直到文件小于目标值</div>
    <div v-if="gapWarning" class="form-warning" id="compressGapWarning">
      <svg class="warn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>
      <span>目标大小与其中 {{ gapWarning.count }} 张原图相差较大：处理会明显变慢，且结果可能与目标大小偏差较大</span>
    </div>
  </div>
</template>
