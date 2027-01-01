<script setup>
defineProps({ kind: { type: String, required: true } })
</script>

<template>
  <svg
    width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
  >
    <path v-if="kind === 'code'" d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16" />
    <path v-else d="M10 13a5 5 0 0 0 7.1 0l3-3A5 5 0 0 0 13 3l-1.7 1.7M14 11a5 5 0 0 0-7.1 0l-3 3A5 5 0 0 0 11 21l1.7-1.7" />
  </svg>
</template>
