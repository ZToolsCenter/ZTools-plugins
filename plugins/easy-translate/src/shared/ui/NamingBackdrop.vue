<script setup>
defineOptions({ __scopeId: 'data-v-09c984f2' })
defineProps({ text: { type: String, default: '<code/>' } })
</script>

<template>
  <div position="absolute inset-0" class="code_bg grid-c select-none">
    <svg class="w-full">
      <text x="50%" y="70%" text-anchor="middle">{{ text }}</text>
    </svg>
  </div>
</template>
