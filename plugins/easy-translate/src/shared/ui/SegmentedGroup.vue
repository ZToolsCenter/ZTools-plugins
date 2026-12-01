<script setup>
import { nextTick, provide, ref, watch } from 'vue'
import { useElementSize } from '@vueuse/core'

const selected = defineModel()
const group = ref()
const indicator = ref()
const { width } = useElementSize(group)
const items = new Map()

function updateIndicatorPosition() {
  if (!indicator.value || !selected.value) return
  const item = items.get(selected.value)
  if (item) {
    indicator.value.style.left = `${item.offsetLeft}px`
    indicator.value.style.width = `${item.offsetWidth}px`
  }
}

function registerItem(value, item) {
  items.set(value, item)
  updateIndicatorPosition()
}

function unregisterItem(value) {
  items.delete(value)
}

provide('segmentedGroup', { selected, registerItem, unregisterItem })
watch([width, selected], () => nextTick(updateIndicatorPosition), { immediate: true })
defineExpose({ updateIndicatorPosition })
</script>

<template>
  <div
    ref="group"
    class="provider-tabs relative h-33px w-fit flex select-none gap-2px rounded-3px px-4px pb-1px"
    role="tablist"
  >
    <slot />
    <div
      ref="indicator"
      class="provider-tab-indicator pointer-events-none absolute-y-center h-[calc(100%-6px)] rounded-2px shadow-sm transition-cusbezier-200 dark:text-#fff"
      aria-hidden="true"
    />
  </div>
</template>
