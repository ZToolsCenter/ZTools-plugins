import { createApp } from 'vue'
import PrimeVue from 'primevue/config'
import Aura from '@primeuix/themes/aura'
import 'primeicons/primeicons.css'
import 'vditor/dist/index.css'
import 'driver.js/dist/driver.css'
import './common.css'
import './float.css'
import Float from './Float.vue'

createApp(Float).use(PrimeVue, { theme: { preset: Aura } }).mount('#app')
