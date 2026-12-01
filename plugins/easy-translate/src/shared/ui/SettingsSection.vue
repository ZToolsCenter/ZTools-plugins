<script setup>
import { Divider } from '@arco-design/web-vue'
import ProviderIcon from './ProviderIcon.vue'

defineProps({
  title: String,
  iconData: String,
  divideClass: { type: String, default: 'space-x-4px' },
  isServer: Boolean,
})
</script>

<template>
  <div>
    <Divider v-if="isServer" orientation="left">
      <div :class="['flex-c', divideClass]">
        <ProviderIcon :data="iconData" class="translate-y-1px" />
        <span>{{ title }}</span>
      </div>
    </Divider>
    <section class="w-full">
      <slot />
    </section>
  </div>
</template>
