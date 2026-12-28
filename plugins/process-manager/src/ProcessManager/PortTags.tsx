import { useLayoutEffect, useRef, useState } from 'react'

interface PortTagsProps {
  ports: number[]
  onCopy: (port: number) => void
  stopPropagation?: boolean
}

/**
 * 端口标签：单行能放下时全部展示；跨行时折叠为单行并显示 “...”，点击展开/收起。
 */
export default function PortTags({ ports, onCopy, stopPropagation = false }: PortTagsProps) {
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  const portsKey = ports.join(',')

  useLayoutEffect(() => {
    if (expanded) return
    const el = listRef.current
    if (!el) return

    const check = () => {
      setOverflowing(el.scrollWidth > el.clientWidth + 1)
    }
    check()

    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [portsKey, expanded])

  const handleCopy = (event: React.MouseEvent, port: number) => {
    if (stopPropagation) event.stopPropagation()
    onCopy(port)
  }

  const toggle = (event: React.MouseEvent) => {
    event.stopPropagation()
    setExpanded(prev => !prev)
  }

  return (
    <div className="pm-tags pm-port-tags">
      <div
        ref={listRef}
        className={`pm-port-list${expanded ? ' expanded' : ''}`}
      >
        {ports.map(port => (
          <span
            key={port}
            className="pm-tag pm-tag-port"
            onClick={(e) => handleCopy(e, port)}
          >
            {port}
          </span>
        ))}
      </div>
      {overflowing && (
        <button
          type="button"
          className="pm-port-more"
          title={expanded ? '收起端口' : '展开全部端口'}
          aria-label={expanded ? '收起端口' : '展开全部端口'}
          aria-expanded={expanded}
          onClick={toggle}
        >
          {expanded ? '收起' : '…'}
        </button>
      )}
    </div>
  )
}
