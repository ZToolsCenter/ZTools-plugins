import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './index.css'
import { createEmptyForm, cloneForm } from './types'
import type { HistoryEntry, KeyValue, MultipartField, RequestForm, RequestOptions, RequestInfo } from './types'
import { parseCommand, isCommandInput, isBareUrl, ParseError } from './parseCommand'
import {
  METHODS,
  BODY_KINDS,
  setBodyKind,
  splitUrlQuery,
  formFromParsed,
  buildRequestPayload
} from './formUtils'
import { useRequest } from './useRequest'
import { loadHistory, saveHistory, pushHistory } from './history'
import HistoryDrawer from './HistoryDrawer'
import JsonView, { tryFormatJson } from './JsonView'
import CodeEditor from './CodeEditor'
import {
  IconSend,
  IconStop,
  IconTerminal,
  IconHistory,
  IconSettings,
  IconPlay,
  IconCopy,
  IconCheck,
  IconBraces,
  IconCode,
  IconFormat,
  IconPencil
} from './icons'

function looksLikeUrlInput(text: string): boolean {
  if (!text || /\s/.test(text)) return false
  if (/^https?:\/\//i.test(text)) return true
  return /^(localhost|(\d{1,3}\.){3}\d{1,3}|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]|$)/i.test(text)
}

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return Date.now().toString(36) + Math.random().toString(36).slice(2)
}

function formatBytes(n?: number): string {
  if (n === undefined) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

function requestPath(url: string): string {
  try {
    const u = new URL(url)
    return u.pathname + u.search
  } catch {
    return url
  }
}

function buildRawRequest(info: RequestInfo): string {
  const version = info.httpVersion === '2' ? '2' : info.httpVersion || '1.1'
  const lines = [
    `${info.method} ${requestPath(info.url)} HTTP/${version}`,
    ...info.headers.map(([k, v]) => `${k}: ${v}`)
  ]
  let text = lines.join('\r\n') + '\r\n\r\n'
  if (info.bodyText) text += info.bodyText
  else if (info.binary) text += `[二进制请求体，${formatBytes(info.bodySize)}]`
  return text
}

function buildRawResponse(response: {
  status?: number
  statusText?: string
  httpVersion?: string
  headers?: Array<[string, string]>
  body: string
}): string {
  const version = response.httpVersion === '2' ? '2' : response.httpVersion || '1.1'
  const status = response.status === undefined ? '' : `${response.status}${response.statusText ? ' ' + response.statusText : ''}`
  const lines = [
    `HTTP/${version} ${status}`.trimEnd(),
    ...(response.headers ?? []).map(([k, v]) => `${k}: ${v}`)
  ]
  return lines.join('\r\n') + '\r\n\r\n' + response.body
}

function formatHeaderLines(headers: Array<[string, string]>): string {
  return headers.map(([k, v]) => `${k}: ${v}`).join('\r\n')
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      return ok
    } catch {
      return false
    }
  }
}

function CopyButton({
  text,
  copyKey,
  copiedKey,
  onCopy,
  label
}: {
  text: string
  copyKey: string
  copiedKey: string | null
  onCopy: (text: string, key: string) => void
  label: string
}) {
  const copied = copiedKey === copyKey
  return (
    <button
      type="button"
      className={`rt-copy-btn ${copied ? 'copied' : ''}`}
      disabled={!text}
      onClick={() => onCopy(text, copyKey)}
      title={copied ? '已复制' : `复制${label}`}
      aria-label={`复制${label}`}
    >
      {copied ? <IconCheck width={13} height={13} /> : <IconCopy width={13} height={13} />}
    </button>
  )
}

function statusClass(status?: number): string {
  if (status === undefined) return ''
  if (status >= 200 && status < 300) return 'rt-status-ok'
  if (status >= 300 && status < 400) return 'rt-status-redirect'
  if (status >= 400 && status < 500) return 'rt-status-warn'
  return 'rt-status-err'
}

function Section({
  title,
  badge,
  defaultOpen = false,
  actions,
  children
}: {
  title: string
  badge?: string
  defaultOpen?: boolean
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className={`rt-section ${open ? 'rt-section-open' : ''}`}>
      <div className="rt-section-head">
        <button
          type="button"
          className="rt-section-toggle"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          <span className="rt-chevron">{open ? '▾' : '▸'}</span>
          <span className="rt-section-title">{title}</span>
          {badge ? <span className="rt-badge">{badge}</span> : null}
        </button>
        {actions ? <div className="rt-section-actions">{actions}</div> : null}
      </div>
      {open && <div className="rt-section-body">{children}</div>}
    </section>
  )
}

