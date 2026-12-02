import { useEffect } from 'react'
import { AlertTriangle, ShieldAlert, X } from 'lucide-react'
import type { ConfirmRequest } from '../types'

interface ConfirmDialogProps {
  request: ConfirmRequest | null
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmDialog({ request, onCancel, onConfirm }: ConfirmDialogProps) {
  useEffect(() => {
    if (!request) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [request, onCancel])

  if (!request) return null

  const Icon = request.danger ? ShieldAlert : AlertTriangle

  return (
    <div className="confirm-backdrop" onClick={onCancel}>
      <div
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-between" style={{ marginBottom: 10 }}>
          <div className="row-gap">
            <div className={`confirm-icon ${request.danger ? 'danger' : 'warn'}`}>
              <Icon size={17} />
            </div>
            <span id="confirm-dialog-title" style={{ fontWeight: 700, fontSize: 15 }}>
              {request.title}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={onCancel}
            aria-label="关闭确认弹窗"
          >
            <X size={14} />
          </button>
        </div>

        {request.target && (
          <div className="confirm-target mono">
            目标：{request.target}
          </div>
        )}

        <div className="confirm-desc">{request.description}</div>

        {request.details && request.details.length > 0 && (
          <ul className="confirm-details">
            {request.details.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        )}

        {request.commandPreview && (
          <pre className="terminal-box" style={{ margin: '10px 0 0', maxHeight: 140 }}>
            {request.commandPreview}
          </pre>
        )}

        <div className="confirm-footer">
          <button type="button" className="btn" onClick={onCancel}>
            {request.cancelText || '取消'}
          </button>
          <button
            type="button"
            className={`btn ${request.danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
            autoFocus
          >
            {request.confirmText || '确认执行'}
          </button>
        </div>
      </div>
    </div>
  )
}
