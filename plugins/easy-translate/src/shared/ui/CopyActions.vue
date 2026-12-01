<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { nanoid } from 'nanoid'

defineOptions({ __scopeId: 'data-v-abad5b45' })
defineProps({ iconName: { type: String, default: 'i-ep-more-filled' } })

const button = ref()
const ripples = ref([])
const rippleTimers = new Set()

function addRipple(event) {
  const { left, top } = button.value.getBoundingClientRect()
  const size = button.value.offsetWidth
  const id = nanoid()
  ripples.value.push({
    id,
    left: event.pageX - left - size / 2,
    top: event.pageY - top - size / 2,
    size,
  })

  const timer = setTimeout(() => {
    ripples.value = ripples.value.filter((ripple) => ripple.id !== id)
    rippleTimers.delete(timer)
  }, 3000)
  rippleTimers.add(timer)
}

onBeforeUnmount(() => {
  for (const timer of rippleTimers) clearTimeout(timer)
})
</script>

<template>
  <button
    ref="button"
    ripple="ripple"
    border="~ #eee dark:#444"
    text="#333 dark:#ddd"
    bg="#fff dark:#222"
    class="colorful_btn_main relative h-34px w-112px flex-c overflow-hidden rounded-4px transition-all-200 dark:text-shadow-xl"
    @mousedown="addRipple"
  >
    <div class="relative z-20 flex-c space-x-8px">
      <slot name="icon">
        <i :class="[iconName, 'text-19px']" />
      </slot>
      <div class="colorful_btn_text flex-c leading-none">
        <slot />
      </div>
    </div>
    <div class="ripple_wrapper absolute inset-0">
      <span
        v-for="ripple in ripples"
        :key="ripple.id"
        dynamic="true"
        :style="{
          inset: `${ripple.top}px auto auto ${ripple.left}px`,
          width: `${ripple.size}px`,
          height: `${ripple.size}px`,
        }"
      />
    </div>
  </button>
</template>
