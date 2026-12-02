import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Copy, Check, QrCode } from 'lucide-react'
import { copyToClipboard } from '../lib/format'

interface QrCodeBoxProps {
  value: string
  title?: string
}

export function QrCodeBox({ value, title = 'Shadowrocket 扫码导入' }: QrCodeBoxProps) {
  const [dataUrl, setDataUrl] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let active = true
    if (!value) {
      setDataUrl('')
      return
    }
    QRCode.toDataURL(value, {
      margin: 2,
      width: 280,
      color: { dark: '#0B1324', light: '#FFFFFF' }
    })
      .then((url) => {
        if (active) setDataUrl(url)
      })
      .catch(() => {
        if (active) setDataUrl('')
      })
    return () => {
      active = false
    }
  }, [value])

  const handleCopy = async () => {
    if (!value) return
    const ok = await copyToClipboard(value)
    if (ok) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    }
  }

  return (
    <div className="qr-card">
      <div className="qr-header">
        <span className="qr-title">
          <QrCode size={14} />
          {title}
        </span>
        <button className="btn btn-xs btn-ghost" onClick={handleCopy} disabled={!value}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? '已复制链接' : '复制分享链接'}
        </button>
      </div>
      <div className="qr-body">
        {dataUrl ? (
          <div className="qr-svg-wrap">
            <img src={dataUrl} alt={title} className="qr-img" />
          </div>
        ) : (
          <div className="qr-placeholder">生成预览中…</div>
        )}
        <div className="qr-uri-box">
          <code>{value || '—'}</code>
        </div>
      </div>
    </div>
  )
}
