import { createApp } from 'vue'
import App from './App.vue'
import { t } from './i18n'
import { ensureAppFonts } from './core/fonts'
import { platform } from './platform'
import './styles/theme.css'
import 'overlayscrollbars/overlayscrollbars.css'
import './styles/base.css'
import './styles/skins.css'
import './styles/rich.css'

/**
 * 入口：挂载应用 + 全局错误兜底。
 * 任何渲染异常都不允许白屏：errorHandler 里打印并把可复制的信息挂到 DOM。
 */
const app = createApp(App)

/** 首屏渲染失败时按当前界面语言提示，并保留原始诊断信息便于反馈。 */
function showFatalError(message: string): void {
  console.error('[snap-memo] 渲染异常', message)
  const host = document.getElementById('app')
  if (host && !host.firstChild) {
    const box = document.createElement('pre')
    box.style.cssText =
      'margin:16px;padding:12px;border:1px solid #ccc;border-radius:8px;font-size:12px;white-space:pre-wrap;user-select:text;'
    box.textContent = `${t('fatalError')}\n${message}`
    host.appendChild(box)
  }
}

app.config.errorHandler = (err, _instance, info) => {
  showFatalError(`${String(err)}\n${info}`)
}

window.addEventListener('unhandledrejection', (e) => {
  console.error('[snap-memo] 未处理的 Promise 异常', e.reason)
})

app.mount('#app')

// 应用字体后台加载（首次启动下载，之后读缓存）：不阻塞首屏，就绪前以系统回退字体渲染
void ensureAppFonts(platform)
