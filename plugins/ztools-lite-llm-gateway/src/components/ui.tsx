import {
  Children,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './Icon'
import { copyText } from '../lib/clipboard'
import { cx } from '../lib/format'

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

type ToastTone = 'success' | 'error' | 'info'
interface ToastItem {
  id: number
  message: string
  tone: ToastTone
}

interface ToastContextValue {
  notify: (message: string, tone?: ToastTone) => void
}

const ToastContext = createContext<ToastContextValue>({ notify: () => {} })

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const nextId = useRef(1)
  const notify = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = nextId.current++
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }])
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 4000)
  }, [])
  const value = useMemo(() => ({ notify }), [notify])
  return (
    <ToastContext.Provider value={value}>
      {children}
      {createPortal(
        <div className="gw-toasts">
          {toasts.map((t) => (
            <div key={t.id} className={cx('gw-toast', `gw-toast--${t.tone}`)} role="status">
              <Icon name={t.tone === 'success' ? 'circleCheck' : t.tone === 'error' ? 'circleX' : 'info'} size={16} />
              <span>{t.message}</span>
            </div>
          ))}
        </div>,
        document.body
      )}
    </ToastContext.Provider>
  )
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext)
}

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'default' | 'ghost' | 'danger' | 'subtle'
  size?: 'sm' | 'md'
  icon?: IconName
  loading?: boolean
}

export function Button({
  variant = 'default',
  size = 'md',
  icon,
  loading,
  children,
  className,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      className={cx('gw-btn', `gw-btn--${variant}`, size === 'sm' && 'gw-btn--sm', className)}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <span className="gw-spinner gw-spinner--sm" /> : icon ? <Icon name={icon} size={size === 'sm' ? 14 : 15} /> : null}
      {children != null && children !== '' ? <span>{children}</span> : null}
    </button>
  )
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName
  label: string
  tone?: 'default' | 'danger'
}

export function IconButton({ icon, label, tone = 'default', className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      className={cx('gw-iconbtn', tone === 'danger' && 'gw-iconbtn--danger', className)}
      title={label}
      aria-label={label}
      {...rest}
    >
      <Icon name={icon} size={15} />
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Card / Badge                                                        */
/* ------------------------------------------------------------------ */

interface CardProps {
  title?: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  padded?: boolean
}

export function Card({ title, subtitle, actions, children, className, padded = true }: CardProps) {
  return (
    <section className={cx('gw-card', className)}>
      {(title || actions) && (
        <div className="gw-card__head">
          <div>
            {title && <h2 className="gw-card__title">{title}</h2>}
            {subtitle && <p className="gw-card__subtitle">{subtitle}</p>}
          </div>
          {actions && <div className="gw-card__actions">{actions}</div>}
        </div>
      )}
      <div className={padded ? 'gw-card__body' : 'gw-card__body gw-card__body--flush'}>{children}</div>
    </section>
  )
}

type BadgeTone = 'neutral' | 'success' | 'danger' | 'warning' | 'info' | 'accent'

export function Badge({
  tone = 'neutral',
  children,
  className,
  title,
}: {
  tone?: BadgeTone
  children: ReactNode
  className?: string
  title?: string
}) {
  return (
    <span className={cx('gw-badge', `gw-badge--${tone}`, className)} title={title}>
      {children}
    </span>
  )
}

export function StatusDot({ tone = 'neutral' }: { tone?: 'success' | 'danger' | 'warning' | 'neutral' | 'accent' }) {
  return <span className={cx('gw-dot', `gw-dot--${tone}`)} />
}

/* ------------------------------------------------------------------ */
/* Modal & Confirm                                                     */
/* ------------------------------------------------------------------ */

interface ModalProps {
  open: boolean
  title: ReactNode
  subtitle?: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: number
}

export function Modal({ open, title, subtitle, onClose, children, footer, width }: ModalProps) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  return createPortal(
    <div className="gw-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="gw-modal" style={width ? { width: `min(${width}px, 100%)` } : undefined} role="dialog" aria-modal="true">
        <div className="gw-modal__head">
          <div className="gw-modal__titles">
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <IconButton icon="x" label="关闭" onClick={onClose} />
        </div>
        <div className="gw-modal__body">{children}</div>
        {footer && <div className="gw-modal__footer">{footer}</div>}
      </div>
    </div>,
    document.body
  )
}

interface ConfirmDialogProps {
  open: boolean
  title: string
  message?: ReactNode
  children?: ReactNode
  confirmLabel?: string
  danger?: boolean
  loading?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  open,
  title,
  message,
  children,
  confirmLabel = '确认',
  danger,
  loading,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={loading}>
            取消
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {message && <p className="gw-confirm-text">{message}</p>}
      {children}
    </Modal>
  )
}

