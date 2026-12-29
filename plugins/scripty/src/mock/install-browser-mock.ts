/**
 * Standalone browser bootstrap for Scripty.
 *
 * When the Vite dev server is opened in a normal browser (no ZTools host),
 * this installs lightweight `window.ztools` host shims and the mock `window.scripty`
 * API so every view can be debugged without launching ZTools.
 */
import { createMockScriptyApi } from './scripty-mock'

/** Installs a minimal ZTools host shim for theme hooks and plugin navigation callbacks. */
function installZtoolsShim(): void {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const themeListeners = new Set<(theme: Record<string, unknown>) => void>()
  const getThemeInfo = () => ({
    isDark: media.matches,
    primaryColor: 'blue',
    customColor: '',
    windowMaterial: 'none'
  })
  media.addEventListener?.('change', () => {
    const info = getThemeInfo()
    for (const listener of themeListeners) {
      try { listener(info) } catch {}
    }
  })
  ;(window as any).ztools = {
    getThemeInfo,
    onThemeChange(listener: (theme: Record<string, unknown>) => void) {
      themeListeners.add(listener)
    },
    onPluginEnter() {},
    onMainPush() {},
    showMainWindow() {},
    showSaveDialog: async () => null,
    showOpenDialog: async () => [],
    getPath: () => 'mock://scripty'
  }
}

/** Installs the browser mock host APIs when they are not already provided by ZTools. */
export function installBrowserMock(): void {
  if (typeof window === 'undefined') return
  // Standalone browser preview has no ZTools window behind it, so paint the
  // host-like fallback background here without affecting the real plugin.
  document.body.style.background = 'var(--bg-color)'
  if (!(window as any).ztools) installZtoolsShim()
  if (!window.scripty) {
    const { api, reset } = createMockScriptyApi()
    window.scripty = api
    ;(window as any).__scriptyMock = {
      reset,
      storageKey: 'scripty.mock.v1'
    }
    console.info('[Scripty Mock] 浏览器 Mock 已启用；可在控制台执行 __scriptyMock.reset() 重置演示数据。')
  }
}
