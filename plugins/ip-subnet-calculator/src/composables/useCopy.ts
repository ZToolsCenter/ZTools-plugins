// 剪贴板复制：优先使用宿主 ztools.copyText，降级到 Web Clipboard API
export function useCopy() {
  return async function copy(text: string): Promise<boolean> {
    const value = String(text)
    try {
      const ztools = (window as unknown as { ztools?: { copyText?: (t: string) => boolean } }).ztools
      if (ztools && typeof ztools.copyText === 'function') {
        return ztools.copyText(value)
      }
    } catch {
      // 宿主不可用时降级
    }
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      return false
    }
  }
}
