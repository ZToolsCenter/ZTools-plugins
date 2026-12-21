import { useEffect, useRef, useState } from 'react'

/**
 * 按可执行文件路径批量获取进程图标。
 * 已请求过的路径不会重复请求（失败也会记住，避免每次刷新都重试）。
 * 返回的 map 以小写路径为 key。
 */
export function useProcessIcons(processes: ProcessInfo[]) {
  const [icons, setIcons] = useState<Record<string, string>>({})
  const requestedRef = useRef(new Set<string>())
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!window.services?.getProcessIcons) return

    const paths: string[] = []
    for (const proc of processes) {
      if (!proc.path) continue
      const key = proc.path.toLowerCase()
      if (requestedRef.current.has(key)) continue
      requestedRef.current.add(key)
      paths.push(proc.path)
    }
    if (!paths.length) return

    window.services.getProcessIcons(paths).then(result => {
      if (!mountedRef.current || !result) return
      const entries = Object.entries(result)
      if (!entries.length) return
      setIcons(prev => {
        const next = { ...prev }
        for (const [p, data] of entries) {
          if (data) next[p.toLowerCase()] = data
        }
        return next
      })
    }).catch(err => {
      console.error('getProcessIcons error:', err)
    })
  }, [processes])

  return icons
}

export function iconInitial(name: string) {
  const ch = (name || '').trim().charAt(0)
  return ch ? ch.toUpperCase() : '•'
}
