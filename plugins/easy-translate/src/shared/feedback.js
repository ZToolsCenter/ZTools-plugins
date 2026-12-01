import { computed, h } from 'vue'
import { Message } from '@arco-design/web-vue'
import { IconCheckCircleFill, IconStop } from '@arco-design/web-vue/es/icon'
import { useSession } from './session'

export const documentationLinks = {
  docUrl: 'https://www.notion.so/helpf/363d77223d6d80a19588f74ee1feec96',
}

const shortcutLabels = {
  macOS: { copy: 'Command+Shift+C', read: 'Command+Shift+S' },
  Windows: { copy: 'Ctrl+Shift+C', read: 'Ctrl+Shift+S' },
  Linux: { copy: 'Ctrl+Shift+C', read: 'Ctrl+Shift+S' },
  browser: {
    copy: 'Command+Shift+C / Ctrl+Shift+C',
    read: 'Command+Shift+S / Ctrl+Shift+S',
  },
  unknown: {
    copy: '我也不知道你是什么设备, 随便按吧',
    read: '我也不知道你是什么设备, 随便按吧',
  },
}

export const hotkeyLabels = computed(() => shortcutLabels[useSession().platform])

export function openDocumentation(url) {
  if (window.ztools) window.ztools.shellOpenExternal(url)
  else globalThis.open(url)
}

export function notify(kind, content, duration = 2000) {
  Message[kind]({
    content,
    duration,
    icon: () => h(kind === 'success' ? IconCheckCircleFill : IconStop),
  })
}
