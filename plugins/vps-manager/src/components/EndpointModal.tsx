import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { ClashEndpoint } from '../types'

interface EndpointModalProps {
  open: boolean
  onClose: () => void
  onSave: (endpoint: ClashEndpoint) => void
}

export function EndpointModal({ open, onClose, onSave }: EndpointModalProps) {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('http://127.0.0.1:9090')
  const [secret, setSecret] = useState('')

  useEffect(() => {
    if (open) {
      setName('')
      setUrl('http://127.0.0.1:9090')
      setSecret('')
    }
  }, [open])

  if (!open) return null

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!url.trim()) return
    onSave({
      id: `ep-${Date.now().toString(36)}`,
      name: name.trim() || url.trim(),
      baseUrl: url.trim(),
      secret: secret.trim()
    })
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal-card" onSubmit={handleSubmit} onClick={(e) => e.stopPropagation()}>
        <div className="card-header">
          <span className="card-title">添加 Clash / Mihomo Controller 端点</span>
          <button type="button" className="btn btn-xs btn-ghost" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div className="form-grid">
          <div className="field full">
            <label>名称</label>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：公司 Clash Verge / 日本 Mihomo"
            />
          </div>
          <div className="field full">
            <label>External Controller URL *</label>
            <input
              className="input mono"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="http://127.0.0.1:9090"
            />
          </div>
          <div className="field full">
            <label>API Secret（若配置了 secret 请填写）</label>
            <input
              className="input mono"
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </div>
        </div>
        <div className="row-between" style={{ marginTop: 16 }}>
          <span className="muted-text">支持本地或 SSH 隧道映射后的地址</span>
          <div className="row-gap">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-primary">
              保存端点
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
