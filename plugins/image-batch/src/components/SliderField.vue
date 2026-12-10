<script setup lang="ts">
defineProps<{
  label: string
  min: number
  max: number
  step?: number
  modelValue: number
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: number]
}>()

function onSlider(v: number | number[]) {
  emit('update:modelValue', Array.isArray(v) ? v[0] : v)
}

function onNumber(v: number | undefined) {
  if (typeof v === 'number') emit('update:modelValue', v)
}
</script>

<template>
  <div class="form-control">
    <div>{{ label }}</div>
    <div class="form-slider-row">
      <el-slider
        :model-value="modelValue"
        :min="min"
        :max="max"
        :step="step"
        :disabled="disabled"
        :show-tooltip="false"
        @update:model-value="onSlider"
      />
      <el-input-number
        :model-value="modelValue"
        :min="min"
        :max="max"
        :step="step"
        :disabled="disabled"
        controls-position="right"
        @update:model-value="onNumber"
      />
      <!-- controls-position="right" (macOS-style stepper): at 72px the
           default left/right +/- buttons leave no room for the value and
           clip 2-digit numbers under the buttons. The box is 88px wide so
           3-digit values (100) show fully — F1: opacity 100 rendered
           as "10" because the inner input was only 15px wide. -->
    </div>
  </div>
</template>

<style scoped>
.form-slider-row .el-input-number { width: 88px; }
</style>