/** 批量编辑文本与 Headers 复制内容同格式：每行 `Key: Value` */
function kvRowsToBatchText(rows: KeyValue[]): string {
  return rows
    .filter((r) => r.key.trim() !== '' || r.value.trim() !== '')
    .map((r) => `${r.key}: ${r.value}`)
    .join('\n')
}

function batchTextToKvRows(text: string): KeyValue[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const idx = line.indexOf(':')
      const key = idx >= 0 ? line.slice(0, idx).trim() : line
      const value = idx >= 0 ? line.slice(idx + 1).trimStart() : ''
      return { key, value, enabled: true }
    })
}

function KeyValueEditor({
  rows,
  onChange,
  keyPlaceholder = 'Key',
  valuePlaceholder = 'Value',
  batchMode = false,
  batchPlaceholder
}: {
  rows: KeyValue[]
  onChange: (rows: KeyValue[]) => void
  keyPlaceholder?: string
  valuePlaceholder?: string
  batchMode?: boolean
  batchPlaceholder?: string
}) {
  const [batchText, setBatchText] = useState('')

  // 进入批量编辑时用当前行初始化文本
  useEffect(() => {
    if (batchMode) {
      setBatchText(kvRowsToBatchText(rows))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchMode])

  // 批量编辑期间外部数据变化（历史回填、命令解析）时同步文本
  useEffect(() => {
    if (!batchMode) return
    const normalizedRows = kvRowsToBatchText(rows)
    if (normalizedRows !== kvRowsToBatchText(batchTextToKvRows(batchText))) {
      setBatchText(normalizedRows)
    }
  }, [rows, batchMode, batchText])

  const handleBatchChange = (text: string) => {
    setBatchText(text)
    onChange(batchTextToKvRows(text))
  }

  const update = (idx: number, patch: Partial<KeyValue>) =>
    onChange(rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
  return (
    <div className="rt-kv">
      {batchMode ? (
        <textarea
          className="rt-batch-editor"
          value={batchText}
          spellCheck={false}
          placeholder={batchPlaceholder ?? `${keyPlaceholder}: ${valuePlaceholder}`}
          onChange={(e) => handleBatchChange(e.target.value)}
        />
      ) : (
        <>
          {rows.map((row, idx) => (
            <div className="rt-kv-row" key={idx}>
              <input
                type="checkbox"
                className="rt-kv-check"
                checked={row.enabled}
                title="启用"
                onChange={(e) => update(idx, { enabled: e.target.checked })}
              />
              <input
                className="rt-input rt-kv-key"
                value={row.key}
                placeholder={keyPlaceholder}
                spellCheck={false}
                onChange={(e) => update(idx, { key: e.target.value })}
              />
              <input
                className="rt-input rt-kv-val"
                value={row.value}
                placeholder={valuePlaceholder}
                spellCheck={false}
                onChange={(e) => update(idx, { value: e.target.value })}
              />
              <button
                type="button"
                className="rt-icon-btn"
                title="删除"
                onClick={() => onChange(rows.filter((_, i) => i !== idx))}
              >
                ✕
              </button>
            </div>
          ))}
          <button
            type="button"
            className="rt-add-btn"
            onClick={() => onChange([...rows, { key: '', value: '', enabled: true }])}
          >
            + 添加
          </button>
        </>
      )}
    </div>
  )
}

function MultipartEditor({
  rows,
  onChange
}: {
  rows: MultipartField[]
  onChange: (rows: MultipartField[]) => void
}) {
  const update = (idx: number, patch: Partial<MultipartField>) =>
    onChange(rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
  return (
    <div className="rt-kv">
      {rows.map((row, idx) => (
        <div className="rt-kv-row" key={idx}>
          <input
            type="checkbox"
            className="rt-kv-check"
            checked={row.enabled}
            title="启用"
            onChange={(e) => update(idx, { enabled: e.target.checked })}
          />
          <input
            className="rt-input rt-kv-key"
            value={row.key}
            placeholder="字段名"
            spellCheck={false}
            onChange={(e) => update(idx, { key: e.target.value })}
          />
          <select
            className="rt-input rt-mp-type"
            value={row.type}
            onChange={(e) => {
              const type = e.target.value as 'text' | 'file'
              update(idx, type === 'file' ? { type, value: '' } : { type, filePath: '', filename: undefined, contentType: undefined })
            }}
          >
            <option value="text">文本</option>
            <option value="file">文件</option>
          </select>
          {row.type === 'file' ? (
            <input
              className="rt-input rt-kv-val"
              value={row.filePath}
              placeholder="/path/to/file"
              spellCheck={false}
              onChange={(e) => update(idx, { filePath: e.target.value, filename: undefined, contentType: undefined })}
            />
          ) : (
            <input
              className="rt-input rt-kv-val"
              value={row.value}
              placeholder="值"
              spellCheck={false}
              onChange={(e) => update(idx, { value: e.target.value })}
            />
          )}
          <button
            type="button"
            className="rt-icon-btn"
            title="删除"
            onClick={() => onChange(rows.filter((_, i) => i !== idx))}
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        className="rt-add-btn"
        onClick={() =>
          onChange([...rows, { key: '', value: '', type: 'text', filePath: '', enabled: true }])
        }
      >
        + 添加字段
      </button>
    </div>
  )
}

interface RequestToolProps {
  enterAction: any
}

function SettingsModal({
  options,
  onChange,
  onClose
}: {
  options: RequestOptions
  onChange: (patch: Partial<RequestOptions>) => void
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="rt-modal-overlay" onClick={onClose}>
      <div className="rt-modal" onClick={(e) => e.stopPropagation()}>
        <div className="rt-modal-head">
          <span className="rt-modal-title">设置</span>
          <button type="button" className="rt-icon-btn" onClick={onClose} title="关闭">
            ✕
          </button>
        </div>
        <div className="rt-modal-body">
          <label className="rt-option">
            <input
              type="checkbox"
              checked={options.followRedirects}
              onChange={(e) => onChange({ followRedirects: e.target.checked })}
            />
            <span>跟随重定向</span>
          </label>
          <label className="rt-option">
            <input
              type="checkbox"
              checked={options.insecure}
              onChange={(e) => onChange({ insecure: e.target.checked })}
            />
            <span>忽略 TLS 证书校验</span>
          </label>
          <label className="rt-option">
            <span className="rt-option-label">超时 (ms)</span>
            <input
              className="rt-input rt-option-input"
              type="number"
              min={0}
              value={options.timeoutMs}
              onChange={(e) => {
                const n = Number(e.target.value)
                onChange({ timeoutMs: Number.isFinite(n) && n >= 0 ? n : 0 })
              }}
            />
            <span className="rt-muted">0 为不限</span>
          </label>
          <label className="rt-option">
            <span className="rt-option-label">HTTP 版本</span>
            <select
              className="rt-input rt-option-input"
              value={options.httpVersion}
              onChange={(e) => onChange({ httpVersion: e.target.value as '1.1' | '2' })}
            >
              <option value="1.1">HTTP/1.1</option>
              <option value="2">HTTP/2（自动协商）</option>
            </select>
          </label>
          <label className="rt-option">
            <span className="rt-option-label">代理</span>
            <input
              className="rt-input rt-option-proxy"
              value={options.proxy}
              spellCheck={false}
              placeholder="留空直连，如 http://127.0.0.1:7890"
              onChange={(e) => onChange({ proxy: e.target.value })}
            />
          </label>
        </div>
        <div className="rt-modal-foot">
          <button type="button" className="rt-send-btn" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  )
}

export default function RequestTool({ enterAction }: RequestToolProps) {
  const [form, setForm] = useState<RequestForm>(() => createEmptyForm())
  const [command, setCommand] = useState('')
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory())
  const [historyOpen, setHistoryOpen] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [resultTab, setResultTab] = useState<'response' | 'request'>('response')
  const [viewMode, setViewMode] = useState<'structured' | 'raw'>('structured')
  const [headersBatch, setHeadersBatch] = useState(false)
  const [bodyFieldsBatch, setBodyFieldsBatch] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const historyIdRef = useRef<string | null>(null)
  const rawPreRef = useRef<HTMLPreElement>(null)
  const commandInputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    saveHistory(history)
  }, [history])

  const { response, requestInfo, send, cancel } = useRequest((info) => {
    const id = historyIdRef.current
    if (!id) return
    setHistory((prev) =>
      prev.map((e) =>
        e.id === id ? { ...e, status: info.status ?? e.status, durationMs: info.durationMs } : e
      )
    )
  })

  const active = response.phase === 'sending'

  const executeForm = useCallback(
    (targetForm: RequestForm) => {
      let built
      try {
        built = buildRequestPayload(targetForm)
      } catch (err: any) {
        setNotice({ kind: 'error', text: err?.message || String(err) })
        return
      }
      setForm(built.normalizedForm)
      setNotice(null)
      setWarnings([])
      setResultTab('response')
      setCopiedKey(null)
      const id = newId()
      historyIdRef.current = id
      const entry: HistoryEntry = {
        id,
        at: Date.now(),
        method: built.payload.method,
        url: built.payload.url,
        form: cloneForm(built.normalizedForm)
      }
      setHistory((prev) => pushHistory(prev, entry))
      send(built.payload)
    },
    [send]
  )

  const applyCommandInput = useCallback((text: string): boolean => {
    const trimmed = text.trim()
    if (!trimmed) return false
    try {
      const parsed = parseCommand(trimmed)
      setForm(formFromParsed(parsed))
      setHeadersBatch(false)
      setBodyFieldsBatch(false)
      setWarnings(parsed.warnings)
      setNotice({ kind: 'ok', text: '已从命令解析并填充' })
      setCommand('')
      setCommandOpen(false)
      return true
    } catch (err: any) {
      const msg = err instanceof ParseError ? err.message : err?.message || String(err)
      setNotice({ kind: 'error', text: `解析失败：${msg}` })
      return false
    }
  }, [])

  const runCommand = useCallback(() => {
    const text = command.trim()
    if (!text) return
    if (looksLikeUrlInput(text)) {
      const { base, params } = splitUrlQuery(text)
      const fresh: RequestForm = { ...createEmptyForm(), url: base, params }
      setCommand('')
      setWarnings([])
      setCommandOpen(false)
      executeForm(fresh)
      return
    }
    applyCommandInput(text)
  }, [command, executeForm, applyCommandInput])

  useEffect(() => {
    if (commandOpen) {
      const t = window.setTimeout(() => commandInputRef.current?.focus(), 0)
      return () => window.clearTimeout(t)
    }
  }, [commandOpen])

  useEffect(() => {
    // 只有「选中文本」匹配进入（type === 'over'）才使用 payload；
    // 普通指令进入时 payload 是用户输入的触发词（如 "apit"），不应带入表单或打开命令框
    if (!enterAction || enterAction.type !== 'over') return
    const payload = enterAction.payload
    if (typeof payload !== 'string') return
    const text = payload.trim()
    if (!text) return
    if (isCommandInput(text)) {
      setCommand(text)
      applyCommandInput(text)
    } else if (looksLikeUrlInput(text)) {
      const { base, params } = splitUrlQuery(text)
      setForm({ ...createEmptyForm(), url: base, params })
    }
    // 其他选中的普通文本不处理，避免误触发命令解析
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterAction])

  useEffect(() => {
    if (notice?.kind === 'ok') {
      const t = window.setTimeout(() => setNotice(null), 2500)
      return () => window.clearTimeout(t)
    }
  }, [notice])

  const handleSend = useCallback(() => {
    if (response.phase === 'sending') {
      cancel()
      return
    }
    executeForm(form)
  }, [response.phase, cancel, executeForm, form])

  const handleRootKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault()
      if (response.phase === 'sending') return
      executeForm(form)
    }
  }

  const pickHistory = (entry: HistoryEntry) => {
    setForm(cloneForm(entry.form))
    setHeadersBatch(false)
    setBodyFieldsBatch(false)
    setNotice(null)
    setWarnings([])
    setHistoryOpen(false)
  }

  const removeHistory = (id: string) => setHistory((prev) => prev.filter((e) => e.id !== id))
  const clearHistory = () => setHistory([])

  const enabledHeaderCount = form.headers.filter((h) => h.enabled && h.key.trim()).length
  const enabledParamCount = form.params.filter((p) => p.enabled && p.key.trim()).length

  const canJson = useMemo(
    () => !response.isStreaming && tryFormatJson(response.body) !== null,
    [response.body, response.isStreaming]
  )
  const requestBodyIsJson = requestInfo?.bodyText ? tryFormatJson(requestInfo.bodyText) !== null : false

  useEffect(() => {
    if (
      response.phase === 'sending' &&
      response.isStreaming &&
      resultTab === 'response' &&
      rawPreRef.current
    ) {
      rawPreRef.current.scrollTop = rawPreRef.current.scrollHeight
    }
  }, [response.body, response.isStreaming, response.phase, resultTab, viewMode])

  const copyText = useCallback((text: string, key: string) => {
    if (!text) return
    writeClipboard(text).then((ok) => {
      if (!ok) return
      setCopiedKey(key)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey(null)
        copyTimerRef.current = null
      }, 1500)
    })
  }, [])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const rawCopyText =
    resultTab === 'response'
      ? response.status !== undefined
        ? buildRawResponse(response)
        : ''
      : requestInfo
        ? buildRawRequest(requestInfo)
        : ''
  const rawCopyKey = `raw-${resultTab}`

  const jsonInvalid = useMemo(() => {
    if (form.bodyKind !== 'json') return false
    if (!form.bodyText.trim()) return false
    try {
      JSON.parse(form.bodyText)
      return false
    } catch {
      return true
    }
  }, [form.bodyKind, form.bodyText])

  const textLooksJson =
    form.bodyKind === 'text' && form.bodyText.trim() !== '' && tryFormatJson(form.bodyText) !== null

  const formatJsonBody = useCallback(() => {
    const raw = form.bodyText
    if (!raw.trim()) return
    try {
      const formatted = JSON.stringify(JSON.parse(raw), null, 2)
      setForm((prev) => (prev.bodyKind === 'json' ? { ...prev, bodyText: formatted } : prev))
    } catch {
      setNotice({ kind: 'error', text: '无法格式化：JSON 语法有误' })
    }
  }, [form.bodyText])

  const hasResponse = response.phase !== 'idle' || !!requestInfo

  return (
    <div className="rt-root" onKeyDown={handleRootKeyDown}>
      <header className="rt-header">
        <div className="rt-request-line">
          <select
            className="rt-input rt-method-select"
            value={form.method}
            onChange={(e) => setForm((prev) => ({ ...prev, method: e.target.value }))}
          >
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            {!METHODS.includes(form.method) && <option value={form.method}>{form.method}</option>}
          </select>
          <input
            className="rt-input rt-url-input"
            value={form.url}
            spellCheck={false}
            placeholder="https://api.example.com/v1/users"
            onChange={(e) => setForm((prev) => ({ ...prev, url: e.target.value }))}
            onBlur={(e) => {
              const v = e.target.value
              if (v.includes('?')) {
                const { base, params } = splitUrlQuery(v)
                setForm((prev) =>
                  prev.url === v ? { ...prev, url: base, params: [...params, ...prev.params] } : prev
                )
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                if (!active) executeForm(form)
              }
            }}
          />
          <button
            type="button"
            className={`rt-send-btn rt-icon-only ${active ? 'rt-send-btn-cancel' : ''}`}
            onClick={handleSend}
            title={active ? '取消请求' : '发送 (Ctrl+Enter)'}
            aria-label={active ? '取消请求' : '发送'}
          >
            {active ? <IconStop /> : <IconSend />}
          </button>
          <button
            type="button"
            className={`rt-tool-btn rt-icon-only ${commandOpen ? 'active' : ''}`}
            onClick={() => setCommandOpen((o) => !o)}
            title="从命令解析 curl / wget 命令"
            aria-label="从命令解析"
          >
            <IconTerminal />
          </button>
          <button
            type="button"
            className={`rt-tool-btn rt-icon-only ${historyOpen ? 'active' : ''}`}
            onClick={() => {
              setHistoryOpen((o) => !o)
              setSettingsOpen(false)
            }}
            title="历史记录"
            aria-label="历史记录"
          >
            <IconHistory />
          </button>
          <button
            type="button"
            className={`rt-tool-btn rt-icon-only ${settingsOpen ? 'active' : ''}`}
            onClick={() => {
              setSettingsOpen(true)
              setHistoryOpen(false)
            }}
            title="设置"
            aria-label="设置"
          >
            <IconSettings />
          </button>
        </div>
        {commandOpen && (
          <div className="rt-command-panel">
            <textarea
              ref={commandInputRef}
              className="rt-command-input"
              rows={3}
              value={command}
              spellCheck={false}
              placeholder="粘贴 curl / wget 命令（支持续行），回车解析，Shift+Enter 换行，Esc 收起"
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  runCommand()
                } else if (e.key === 'Escape') {
                  setCommandOpen(false)
                }
              }}
            />
            <button
              type="button"
              className="rt-parse-btn rt-icon-only"
              onClick={runCommand}
              title="解析命令"
              aria-label="解析命令"
            >
              <IconPlay />
            </button>
          </div>
        )}
        {notice && (
          <div
            className={`rt-notice rt-notice-${notice.kind}`}
            role={notice.kind === 'error' ? 'alert' : 'status'}
          >
            {notice.text}
          </div>
        )}
        {warnings.length > 0 && (
          <div className="rt-warnings">
            {warnings.map((w, i) => (
              <div key={i}>· {w}</div>
            ))}
          </div>
        )}
      </header>

      <div className="rt-body">
        <div className="rt-form">
          <Section
            title="Headers"
            badge={enabledHeaderCount ? String(enabledHeaderCount) : undefined}
            actions={
              <button
                type="button"
                className={`rt-copy-btn ${headersBatch ? 'active' : ''}`}
                onClick={() => setHeadersBatch((b) => !b)}
                title={headersBatch ? '切换为表格编辑' : '批量编辑'}
                aria-label={headersBatch ? '切换为表格编辑' : '批量编辑'}
              >
                <IconPencil width={13} height={13} />
              </button>
            }
          >
            <KeyValueEditor
              rows={form.headers}
              onChange={(rows) => setForm((prev) => ({ ...prev, headers: rows }))}
              keyPlaceholder="Header 名称"
              valuePlaceholder="值"
              batchMode={headersBatch}
              batchPlaceholder={'Header-Name: Value'}
            />
          </Section>

          <Section title="Query Params" badge={enabledParamCount ? String(enabledParamCount) : undefined}>
            <KeyValueEditor
              rows={form.params}
              onChange={(rows) => setForm((prev) => ({ ...prev, params: rows }))}
              keyPlaceholder="参数名"
              valuePlaceholder="值"
            />
          </Section>

          <Section
            title="Body"
            defaultOpen
            badge={form.bodyKind !== 'none' ? BODY_KINDS.find((b) => b.value === form.bodyKind)?.label : undefined}
            actions={
              form.bodyKind === 'urlencoded' ? (
                <button
                  type="button"
                  className={`rt-copy-btn ${bodyFieldsBatch ? 'active' : ''}`}
                  onClick={() => setBodyFieldsBatch((b) => !b)}
                  title={bodyFieldsBatch ? '切换为表格编辑' : '批量编辑'}
                  aria-label={bodyFieldsBatch ? '切换为表格编辑' : '批量编辑'}
                >
                  <IconPencil width={13} height={13} />
                </button>
              ) : undefined
            }
          >
            <div className="rt-body-editor-head">
              <div className="rt-body-tabs">
                {BODY_KINDS.map((b) => (
                  <button
                    key={b.value}
                    type="button"
                    className={`rt-tab ${form.bodyKind === b.value ? 'active' : ''}`}
                    onClick={() => {
                      if (b.value !== 'urlencoded') setBodyFieldsBatch(false)
                      setForm((prev) => setBodyKind(prev, b.value))
                    }}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
              {form.bodyKind === 'json' && (
                <button
                  type="button"
                  className="rt-tool-btn rt-icon-only"
                  onClick={formatJsonBody}
                  disabled={!form.bodyText.trim() || jsonInvalid}
                  title="格式化 JSON (Shift+Alt+F)"
                  aria-label="格式化 JSON"
                >
                  <IconFormat />
                </button>
              )}
            </div>
            {(form.bodyKind === 'json' || form.bodyKind === 'text') && (
              <div className="rt-textarea-wrap">
                <CodeEditor
                  value={form.bodyText}
                  onChange={(value) => setForm((prev) => ({ ...prev, bodyText: value }))}
                  language={form.bodyKind === 'json' ? 'json' : 'text'}
                  placeholder={form.bodyKind === 'json' ? '{ "key": "value" }' : '请求体文本'}
                  onFormat={form.bodyKind === 'json' ? formatJsonBody : undefined}
                />
                {jsonInvalid && <div className="rt-hint rt-hint-warn">JSON 语法可能有误，发送时会按原样发送</div>}
                {textLooksJson && (
                  <button
                    type="button"
                    className="rt-inline-switch"
                    onClick={() =>
                      setForm((prev) => {
                        const next = setBodyKind(prev, 'json')
                        const headers = next.headers.map((h) =>
                          h.key.trim().toLowerCase() === 'content-type' &&
                          h.value.trim() === 'application/x-www-form-urlencoded'
                            ? { ...h, value: 'application/json' }
                            : h
                        )
                        let bodyText = prev.bodyText
                        try {
                          bodyText = JSON.stringify(JSON.parse(prev.bodyText), null, 2)
                        } catch {
                          // 保留原文
                        }
                        return { ...next, headers, bodyText }
                      })
                    }
                  >
                    看起来是 JSON，切换为 JSON 模式
                  </button>
                )}
              </div>
            )}
            {form.bodyKind === 'urlencoded' && (
              <KeyValueEditor
                rows={form.bodyFields}
                onChange={(rows) => setForm((prev) => ({ ...prev, bodyFields: rows }))}
                keyPlaceholder="字段名"
                valuePlaceholder="值"
                batchMode={bodyFieldsBatch}
                batchPlaceholder="字段名: 值"
              />
            )}
            {form.bodyKind === 'multipart' && (
              <MultipartEditor
                rows={form.multipartFields}
                onChange={(rows) => setForm((prev) => ({ ...prev, multipartFields: rows }))}
              />
            )}
            {form.bodyKind === 'file' && (
              <input
                className="rt-input rt-file-input"
                value={form.bodyFilePath}
                spellCheck={false}
                placeholder="/path/to/file"
                onChange={(e) => setForm((prev) => ({ ...prev, bodyFilePath: e.target.value }))}
              />
            )}
          </Section>
        </div>

        <div className="rt-response">
          {!hasResponse ? (
            <div className="rt-response-placeholder">发送请求后在这里查看请求与响应 · Ctrl+Enter 发送</div>
          ) : (
            <>
              <div className="rt-response-head">
                <div className="rt-result-tabs">
                  <button
                    type="button"
                    className={`rt-tab ${resultTab === 'response' ? 'active' : ''}`}
                    onClick={() => setResultTab('response')}
                  >
                    响应
                  </button>
                  <button
                    type="button"
                    className={`rt-tab ${resultTab === 'request' ? 'active' : ''}`}
                    onClick={() => setResultTab('request')}
                  >
                    请求
                  </button>
                  {resultTab === 'response' && response.isStreaming && (
                    <span className="rt-stream-badge">SSE 流</span>
                  )}
                </div>
                <div className="rt-result-actions">
                  {viewMode === 'raw' && rawCopyText && (
                    <button
                      type="button"
                      className={`rt-tool-btn rt-icon-only ${copiedKey === rawCopyKey ? 'active' : ''}`}
                      onClick={() => copyText(rawCopyText, rawCopyKey)}
                      title={
                        copiedKey === rawCopyKey
                          ? '已复制'
                          : resultTab === 'response'
                            ? '复制原始响应报文'
                            : '复制原始请求报文'
                      }
                      aria-label="复制原始报文"
                    >
                      {copiedKey === rawCopyKey ? <IconCheck /> : <IconCopy />}
                    </button>
                  )}
                  <button
                    type="button"
                    className="rt-tool-btn rt-icon-only"
                    onClick={() => setViewMode((m) => (m === 'structured' ? 'raw' : 'structured'))}
                    title={
                      viewMode === 'structured'
                        ? '当前：结构化视图，点击切换到原始报文'
                        : '当前：原始报文，点击切换到结构化视图'
                    }
                    aria-label="切换结构化 / 原始视图"
                  >
                    {viewMode === 'structured' ? <IconBraces /> : <IconCode />}
                  </button>
                </div>
              </div>

              <div className="rt-response-body">
                {resultTab === 'response' && viewMode === 'structured' && (
                  <div className="rt-structured">
                    <div className="rt-struct-section">
                      <div className="rt-struct-title">状态行</div>
                      <div className="rt-struct-line">
                        {response.status !== undefined && (
                          <span className={`rt-status-pill ${statusClass(response.status)}`}>
                            {response.status} {response.statusText}
                          </span>
                        )}
                        {response.status !== undefined && (
                          <span className="rt-meta">
                            HTTP/{response.httpVersion === '2' ? '2' : response.httpVersion || '1.1'}
                          </span>
                        )}
                        {response.phase === 'sending' && (
                          <span className="rt-status-pill rt-status-pending">
                            {response.status === undefined
                              ? '请求中…'
                              : response.isStreaming
                                ? '流式接收中…'
                                : '接收中…'}
                          </span>
                        )}
                        {response.phase === 'cancelled' && (
                          <span className="rt-status-pill rt-status-cancelled">已取消</span>
                        )}
                        {response.phase === 'error' && (
                          <span className="rt-status-pill rt-status-err">请求失败</span>
                        )}
                        {response.durationMs !== undefined && (
                          <span className="rt-meta">{response.durationMs} ms</span>
                        )}
                        {response.firstByteMs !== undefined && response.phase === 'sending' && (
                          <span className="rt-meta">首字节 {response.firstByteMs} ms</span>
                        )}
                        {response.totalBytes !== undefined && (
                          <span className="rt-meta">{formatBytes(response.totalBytes)}</span>
                        )}
                      </div>
                      {response.finalUrl && response.finalUrl !== requestInfo?.url && (
                        <div className="rt-final-url" title={response.finalUrl}>
                          实际地址：{response.finalUrl}
                        </div>
                      )}
                    </div>

                    {response.phase === 'error' && response.error && (
                      <div className="rt-error-box">{response.error}</div>
                    )}

                    {response.headers && (
                      <div className="rt-struct-section">
                        <div className="rt-struct-title">
                          <span>
                            响应头 <span className="rt-meta">{response.headers.length}</span>
                          </span>
                          <CopyButton
                            text={formatHeaderLines(response.headers)}
                            copyKey="resp-headers"
                            copiedKey={copiedKey}
                            onCopy={copyText}
                            label="响应头"
                          />
                        </div>
                        <div className="rt-resp-headers">
                          {response.headers.map(([k, v], i) => (
                            <div className="rt-resp-header-row" key={i}>
                              <span className="rt-resp-header-key">{k}</span>
                              <span className="rt-resp-header-val">{v}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="rt-struct-section">
                      <div className="rt-struct-title">
                        <span>响应体</span>
                        <CopyButton
                          text={response.body}
                          copyKey="resp-body"
                          copiedKey={copiedKey}
                          onCopy={copyText}
                          label="响应体"
                        />
                      </div>
                      {!response.body ? (
                        <div className="rt-muted">
                          {response.phase === 'sending' && response.status === undefined ? '等待响应…' : '（空）'}
                        </div>
                      ) : canJson ? (
                        <JsonView text={response.body} />
                      ) : (
                        <pre className="rt-raw-view" ref={rawPreRef}>
                          {response.body}
                        </pre>
                      )}
                    </div>
                  </div>
                )}

                {resultTab === 'response' && viewMode === 'raw' && (
                  response.status === undefined ? (
                    <div className="rt-muted">
                      {response.phase === 'error' ? '请求失败，未收到响应报文' : '等待响应报文…'}
                    </div>
                  ) : (
                    <pre className="rt-raw-view" ref={rawPreRef}>
                      {buildRawResponse(response)}
                    </pre>
                  )
                )}

                {resultTab === 'request' && viewMode === 'structured' && (
                  !requestInfo ? (
                    <div className="rt-muted">尚未发出请求</div>
                  ) : (
                    <div className="rt-structured">
                      <div className="rt-struct-section">
                        <div className="rt-struct-title">请求行</div>
                        <div className="rt-struct-line">
                          <span className={`rt-method-chip rt-method-${requestInfo.method.toLowerCase()}`}>
                            {requestInfo.method}
                          </span>
                          <span className="rt-struct-url">{requestInfo.url}</span>
                          <span className="rt-meta">
                            HTTP/{requestInfo.httpVersion === '2' ? '2' : requestInfo.httpVersion || '1.1'}
                          </span>
                        </div>
                      </div>

                      <div className="rt-struct-section">
                        <div className="rt-struct-title">
                          <span>
                            请求头 <span className="rt-meta">{requestInfo.headers.length}</span>
                          </span>
                          <CopyButton
                            text={formatHeaderLines(requestInfo.headers)}
                            copyKey="req-headers"
                            copiedKey={copiedKey}
                            onCopy={copyText}
                            label="请求头"
                          />
                        </div>
                        <div className="rt-resp-headers">
                          {requestInfo.headers.map(([k, v], i) => (
                            <div className="rt-resp-header-row" key={i}>
                              <span className="rt-resp-header-key">{k}</span>
                              <span className="rt-resp-header-val">{v}</span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="rt-struct-section">
                        <div className="rt-struct-title">
                          <span>
                            请求体
                            {requestInfo.bodySize !== undefined && requestInfo.bodySize > 0 && (
                              <span className="rt-meta">{formatBytes(requestInfo.bodySize)}</span>
                            )}
                          </span>
                          <CopyButton
                            text={requestInfo.binary ? '' : requestInfo.bodyText ?? ''}
                            copyKey="req-body"
                            copiedKey={copiedKey}
                            onCopy={copyText}
                            label="请求体"
                          />
                        </div>
                        {requestInfo.binary ? (
                          <div className="rt-muted">
                            二进制请求体，已发送 {formatBytes(requestInfo.bodySize)}
                          </div>
                        ) : !requestInfo.bodyText ? (
                          <div className="rt-muted">（空）</div>
                        ) : requestBodyIsJson ? (
                          <JsonView text={requestInfo.bodyText} />
                        ) : (
                          <pre className="rt-raw-view">{requestInfo.bodyText}</pre>
                        )}
                      </div>
                    </div>
                  )
                )}

                {resultTab === 'request' && viewMode === 'raw' && (
                  !requestInfo ? (
                    <div className="rt-muted">尚未发出请求</div>
                  ) : (
                    <pre className="rt-raw-view">{buildRawRequest(requestInfo)}</pre>
                  )
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {historyOpen && (
        <HistoryDrawer
          entries={history}
          onPick={pickHistory}
          onDelete={removeHistory}
          onClear={clearHistory}
          onClose={() => setHistoryOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          options={form.options}
          onChange={(patch) =>
            setForm((prev) => ({ ...prev, options: { ...prev.options, ...patch } }))
          }
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  )
}
