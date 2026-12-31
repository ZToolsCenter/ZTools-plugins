import { useCallback, useEffect, useMemo, useState } from 'react'
import { DEFAULT_GATEWAY_PORT, getApi } from '../lib/api'
import type { GatewayStatus, RoutingStrategy, Settings } from '../lib/types'
import { cx, STRATEGY_LABELS } from '../lib/format'
import { Badge, Button, Card, ConfirmDialog, CopyButton, ErrorBanner, Field, Input, Modal, Select, Spinner, Switch, Textarea, useToast } from '../components/ui'

interface SettingsProps {
  status: GatewayStatus | null
  refreshKey: number
  onChanged: () => void
}

interface SettingsForm {
  host: string
  port: string
  autoStart: boolean
  requireApiKey: boolean
  defaultStrategy: RoutingStrategy
  requestTimeoutMs: string
  requestDeadlineMs: string
  streamIdleTimeoutMs: string
  maxAttempts: string
  maxRequestBodyMb: string
  includeStreamUsage: boolean
  failureThreshold: string
  recoveryTiers: string
  rateLimitCooldownSeconds: string
  authFailureCooldownSeconds: string
  latencyEwmaAlpha: string
  logRetentionDays: string
  maxLogEntries: string
  capturePayloads: boolean
  maxPayloadChars: string
  statsRetentionDays: string
}

function toForm(s: Settings): SettingsForm {
  return {
    host: s.host,
    port: String(s.port),
    autoStart: s.autoStart,
    requireApiKey: s.requireApiKey,
    defaultStrategy: s.defaultStrategy,
    requestTimeoutMs: String(s.requestTimeoutMs),
    requestDeadlineMs: String(s.requestDeadlineMs),
    streamIdleTimeoutMs: String(s.streamIdleTimeoutMs),
    maxAttempts: String(s.maxAttempts),
    maxRequestBodyMb: String(s.maxRequestBodyMb),
    includeStreamUsage: s.includeStreamUsage,
    failureThreshold: String(s.failureThreshold),
    recoveryTiers: s.recoveryTiersSeconds.join(', '),
    rateLimitCooldownSeconds: String(s.rateLimitCooldownSeconds),
    authFailureCooldownSeconds: String(s.authFailureCooldownSeconds),
    latencyEwmaAlpha: String(s.latencyEwmaAlpha),
    logRetentionDays: String(s.logRetentionDays),
    maxLogEntries: String(s.maxLogEntries),
    capturePayloads: s.capturePayloads,
    maxPayloadChars: String(s.maxPayloadChars),
    statsRetentionDays: String(s.statsRetentionDays),
  }
}

function intValue(raw: string, label: string, min: number, max: number): number {
  const n = Number(raw)
  if (raw.trim() === '' || !Number.isFinite(n) || !Number.isInteger(n)) {
    throw new Error(`${label} 需要是整数`)
  }
  if (n < min || n > max) throw new Error(`${label} 需在 ${min} 到 ${max} 之间`)
  return n
}

function floatValue(raw: string, label: string, min: number, max: number): number {
  const n = Number(raw)
  if (raw.trim() === '' || !Number.isFinite(n)) throw new Error(`${label} 需要是数字`)
  if (n < min || n > max) throw new Error(`${label} 需在 ${min} 到 ${max} 之间`)
  return n
}

