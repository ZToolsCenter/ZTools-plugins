import { useEffect, useRef, useState } from 'react'
import './index.css'

interface ExtractProps {
  enterAction: any
}

type Phase = 'idle' | 'running' | 'need-download' | 'need-confirm' | 'done' | 'error'

interface ComponentInfo {
  id: string
  label: string
  bytes: number
}

interface ComponentStatus {
  id: string
  label: string
  version: string
  installed: boolean
  downloadBytes: number
  installedBytes: number
}

interface ResultMeta {
  resultId: string
  format: string
  preview: string
  totalChars: number
  truncatedForPreview: boolean
  engine: string
  durationMs: number
  warnings: string[]
}

interface HistoryItem {
  id: string
  fileName: string
  filePath: string
  engine: string
  format: string
  totalChars: number
  durationMs: number
  warnings: string[]
  createdAt: number
  textTruncated: boolean
}

const ENGINE_LABELS: Record<string, string> = {
  anydoc: 'AnyDoc',
  rapidocr: 'RapidOCR',
  sensevoice: 'SenseVoice',
  plain: '纯文本',
  strings: '二进制字符串'
}

const STAGE_LABELS: Record<string, string> = {
  route: '识别类型',
  doc: '文档转换',
  ocr: '文字识别',
  ffmpeg: '提取音频',
  'asr-load': '加载语音模型',
  asr: '语音识别',
  text: '读取文本',
  strings: '抽取字符串',
  download: '下载组件'
}

function formatMB(bytes: number) {
  return `${(bytes / 1048576).toFixed(1)} MB`
}

function formatDuration(ms: number) {
  if (ms < 1000) return `${ms} 毫秒`
  return `${(ms / 1000).toFixed(1)} 秒`
}

function formatTime(ts: number) {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return sameDay ? `今天 ${hm}` : `${d.getMonth() + 1}-${d.getDate()} ${hm}`
}

function baseName(p: string) {
  return p.split(/[\\/]/).pop() || p
}

// 通过浏览器 API（matchMedia）跟随系统/ZTools 的深浅色，实时切换
function useColorScheme() {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const theme = media.matches ? 'dark' : 'light'
      document.documentElement.dataset.theme = theme
      document.documentElement.style.colorScheme = theme
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [])
}

