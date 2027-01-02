import { createApp } from 'vue'
import ZToolsUI from 'ztools-ui'
import 'ztools-ui/style.css'
import './styles/base.scss'
import './styles/shared.scss'
import App from './App.vue'

/** Mounts the app, loading the browser mock first when running outside ZTools in dev. */
async function bootstrap() {
  if (import.meta.env.DEV && !window.scripty) {
    const { installBrowserMock } = await import('./mock/install-browser-mock')
    installBrowserMock()
  }
  createApp(App).use(ZToolsUI).mount('#app')
}

void bootstrap()
