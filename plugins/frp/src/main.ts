import { createApp } from 'vue'
import './main.css'
import './glass.css'
import App from './App.vue'

function showStartupError(error: unknown) {
  console.error('[FRP] UI initialization failed', error)
  const root = document.getElementById('app')
  if (!root) return
  const panel = document.createElement('section')
  panel.style.cssText = 'margin:32px;padding:24px;border:1px solid #e5a2a2;border-radius:12px;font:14px/1.7 sans-serif;white-space:pre-wrap;overflow-wrap:anywhere'
  panel.setAttribute('role', 'alert')
  panel.textContent = `FRP 界面启动失败\n\n${error instanceof Error ? error.message : String(error)}\n\n请重新构建并重新导入 src-ztools/plugin.json。可将此错误信息反馈给开发者。`
  root.replaceChildren(panel)
}

const app = createApp(App)
app.config.errorHandler = showStartupError
try { app.mount('#app') } catch (error) { showStartupError(error) }