export default function Extract({ enterAction }: ExtractProps) {
  useColorScheme()
  const [phase, setPhase] = useState<Phase>('idle')
  const [componentStatus, setComponentStatus] = useState<ComponentStatus[]>([])
  const [filePath, setFilePath] = useState('')
  const [fileName, setFileName] = useState('')
  const [jobId, setJobId] = useState('')
  const [stage, setStage] = useState('')
  const [stageMessage, setStageMessage] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [progressInfo, setProgressInfo] = useState('')
  const [components, setComponents] = useState<ComponentInfo[]>([])
  const [confirmMessage, setConfirmMessage] = useState('')
  const [result, setResult] = useState<ResultMeta | null>(null)
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [toast, setToast] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [modal, setModal] = useState<{ message: string; confirmLabel?: string; onConfirm: () => void } | null>(null)
  const dragDepthRef = useRef(0)

  const jobRef = useRef<{ cancel: () => void } | null>(null)
  const startRef = useRef(0)
  const lastStageRef = useRef('')
  const filePathRef = useRef('')
  const toastTimer = useRef<number | null>(null)

  const showToast = (text: string) => {
    setToast(text)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2600)
  }

  const refreshHistory = () => {
    try {
      const list = window.services.anydoc.getHistory()
      setHistoryItems(Array.isArray(list) ? list : [])
    } catch {
      setHistoryItems([])
    }
  }

  const refreshComponents = () => {
    window.services.anydoc
      .getComponents()
      .then((list) => setComponentStatus(Array.isArray(list) ? list : []))
      .catch(() => setComponentStatus([]))
  }

  const resetRun = () => {
    setStage('')
    setStageMessage('')
    setProgress(null)
    setProgressInfo('')
    setComponents([])
    setConfirmMessage('')
    setError(null)
    setResult(null)
    lastStageRef.current = ''
  }

  const handleEvent = (ev: any) => {
    if (!ev || typeof ev !== 'object') return
    switch (ev.type) {
      case 'stage': {
        setPhase('running')
        setStage(ev.stage || '')
        setStageMessage(ev.message || STAGE_LABELS[ev.stage] || '处理中…')
        if (ev.stage !== lastStageRef.current) {
          lastStageRef.current = ev.stage
          setProgress(null)
          setProgressInfo('')
        }
        break
      }
      case 'progress': {
        setPhase('running')
        if (typeof ev.ratio === 'number') setProgress(Math.max(0, Math.min(1, ev.ratio)))
        if (ev.message) setStageMessage(ev.message)
        if (typeof ev.received === 'number' && typeof ev.total === 'number') {
          setProgressInfo(`${formatMB(ev.received)} / ${formatMB(ev.total)}`)
        }
        if (ev.stage) setStage(ev.stage)
        break
      }
      case 'need-component': {
        setPhase('need-download')
        setComponents(ev.components || [])
        break
      }
      case 'need-confirm': {
        setPhase('need-confirm')
        setConfirmMessage(ev.message || '是否继续？')
        break
      }
      case 'done': {
        setPhase('done')
        setResult(ev.result)
        setProgress(null)
        setProgressInfo('')
        setComponents([])
        setError(null)
        jobRef.current = null
        refreshHistory()
        break
      }
      case 'error': {
        if (ev.code === 'CANCELLED') {
          setPhase('idle')
          resetRun()
          setFileName('')
          setFilePath('')
          filePathRef.current = ''
          setJobId('')
        } else {
          setPhase('error')
          setError({ code: ev.code, message: ev.message || '处理失败' })
        }
        setProgress(null)
        setProgressInfo('')
        setComponents([])
        jobRef.current = null
        break
      }
      default:
        break
    }
  }

  const applySnapshot = (snap: any) => {
    if (!snap || snap.status === 'idle' || !snap.jobId) return
    setFileName(snap.fileName || baseName(snap.filePath || ''))
    setFilePath(snap.filePath || '')
    filePathRef.current = snap.filePath || ''
    setJobId(snap.jobId)
    startRef.current = typeof snap.startedAt === 'number' ? snap.startedAt : Date.now()
    const ev = snap.lastEvent
    if (ev) handleEvent(ev)
    if (snap.status === 'done' && snap.result) {
      setPhase('done')
      setResult(snap.result)
    } else if (snap.status === 'error' && snap.error) {
      setPhase('error')
      setError(snap.error)
    }
  }

  const startExtract = (path: string, force = false) => {
    resetRun()
    setPhase('running')
    setFilePath(path)
    filePathRef.current = path
    setFileName(baseName(path))
    setStage('route')
    setStageMessage('正在识别文件类型…')
    lastStageRef.current = 'route'
    startRef.current = Date.now()
    setElapsed(0)
    const job = window.services.anydoc.extract(path, { onEvent: handleEvent, force })
    jobRef.current = job
    setJobId(job.jobId)
  }

  const startImage = (dataUrl: string) => {
    resetRun()
    setPhase('running')
    setFileName('剪贴板图片')
    setFilePath('')
    filePathRef.current = ''
    setStage('route')
    setStageMessage('正在处理剪贴板图片…')
    startRef.current = Date.now()
    setElapsed(0)
    const job = window.services.anydoc.extractImageDataUrl(dataUrl, { onEvent: handleEvent })
    jobRef.current = job
    setJobId(job.jobId)
  }

  // 挂载时恢复后台仍在进行/刚完成的任务，并读取历史
  useEffect(() => {
    applySnapshot(window.services.anydoc.getJobState(handleEvent))
    refreshHistory()
  }, [])

  // 进入方式：拖入文件 / 剪贴板图片 / 指令
  useEffect(() => {
    if (!enterAction) return
    if (enterAction.type === 'files' && enterAction.payload?.[0]?.path) {
      startExtract(enterAction.payload[0].path)
    } else if (enterAction.type === 'img' && typeof enterAction.payload === 'string') {
      startImage(enterAction.payload)
    } else {
      applySnapshot(window.services.anydoc.getJobState(handleEvent))
    }
  }, [enterAction])

  // 回到空态时刷新组件状态
  useEffect(() => {
    if (phase === 'idle') refreshComponents()
  }, [phase])

  // 运行中计时
  useEffect(() => {
    if (phase !== 'running' && phase !== 'need-download' && phase !== 'need-confirm') return
    const timer = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - startRef.current) / 1000))
    }, 500)
    return () => window.clearInterval(timer)
  }, [phase])

  const chooseFile = () => {
    const file = window.services.anydoc.chooseFile()
    if (file) startExtract(file)
  }

  // 阻止拖入文件时 Electron 默认打开文件（页面被导航走），并处理第一层文件
  useEffect(() => {
    const preventDefault = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault()
    }
    window.addEventListener('dragover', preventDefault)
    window.addEventListener('drop', preventDefault)
    return () => {
      window.removeEventListener('dragover', preventDefault)
      window.removeEventListener('drop', preventDefault)
    }
  }, [])

  const hasDraggedFiles = (e: React.DragEvent) =>
    Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'))

  const handleDragEnter = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    dragDepthRef.current += 1
    setDragOver(true)
  }

  const handleDragOver = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    if (!dragOver) setDragOver(true)
  }

  const handleDragLeave = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }

  const handleDrop = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setDragOver(false)
    const files = Array.from(e.dataTransfer?.files || [])
    if (files.length === 0) return
    const raw = files[0] as File & { path?: string }
    // ZTools 宿主提供了 ztools.getPathForFile（内部走 Electron webUtils），优先用它；
    // 再回退到 preload 暴露的方法和旧版 File.path。
    let path = ''
    try {
      const zt = (window as any).ztools
      if (zt && typeof zt.getPathForFile === 'function') path = zt.getPathForFile(raw) || ''
    } catch {
      /* 回退 */
    }
    if (!path && window.services.anydoc.getPathForFile) {
      path = window.services.anydoc.getPathForFile(raw) || ''
    }
    if (!path && typeof raw.path === 'string') path = raw.path
    if (!path) {
      showToast('无法获取拖入文件的路径，请点击选择文件')
      return
    }
    startExtract(path)
  }

  const cancel = () => {
    if (jobId) window.services.anydoc.cancel(jobId)
    else if (jobRef.current) jobRef.current.cancel()
  }

  const confirm = (ok: boolean) => {
    if (jobId) window.services.anydoc.confirm(jobId, ok)
  }

  const copyText = () => {
    if (!result) return
    const res = window.services.anydoc.copyResult(result.resultId)
    showToast(res.ok ? '已复制到剪贴板' : res.error || '复制失败')
  }

  const saveText = () => {
    if (!result) return
    const stem = (fileName || 'extract').replace(/\.[^.]+$/, '') || 'extract'
    const ext = result.format === 'markdown' ? 'md' : 'txt'
    const res = window.services.anydoc.saveResult(result.resultId, `${stem}.${ext}`)
    if (res.ok) showToast('已保存')
    else if (!res.canceled) showToast(res.error || '保存失败')
  }

  const openHistoryItem = (id: string) => {
    const res = window.services.anydoc.openHistory(id)
    if (!res.ok) {
      showToast(res.error || '打开历史记录失败')
      refreshHistory()
      return
    }
    resetRun()
    setPhase('done')
    setResult(res.result)
    setFileName(res.fileName || baseName(res.filePath || ''))
    setFilePath(res.filePath || '')
    filePathRef.current = res.filePath || ''
    setJobId(res.jobId)
    jobRef.current = null
    setHistoryOpen(false)
    refreshHistory()
  }

  const removeHistoryItem = (id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      const list = window.services.anydoc.removeHistory(id)
      setHistoryItems(Array.isArray(list) ? list : [])
    } catch {
      refreshHistory()
    }
  }

  const clearHistory = () => {
    setModal({
      message: '确定清空全部解析历史吗？',
      onConfirm: () => {
        try {
          const list = window.services.anydoc.clearHistory()
          setHistoryItems(Array.isArray(list) ? list : [])
          showToast('历史已清空')
        } catch (err: any) {
          showToast(`清空失败：${err.message || err}`)
        }
      }
    })
  }

  const clearComponents = () => {
    setModal({
      message: '确定清除已下载的识别组件吗？下次处理图片或音视频时需要重新下载。',
      onConfirm: async () => {
        try {
          const list = await window.services.anydoc.removeComponents()
          setComponentStatus(Array.isArray(list) ? list : [])
          showToast('已清除下载的组件')
        } catch (err: any) {
          showToast(`清除失败：${err.message || err}`)
        }
      }
    })
  }

  // Esc 关闭应用内弹窗
  useEffect(() => {
    if (!modal) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModal(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [modal])

  const hasFile = Boolean(fileName) && phase !== 'idle'
  const totalDownload = components.reduce((sum, c) => sum + c.bytes, 0)
  const installedComponents = componentStatus.filter((c) => c.installed)
  const installedBytes = installedComponents.reduce((sum, c) => sum + c.installedBytes, 0)

  return (
    <div
      className={`anydoc${dragOver ? ' anydoc-dragover' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 上方：上传内容 */}
      <section className="anydoc-upload">
        {!hasFile ? (
          <div
            className="anydoc-drop"
            role="button"
            tabIndex={0}
            onClick={chooseFile}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                chooseFile()
              }
            }}
            title="选择文件"
          >
            <div className="anydoc-drop-icon">＋</div>
            <div className="anydoc-drop-title">点击选择文件，或把文件拖到 ZTools 窗口</div>
            <div className="anydoc-drop-sub">文档 · 截图 · 音频 · 视频 · 文本，自动识别文字</div>
          </div>
        ) : (
          <div className="anydoc-card">
            <div className="anydoc-card-head">
              <div className="anydoc-file" title={filePath || fileName}>
                {fileName}
              </div>
              <div className="anydoc-card-actions">
                {phase === 'done' && filePath && (
                  <button className="anydoc-btn small" onClick={() => startExtract(filePath, true)}>
                    重新解析
                  </button>
                )}
                <button className="anydoc-btn small" onClick={chooseFile}>
                  更换文件
                </button>
              </div>
            </div>

            {phase === 'running' && (
              <>
                <div className="anydoc-stage">
                  <span className="anydoc-stage-name">{STAGE_LABELS[stage] || '处理中'}</span>
                  <span className="anydoc-stage-msg">{stageMessage}</span>
                </div>
                <div className="anydoc-progress">
                  <div
                    className={`anydoc-progress-bar ${progress == null ? 'indeterminate' : ''}`}
                    style={progress == null ? undefined : { width: `${Math.round(progress * 100)}%` }}
                  />
                </div>
                <div className="anydoc-meta">
                  <span>{progressInfo}</span>
                  <span>已用 {elapsed} 秒</span>
                </div>
                <div className="anydoc-actions">
                  <button className="anydoc-btn" onClick={cancel}>
                    取消
                  </button>
                </div>
              </>
            )}

            {phase === 'need-download' && (
              <>
                <div className="anydoc-note strong">需要下载本地识别组件</div>
                <ul className="anydoc-components">
                  {components.map((c) => (
                    <li key={c.id}>
                      <span>{c.label}</span>
                      <span className="anydoc-size">{formatMB(c.bytes)}</span>
                    </li>
                  ))}
                </ul>
                <div className="anydoc-note">
                  共 {formatMB(totalDownload)}，仅首次使用需要下载，下载完成后可离线使用。
                </div>
                <div className="anydoc-actions">
                  <button className="anydoc-btn primary" onClick={() => confirm(true)}>
                    立即下载
                  </button>
                  <button className="anydoc-btn" onClick={() => confirm(false)}>
                    取消
                  </button>
                </div>
              </>
            )}

            {phase === 'need-confirm' && (
              <>
                <div className="anydoc-note strong">{confirmMessage}</div>
                <div className="anydoc-actions">
                  <button className="anydoc-btn primary" onClick={() => confirm(true)}>
                    继续
                  </button>
                  <button className="anydoc-btn" onClick={() => confirm(false)}>
                    取消
                  </button>
                </div>
              </>
            )}

            {phase === 'done' && result && (
              <div className="anydoc-tags">
                <span className="anydoc-tag">{ENGINE_LABELS[result.engine] || result.engine}</span>
                <span className="anydoc-tag">{result.totalChars.toLocaleString()} 字符</span>
                <span className="anydoc-tag">{formatDuration(result.durationMs)}</span>
              </div>
            )}

            {phase === 'error' && error && (
              <div className="anydoc-error-inline">
                <span className="anydoc-error-msg">{error.message}</span>
                <div className="anydoc-actions">
                  <button
                    className="anydoc-btn primary small"
                    onClick={() => (filePathRef.current ? startExtract(filePathRef.current, true) : chooseFile())}
                  >
                    重试
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 下方：解析结果 */}
      <section className="anydoc-result-pane">
        {phase === 'done' && result ? (
          <div className="anydoc-result">
            {result.warnings && result.warnings.length > 0 && (
              <div className="anydoc-warnings">
                {result.warnings.map((w, i) => (
                  <div key={i}>· {w}</div>
                ))}
              </div>
            )}
            {result.totalChars === 0 || !result.preview.trim() ? (
              <div className="anydoc-preview anydoc-preview-empty">没有提取到文字内容。</div>
            ) : (
              <pre className="anydoc-preview">{result.preview}</pre>
            )}
            {result.truncatedForPreview && (
              <div className="anydoc-note">内容较长，仅预览前 200,000 字符；复制和保存的是完整内容。</div>
            )}
            <div className="anydoc-actions result-actions">
              <button className="anydoc-btn primary" onClick={copyText} disabled={result.totalChars === 0}>
                复制文本
              </button>
              <button className="anydoc-btn" onClick={saveText} disabled={result.totalChars === 0}>
                保存为 {result.format === 'markdown' ? '.md' : '.txt'}
              </button>
            </div>
          </div>
        ) : phase === 'error' && error ? (
          <div className="anydoc-placeholder">
            <div>解析未成功，没有可显示的结果</div>
          </div>
        ) : phase === 'idle' || !hasFile ? (
          <div className="anydoc-placeholder">
            <div>解析结果会显示在这里</div>
            {installedComponents.length > 0 && (
              <div className="anydoc-manage">
                <span>
                  已下载识别组件 {formatMB(installedBytes)}（{installedComponents.map((c) => c.label).join('、')}）
                </span>
                <button className="anydoc-link" onClick={clearComponents}>
                  清除
                </button>
              </div>
            )}
          </div>
        ) : phase === 'running' ? (
          <div className="anydoc-placeholder">正在解析，完成后在这里显示结果…</div>
        ) : (
          <div className="anydoc-placeholder">等待确认后继续…</div>
        )}
      </section>

      {/* 右下角：解析历史 */}
      <button
        className="anydoc-history-fab"
        onClick={() => {
          const next = !historyOpen
          setHistoryOpen(next)
          if (next) refreshHistory()
        }}
        title="解析历史"
      >
        历史{historyItems.length > 0 ? ` ${historyItems.length}` : ''}
      </button>

      {historyOpen && (
        <div className="anydoc-history-panel">
          <div className="anydoc-history-head">
            <span>解析历史</span>
            <div className="anydoc-history-head-actions">
              <button className="anydoc-link" onClick={clearHistory} disabled={historyItems.length === 0}>
                清空
              </button>
              <button className="anydoc-link" onClick={() => setHistoryOpen(false)}>
                关闭
              </button>
            </div>
          </div>
          {historyItems.length === 0 ? (
            <div className="anydoc-history-empty">暂无解析历史（保留最近 50 条）</div>
          ) : (
            <ul className="anydoc-history-list">
              {historyItems.map((it) => (
                <li
                  key={it.id}
                  className={`anydoc-history-item ${result?.resultId === it.id ? 'active' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => openHistoryItem(it.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      openHistoryItem(it.id)
                    }
                  }}
                >
                  <div className="anydoc-history-name" title={it.filePath || it.fileName}>
                    {it.fileName}
                  </div>
                  <div className="anydoc-history-meta">
                    <span>{ENGINE_LABELS[it.engine] || it.engine}</span>
                    <span>{it.totalChars.toLocaleString()} 字</span>
                    <span>{formatTime(it.createdAt)}</span>
                  </div>
                  <button className="anydoc-history-del" onClick={(e) => removeHistoryItem(it.id, e)} title="删除">
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {dragOver && (
        <div className="anydoc-drop-overlay">
          <div>松开鼠标，提取文件文本</div>
        </div>
      )}

      {modal && (
        <div className="anydoc-modal-backdrop" onClick={() => setModal(null)}>
          <div
            className="anydoc-modal"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="anydoc-modal-message">{modal.message}</div>
            <div className="anydoc-modal-actions">
              <button className="anydoc-btn" onClick={() => setModal(null)} autoFocus>
                取消
              </button>
              <button
                className="anydoc-btn primary"
                onClick={() => {
                  const cb = modal.onConfirm
                  setModal(null)
                  cb()
                }}
              >
                {modal.confirmLabel || '确定'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="anydoc-toast">{toast}</div>}
    </div>
  )
}
