import { useCallback, useEffect, useMemo, useState } from 'react'
import { getApi } from '../lib/api'
import type { AuthMode, HealthEntry, Protocol, Provider, ProviderDeleteImpact, ProviderInput, TabKey } from '../lib/types'
import {
  cx,
  formatHeaderLines,
  PROTOCOL_LABELS,
  PROTOCOL_SHORT,
  parseHeaderLines,
  parseHeaderNameList,
  formatHeaderNameList,
  truncate,
} from '../lib/format'
import { PROTOCOL_OPTIONS, VENDOR_PRESETS, getVendorPreset } from '../lib/presets'
import { Badge, Button, Card, ConfirmDialog, EmptyState, ErrorBanner, Field, IconButton, Input, Modal, Select, Spinner, Switch, Textarea, useToast } from '../components/ui'
import { Icon } from '../components/Icon'
import { Combobox } from '../components/Combobox'

interface ProvidersProps {
  refreshKey: number
  onChanged: () => void
  onNavigate: (tab: TabKey) => void
}

interface ProviderForm {
  id?: string
  name: string
  vendor: string
  protocol: Protocol
  apiBase: string
  authMode: AuthMode
  apiKey: string
  clearApiKey: boolean
  headersText: string
  sessionIdHeadersText: string
  enabled: boolean
  hasApiKey: boolean
  apiKeyHint: string
}

function emptyForm(): ProviderForm {
  const preset = getVendorPreset('openai')!
  return {
    name: '',
    vendor: preset.id,
    protocol: preset.protocol,
    apiBase: preset.apiBase,
    authMode: preset.authMode,
    apiKey: '',
    clearApiKey: false,
    headersText: '',
    sessionIdHeadersText: '',
    enabled: true,
    hasApiKey: false,
    apiKeyHint: '',
  }
}

function formFromProvider(p: Provider): ProviderForm {
  return {
    id: p.id,
    name: p.name,
    vendor: p.vendor,
    protocol: p.protocol,
    apiBase: p.apiBase,
    authMode: p.authMode,
    apiKey: '',
    clearApiKey: false,
    headersText: formatHeaderLines(p.headers),
    sessionIdHeadersText: formatHeaderNameList(p.sessionIdHeaders),
    enabled: p.enabled,
    hasApiKey: p.hasApiKey,
    apiKeyHint: p.apiKeyHint,
  }
}

const PROTOCOL_HINTS: Record<Protocol, string> = {
  openai: '一般以 /v1 结尾，网关会拼接 /chat/completions 等路径。',
  anthropic: '填 https://api.anthropic.com 即可，网关自动拼接 /v1/messages。',
  gemini: '填 .../v1beta 或仅域名，网关会补全 /v1beta。',
}