/* ------------------------------------------------------------------ */
/* Form controls                                                       */
/* ------------------------------------------------------------------ */

export function Field({
  label,
  hint,
  error,
  required,
  children,
  className,
}: {
  label?: ReactNode
  hint?: ReactNode
  error?: ReactNode
  required?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <label className={cx('gw-field', className)}>
      {label && (
        <span className="gw-field__label">
          {label}
          {required && <span className="gw-field__req">*</span>}
        </span>
      )}
      {children}
      {error ? <span className="gw-field__error">{error}</span> : hint ? <span className="gw-field__hint">{hint}</span> : null}
    </label>
  )
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  const { className, ...rest } = props
  return <input className={cx('gw-input', className)} {...rest} />
}

interface ParsedSelectOption {
  value: string
  label: string
  disabled: boolean
}

function flattenOptionLabel(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenOptionLabel).join('')
  if (isValidElement(node)) return flattenOptionLabel((node.props as { children?: ReactNode }).children)
  return ''
}

function parseSelectOptions(children: ReactNode): ParsedSelectOption[] {
  const options: ParsedSelectOption[] = []
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return
    const props = child.props as { value?: string | number; disabled?: boolean; children?: ReactNode }
    if (props.value === undefined) return
    options.push({
      value: String(props.value),
      label: flattenOptionLabel(props.children).trim() || String(props.value),
      disabled: !!props.disabled,
    })
  })
  return options
}

