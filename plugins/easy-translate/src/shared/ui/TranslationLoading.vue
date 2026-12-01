<script setup>
import LoadingSpinner from './LoadingSpinner.vue'

defineOptions({ __scopeId: 'data-v-3189264f' })
</script>

<template>
  <div flex="c col" class="translation-loading size-full" role="status">
    <LoadingSpinner />
    <div class="mt-16px">
      <p text="16px [var(--color-text-3)]" class="text-center leading-normal">
        正在翻译
        <span class="loading-dots inline-block text-left" />
      </p>
    </div>
  </div>
</template>
