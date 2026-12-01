<script setup>
defineOptions({ __scopeId: 'data-v-5317394d' })
defineProps({ loading: Boolean, disabled: Boolean })
</script>

<template>
  <button
    :class="[
      'mimicry_btn relative z-10 min-h-23px min-w-23px flex-c text-#94a3b8',
      { mimicry_btn_disabled: loading || disabled },
    ]"
    :disabled="loading || disabled"
  >
    <i v-if="loading" i-line-md-loading-loop="" />
    <slot v-else>
      <i i-ep-more-filled="" />
    </slot>
  </button>
</template>
