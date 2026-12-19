import { createApp } from 'vue'
import ZToolsUI from 'ztools-ui'
import 'ztools-ui/style'
import { useZtoolsTheme } from 'ztools-ui'
import './main.css'
import App from './App.vue'

// 同步宿主主题：html.dark / data-material / os-* / theme-* / --primary-color
useZtoolsTheme()

createApp(App).use(ZToolsUI).mount('#app')

/** 首屏使用系统字体，等字体解码完成后统一注册，失败的字重继续走 CSS 回退栈。 */
async function registerUiFonts() {
  if (!window.services?.loadUiFonts || !document.fonts || typeof FontFace === 'undefined') return
  try {
    const files = await window.services.loadUiFonts()
    const faces = await Promise.allSettled(files.map(({ family, data, weight }) => new FontFace(family, data, { weight }).load()))
    for (const face of faces) {
      if (face.status === 'fulfilled') document.fonts.add(face.value)
    }
  } catch { /* 宿主路径或网络不可用时保留系统字体 */ }
}

if ('requestIdleCallback' in window) window.requestIdleCallback(registerUiFonts, { timeout: 800 })
else setTimeout(registerUiFonts, 0)