/**
 * Custom dropdown select that renders its options in a themed portal menu
 * instead of the OS-native popup (which ignores translucent dark styling).
 */
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const { className, children, value, onChange, disabled, style, 'aria-label': ariaLabel, title, id } = props
  const options = parseSelectOptions(children)
  const selectedValue = value == null ? '' : String(value)
  const selected = options.find((o) => o.value === selectedValue)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({})
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const updatePosition = useCallback(() => {
    const button = buttonRef.current
    if (!button) return
    const rect = button.getBoundingClientRect()
    const width = Math.max(rect.width, 210)
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    const spaceBelow = window.innerHeight - rect.bottom - 8
    const spaceAbove = rect.top - 8
    const estimated = Math.min(280, options.length * 32 + 10)
    const openUp = spaceBelow < estimated && spaceAbove > spaceBelow
    const available = openUp ? spaceAbove : spaceBelow
    const maxHeight = Math.max(96, Math.min(280, available))
    setMenuStyle(
      openUp
        ? { left, width, bottom: window.innerHeight - rect.top + 4, maxHeight }
        : { left, width, top: rect.bottom + 4, maxHeight }
    )
  }, [options.length])

  const openMenu = () => {
    if (disabled) return
    const index = options.findIndex((o) => o.value === selectedValue)
    setActiveIndex(index >= 0 ? index : options.findIndex((o) => !o.disabled))
    updatePosition()
    setOpen(true)
  }

  const closeMenu = (refocus = true) => {
    setOpen(false)
    if (refocus) buttonRef.current?.focus()
  }

  const choose = (option: ParsedSelectOption, index: number) => {
    if (option.disabled) return
    setActiveIndex(index)
    setOpen(false)
    if (option.value !== selectedValue) {
      onChange?.({
        target: { value: option.value },
        currentTarget: { value: option.value },
      } as unknown as React.ChangeEvent<HTMLSelectElement>)
    }
    buttonRef.current?.focus()
  }

  const moveActive = (delta: number) => {
    if (options.length === 0) return
    let next = activeIndex
    for (let step = 0; step < options.length; step++) {
      next = (next + delta + options.length) % options.length
      if (!options[next].disabled) break
    }
    setActiveIndex(next)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) openMenu()
      else moveActive(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) openMenu()
      else moveActive(-1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (!open) openMenu()
      else if (options[activeIndex]) choose(options[activeIndex], activeIndex)
    } else if (event.key === 'Escape') {
      if (open) {
        event.preventDefault()
        event.stopPropagation()
        closeMenu()
      }
    } else if (event.key === 'Tab') {
      if (open) setOpen(false)
    } else if (event.key === 'Home' && open) {
      event.preventDefault()
      setActiveIndex(0)
    } else if (event.key === 'End' && open) {
      event.preventDefault()
      setActiveIndex(options.length - 1)
    }
  }

  useEffect(() => {
    if (!open) return
    updatePosition()
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (wrapRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onResize = () => updatePosition()
    const onScroll = (event: Event) => {
      const target = event.target
      if (target instanceof Node && menuRef.current?.contains(target)) return
      updatePosition()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => {
      const active = menuRef.current?.querySelector('.gw-select-option.is-active') as HTMLElement | null
      active?.scrollIntoView({ block: 'nearest' })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [open, activeIndex])

  return (
    <div className="gw-select-wrap" ref={wrapRef}>
      <button
        type="button"
        ref={buttonRef}
        id={id}
        className={cx('gw-input', 'gw-select', 'gw-select--custom', open && 'is-open', className)}
        style={style}
        disabled={disabled}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={onKeyDown}
      >
        <span className={cx('gw-select__value', !selected && 'gw-select__value--empty')}>
          {selected ? selected.label : '请选择'}
        </span>
        <Icon name="chevronDown" size={14} className="gw-select__chevron" />
      </button>
      {open &&
        createPortal(
          <div className="gw-select-menu" ref={menuRef} role="listbox" style={menuStyle} aria-label={ariaLabel}>
            {options.map((option, index) => {
              const isSelected = option.value === selectedValue
              return (
                <button
                  key={option.value + '-' + index}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={option.disabled}
                  className={cx(
                    'gw-select-option',
                    isSelected && 'is-selected',
                    index === activeIndex && 'is-active',
                    option.disabled && 'is-disabled'
                  )}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => choose(option, index)}
                >
                  <span>{option.label}</span>
                  {isSelected && <Icon name="check" size={14} />}
                </button>
              )
            })}
          </div>,
          document.body
        )}
    </div>
  )
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { className, ...rest } = props
  return <textarea className={cx('gw-input', 'gw-textarea', className)} {...rest} />
}

export function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      className={cx('gw-switch', checked && 'gw-switch--on')}
      onClick={() => onChange(!checked)}
    >
      <span className="gw-switch__knob" />
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: Array<{ value: T; label: ReactNode }>
  onChange: (v: T) => void
}) {
  return (
    <div className="gw-seg" role="tablist">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="tab"
          aria-selected={value === opt.value}
          className={cx('gw-seg__btn', value === opt.value && 'gw-seg__btn--active')}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

export function Spinner({ size = 18 }: { size?: number }) {
  return <span className="gw-spinner" style={{ width: size, height: size }} />
}

export function EmptyState({
  icon = 'box',
  title,
  description,
  action,
}: {
  icon?: IconName
  title: string
  description?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="gw-empty">
      <div className="gw-empty__icon">
        <Icon name={icon} size={24} />
      </div>
      <div className="gw-empty__title">{title}</div>
      {description && <div className="gw-empty__desc">{description}</div>}
      {action && <div className="gw-empty__action">{action}</div>}
    </div>
  )
}

export function CopyButton({
  text,
  label = '复制',
  iconOnly,
}: {
  text: string
  label?: string
  iconOnly?: boolean
}) {
  const { notify } = useToast()
  const onCopy = async () => {
    const ok = await copyText(text)
    notify(ok ? '已复制到剪贴板' : '复制失败，请手动复制', ok ? 'success' : 'error')
  }
  if (iconOnly) return <IconButton icon="copy" label={label} onClick={onCopy} />
  return (
    <Button size="sm" variant="ghost" icon="copy" onClick={onCopy}>
      {label}
    </Button>
  )
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="gw-alert gw-alert--danger">
      <Icon name="alert" size={16} />
      <span className="gw-alert__text">{message}</span>
      {onRetry && (
        <Button size="sm" variant="ghost" onClick={onRetry}>
          重试
        </Button>
      )}
    </div>
  )
}

export function InfoBanner({ children, tone = 'info', icon = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' | 'success' | 'danger'; icon?: IconName }) {
  return (
    <div className={cx('gw-alert', `gw-alert--${tone}`)}>
      <Icon name={icon} size={16} />
      <div className="gw-alert__text">{children}</div>
    </div>
  )
}
