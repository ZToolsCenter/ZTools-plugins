/**
 * ZapPad 主入口
 */
import { createApp } from 'vue'
import App from './App.vue'
import './style.css'

// 在非生产环境方便调试
const app = createApp(App)
app.mount('#app')
