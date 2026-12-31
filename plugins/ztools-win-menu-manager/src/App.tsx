import { useEffect, useState } from 'react'
import MenuManager from './MenuManager'

export default function App() {
  const [enterAction, setEnterAction] = useState<any>({})
  const [route, setRoute] = useState('')

  useEffect(() => {
    window.ztools.onPluginEnter((action) => {
      // 切回插件时恢复提权会话心跳（若助手仍在则直接复用）
      try {
        window.services?.menu?.resume?.()
      } catch (e) {}
      setRoute(action.code)
      setEnterAction(action)
    })
    window.ztools.onPluginOut(() => {
      // 切出插件时暂停心跳：所有页面都不再使用后，提权助手会在空闲超时后自动退出
      try {
        window.services?.menu?.suspend?.()
      } catch (e) {}
      setRoute('')
    })
  }, [])

  if (route === 'winmenu') return <MenuManager />

  return null
}
