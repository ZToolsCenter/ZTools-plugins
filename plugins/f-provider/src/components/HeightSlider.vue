<script setup lang="ts">
import { computed } from 'vue'
import SettingLayout from './SettingLayout.vue'
import Translate from '../views/Translate.vue'
import RangeSlider from './RangeSlider.vue'
import { clampPluginHeight, PLUGIN_HEIGHT_MAX as max, PLUGIN_HEIGHT_MIN as min, usePluginSettings } from '../composables/usePluginSettings'

const { settings, previewHeight, saveSettings } = usePluginSettings()
const height = computed(() => previewHeight.value ?? settings.pluginHeight)

/** 拖动中只更新预览，松手或键盘微调后再写入设置。 */
function preview(value: number | null) {
  previewHeight.value = value === null ? null : clampPluginHeight(value)
}

/** 松手时按当前设置兜底，避免异常值覆盖已保存高度。 */
function commit(value: number) {
  const next = clampPluginHeight(value, settings.pluginHeight)
  if (next === settings.pluginHeight) return
  settings.pluginHeight = next
  saveSettings()
}
</script>

<template>
  <RangeSlider label="插件高度" :min="min" :max="max" :value="height" :preview="previewHeight"
    @update:preview="preview" @commit="commit" />
  <Teleport to="body">
    <div v-if="previewHeight !== null" class="height-preview" inert aria-hidden="true">
      <SettingLayout model-value="translate"><Translate preview /></SettingLayout>
    </div>
  </Teleport>
</template>

<style scoped>
.height-preview { position: fixed; z-index: 30; inset: 0; background: var(--fp-base); pointer-events: none; }
</style>
