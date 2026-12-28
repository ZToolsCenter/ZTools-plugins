<script setup lang="ts">
import { ref, watch } from 'vue'
import logo from '../src-ztools/logo.png'

const props = defineProps<{ path: string }>()
const image = ref(logo)

watch(() => props.path, async (path, _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  image.value = logo
  if (!path) return
  const data = await window.services.avatar(path).catch(() => '')
  if (active && data) image.value = data
}, { immediate: true })
</script>

<template>
  <img :src="image" class="portrait" alt="" @error="image = logo" />
</template>

<style scoped>
.portrait { width: 38px; height: 38px; border-radius: 50%; object-fit: cover; flex: none }
</style>
