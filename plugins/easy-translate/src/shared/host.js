import { onBeforeUnmount } from 'vue'
import { useClipboard } from '@vueuse/core'
import { Message } from '@arco-design/web-vue'
import { throttle } from 'lodash-es'
import { useSession } from './session'
import { useSettings } from './settings'

export function usePluginEntry({ settingsDialog, source, onNamingCommand, imageDialog }) {
  let stopListening
  onBeforeUnmount(() => stopListening?.())

  return function bindEntry() {
    const bridge = window.easyTranslate
    if (!bridge) return

    stopListening = bridge.onEnter(({ code, payload, type }) => {
      settingsDialog.value.close()
      source.value = type === 'over' && typeof payload === 'string' ? payload : ''

      const dialog = imageDialog.value
      if (code === 'translateImg') {
        dialog.open(type === 'img' ? payload : undefined)
        if (payload === '截图并翻译') dialog.capture()
      } else {
        dialog.close()
        onNamingCommand(code)
      }
    })

    window.ztools.subInputBlur()
  }
}

export function focusHostWindow() {
  window.ztools?.showMainWindow()
}

export async function pasteIntoEditor() {
  const modifier = useSession().isMac ? 'command' : 'ctrl'
  await window.ztools?.simulateKeyboardTap('v', modifier)
}

const { copy } = useClipboard({ legacy: true })
const copyActions = ['open', 'close', 'closeInput']
const performCopy = throttle(async (text, action = 'open') => {
  if (!copyActions.includes(action)) return

  const host = window.ztools
  if (useSession().canCopy) {
    if (host) host.copyText(text)
    else await copy(text)
    Message.success({ content: '复制成功', duration: 2500 })
  }

  if (!host || action === 'open') return
  setTimeout(() => {
    if (action === 'closeInput') host.hideMainWindowPasteText(text)
    else host.hideMainWindow()
  }, 300)
}, 300)

export function copyTranslation(text, action) {
  performCopy(text, action)
}

export function copyWithShortcut() {
  performCopy(useSession().translatedText, useSettings().baseConfig.copyBtnBehavior)
}
