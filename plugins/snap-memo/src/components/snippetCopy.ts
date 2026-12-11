/**
 * 「可复制内容」的点击行为（代码片 / 代码块 / 智能片段 / 链接共用）：
 * 快贴修饰键按住时只登记、松手后粘贴到前台应用（按住时宿主模拟的 Ctrl+V 会被修饰键污染）；
 * 否则复制到剪贴板并提示 copiedText。
 */
import { platform } from '../platform'
import type { AppStore } from '../store/appStore'
import { isQuickModifierHeld, type ModifierState } from '../core/quickKeys'
import { t } from '../i18n/zh-CN'

export async function copyOrPasteSnippet(
  store: AppStore,
  text: string,
  e: ModifierState,
  copiedText: string
): Promise<void> {
  if (isQuickModifierHeld(e, store.state.settings.quickKeyModifier)) {
    store.actions.queueQuickPaste(() => void store.actions.pasteSnippet(text))
    return
  }
  const ok = await platform.copyText(text)
  store.actions.toast(ok ? copiedText : t('toasts.pasteFailed'), {
    kind: ok ? 'success' : 'error',
    duration: 1400
  })
}
