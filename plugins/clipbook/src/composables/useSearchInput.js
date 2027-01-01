import { nextTick } from 'vue'

// 首次加载时宿主可能在页面挂载后才把键盘交给插件，旧宿主也可能不回放进入事件。
const ENTER_FALLBACK_MS = 80

export function useSearchInput(host, searchText, { isActive, isModalOpen }) {
  let registration
  let revision = 0
  let fallback

  function cancelFocus() {
    clearTimeout(fallback)
    revision++
  }

  function onInput(event) {
    if (!isActive() || typeof event?.text !== 'string' || event.text === searchText.value) return
    cancelFocus()
    searchText.value = event.text
  }

  async function register() {
    try {
      // 禁用注册时的自动聚焦，挂载与宿主回放的进入事件共用一次注册。
      const ok = await host.setSubInput(onInput, '搜索剪贴簿内容...', false)
      if (ok === false) console.error('设置搜索框失败')
    } catch {
      // 宿主可能已保存回调，不能重复注册；仍可使用列表和快捷键。
      console.error('设置搜索框失败')
    }
  }

  async function focusSearchInput({ clear = false, waitForEnter = false } = {}) {
    if (!isActive()) return
    cancelFocus()
    const request = revision
    const isCurrent = () => request === revision && isActive() && !isModalOpen()
    registration ??= register()
    await registration
    await nextTick()
    if (!isCurrent()) return
    if (waitForEnter) {
      fallback = setTimeout(focusSearchInput, ENTER_FALLBACK_MS)
      return
    }

    if (clear) {
      try {
        // ZTools 3.3.0 清空成功时已聚焦，并会回送一次空值。
        const ok = await host.setSubInputValue('')
        if (ok === true && !globalThis.document?.hasFocus()) return
        if (ok === false) console.error('清空搜索框失败')
      } catch {
        console.error('清空搜索框失败')
      }
      if (!isCurrent()) return
    }

    try {
      if (await host.subInputFocus() === false) console.error('聚焦搜索框失败')
    } catch {
      console.error('聚焦搜索框失败')
    }
  }

  return { focusSearchInput, cancelFocus }
}
