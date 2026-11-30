// 页面运行在 ZTools 插件窗口中：preload 注入 zvcBridge，宿主注入 ztools；以下字段供诊断和端到端测试读取。
interface Window {
  zvcBridge?: import('./bridge/index.js').ZvcBridge
  ztools?: Record<string, any>
  __zvcTrace?: Array<Record<string, unknown>>
  __zvcLastStreamMetrics?: Record<string, unknown>
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, any>
  export default component
}
