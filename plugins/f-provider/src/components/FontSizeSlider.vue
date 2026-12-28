<script setup lang="ts">
import { computed } from 'vue'
import SettingLayout from './SettingLayout.vue'
import Translate from '../views/Translate.vue'
import RangeSlider from './RangeSlider.vue'
import { clampEditorFontSize, EDITOR_FONT_SIZE_MAX as max, EDITOR_FONT_SIZE_MIN as min, usePluginSettings } from '../composables/usePluginSettings'

const { settings, previewFontSize, saveSettings } = usePluginSettings()
const size = computed(() => previewFontSize.value ?? settings.editorFontSize)

/** 拖动中只更新预览，翻译示例随根字号变量实时排版。 */
function preview(value: number | null) {
  previewFontSize.value = value === null ? null : clampEditorFontSize(value)
}

/** 松手时按当前设置兜底，取消拖动不会改动已保存字号。 */
function commit(value: number) {
  const next = clampEditorFontSize(value, settings.editorFontSize)
  if (next === settings.editorFontSize) return
  settings.editorFontSize = next
  saveSettings()
}
</script>

<template>
  <RangeSlider label="框内字体大小" :min="min" :max="max" :value="size" :preview="previewFontSize"
    @update:preview="preview" @commit="commit" />
  <Teleport to="body">
    <div v-if="previewFontSize !== null" class="size-preview" inert aria-hidden="true">
      <SettingLayout model-value="translate"><Translate preview /></SettingLayout>
    </div>
  </Teleport>
</template>

<style scoped>
.size-preview { position: fixed; z-index: 30; inset: 0; background: var(--fp-base); pointer-events: none; }
</style>
