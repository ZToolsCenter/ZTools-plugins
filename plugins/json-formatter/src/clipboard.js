/**
 * 将文本写入系统剪贴板，按宿主桥接、ZTools/uTools API、Web Clipboard API、execCommand 依次降级。
 * @param {string} text
 * @param {{
 *   bridge?: { writeClipboardText?: (text: string) => unknown },
 *   ztools?: { copyText?: (text: string) => unknown },
 *   utools?: { copyText?: (text: string) => unknown },
 *   clipboard?: { writeText?: (text: string) => Promise<void> },
 *   document?: Document
 * }} env
 */
export async function copyTextToClipboard(text, env = {}) {
  const value = String(text ?? '')
  const bridge = 'bridge' in env ? env.bridge : globalThis.window?.jsonFormatterBridge
  const ztools = 'ztools' in env ? env.ztools : globalThis.window?.ztools
  const utools = 'utools' in env ? env.utools : globalThis.window?.utools
  const clipboard = 'clipboard' in env ? env.clipboard : globalThis.navigator?.clipboard
  const doc = 'document' in env ? env.document : globalThis.document
  let lastError = null

  if (typeof bridge?.writeClipboardText === 'function') {
    try {
      const result = await bridge.writeClipboardText(value)
      if (result !== false) return 'bridge'
    } catch (error) {
      lastError = error
    }
  }

  for (const [name, host] of [['ztools', ztools], ['utools', utools]]) {
    if (typeof host?.copyText !== 'function') continue
    try {
      const result = await host.copyText(value)
      if (result !== false) return name
    } catch (error) {
      lastError = error
    }
  }

  if (typeof clipboard?.writeText === 'function') {
    try {
      await clipboard.writeText(value)
      return 'navigator'
    } catch (error) {
      lastError = error
    }
  }

  if (doc?.body && typeof doc.execCommand === 'function') {
    const active = typeof doc.activeElement?.focus === 'function' ? doc.activeElement : null
    const textarea = doc.createElement('textarea')
    textarea.value = value
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    textarea.style.left = '-9999px'
    textarea.style.opacity = '0'
    doc.body.append(textarea)
    try {
      textarea.focus({ preventScroll: true })
      textarea.select()
      textarea.setSelectionRange(0, value.length)
      if (doc.execCommand('copy')) return 'execCommand'
    } catch (error) {
      lastError = error
    } finally {
      textarea.remove()
      active?.focus?.({ preventScroll: true })
    }
  }

  throw lastError instanceof Error ? lastError : new Error('复制失败，请检查剪贴板权限')
}

export const DEFAULT_INSPECTOR_HEIGHT = 210
export const MIN_INSPECTOR_HEIGHT = 112
export const MIN_TREE_HEIGHT = 96

/**
 * 将节点检查器高度限制在当前树形面板允许的范围内。
 * @param {number} height
 * @param {number} containerHeight
 */
export function clampInspectorHeight(height, containerHeight) {
  const numericHeight = Number.isFinite(height) ? height : DEFAULT_INSPECTOR_HEIGHT
  if (!Number.isFinite(containerHeight) || containerHeight <= 0) {
    return Math.max(MIN_INSPECTOR_HEIGHT, Math.round(numericHeight))
  }
  const maxHeight = Math.max(MIN_INSPECTOR_HEIGHT, Math.floor(containerHeight - MIN_TREE_HEIGHT))
  return Math.round(Math.min(maxHeight, Math.max(MIN_INSPECTOR_HEIGHT, numericHeight)))
}
