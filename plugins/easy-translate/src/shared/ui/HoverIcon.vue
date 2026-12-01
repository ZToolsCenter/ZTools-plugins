<script setup>
import { ref } from 'vue'
import { useElementHover } from '@vueuse/core'

defineProps({
  icon: { type: String, required: true },
  hoverIcon: String,
  as: { type: String, default: 'span' },
})

const element = ref()
const hovered = useElementHover(element)
</script>

<template>
  <component :is="as" ref="element" class="size-fit flex">
    <Transition name="custom-fade">
      <i v-if="hoverIcon &amp;&amp; hovered" :class="hoverIcon" />
      <i v-else :class="icon" />
    </Transition>
  </component>
</template>
