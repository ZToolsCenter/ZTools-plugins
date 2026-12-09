<!-- Segmented control that can wrap to multiple lines.
  el-segmented cannot wrap: its sliding pill only translates on X, so on a
  second row the white pill would sit on the wrong row. This renders the
  same look (gray track, white selected pill + soft shadow) with
  el-radio-button, whose selected state is per-item, so rows wrap cleanly.
  Same API as el-segmented: v-model + :options="[{label, value}]". -->
<script setup lang="ts">
defineProps<{
  modelValue: string | number
  options: { label: string; value: string | number }[]
  id?: string
  compact?: boolean
}>()
const emit = defineEmits(['update:modelValue'])
</script>

<template>
  <el-radio-group
    :id="id"
    :model-value="modelValue"
    class="seg-field"
    :class="{ 'seg-compact-field': compact }"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-radio-button v-for="o in options" :key="o.value" :label="o.value">{{ o.label }}</el-radio-button>
  </el-radio-group>
</template>

<style scoped>
.seg-field {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  width: 100%;
  box-sizing: border-box;
  padding: 2px;
  background: var(--el-fill-color);
  border-radius: var(--el-border-radius-base);
}
.seg-field :deep(.el-radio-button) {
  flex: 1 1 auto;
  /* A3: segments are 31px tall — expand the hit area vertically to 44px
     without changing the visual size (horizontal expansion would overlap
     the neighbour segment). */
  position: relative;
}
.seg-field :deep(.el-radio-button::after) {
  content: '';
  position: absolute;
  inset: -6px 0;
}
.seg-field :deep(.el-radio-button__inner) {
  display: block;
  width: 100%;
  box-sizing: border-box;
  text-align: center;
  white-space: nowrap;
  background: transparent;
  border: none;
  box-shadow: none;
  border-radius: 10px;
  color: var(--el-text-color-regular);
  font-size: 13px;
  padding: 7px 10px;
}
.seg-field :deep(.el-radio-button:not(.is-active) .el-radio-button__inner:hover) {
  background: var(--el-fill-color-dark);
}
.seg-field :deep(.el-radio-button.is-active .el-radio-button__inner) {
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18);
}
.seg-field.seg-compact-field :deep(.el-radio-button__inner) {
  padding: 7px 6px;
}
</style>
