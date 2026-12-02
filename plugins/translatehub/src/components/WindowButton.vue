<script setup>
import { windowIcons } from '../assets/window-icons.js'

defineProps({
  icon: { type: String, required: true },
  label: { type: String, required: true },
})
</script>

<template>
  <button type="button" class="window-button" :aria-label="label">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path :d="windowIcons[icon]" />
    </svg>
    <span class="window-tooltip" role="tooltip">{{ label }}</span>
  </button>
</template>
