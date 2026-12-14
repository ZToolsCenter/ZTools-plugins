import { useState, type DragEvent, type ReactNode } from 'react'
import type { ByteResult, CryptResult } from '../types/crypt'
import { Field } from '../shared'
import { runCodec, showError, showData } from './codec'

const MAX_IMAGE_BYTES = 20 * 1024 * 1024

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico']

const IMAGE_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/x-icon': 'ico'
}

interface ImageInfo {
  name: string
  size: number
  type: string
  dataUrl: string
  base64: string
}

export interface ByteCodecPanelProps {
  direction: 'encode' | 'decode'
  codecName: string
  encodeText: (input: string) => CryptResult
  /** Omit to disable image input. */
  encodeBytes?: (base64: string) => CryptResult
  decodeBytes: (input: string) => CryptResult<ByteResult>
  supportsDataUrl?: boolean
  options?: ReactNode
  inputLabel?: string
  inputHelp?: string
  outputLabel?: string
  outputHelp?: string
  actionLabel?: string
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

function readDroppedImage(file: File): Promise<ImageInfo> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '')
      const comma = dataUrl.indexOf(',')
      if (comma === -1) {
        reject(new Error('图片读取失败'))
        return
      }
      resolve({
        name: file.name || 'image',
        size: file.size,
        type: file.type || 'image/png',
        dataUrl,
        base64: dataUrl.slice(comma + 1)
      })
    }
    reader.readAsDataURL(file)
  })
}

