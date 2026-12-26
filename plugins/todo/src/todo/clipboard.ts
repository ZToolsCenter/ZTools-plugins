/**
 * 复制文本到系统剪贴板。
 * 优先使用 ZTools 宿主 copyText，浏览器预览依次回退 navigator.clipboard 与 execCommand。
 * @param text 要复制的原始文本（保留换行）。
 * @returns 是否复制成功。
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof window === 'undefined') return false
  const ztools = window.ztools
  if (ztools && typeof ztools.copyText === 'function') {
    try {
      if (ztools.copyText(text)) return true
    } catch (error) {
      console.warn('[todo] 宿主剪贴板写入失败，尝试浏览器回退', error)
    }
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch (error) {
    console.warn('[todo] navigator.clipboard 写入失败，尝试 execCommand 回退', error)
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    textarea.remove()
    return ok
  } catch (error) {
    console.warn('[todo] 复制待办文字失败', error)
    return false
  }
}