function parseForm(f: SettingsForm): Settings {
  const tiers = f.recoveryTiers
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
  if (tiers.length === 0 || tiers.some((n) => !Number.isFinite(n) || n < 1 || n > 86400)) {
    throw new Error('恢复窗口阶梯需要是 1 到 86400 之间的正整数序列，例如 60, 180, 600, 1800')
  }
  return {
    host: f.host.trim(),
    port: intValue(f.port, '监听端口', 1, 65535),
    autoStart: f.autoStart,
    requireApiKey: f.requireApiKey,
    defaultStrategy: f.defaultStrategy,
    requestTimeoutMs: intValue(f.requestTimeoutMs, '单次上游超时', 1000, 600000),
    requestDeadlineMs: intValue(f.requestDeadlineMs, '请求总截止时间', 5000, 1800000),
    streamIdleTimeoutMs: intValue(f.streamIdleTimeoutMs, '流式空闲超时', 1000, 3600000),
    maxAttempts: intValue(f.maxAttempts, '最大尝试次数', 1, 16),
    maxRequestBodyMb: intValue(f.maxRequestBodyMb, '最大请求体', 1, 64),
    failureThreshold: intValue(f.failureThreshold, '熔断阈值', 1, 20),
    recoveryTiersSeconds: tiers.slice(0, 6),
    rateLimitCooldownSeconds: intValue(f.rateLimitCooldownSeconds, '限流冷却时间', 1, 3600),
    authFailureCooldownSeconds: intValue(f.authFailureCooldownSeconds, '认证失败冷却时间', 1, 3600),
    latencyEwmaAlpha: floatValue(f.latencyEwmaAlpha, '延迟 EWMA 系数', 0.05, 0.95),
    includeStreamUsage: f.includeStreamUsage,
    logRetentionDays: intValue(f.logRetentionDays, '日志保留天数', 1, 365),
    maxLogEntries: intValue(f.maxLogEntries, '最大日志条数', 50, 10000),
    capturePayloads: f.capturePayloads,
    maxPayloadChars: intValue(f.maxPayloadChars, '预览最大字符数', 200, 20000),
    statsRetentionDays: intValue(f.statsRetentionDays, '统计保留天数', 7, 730),
  }
}

type DangerAction = 'logs' | 'stats' | 'health' | 'all'

