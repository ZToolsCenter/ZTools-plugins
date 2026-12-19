<script setup lang="ts">
import baidu from '../assets/baidu.png'
import google from '../assets/google.png'
import youdao from '../assets/youdao.png'
import microsoft from '../assets/microsoft.png'

defineProps<{ name: TranslateProviderName | 'ai-ocr' | 'image-host' }>()
const logos: Partial<Record<TranslateProviderName | 'ai-ocr' | 'image-host', string>> = { baidu, google, youdao, microsoft }
</script>

<template>
  <img v-if="logos[name]" :src="logos[name]" width="24" height="24" alt="" draggable="false">
  <svg v-else width="24" height="24" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
    <path v-if="name === 'image-host'" d="M7 18H6a4 4 0 1 1 0-8 6 6 0 0 1 12-1 5 5 0 0 1 0 10h-1m-5 2V10m-4 4 4-4 4 4" />
    <path v-else d="M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" />
  </svg>
</template>
