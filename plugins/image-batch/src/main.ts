// Entry: Vue 3 + Element Plus frontend.
// Dark mode: Element Plus dark theme + our HIG tokens both key off the
// `dark` class on <html>; sync it from prefers-color-scheme.
import { createApp } from 'vue'
import App from './App.vue'
import './theme.css'
import './styles.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
// ElMessage is called programmatically (store.toast), so the auto-import
// resolver never pulls in its styles — without this import toasts render
// as plain static blocks at the end of <body>, invisible below the app.
import 'element-plus/es/components/message/style/css'

function syncDark() {
  document.documentElement.classList.toggle(
    'dark',
    window.matchMedia('(prefers-color-scheme: dark)').matches,
  )
}
syncDark()
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncDark)

createApp(App).mount('#app')