export default function SettingsPage({ status, refreshKey, onChanged }: SettingsProps) {
  const api = getApi()
  const { notify } = useToast()
  const [form, setForm] = useState<SettingsForm | null>(null)
  const [savedForm, setSavedForm] = useState<SettingsForm | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [danger, setDanger] = useState<DangerAction | null>(null)
  const [dangerLoading, setDangerLoading] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [includeSecrets, setIncludeSecrets] = useState(false)
  const [exportText, setExportText] = useState('')
  const [exportLoading, setExportLoading] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importMode, setImportMode] = useState<'replace' | 'merge'>('replace')
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const s = await api.getSettings()
      const f = toForm(s)
      setForm(f)
      setSavedForm(f)
      setError(null)
    } catch (err: any) {
      setError(err?.message || '加载设置失败')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    setLoading(true)
    load()
  }, [load, refreshKey])

  const dirty = useMemo(() => {
    if (!form || !savedForm) return false
    return JSON.stringify(form) !== JSON.stringify(savedForm)
  }, [form, savedForm])

  const set = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev))
    setFormError(null)
  }

  const save = async () => {
    if (!form) return
    setFormError(null)
    let payload: Settings
    try {
      payload = parseForm(form)
    } catch (err: any) {
      setFormError(err?.message || '设置格式不正确')
      notify(err?.message || '设置格式不正确', 'error')
      return
    }
    setSaving(true)
    try {
      const updated = await api.updateSettings(payload)
      const next = toForm(updated)
      setForm(next)
      setSavedForm(next)
      const endpointChanged = savedForm && (savedForm.host !== form.host || savedForm.port !== form.port)
      notify(
        endpointChanged && status?.running
          ? '设置已保存，监听地址/端口已变化，正在重启网关'
          : '设置已保存',
        'success'
      )
      onChanged()
    } catch (err: any) {
      setFormError(err?.message || '保存失败')
      notify(err?.message || '保存失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const reset = () => {
    if (savedForm) {
      setForm(savedForm)
      setFormError(null)
    }
  }

  const runDanger = async () => {
    if (!danger) return
    setDangerLoading(true)
    try {
      if (danger === 'logs') {
        await api.clearLogs()
        notify('请求日志已清空', 'success')
      } else if (danger === 'stats') {
        await api.resetStats()
        notify('统计数据已重置', 'success')
      } else if (danger === 'health') {
        await api.resetHealth()
        notify('熔断与健康状态已重置', 'success')
      } else if (danger === 'all') {
        await api.clearData()
        notify('日志、统计与健康状态已清空', 'success')
      }
      setDanger(null)
      onChanged()
    } catch (err: any) {
      notify(err?.message || '操作失败', 'error')
    } finally {
      setDangerLoading(false)
    }
  }

  const openExport = async () => {
    setExportOpen(true)
    setExportLoading(true)
    try {
      setExportText(await api.exportConfig({ includeSecrets }))
    } catch (err: any) {
      notify(err?.message || '导出失败', 'error')
    } finally {
      setExportLoading(false)
    }
  }

  const reloadExport = async (secrets: boolean) => {
    setIncludeSecrets(secrets)
    setExportLoading(true)
    try {
      setExportText(await api.exportConfig({ includeSecrets: secrets }))
    } catch (err: any) {
      notify(err?.message || '导出失败', 'error')
    } finally {
      setExportLoading(false)
    }
  }

  const downloadExport = () => {
    if (!exportText) return
    try {
      const blob = new Blob([exportText], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'lite-llm-gateway-config.json'
      a.click()
      URL.revokeObjectURL(url)
    } catch (err: any) {
      notify('下载失败：' + (err?.message || '请改用复制'), 'error')
    }
  }

  const openImport = () => {
    setImportText('')
    setImportError(null)
    setImportMode('replace')
    setImportOpen(true)
  }

  const onImportFile = (file: File | null) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      setImportText(String(reader.result || ''))
      setImportError(null)
    }
    reader.onerror = () => setImportError('读取文件失败')
    reader.readAsText(file)
  }

  const doImport = async () => {
    setImportError(null)
    if (!importText.trim()) {
      setImportError('请粘贴配置 JSON 或选择一个配置文件')
      return
    }
    setImporting(true)
    try {
      const res = await api.importConfig(importText, { mode: importMode })
      notify(
        `配置导入完成：${res.providers} 个服务商、${res.routes} 条路由${res.skippedApiKeys ? `；已跳过 ${res.skippedApiKeys} 个 API Key（密钥不可导入，请重新创建）` : ''}`,
        'success'
      )
      setImportOpen(false)
      await load()
      onChanged()
    } catch (err: any) {
      setImportError(err?.message || '导入失败')
    } finally {
      setImporting(false)
    }
  }

  const openDataDir = () => {
    if (!status?.dataDir) return
    try {
      const ztools = (window as any).ztools
      if (ztools && typeof ztools.shellOpenPath === 'function') ztools.shellOpenPath(status.dataDir)
      else notify('请手动复制数据目录路径', 'info')
    } catch {
      notify('无法打开数据目录，请手动复制路径', 'error')
    }
  }

  if (error) return <ErrorBanner message={error} onRetry={load} />
  if (loading || !form) {
    return (
      <div className="gw-loading">
        <Spinner size={22} />
        <span>正在加载设置…</span>
      </div>
    )
  }

  const dangerConfig: Record<DangerAction, { title: string; message: string; label: string }> = {
    logs: { title: '清空请求日志？', message: '将删除所有请求明细日志，统计聚合数据保持不变。此操作不可恢复。', label: '清空日志' },
    stats: { title: '重置统计数据？', message: '将删除所有按天汇总的统计指标（模型 / 服务商 / API Key / 目标），不会删除请求日志。', label: '重置统计' },
    health: { title: '重置熔断与健康状态？', message: '将清除所有目标的连续失败计数、冷却与熔断状态以及 EWMA 延迟采样，网关会重新探测上游。', label: '重置健康状态' },
    all: { title: '清空全部运行数据？', message: '将同时删除请求日志、统计数据、健康/熔断状态与分钟级配额计数，但保留服务商、路由、API Key 与设置。', label: '清空运行数据' },
  }

  return (
    <div className="gw-stack">
      <div className="gw-page-head">
        <div>
          <h1>设置</h1>
          <p>监听、超时、熔断、日志与配置管理</p>
        </div>
        <div className="gw-row">
          {dirty && <Badge tone="warning">有未保存的更改</Badge>}
          <Button variant="ghost" onClick={reset} disabled={!dirty || saving}>
            重置
          </Button>
          <Button variant="primary" onClick={save} loading={saving}>
            保存设置
          </Button>
        </div>
      </div>

      {formError && <ErrorBanner message={formError} />}

      <Card title="网关服务" subtitle="修改监听地址或端口会自动重启网关">
        <div className="gw-form-grid">
          <Field label="监听地址（Host）" hint="127.0.0.1 仅本机；0.0.0.0 允许局域网访问">
            <Input className="gw-mono" value={form.host} onChange={(e) => set('host', e.target.value)} placeholder="127.0.0.1" />
          </Field>
          <Field label="监听端口（Port）" hint={`默认 ${DEFAULT_GATEWAY_PORT}${import.meta.env.DEV ? '（开发模式）' : ''}`}>
            <Input type="number" min={1} max={65535} value={form.port} onChange={(e) => set('port', e.target.value)} />
          </Field>
          <Field label="默认路由策略" hint="路由未指定策略时继承">
            <Select value={form.defaultStrategy} onChange={(e) => set('defaultStrategy', e.target.value as RoutingStrategy)}>
              {(['priority', 'weighted', 'cooldown', 'latency'] as RoutingStrategy[]).map((s) => (
                <option key={s} value={s}>
                  {STRATEGY_LABELS[s]}（{s}）
                </option>
              ))}
            </Select>
          </Field>
          <div className="gw-toggle-grid">
            <ToggleRow
              title="插件加载时自动启动网关"
              desc="加载插件时自动启动本地服务"
              checked={form.autoStart}
              onChange={(v) => set('autoStart', v)}
            />
            <ToggleRow
              title="要求客户端 API Key 认证"
              desc="请求必须携带有效 API Key"
              checked={form.requireApiKey}
              onChange={(v) => set('requireApiKey', v)}
            />
          </div>
        </div>
      </Card>

      <Card title="请求与超时" >
        <div className="gw-form-grid">
          <Field label="单次上游超时（ms）" hint="非流式总超时 / 流式首字超时">
            <Input type="number" value={form.requestTimeoutMs} onChange={(e) => set('requestTimeoutMs', e.target.value)} />
          </Field>
          <Field label="请求总截止时间（ms）" hint="含故障转移的总超时">
            <Input type="number" value={form.requestDeadlineMs} onChange={(e) => set('requestDeadlineMs', e.target.value)} />
          </Field>
          <Field label="流式空闲超时（ms）" hint="流式数据块最大间隔">
            <Input type="number" value={form.streamIdleTimeoutMs} onChange={(e) => set('streamIdleTimeoutMs', e.target.value)} />
          </Field>
          <Field label="最大尝试次数" hint="最多尝试的目标数">
            <Input type="number" min={1} max={16} value={form.maxAttempts} onChange={(e) => set('maxAttempts', e.target.value)} />
          </Field>
          <Field label="最大请求体（MB）" hint="超过返回 413">
            <Input type="number" min={1} max={64} value={form.maxRequestBodyMb} onChange={(e) => set('maxRequestBodyMb', e.target.value)} />
          </Field>
          <div className="gw-toggle-grid">
            <ToggleRow
              title="注入 stream_options.include_usage"
              desc="为 OpenAI 兼容流式请求注入 include_usage"
              checked={form.includeStreamUsage}
              onChange={(v) => set('includeStreamUsage', v)}
            />
          </div>
        </div>
      </Card>

      <Card title="故障转移与熔断" subtitle="修改后立即生效">
        <div className="gw-form-grid">
          <Field label="连续失败熔断阈值" hint="连续失败达到次数后熔断">
            <Input type="number" min={1} max={20} value={form.failureThreshold} onChange={(e) => set('failureThreshold', e.target.value)} />
          </Field>
          <Field label="恢复窗口阶梯（秒）" hint="逐级递增的恢复等待秒数，如 60, 180, 600">
            <Input className="gw-mono" value={form.recoveryTiers} onChange={(e) => set('recoveryTiers', e.target.value)} />
          </Field>
          <Field label="429 限流冷却（秒）" hint="优先遵循 Retry-After">
            <Input type="number" min={1} max={3600} value={form.rateLimitCooldownSeconds} onChange={(e) => set('rateLimitCooldownSeconds', e.target.value)} />
          </Field>
          <Field label="认证失败冷却（秒）" hint="401/403 后的冷却时间">
            <Input type="number" min={1} max={3600} value={form.authFailureCooldownSeconds} onChange={(e) => set('authFailureCooldownSeconds', e.target.value)} />
          </Field>
          <Field label="延迟 EWMA 系数 α" hint="0.05–0.95，默认 0.3">
            <Input type="number" min={0.05} max={0.95} step={0.05} value={form.latencyEwmaAlpha} onChange={(e) => set('latencyEwmaAlpha', e.target.value)} />
          </Field>
        </div>
      </Card>

      <Card title="日志与统计" >
        <div className="gw-form-grid">
          <Field label="日志保留天数" hint="1–365 天">
            <Input type="number" min={1} max={365} value={form.logRetentionDays} onChange={(e) => set('logRetentionDays', e.target.value)} />
          </Field>
          <Field label="最大日志条数" hint="50–10000，默认 1000">
            <Input type="number" min={50} max={10000} value={form.maxLogEntries} onChange={(e) => set('maxLogEntries', e.target.value)} />
          </Field>
          <Field label="预览最大字符数" hint="200–20000">
            <Input type="number" min={200} max={20000} value={form.maxPayloadChars} onChange={(e) => set('maxPayloadChars', e.target.value)} />
          </Field>
          <Field label="统计保留天数" hint="7–730，默认 90">
            <Input type="number" min={7} max={730} value={form.statsRetentionDays} onChange={(e) => set('statsRetentionDays', e.target.value)} />
          </Field>
          <div className="gw-toggle-grid gw-form-full">
            <ToggleRow
              title="记录请求/响应预览"
              desc="日志中保存脱敏、截断的预览"
              checked={form.capturePayloads}
              onChange={(v) => set('capturePayloads', v)}
            />
          </div>
        </div>
        <div className="gw-danger-row">
          <Button variant="ghost" size="sm" icon="trash" onClick={() => setDanger('logs')}>
            清空请求日志
          </Button>
          <Button variant="ghost" size="sm" icon="trash" onClick={() => setDanger('stats')}>
            重置统计数据
          </Button>
          <Button variant="ghost" size="sm" icon="shield" onClick={() => setDanger('health')}>
            重置熔断状态
          </Button>
          <Button variant="ghost" size="sm" icon="alert" onClick={() => setDanger('all')}>
            清空全部运行数据
          </Button>
        </div>
      </Card>

      <div className="gw-grid gw-grid--2">
        <Card title="配置导入导出" subtitle="备份或迁移服务商、路由与设置">
          <div className="gw-stack-sm">
            <p className="gw-muted" style={{ margin: 0 }}>
              默认不导出服务商 API Key；可选明文导出用于备份。
            </p>
            <div className="gw-row">
              <Button icon="download" onClick={openExport}>
                导出配置
              </Button>
              <Button icon="upload" onClick={openImport}>
                导入配置
              </Button>
            </div>
          </div>
        </Card>
        <Card title="数据目录" >
          <div className="gw-stack-sm">
            <div className="gw-datadir">
              <code className="gw-mono">{status?.dataDir || '—'}</code>
              <CopyButton text={status?.dataDir || ''} label="复制路径" />
            </div>
            <div className="gw-row">
              <Button icon="external" onClick={openDataDir}>
                打开数据目录
              </Button>
              <span className="gw-muted">网关版本 {status?.version || '—'}</span>
            </div>
            <p className="gw-muted" style={{ margin: 0, fontSize: 12 }}>运行于插件 preload 进程，进程退出后服务停止。</p>
          </div>
        </Card>
      </div>

      <div className="gw-save-bar">
        <span className="gw-muted">{dirty ? '有未保存的更改' : '所有设置已保存'}</span>
        <div className="gw-row">
          <Button variant="ghost" onClick={reset} disabled={!dirty || saving}>
            重置更改
          </Button>
          <Button variant="primary" onClick={save} loading={saving} disabled={!dirty}>
            保存设置
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={!!danger}
        title={danger ? dangerConfig[danger].title : ''}
        message={danger ? dangerConfig[danger].message : ''}
        confirmLabel={danger ? dangerConfig[danger].label : '确认'}
        danger
        loading={dangerLoading}
        onCancel={() => !dangerLoading && setDanger(null)}
        onConfirm={runDanger}
      />

      <Modal
        open={exportOpen}
        title="导出配置"
        subtitle="复制或下载配置 JSON"
        onClose={() => !exportLoading && setExportOpen(false)}
        width={680}
        footer={
          <>
            <Button variant="ghost" onClick={() => setExportOpen(false)}>
              关闭
            </Button>
            <Button icon="download" onClick={downloadExport} disabled={!exportText || exportLoading}>
              下载 JSON
            </Button>
            <CopyButton text={exportText} label="复制 JSON" />
          </>
        }
      >
        <div className="gw-stack-sm">
          <label className="gw-checkline">
            <input type="checkbox" checked={includeSecrets} onChange={(e) => reloadExport(e.target.checked)} />
            <span>
              包含服务商 API Key（<strong>明文</strong>，仅用于受信任环境备份）
            </span>
          </label>
          {includeSecrets && (
            <div className="gw-alert gw-alert--warning">
              <span className="gw-alert__text">包含 API Key 明文，请勿泄露。</span>
            </div>
          )}
          {exportLoading ? (
            <div className="gw-loading">
              <Spinner size={18} />
              <span>生成中…</span>
            </div>
          ) : (
            <Textarea className="gw-mono" rows={14} value={exportText} readOnly />
          )}
          <p className="gw-muted" style={{ margin: 0, fontSize: 12 }}>
            客户端 API Key 仅存哈希，导入后需重新创建。
          </p>
        </div>
      </Modal>

      <Modal
        open={importOpen}
        title="导入配置"
        subtitle="粘贴 JSON 或选择配置文件"
        onClose={() => !importing && setImportOpen(false)}
        width={680}
        footer={
          <>
            <Button variant="ghost" onClick={() => setImportOpen(false)} disabled={importing}>
              取消
            </Button>
            <Button variant="primary" icon="upload" onClick={doImport} loading={importing}>
              开始导入
            </Button>
          </>
        }
      >
        <div className="gw-stack-sm">
          <Field label="导入模式">
            <Select value={importMode} onChange={(e) => setImportMode(e.target.value as 'replace' | 'merge')}>
              <option value="replace">替换：覆盖现有配置并清空 API Key</option>
              <option value="merge">合并：同名服务商覆盖，新路由追加</option>
            </Select>
          </Field>
          {importMode === 'replace' && (
            <div className="gw-alert gw-alert--warning">
              <span className="gw-alert__text">将覆盖当前服务商、路由、设置并清空 API Key；日志与统计不受影响。</span>
            </div>
          )}
          <Field label="选择配置文件" hint="支持 .json 文件">
            <input
              type="file"
              accept="application/json,.json"
              className="gw-input gw-file"
              onChange={(e) => onImportFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)}
            />
          </Field>
          <Field label="配置 JSON">
            <Textarea
              className="gw-mono"
              rows={10}
              value={importText}
              placeholder='粘贴导出的配置 JSON，或通过上方选择文件…'
              onChange={(e) => {
                setImportText(e.target.value)
                setImportError(null)
              }}
            />
          </Field>
          {importError && <div className="gw-alert gw-alert--danger">{importError}</div>}
        </div>
      </Modal>
    </div>
  )
}

function ToggleRow({
  title,
  desc,
  checked,
  onChange,
}: {
  title: string
  desc: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className={cx('gw-toggle-row')}>
      <div className="gw-toggle-row__text">
        <strong>{title}</strong>
        <p>{desc}</p>
      </div>
      <Switch checked={checked} onChange={onChange} label={title} />
    </div>
  )
}
