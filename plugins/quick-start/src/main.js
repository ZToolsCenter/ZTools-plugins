import { createApp } from 'vue'
import {
  ElButton, ElConfigProvider, ElDialog, ElInput, ElInputNumber, ElLoading, ElPopover,
  ElSelect, ElSlider, ElSpace, ElSwitch, ElTable, ElTableColumn, ElTabs, ElTabPane, ElTag,
} from 'element-plus'
import './theme.css'
import './style.css'
import App from './App.vue'

const app = createApp(App)
for (const component of [
  ElButton, ElConfigProvider, ElDialog, ElInput, ElInputNumber, ElPopover, ElSelect,
  ElSlider, ElSpace, ElSwitch, ElTable, ElTableColumn, ElTabs, ElTabPane, ElTag,
]) app.component(component.name, component)
app.use(ElLoading)
app.mount('#app')
