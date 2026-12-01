<script setup>
defineOptions({ __scopeId: 'data-v-6b3aa698' })
</script>

<template>
  <svg viewBox="0 0 50 50" class="spinner h-50px w-50px rounded-full">
    <circle
      class="fill-none transition-all-300"
      stroke="#17181c26 width-[var(--ring-size)] dark:#e7edfe1a"
      cx="25"
      cy="25"
      r="22.5"
    />
    <circle
      stroke="primary width-[var(--ring-size)] dark:#fff"
      class="line transform-origin-[50%_50%] fill-none transition-all-300"
      cx="25"
      cy="25"
      r="22.5"
    />
  </svg>
</template>
