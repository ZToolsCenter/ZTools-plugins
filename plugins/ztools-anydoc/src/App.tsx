import { useEffect, useState } from 'react'
import Extract from './Extract'

export default function App() {
  const [enterAction, setEnterAction] = useState<any>(null)

  useEffect(() => {
    window.ztools.onPluginEnter((action) => {
      setEnterAction(action)
    })
  }, [])

  if (!enterAction) return null
  return <Extract enterAction={enterAction} />
}
