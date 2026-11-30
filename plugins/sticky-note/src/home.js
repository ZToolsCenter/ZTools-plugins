import { createApp } from 'vue'
import PrimeVue from 'primevue/config'
import Aura from '@primeuix/themes/aura'
import 'primeicons/primeicons.css'
import 'vditor/dist/index.css'
import './common.css'
import './home.css'
import Home from './Home.vue'

createApp(Home).use(PrimeVue, { theme: { preset: Aura } }).mount('#app')