export default function ByteCodecPanel({
  direction,
  codecName,
  encodeText,
  encodeBytes,
  decodeBytes,
  supportsDataUrl,
  options,
  inputLabel,
  inputHelp,
  outputLabel,
  outputHelp,
  actionLabel
}: ByteCodecPanelProps) {
  const [mode, setMode] = useState<'text' | 'image'>('text')
  const [input, setInput] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState('')
  const [image, setImage] = useState<ImageInfo | null>(null)
  const [reading, setReading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [useDataUrl, setUseDataUrl] = useState(false)
  const [decoded, setDecoded] = useState<ByteResult | null>(null)

  const clearResult = () => {
    setOutput('')
    setDecoded(null)
    setError('')
  }

  const changeMode = (next: 'text' | 'image') => {
    setMode(next)
    clearResult()
  }

  const pickFile = () => {
    setError('')
    let paths: string[] | undefined
    try {
      paths = window.ztools?.showOpenDialog?.({
        title: '选择图片',
        filters: [{ name: '图片', extensions: IMAGE_EXTS }],
        properties: ['openFile']
      })
    } catch {
      setError('无法打开文件选择框')
      return
    }
    if (!paths?.length) return

    const r = window.services?.file?.readImage(paths[0], MAX_IMAGE_BYTES)
    if (!r) {
      setError('图片读取失败')
      return
    }
    if (!r.ok) {
      setError(r.error)
      return
    }
    setImage({
      name: r.data.name,
      size: r.data.size,
      type: r.data.mime,
      base64: r.data.base64,
      dataUrl: `data:${r.data.mime};base64,${r.data.base64}`
    })
    clearResult()
  }

  const acceptDroppedFile = async (file: File | null | undefined) => {
    if (!file) return
    setError('')
    const looksLikeImage = file.type
      ? file.type.startsWith('image/')
      : /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i.test(file.name)
    if (!looksLikeImage) {
      setError('请选择图片文件')
      return
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError(`图片不能超过 ${formatBytes(MAX_IMAGE_BYTES)}`)
      return
    }
    setReading(true)
    try {
      const info = await readDroppedImage(file)
      setImage(info)
      clearResult()
    } catch (e) {
      setError(e instanceof Error ? e.message : '图片读取失败')
    } finally {
      setReading(false)
    }
  }

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(true)
  }

  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
  }

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(false)
    void acceptDroppedFile(e.dataTransfer.files?.[0])
  }

  const run = () => {
    setError('')
    if (direction === 'encode') {
      setDecoded(null)
      if (mode === 'image' && encodeBytes) {
        if (!image) {
          setError('请先导入图片')
          return
        }
        if (supportsDataUrl && useDataUrl) {
          setOutput(image.dataUrl)
          return
        }
        const r = runCodec(() => encodeBytes(image.base64))
        setError(showError(r))
        setOutput(showData(r))
        return
      }
      const r = runCodec(() => encodeText(input))
      setError(showError(r))
      setOutput(showData(r))
      return
    }

    const r = runCodec(() => decodeBytes(input))
    if (!r.ok) {
      setError(r.error)
      setOutput('')
      setDecoded(null)
      return
    }
    const data = r.data
    setDecoded(data)
    if (data.isImage) {
      setOutput('')
      return
    }
    if (!data.isText) {
      setOutput('')
      setError(`解码结果为二进制数据（${formatBytes(data.size)}），不是可识别的图片或文本`)
      return
    }
    setOutput(data.text)
  }

  const canUseImage = direction === 'encode' && Boolean(encodeBytes)
  const isImageMode = canUseImage && mode === 'image'
  const decodedDataUrl = decoded?.isImage
    ? `data:${decoded.mime || 'application/octet-stream'};base64,${decoded.base64}`
    : ''
  const decodedExt = decoded ? IMAGE_EXT[decoded.mime] || 'img' : 'img'
  const fileSlug = codecName.replace(/\s+/g, '-').toLowerCase()

  const resolvedInputLabel = inputLabel ?? (direction === 'encode' ? '明文' : codecName)
  const resolvedInputHelp = inputHelp ?? (direction === 'encode'
    ? canUseImage
      ? '待编码的 UTF-8 文本；也可以切换到「图片」导入文件'
      : '待编码的 UTF-8 文本'
    : `待解码的 ${codecName} 字符串`)
  const resolvedOutputLabel = outputLabel ?? (direction === 'encode' ? codecName : '明文')
  const resolvedOutputHelp = outputHelp ?? (direction === 'encode'
    ? useDataUrl && isImageMode
      ? '带 data: 前缀的 Base64 数据 URI，可直接嵌入 HTML / CSS'
      : `编码后的 ${codecName} 字符串`
    : '解码后的 UTF-8 明文')

  return (
    <>
      {canUseImage ? (
        <div className="ct-tabs" role="tablist" aria-label="输入类型">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'text'}
            className={`ct-tab ${mode === 'text' ? 'on' : ''}`}
            onClick={() => changeMode('text')}
          >
            文本
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'image'}
            className={`ct-tab ${mode === 'image' ? 'on' : ''}`}
            onClick={() => changeMode('image')}
          >
            图片
          </button>
        </div>
      ) : null}

      <div className="ct-input-zone">
        <div className="ct-zone-label">输入</div>
        {isImageMode ? (
          <div
            className={`ct-image-field ${dragging ? 'is-dragging' : ''}`}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            {image ? (
              <div className="ct-image-card">
                <div className="ct-image-thumb">
                  <img src={image.dataUrl} alt={image.name} />
                </div>
                <div className="ct-image-meta">
                  <div className="ct-image-name" title={image.name}>{image.name}</div>
                  <div className="ct-image-sub">
                    {image.type || 'image'} · {formatBytes(image.size)}
                  </div>
                  <div className="ct-image-actions">
                    <button type="button" className="ct-inline-btn" onClick={pickFile}>
                      更换图片
                    </button>
                    <button
                      type="button"
                      className="ct-inline-btn"
                      onClick={() => {
                        setImage(null)
                        clearResult()
                      }}
                    >
                      移除
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="ct-image-drop"
                onClick={pickFile}
                disabled={reading}
              >
                <span className="ct-image-drop-title">
                  {reading ? '正在读取图片…' : '点击选择或拖入图片'}
                </span>
                <span className="ct-image-drop-sub">
                  PNG / JPEG / GIF / WebP / BMP / SVG，最大 {formatBytes(MAX_IMAGE_BYTES)}
                </span>
              </button>
            )}
            {supportsDataUrl ? (
              <div className="ct-image-opts">
                <span className="ct-image-opts-label">输出格式</span>
                <div className="ct-tabs ct-tabs--inline">
                  <button
                    type="button"
                    className={`ct-tab ${!useDataUrl ? 'on' : ''}`}
                    aria-pressed={!useDataUrl}
                    onClick={() => setUseDataUrl(false)}
                  >
                    纯 Base64
                  </button>
                  <button
                    type="button"
                    className={`ct-tab ${useDataUrl ? 'on' : ''}`}
                    aria-pressed={useDataUrl}
                    onClick={() => setUseDataUrl(true)}
                  >
                    Data URL
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="ct-grid2">
            {direction === 'encode' ? options : null}
            <Field
              label={resolvedInputLabel}
              help={resolvedInputHelp}
              type="textarea"
              value={input}
              onChange={setInput}
              copyable
            />
          </div>
        )}
      </div>

      <div className="ct-actions">
        <button type="button" className="ct-btn ct-btn-primary" onClick={run}>
          {actionLabel ?? '执行'}
        </button>
      </div>

      <div className="ct-output-zone">
        <div className="ct-zone-label">输出</div>
        {decoded?.isImage ? (
          <div className="ct-image-result">
            <div className="ct-image-result-frame">
              <img src={decodedDataUrl} alt={`${codecName} 解码结果`} />
            </div>
            <div className="ct-image-result-bar">
              <div className="ct-image-result-meta">
                <span>{decoded.mime}</span>
                <span>{formatBytes(decoded.size)}</span>
              </div>
              <div className="ct-image-actions">
                <a
                  className="ct-btn ct-btn--sm"
                  href={decodedDataUrl}
                  download={`${fileSlug}-image.${decodedExt}`}
                >
                  下载图片
                </a>
              </div>
            </div>
          </div>
        ) : (
          <Field
            label={resolvedOutputLabel}
            help={resolvedOutputHelp}
            type="textarea"
            value={output}
            onChange={() => {}}
            readOnly
            variant="output"
            copyable
          />
        )}
      </div>

      {error ? <div className="ct-field-error">{error}</div> : null}
    </>
  )
}
