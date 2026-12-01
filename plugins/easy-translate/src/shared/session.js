import { computed, ref } from 'vue'
import { defineStore } from 'pinia'

function detectPlatform() {
  const host = window.ztools
  if (!host) return 'browser'
  if (host.isWindows()) return 'Windows'
  if (host.isMacOS()) return 'macOS'
  if (host.isLinux()) return 'Linux'
  return 'unknown'
}

export const useSession = defineStore('global', () => {
  const theme = ref('')
  const platform = ref(detectPlatform())
  const isMac = computed(() => platform.value === 'macOS')
  const translatedText = ref('')
  const canCopy = ref(false)

  return { theme, platform, isMac, translatedText, canCopy }
})
