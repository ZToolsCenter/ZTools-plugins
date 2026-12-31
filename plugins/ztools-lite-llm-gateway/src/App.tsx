import { useEffect } from 'react'
import GatewayApp from './components/GatewayApp'
import { ToastProvider } from './components/ui'

export default function App() {
  useEffect(() => {
    const ztools = typeof window !== 'undefined' ? (window as any).ztools : null
    if (!ztools) return
    try {
      // Keep lifecycle hooks registered for ZTools compatibility, but never
      // gate or clear the rendered UI on them: opening detached DevTools blurs
      // the main window and triggers PluginOut, which would otherwise blank
      // the page until another PluginEnter arrives.
      ztools.onPluginEnter?.(() => {})
      ztools.onPluginOut?.(() => {})
    } catch (err) {
      console.warn('[lite-llm-gateway] 注册 ZTools 生命周期事件失败:', err)
    }
  }, [])

  return (
    <ToastProvider>
      <GatewayApp />
    </ToastProvider>
  )
}
