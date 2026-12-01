<script setup>
import { Tooltip } from '@arco-design/web-vue'
import { storeToRefs } from 'pinia'
import { useSession } from '../session'

defineOptions({ inheritAttrs: false })

const { theme } = storeToRefs(useSession())
</script>

<template>
  <Tooltip v-bind="$attrs" mini="" :background-color="theme === 'light' ? '#333' : '#555'">
    <template #content>
      <slot name="content" />
    </template>
    <slot />
  </Tooltip>
</template>
