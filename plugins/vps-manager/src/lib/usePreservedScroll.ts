import { useEffect, useLayoutEffect, useRef } from 'react'

export function usePreservedScroll(isActive: boolean) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const savedTopRef = useRef(0)

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => {
      if (isActive) {
        savedTopRef.current = el.scrollTop
      }
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [isActive])

  useLayoutEffect(() => {
    if (!isActive) return
    const el = scrollRef.current
    if (!el) return
    const target = savedTopRef.current
    el.scrollTop = target
    const rafId = window.requestAnimationFrame(() => {
      if (scrollRef.current && Math.abs(scrollRef.current.scrollTop - target) > 1) {
        scrollRef.current.scrollTop = target
      }
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [isActive])

  return scrollRef
}
