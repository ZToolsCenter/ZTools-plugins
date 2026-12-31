import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getApi } from '../lib/api'
import type { LogFilterOptions, LogListResponse, Provider, RequestLog } from '../lib/types'
import {
  cx,
  errorClassLabel,
  fmtFullTime,
  fmtMs,
  fmtNumber,
  fmtTime,
  fmtTokens,
  fmtTps,
  statusLabel,
  truncate,
} from '../lib/format'
import { Badge, Button, Card, ConfirmDialog, CopyButton, EmptyState, ErrorBanner, Field, IconButton, Input, Modal, Select, Spinner, useToast } from '../components/ui'
import { Icon } from '../components/Icon'

interface LogsProps {
  refreshKey: number
  onChanged: () => void
}

const PAGE_SIZES = [25, 50, 100, 200]

function prettyPreview(raw: string | null | undefined): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  try {
    const parsed = JSON.parse(trimmed)
    return JSON.stringify(parsed, null, 2)
  } catch {
    return trimmed
  }
}

export default function Logs({ refreshKey, onChanged }: LogsProps) {
  const api = getApi()
  const { notify } = useToast()
  const [data, setData] = useState<LogListResponse | null>(null)
  const [options, setOptions] = useState<LogFilterOptions>({ models: [], providers: [], statuses: [], errorClasses: [] })
  const [providers, setProviders] = useState<Provider[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [model, setModel] = useState('')
  const [providerId, setProviderId] = useState('')
  const [status, setStatus] = useState('')
  const [errorClass, setErrorClass] = useState('')
  const [qInput, setQInput] = useState('')
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const [limit, setLimit] = useState(50)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [selected, setSelected] = useState<RequestLog | null>(null)
  const [clearOpen, setClearOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  const pollRef = useRef(false)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQ(qInput.trim())
      setOffset(0)
    }, 350)
    return () => window.clearTimeout(timer)
  }, [qInput])

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      try {
        const filter = {
          model: model || undefined,
          providerId: providerId || undefined,
          status: status || undefined,
          errorClass: errorClass || undefined,
          q: q || undefined,
          limit,
          offset,
        }
        const [res, opts, provs] = await Promise.all([
          api.listLogs(filter),
          api.getLogFilterOptions(),
          api.listProviders(),
        ])
        setData(res)
        setOptions(opts)
        setProviders(provs)
        setError(null)
      } catch (err: any) {
        if (!silent) setError(err?.message || '加载日志失败')
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [api, model, providerId, status, errorClass, q, limit, offset]
  )

  useEffect(() => {
    load(false)
  }, [load, refreshKey])

  useEffect(() => {
    if (!autoRefresh) return
    const timer = window.setInterval(async () => {
      if (pollRef.current) return
      pollRef.current = true
      await load(true)
      pollRef.current = false
    }, 3000)
    return () => window.clearInterval(timer)
  }, [autoRefresh, load])

  const providerNameById = useMemo(() => new Map(providers.map((p) => [p.id, p.name])), [providers])

  const resetFilters = () => {
    setModel('')
    setProviderId('')
    setStatus('')
    setErrorClass('')
    setQInput('')
    setQ('')
    setOffset(0)
  }

  const hasFilter = !!(model || providerId || status || errorClass || qInput)

  const confirmClear = async () => {
    setClearing(true)
    try {
      await api.clearLogs()
      notify('请求日志已清空', 'success')
      setClearOpen(false)
      setOffset(0)
      await load()
      onChanged()
    } catch (err: any) {
      notify(err?.message || '清空失败', 'error')
    } finally {
      setClearing(false)
    }
  }

  const total = data?.total || 0
  const page = Math.floor(offset / limit) + 1
  const totalPages = Math.max(1, Math.ceil(total / limit))

  return (
    <div className="gw-stack">
      <div className="gw-page-head">
        <div>
          <h1>请求日志</h1>
          <p>请求链路、耗时与 Token 用量记录</p>
        </div>
        <div className="gw-row">
          <label className="gw-checkline">
            <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
            <span>自动刷新</span>
          </label>
          <Button icon="refresh" size="sm" onClick={() => load(false)}>
            刷新
          </Button>
          <Button icon="trash" variant="ghost" size="sm" onClick={() => setClearOpen(true)} disabled={total === 0}>
            清空日志
          </Button>
        </div>
      </div>

      <Card padded={false}>
        <div className="gw-filter-bar">
          <div className="gw-filter-search">
            <Icon name="search" size={15} />
            <input
              value={qInput}
              placeholder="搜索请求 ID / 模型 / 服务商 / 错误信息"
              onChange={(e) => {
                setQInput(e.target.value)
                setOffset(0)
              }}
            />
          </div>
          <Select
            value={model}
            onChange={(e) => {
              setModel(e.target.value)
              setOffset(0)
            }}
            aria-label="虚拟模型筛选"
          >
            <option value="">全部模型</option>
            {options.models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Select>
          <Select
            value={providerId}
            onChange={(e) => {
              setProviderId(e.target.value)
              setOffset(0)
            }}
            aria-label="服务商筛选"
          >
            <option value="">全部服务商</option>
            {options.providers.map((p) => (
              <option key={p} value={p}>
                {providerNameById.get(p) || p}
              </option>
            ))}
          </Select>
          <Select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value)
              setOffset(0)
            }}
            aria-label="状态筛选"
          >
            <option value="">全部状态</option>
            <option value="success">成功</option>
            <option value="error">失败</option>
            <option value="cancelled">已取消</option>
          </Select>
          <Select
            value={errorClass}
            onChange={(e) => {
              setErrorClass(e.target.value)
              setOffset(0)
            }}
            aria-label="错误类型筛选"
          >
            <option value="">全部错误类型</option>
            {options.errorClasses.map((c) => (
              <option key={c} value={c}>
                {errorClassLabel(c)}
              </option>
            ))}
          </Select>
          {hasFilter && (
            <Button size="sm" variant="ghost" icon="x" onClick={resetFilters}>
              清除筛选
            </Button>
          )}
        </div>

        {error ? (
          <div className="gw-card__pad">
            <ErrorBanner message={error} onRetry={() => load(false)} />
          </div>
        ) : loading && !data ? (
          <div className="gw-loading">
            <Spinner size={22} />
            <span>正在加载日志…</span>
          </div>
        ) : !data || data.entries.length === 0 ? (
          <div className="gw-card__pad">
            <EmptyState
              icon="fileText"
              title={hasFilter ? '没有符合筛选条件的请求' : '暂无请求日志'}
              description={hasFilter ? '调整或清除筛选条件' : '发起请求后这里会实时显示记录'}
              action={hasFilter ? <Button size="sm" onClick={resetFilters}>清除筛选</Button> : undefined}
            />
          </div>
        ) : (
          <>
            <div className="gw-table-wrap gw-table-wrap--borderless">
              <table className="gw-table gw-table--clickable gw-log-table">
                <thead>
                  <tr>
                    <th style={{ width: 132 }}>时间</th>
                    <th style={{ width: 74 }}>状态</th>
                    <th>虚拟模型</th>
                    <th>上游目标</th>
                    <th className="gw-col-wide" style={{ width: 104 }}>协议</th>
                    <th style={{ width: 94 }}>延迟</th>
                    <th style={{ width: 96 }}>Tokens</th>
                    <th style={{ width: 78 }}>尝试</th>
                    <th className="gw-col-wide" style={{ width: 96 }}>API Key</th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((log) => (
                    <tr key={log.requestId} onClick={() => setSelected(log)}>
                      <td className="gw-mono gw-nowrap" title={fmtFullTime(log.ts)}>
                        {fmtTime(log.ts)}
                      </td>
                      <td>
                        <Badge tone={log.status === 'success' ? 'success' : log.status === 'cancelled' ? 'neutral' : 'danger'}>
                          {statusLabel(log.status)}
                        </Badge>
                      </td>
                      <td>
                        <div className="gw-cell-stack">
                          <span className="gw-mono gw-strong" title={log.virtualModel || ''}>
                            {log.virtualModel || '—'}
                          </span>
                          {log.errorClass && <span className="gw-muted">{errorClassLabel(log.errorClass)}</span>}
                        </div>
                      </td>
                      <td>
                        {log.resolvedProvider ? (
                          <div className="gw-cell-stack">
                            <span title={log.resolvedProviderName || log.resolvedProvider || ''}>
                              {log.resolvedProviderName || providerNameById.get(log.resolvedProvider) || log.resolvedProvider}
                            </span>
                            <span className="gw-muted gw-mono" title={log.resolvedModel || ''}>
                              {log.resolvedModel || ''}
                            </span>
                          </div>
                        ) : (
                          <span className="gw-muted">—</span>
                        )}
                      </td>
                      <td className="gw-col-wide">
                        <span className="gw-proto-flow">
                          <Badge tone="neutral">{log.ingressProtocol}</Badge>
                          {log.egressProtocol && (
                            <>
                              <Icon name="chevronRight" size={12} />
                              <Badge tone={log.egressProtocol === log.ingressProtocol ? 'neutral' : 'accent'}>{log.egressProtocol}</Badge>
                            </>
                          )}
                        </span>
                      </td>
                      <td>
                        <div className="gw-cell-stack">
                          <span>{fmtMs(log.totalLatencyMs)}</span>
                          <span className="gw-muted">{log.ttfbMs != null ? `首字 ${fmtMs(log.ttfbMs)}` : '—'}</span>
                        </div>
                      </td>
                      <td>
                        {log.totalTokens > 0 ? (
                          <div className="gw-cell-stack">
                            <span>{fmtTokens(log.totalTokens)}</span>
                            <span className="gw-muted">
                              {fmtTokens(log.promptTokens)} + {fmtTokens(log.completionTokens)}
                            </span>
                          </div>
                        ) : (
                          <span className="gw-muted">—</span>
                        )}
                      </td>
                      <td>
                        {log.attempts.length > 1 ? (
                          <Badge tone="warning" title="该请求发生了故障转移">
                            {log.attempts.length} · 转移
                          </Badge>
                        ) : (
                          <span className="gw-muted">{log.attempts.length || '—'}</span>
                        )}
                      </td>
                      <td className="gw-col-wide">{log.apiKeyName ? <span title={log.apiKeyId || ''}>{log.apiKeyName}</span> : <span className="gw-muted">匿名</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="gw-pagination">
              <span className="gw-muted">
                共 {fmtNumber(total)} 条 · 第 {page} / {totalPages} 页
              </span>
              <div className="gw-row">
                <Select
                  value={String(limit)}
                  onChange={(e) => {
                    setLimit(Number(e.target.value))
                    setOffset(0)
                  }}
                  style={{ width: 104, height: 30 }}
                  aria-label="每页条数"
                >
                  {PAGE_SIZES.map((n) => (
                    <option key={n} value={n}>
                      {n} 条/页
                    </option>
                  ))}
                </Select>
                <Button size="sm" variant="ghost" disabled={offset <= 0} onClick={() => setOffset(Math.max(0, offset - limit))}>
                  上一页
                </Button>
                <Button size="sm" variant="ghost" disabled={offset + limit >= total} onClick={() => setOffset(offset + limit)}>
                  下一页
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      <Modal
        open={!!selected}
        title={selected ? `请求详情 · ${selected.virtualModel || '未知模型'}` : '请求详情'}
        subtitle={selected ? `${fmtFullTime(selected.ts)} · ${selected.requestId}` : ''}
        onClose={() => setSelected(null)}
        width={820}
        footer={
          <>
            {selected && <CopyButton text={JSON.stringify(selected, null, 2)} label="复制 JSON" />}
            <Button variant="primary" onClick={() => setSelected(null)}>
              关闭
            </Button>
          </>
        }
      >
        {selected && <LogDetail log={selected} providerNameById={providerNameById} />}
      </Modal>

      <ConfirmDialog
        open={clearOpen}
        title="清空所有请求日志？"
        message="清空后无法恢复请求详情；统计汇总（聚合指标）保持不变。"
        confirmLabel="清空日志"
        danger
        loading={clearing}
        onCancel={() => !clearing && setClearOpen(false)}
        onConfirm={confirmClear}
      />
    </div>
  )
}

function LogDetail({ log, providerNameById }: { log: RequestLog; providerNameById: Map<string, string> }) {
  const reqPreview = prettyPreview(log.requestPreview)
  const resPreview = prettyPreview(log.responsePreview)
  const headersPreview =
    log.requestHeaders && Object.keys(log.requestHeaders).length > 0
      ? JSON.stringify(log.requestHeaders, null, 2)
      : ''
  return (
    <div className="gw-stack-sm">
      <div className="gw-detail-head">
        <Badge tone={log.status === 'success' ? 'success' : log.status === 'cancelled' ? 'neutral' : 'danger'}>
          {statusLabel(log.status)}
        </Badge>
        {log.httpStatus != null && <Badge tone={log.status === 'success' ? 'success' : 'danger'}>HTTP {log.httpStatus}</Badge>}
        {log.errorClass && <Badge tone="danger">{errorClassLabel(log.errorClass)}</Badge>}
        {log.stream && <Badge tone="info">流式</Badge>}
        {log.attempts.length > 1 && <Badge tone="warning">故障转移 {log.attempts.length - 1} 次</Badge>}
      </div>
      {log.errorMessage && (
        <div className="gw-alert gw-alert--danger">
          <span className="gw-alert__text">
            {log.errorSource === 'upstream' ? '上游错误：' : log.errorSource === 'client' ? '客户端错误：' : '网关错误：'}
            {log.errorMessage}
          </span>
        </div>
      )}
      <div className="gw-detail-grid">
        <DetailItem label="虚拟模型" value={<span className="gw-mono">{log.virtualModel || '—'}</span>} />
        <DetailItem
          label="协议"
          value={
            <span>
              {log.ingressProtocol}
              {log.egressProtocol ? ` → ${log.egressProtocol}` : ''}
            </span>
          }
        />
        <DetailItem
          label="命中上游"
          value={
            log.resolvedProvider ? (
              <span>
                {log.resolvedProviderName || providerNameById.get(log.resolvedProvider) || log.resolvedProvider} / <span className="gw-mono">{log.resolvedModel}</span>
              </span>
            ) : (
              '—'
            )
          }
        />
        <DetailItem label="结束原因" value={log.finishReason || '—'} />
        <DetailItem label="总耗时" value={fmtMs(log.totalLatencyMs)} />
        <DetailItem label="上游耗时" value={fmtMs(log.upstreamLatencyMs)} />
        <DetailItem label="首字延迟 (TTFB)" value={log.ttfbMs != null ? fmtMs(log.ttfbMs) : '—'} />
        <DetailItem label="吞吐" value={fmtTps(log.throughputTps)} />
        <DetailItem
          label="Tokens（输入 / 输出 / 合计）"
          value={`${fmtTokens(log.promptTokens)} / ${fmtTokens(log.completionTokens)} / ${fmtTokens(log.totalTokens)}`}
        />
        <DetailItem
          label="缓存 / 推理 Tokens"
          value={`${fmtTokens(log.cacheReadTokens + log.cacheWriteTokens)} / ${fmtTokens(log.reasoningTokens)}`}
        />
        <DetailItem label="API Key" value={log.apiKeyName || '匿名'} />
        <DetailItem label="客户端 IP" value={log.clientIp || '—'} />
        <DetailItem label="User-Agent" value={<span title={log.userAgent || ''}>{truncate(log.userAgent || '—', 48)}</span>} />
        <DetailItem
          label="Session ID"
          value={log.sessionId ? <span className="gw-mono" title={log.sessionId}>{log.sessionId}</span> : '—'}
        />
        <DetailItem label="Request ID" value={<span className="gw-mono">{log.requestId}</span>} />
      </div>

      <div>
        <h3 className="gw-detail-section-title">尝试链路（{log.attempts.length}）</h3>
        {log.attempts.length === 0 ? (
          <p className="gw-muted">请求未到达任何上游目标。</p>
        ) : (
          <div className="gw-table-wrap">
            <table className="gw-table gw-table--compact">
              <thead>
                <tr>
                  <th>#</th>
                  <th>服务商</th>
                  <th>上游模型</th>
                  <th>协议</th>
                  <th>HTTP</th>
                  <th>结果</th>
                  <th>耗时</th>
                  <th>错误类型</th>
                  <th>错误信息</th>
                </tr>
              </thead>
              <tbody>
                {log.attempts.map((a, i) => (
                  <tr key={i} className={cx(a.ok && 'gw-attempt-ok')}>
                    <td>{i + 1}</td>
                    <td>{a.providerName || providerNameById.get(a.providerId) || a.providerId}</td>
                    <td className="gw-mono">{a.modelId}</td>
                    <td>{a.protocol || '—'}</td>
                    <td>{a.httpStatus != null ? a.httpStatus : '—'}</td>
                    <td>
                      <Badge tone={a.ok ? 'success' : a.errorClass === 'capability_mismatch' ? 'neutral' : 'danger'}>
                        {a.ok ? (a.resolved ? '命中' : '成功') : a.errorClass === 'capability_mismatch' ? '跳过' : '失败'}
                      </Badge>
                    </td>
                    <td>{fmtMs(a.latencyMs)}</td>
                    <td>{a.errorClass ? errorClassLabel(a.errorClass) : '—'}</td>
                    <td className="gw-muted" title={a.errorMessage || ''}>
                      {truncate(a.errorMessage || '—', 60)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(headersPreview || reqPreview || resPreview) && (
        <div className="gw-preview-grid">
          {headersPreview && (
            <div className="gw-preview-block gw-preview-block--full">
              <div className="gw-row-between">
                <h3 className="gw-detail-section-title">请求头（已脱敏）</h3>
                <IconButton icon="copy" label="复制请求头" onClick={() => navigator.clipboard?.writeText(headersPreview)} />
              </div>
              <pre>{headersPreview}</pre>
            </div>
          )}
          {reqPreview && (
            <div className="gw-preview-block">
              <div className="gw-row-between">
                <h3 className="gw-detail-section-title">请求预览（已脱敏，截断）</h3>
                <IconButton icon="copy" label="复制请求预览" onClick={() => navigator.clipboard?.writeText(reqPreview)} />
              </div>
              <pre>{reqPreview}</pre>
            </div>
          )}
          {resPreview && (
            <div className="gw-preview-block">
              <div className="gw-row-between">
                <h3 className="gw-detail-section-title">响应预览</h3>
                <IconButton icon="copy" label="复制响应预览" onClick={() => navigator.clipboard?.writeText(resPreview)} />
              </div>
              <pre>{resPreview}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function DetailItem({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="gw-detail-item">
      <span className="gw-detail-item__label">{label}</span>
      <span className="gw-detail-item__value">{value}</span>
    </div>
  )
}
