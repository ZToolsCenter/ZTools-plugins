import React from 'react'
import ReactDOM from 'react-dom/client'
import './main.css'
import App from './App'

async function bootstrap() {
  // 仅在浏览器里直接运行 `npm run dev` 时启用模拟数据；ZTools 环境已由 preload 注入真实服务
  if (import.meta.env.DEV && !(window as any).services) {
    const { installDevMock } = await import('./devMock')
    installDevMock()
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
}

bootstrap()
