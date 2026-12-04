<script setup>
import defaultIcon from '../assets/default-icon.png'

const props = defineProps({ src: String, size: { type: Number, default: 32 } })

function fallback(event) {
  const image = event.currentTarget
  if (image.getAttribute('src') === defaultIcon) return
  const api = window.sdqd ?? window.sdqdBox
  const icon = image.getAttribute('src') === props.src && props.src?.startsWith('ztools-icon://')
    ? api?.catalogIcon(props.src) : ''
  image.src = icon || defaultIcon
}
</script>

<template>
  <img :src="src || defaultIcon" :width="size" :height="size" class="item-icon" alt="" draggable="false" loading="lazy" @error="fallback" />
</template>
