import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'
import { cx } from '../lib/format'
import { scoreParts } from '../lib/fuzzy'

export interface ComboboxOption {
  value: string
  label: string
  description?: string
  keywords?: string[]
}

interface ComboboxProps {
  value: string
  options: ComboboxOption[]
  onChange: (value: string, option: ComboboxOption) => void
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  disabled?: boolean
}

export function Combobox({
  value,
  options,
  onChange,
  placeholder = '请选择',
  searchPlaceholder = '输入关键字搜索…',
  emptyText = '没有匹配的选项',
  disabled,
}: ComboboxProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlighted, setHighlighted] = useState(0)
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0, maxHeight: 280 })
  const rootRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const listId = useId()
  const selected = options.find((o) => o.value === value)

  const filtered = useMemo(() => {
    const scored: Array<{ opt: ComboboxOption; score: number; index: number }> = []
    for (let i = 0; i < options.length; i++) {
      const opt = options[i]
      const score = scoreParts(query, [opt.label, opt.value, ...(opt.keywords || [])])
      if (score != null) scored.push({ opt, score, index: i })
    }
    scored.sort((a, b) => b.score - a.score || a.index - b.index)
    return scored.map((item) => item.opt)
  }, [options, query])

  useEffect(() => {
    setHighlighted((h) => (filtered.length === 0 ? 0 : Math.min(Math.max(h, 0), filtered.length - 1)))
  }, [filtered.length])

  const openList = useCallback(() => {
    if (disabled) return
    setQuery('')
    const idx = options.findIndex((o) => o.value === value)
    setHighlighted(idx >= 0 ? idx : 0)
    setOpen(true)
  }, [disabled, options, value])

  const updatePosition = useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect()
    if (!rect) return
    const gap = 4
    const viewportH = window.innerHeight
    const below = viewportH - rect.bottom - gap - 10
    const above = rect.top - gap - 10
    const desired = Math.min(320, Math.max(160, filtered.length * 48 + 12))
    let top: number
    let maxHeight: number
    if (below >= 160 || below >= above) {
      top = rect.bottom + gap
      maxHeight = Math.min(desired, Math.max(120, below))
    } else {
      maxHeight = Math.min(desired, Math.max(120, above))
      top = Math.max(8, rect.top - maxHeight - gap)
    }
    setPos({ top, left: rect.left, width: rect.width, maxHeight })
  }, [filtered.length])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    const onResize = () => updatePosition()
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
    }
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return
      setOpen(false)
      setQuery('')
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector(`[data-index="${highlighted}"]`) as HTMLElement | null
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
  }, [highlighted, open])

  const select = (opt: ComboboxOption) => {
    onChange(opt.value, opt)
    setOpen(false)
    setQuery('')
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) {
        openList()
      } else if (filtered.length > 0) {
        setHighlighted((h) => (h + 1) % filtered.length)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (open && filtered.length > 0) {
        setHighlighted((h) => (h - 1 + filtered.length) % filtered.length)
      }
    } else if (e.key === 'Enter') {
      if (open) {
        e.preventDefault()
        const opt = filtered[highlighted]
        if (opt) select(opt)
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault()
        setOpen(false)
        setQuery('')
      }
    } else if (e.key === 'Tab') {
      if (open) {
        setOpen(false)
        setQuery('')
      }
    }
  }

  return (
    <div className="gw-combo" ref={rootRef}>
      <input
        ref={inputRef}
        className="gw-input gw-combo__input"
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-activedescendant={open && filtered.length > 0 ? `${listId}-opt-${highlighted}` : undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={open ? query : selected?.label || ''}
        placeholder={open ? searchPlaceholder : placeholder}
        onFocus={() => {
          if (!open) openList()
        }}
        onClick={() => {
          if (!open) openList()
        }}
        onChange={(e) => {
          setQuery(e.target.value)
          setHighlighted(0)
          if (!open) setOpen(true)
        }}
        onKeyDown={onKeyDown}
      />
      {open && query && (
        <button
          type="button"
          className="gw-combo__clear"
          aria-label="清空搜索"
          title="清空搜索"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setQuery('')
            setHighlighted(0)
            inputRef.current?.focus()
          }}
        >
          <Icon name="x" size={12} />
        </button>
      )}
      <span className={cx('gw-combo__chevron', open && 'is-open')} aria-hidden="true">
        <Icon name="chevronDown" size={14} />
      </span>
      {open &&
        createPortal(
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            className="gw-combo__list"
            style={{ top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxHeight }}
          >
            {filtered.length === 0 ? (
              <div className="gw-combo__empty">{emptyText}</div>
            ) : (
              filtered.map((opt, i) => (
                <div
                  key={opt.value}
                  id={`${listId}-opt-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={opt.value === value}
                  className={cx('gw-combo__item', i === highlighted && 'is-active', opt.value === value && 'is-selected')}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setHighlighted(i)}
                  onClick={() => select(opt)}
                >
                  <div className="gw-combo__item-main">
                    <span className="gw-combo__item-label">{opt.label}</span>
                    {opt.description && <span className="gw-combo__item-desc">{opt.description}</span>}
                  </div>
                  {opt.value === value && <Icon name="check" size={14} />}
                </div>
              ))
            )}
          </div>,
          document.body
        )}
    </div>
  )
}
