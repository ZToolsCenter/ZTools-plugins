import { createApp } from 'vue'
import { createPinia } from 'pinia'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime.js'
import App from './App.vue'
import 'shepherd.js/dist/css/shepherd.css'
import './styles/components.css'
import './styles/reset.css'
import '@arco-design/web-vue/dist/arco.css'
import './styles/arco-theme.css'
import '@fontsource/inter/500.css'
import '@fontsource/jetbrains-mono/500.css'
import './styles/fonts.css'
import './styles/utilities.css'
import './styles/theme.css'

dayjs.extend(relativeTime)
createApp(App).use(createPinia()).mount('#app')