export default function Providers({ refreshKey, onChanged, onNavigate }: ProvidersProps) {
  const api = getApi()
  const { notify } = useToast()
  const [providers, setProviders] = useState<Provider[]>([])
  const [health, setHealth] = useState<HealthEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [form, setForm] = useState<ProviderForm>(emptyForm())
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Provider | null>(null)
  const [deleteImpact, setDeleteImpact] = useState<ProviderDeleteImpact | null>(null)
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    try {
      const [list, hlth] = await Promise.all([api.listProviders(), api.getHealth()])
      setProviders(list)
      setHealth(hlth)
      setError(null)
    } catch (err: any) {
      setError(err?.message || '加载服务商失败')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    setLoading(true)
    load()
  }, [load, refreshKey])

  const vendorOptions = useMemo(
    () =>
      VENDOR_PRESETS.map((p) => ({
        value: p.id,
        label: p.name,
        description: `${PROTOCOL_SHORT[p.protocol]}${p.apiBase ? ' · ' + p.apiBase.replace(/^https?:\/\//, '') : ' · 自定义 API Base'}`,
        keywords: [p.id, p.protocol, ...(p.aliases || [])],
      })),
    []
  )

  const openCreate = () => {
    setForm(emptyForm())
    setFormError(null)
    setShowKey(false)
    setModalOpen(true)
  }

  const openEdit = (p: Provider) => {
    setForm(formFromProvider(p))
    setFormError(null)
    setShowKey(false)
    setModalOpen(true)
  }

  const onVendorChange = (vendor: string) => {
    const preset = getVendorPreset(vendor)
    setForm((prev) => ({
      ...prev,
      vendor,
      protocol: preset ? preset.protocol : prev.protocol,
      apiBase: preset && preset.apiBase ? preset.apiBase : prev.apiBase,
      authMode: preset ? preset.authMode : prev.authMode,
    }))
  }

  const submit = async () => {
    setFormError(null)
    if (!form.name.trim()) {
      setFormError('请填写服务商名称')
      return
    }
    if (!form.apiBase.trim()) {
      setFormError('请填写 API Base')
      return
    }
    let headers: Record<string, string> = {}
    let sessionIdHeaders: string[] = []
    try {
      headers = parseHeaderLines(form.headersText)
      sessionIdHeaders = parseHeaderNameList(form.sessionIdHeadersText)
    } catch (err: any) {
      setFormError(err?.message || '请求头格式不正确')
      return
    }
    const input: ProviderInput = {
      name: form.name.trim(),
      vendor: form.vendor,
      protocol: form.protocol,
      apiBase: form.apiBase.trim(),
      authMode: form.authMode,
      headers,
      sessionIdHeaders,
      enabled: form.enabled,
    }
    if (form.apiKey.trim()) input.apiKey = form.apiKey.trim()
    if (form.clearApiKey) input.clearApiKey = true
    setSaving(true)
    try {
      if (form.id) {
        await api.updateProvider(form.id, input)
        notify('服务商已更新', 'success')
      } else {
        await api.createProvider(input)
        notify('服务商已添加', 'success')
      }
      setModalOpen(false)
      await load()
      onChanged()
    } catch (err: any) {
      setFormError(err?.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const toggleEnabled = async (p: Provider, enabled: boolean) => {
    try {
      await api.updateProvider(p.id, {
        name: p.name,
        vendor: p.vendor,
        protocol: p.protocol,
        apiBase: p.apiBase,
        authMode: p.authMode,
        headers: p.headers,
        enabled,
      })
      setProviders((prev) => prev.map((x) => (x.id === p.id ? { ...x, enabled } : x)))
      onChanged()
    } catch (err: any) {
      notify(err?.message || '更新状态失败', 'error')
    }
  }

  const testProvider = async (p: Provider) => {
    setTestingId(p.id)
    try {
      const res = await api.fetchProviderModels(p.id)
      setProviders((prev) => prev.map((x) => (x.id === p.id ? res.provider : x)))
      notify(`连接成功，获取到 ${res.models.length} 个模型（${res.latencyMs} ms）`, 'success')
      onChanged()
    } catch (err: any) {
      notify(`连接失败：${err?.message || '未知错误'}`, 'error')
    } finally {
      setTestingId(null)
    }
  }

  const duplicateProvider = async (p: Provider) => {
    setDuplicatingId(p.id)
    try {
      const copy = await api.duplicateProvider(p.id)
      notify(`已复制为「${copy.name}」`, 'success')
      await load()
      onChanged()
    } catch (err: any) {
      notify(err?.message || '复制失败', 'error')
    } finally {
      setDuplicatingId(null)
    }
  }

  const askDelete = async (p: Provider) => {
    setDeleteTarget(p)
    setDeleteImpact(null)
    try {
      const impact = await api.getProviderDeleteImpact(p.id)
      setDeleteImpact(impact)
    } catch (err: any) {
      notify(err?.message || '无法获取删除影响', 'error')
      setDeleteTarget(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      const res = await api.deleteProvider(deleteTarget.id, { force: true })
      notify(
        `已删除服务商${res.updatedRoutes ? `，更新 ${res.updatedRoutes} 条路由` : ''}${res.deletedRoutes ? `，删除 ${res.deletedRoutes} 条路由` : ''}`,
        'success'
      )
      setDeleteTarget(null)
      await load()
      onChanged()
    } catch (err: any) {
      notify(err?.message || '删除失败', 'error')
    } finally {
      setDeleting(false)
    }
  }

  const isProviderUnhealthy = (id: string) => health.some((h) => h.providerId === id && !h.healthy)

  if (error) return <ErrorBanner message={error} onRetry={load} />

  return (
    <div className="gw-stack">
      <div className="gw-page-head">
        <div>
          <h1>服务商</h1>
          <p>管理上游服务商与认证信息</p>
        </div>
        <Button variant="primary" icon="plus" onClick={openCreate}>
          添加服务商
        </Button>
      </div>

      {loading ? (
        <div className="gw-loading">
          <Spinner size={22} />
          <span>正在加载服务商…</span>
        </div>
      ) : providers.length === 0 ? (
        <Card>
          <EmptyState
            icon="server"
            title="还没有服务商"
            description="添加一个上游服务商作为路由目标。"
            action={
              <Button variant="primary" icon="plus" onClick={openCreate}>
                添加第一个服务商
              </Button>
            }
          />
        </Card>
      ) : (
        <Card padded={false}>
          <div className="gw-table-wrap gw-table-wrap--borderless">
            <table className="gw-table">
              <thead>
                <tr>
                  <th>服务商</th>
                  <th>API Base</th>
                  <th>认证</th>
                  <th className="gw-hide-narrow">模型</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {providers.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div className="gw-cell-stack">
                        <div className="gw-row gw-gap-6">
                          <span className={cx('gw-dot', p.enabled ? 'gw-dot--success' : 'gw-dot--neutral')} />
                          <strong className="gw-nowrap">{p.name}</strong>
                        </div>
                        <div className="gw-row gw-gap-6">
                          <Badge tone="neutral">{p.vendor}</Badge>
                          <Badge tone="accent">{PROTOCOL_SHORT[p.protocol] || p.protocol}</Badge>
                          {p.models.length > 0 && <Badge tone="neutral">{p.models.length} 模型</Badge>}
                          {isProviderUnhealthy(p.id) && <Badge tone="warning" title="存在冷却或熔断中的目标">异常</Badge>}
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="gw-cell-stack">
                        <span className="gw-mono gw-truncate gw-provider-base" title={p.apiBase}>
                          {p.apiBase}
                        </span>
                        {Object.keys(p.headers || {}).length > 0 && (
                          <span className="gw-muted">自定义请求头 {Object.keys(p.headers).length} 个</span>
                        )}
                        {(p.sessionIdHeaders || []).length > 0 && (
                          <span className="gw-muted" title={(p.sessionIdHeaders || []).join(', ')}>Session 请求头 {p.sessionIdHeaders.length} 个</span>
                        )}
                      </div>
                    </td>
                    <td>
                      {p.authMode === 'none' ? (
                        <Badge tone="neutral">无需认证</Badge>
                      ) : p.hasApiKey ? (
                        <div className="gw-cell-stack">
                          <Badge tone="success">已配置</Badge>
                          <span className="gw-mono gw-muted">{p.apiKeyHint}</span>
                        </div>
                      ) : (
                        <Badge tone="danger">未配置 Key</Badge>
                      )}
                    </td>
                    <td className="gw-hide-narrow">
                      {p.models.length > 0 ? (
                        <div className="gw-cell-stack">
                          <span className="gw-strong">{p.models.length} 个模型</span>
                          <span className="gw-muted gw-mono" title={p.models.join('\n')}>
                            {truncate(p.models.slice(0, 2).join(', '), 36)}
                          </span>
                        </div>
                      ) : (
                        <span className="gw-muted">未获取</span>
                      )}
                    </td>
                    <td>
                      <Switch checked={p.enabled} onChange={(v) => toggleEnabled(p, v)} label={p.enabled ? '禁用服务商' : '启用服务商'} />
                    </td>
                    <td>
                      <div className="gw-row-actions gw-row-actions--start">
                        <Button
                          size="sm"
                          variant="ghost"
                          icon="refresh"
                          loading={testingId === p.id}
                          onClick={() => testProvider(p)}
                          title="测试连通性并获取模型列表"
                        >
                          测试
                        </Button>
                        <IconButton
                          icon="copy"
                          label="复制服务商"
                          disabled={duplicatingId === p.id}
                          onClick={() => duplicateProvider(p)}
                        />
                        <IconButton icon="edit" label="编辑服务商" onClick={() => openEdit(p)} />
                        <IconButton icon="trash" label="删除服务商" tone="danger" onClick={() => askDelete(p)} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal
        open={modalOpen}
        title={form.id ? '编辑服务商' : '添加服务商'}
        subtitle="配置上游地址、协议与认证方式"
        onClose={() => !saving && setModalOpen(false)}
        width={680}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
              取消
            </Button>
            <Button variant="primary" onClick={submit} loading={saving}>
              {form.id ? '保存修改' : '添加服务商'}
            </Button>
          </>
        }
      >
        <div className="gw-form-grid">
          <Field label="名称" required>
            <Input
              value={form.name}
              autoFocus
              placeholder="例如：OpenAI 主账号 / 公司中转站"
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </Field>
          <Field label="服务商预设">
            <Combobox
              value={form.vendor}
              options={vendorOptions}
              onChange={(vendor) => onVendorChange(vendor)}
              placeholder="选择服务商预设"
              searchPlaceholder="搜索预设：openai / claude / 硅基 / 通义…"
              emptyText="没有匹配的服务商预设"
            />
          </Field>
          <Field label="上游协议" required hint={PROTOCOL_HINTS[form.protocol]}>
            <Select
              value={form.protocol}
              onChange={(e) => setForm({ ...form, protocol: e.target.value as Protocol })}
            >
              {PROTOCOL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="API Base" required hint="不要填写具体接口路径，只填到版本前缀">
            <Input
              value={form.apiBase}
              className="gw-mono"
              placeholder="https://api.openai.com/v1"
              onChange={(e) => setForm({ ...form, apiBase: e.target.value })}
            />
          </Field>
          <Field
            label="API Key"
            hint={
              form.id && form.hasApiKey
                ? `当前已配置 ${form.apiKeyHint}，留空表示保持不变`
                : form.authMode === 'none'
                  ? '认证方式为“无需认证”，可留空'
                  : '将使用本地主密钥加密后保存'
            }
          >
            <div className="gw-input-with-btn">
              <Input
                type={showKey ? 'text' : 'password'}
                value={form.apiKey}
                disabled={form.clearApiKey}
                placeholder={form.clearApiKey ? '将在保存时清除已保存的 Key' : form.id && form.hasApiKey ? '留空保持不变' : form.authMode === 'none' ? '无需填写' : 'sk-...'}
                onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
              />
              <IconButton
                icon={showKey ? 'eyeOff' : 'eye'}
                label={showKey ? '隐藏 Key' : '显示 Key'}
                onClick={() => setShowKey((v) => !v)}
                type="button"
              />
            </div>
          </Field>
          <Field label="认证方式">
            <Select
              value={form.authMode}
              onChange={(e) => setForm({ ...form, authMode: e.target.value as AuthMode })}
            >
              <option value="api_key">API Key 认证</option>
              <option value="none">无需认证（本地 Ollama 等）</option>
            </Select>
          </Field>
          {form.id && form.hasApiKey && (
            <div className="gw-form-full">
              <label className="gw-checkline">
                <input
                  type="checkbox"
                  checked={form.clearApiKey}
                  onChange={(e) => setForm({ ...form, clearApiKey: e.target.checked, apiKey: '' })}
                />
                <span>清除已保存的 API Key</span>
              </label>
            </div>
          )}
          <Field
            label="自定义请求头（可选）"
            className="gw-form-full"
            hint='每行一条 "名称: 值"，例如 HTTP-Referer: https://example.com'
          >
            <Textarea
              rows={3}
              value={form.headersText}
              placeholder={'HTTP-Referer: https://example.com\nX-Title: LiteLLM Gateway'}
              onChange={(e) => setForm({ ...form, headersText: e.target.value })}
            />
          </Field>
          <Field
            label="Session ID 请求头（可选）"
            className="gw-form-full"
            hint="每行一个；检测到客户端 Session ID 时写入并覆盖同名自定义请求头，例如 x-claude-code-session-id、CommandCode-Session-Id"
          >
            <Textarea
              rows={2}
              className="gw-mono"
              value={form.sessionIdHeadersText}
              placeholder={'x-claude-code-session-id\nCommandCode-Session-Id'}
              onChange={(e) => setForm({ ...form, sessionIdHeadersText: e.target.value })}
            />
          </Field>
          <div className="gw-form-full gw-row-between">
            <div>
              <strong style={{ fontSize: 13 }}>启用该服务商</strong>
              <p className="gw-muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                禁用后，路由会跳过该服务商的目标。
              </p>
            </div>
            <Switch checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label="启用服务商" />
          </div>
          {formError && <div className="gw-form-full gw-alert gw-alert--danger">{formError}</div>}
        </div>
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title={deleteTarget ? `删除服务商「${deleteTarget.name}」？` : '删除服务商'}
        confirmLabel="确认删除"
        danger
        loading={deleting}
        onCancel={() => !deleting && setDeleteTarget(null)}
        onConfirm={confirmDelete}
      >
        {!deleteImpact ? (
          <div className="gw-loading">
            <Spinner size={18} />
            <span>正在检查路由引用…</span>
          </div>
        ) : deleteImpact.routeCount === 0 ? (
          <p className="gw-confirm-text">该服务商未被任何路由引用，可以安全删除。</p>
        ) : (
          <div className="gw-stack-sm">
            <p className="gw-confirm-text">
              该服务商被 <strong>{deleteImpact.routeCount}</strong> 条路由引用，共 <strong>{deleteImpact.targetCount}</strong> 个目标。删除后会同时修改这些路由：
            </p>
            <div className="gw-impact-list">
              {deleteImpact.routes.map((r) => (
                <div key={r.routeId} className="gw-impact-row">
                  <div>
                    <strong className="gw-mono">{r.virtualModel}</strong>
                    <span className="gw-muted"> · 移除 {r.targetCount} 个目标</span>
                  </div>
                  {r.willDeleteRoute ? (
                    <Badge tone="danger">将删除整条路由</Badge>
                  ) : (
                    <Badge tone="warning">保留，剩余 {r.remainingTargetCount} 个目标</Badge>
                  )}
                </div>
              ))}
            </div>
            <p className="gw-muted" style={{ fontSize: 12 }}>
              此操作不可撤销；如需临时下线，建议改为“禁用”服务商。
            </p>
          </div>
        )}
      </ConfirmDialog>
    </div>
  )
}
