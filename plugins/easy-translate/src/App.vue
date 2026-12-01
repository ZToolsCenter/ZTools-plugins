<script setup>
import { computed, watch } from 'vue'
import { onKeyStroke, usePreferredDark, useStyleTag } from '@vueuse/core'
import { useSettings } from './shared/settings'
import { useSession } from './shared/session'
import TranslationView from './views/TranslationView.vue'

const settings = useSettings()
const session = useSession()
const systemDark = usePreferredDark()
const theme = computed(() => settings.baseConfig.theme === 'auto'
  ? (systemDark.value ? 'dark' : 'light')
  : settings.baseConfig.theme)

useStyleTag(computed(() => theme.value === 'dark'
  ? 'body[arco-theme="dark"] { --arcoblue-6: var(--primary-rgb-color); }'
  : ''))

watch(theme, (value) => {
  session.theme = value
  const transitionLock = document.createElement('style')
  transitionLock.textContent = '*,*::after,*::before{transition:none!important}'
  document.head.append(transitionLock)
  document.documentElement.classList.toggle('dark', value === 'dark')
  if (value === 'dark') document.body.setAttribute('arco-theme', 'dark')
  else document.body.removeAttribute('arco-theme')
  window.getComputedStyle(transitionLock).opacity
  transitionLock.remove()
}, { immediate: true })

onKeyStroke('Escape', () => {
  if (window.ztools && !session.isMac) window.ztools.simulateKeyboardTap('f4', 'alt')
}, { dedupe: false })
</script>

<template>
  <TranslationView />
</template>
