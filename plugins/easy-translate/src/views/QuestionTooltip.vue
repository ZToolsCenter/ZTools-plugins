<script setup>
import HoverTooltip from '../shared/ui/HoverTooltip.vue'

defineProps({
  content: { type: String, required: true },
  position: { type: String, default: 'top' },
})
</script>

<template>
  <HoverTooltip :content="content" :position="position">
    <i i-ph-question-bold="" />
  </HoverTooltip>
</template>
