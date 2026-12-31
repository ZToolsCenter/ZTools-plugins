import { useCallback, useEffect, useMemo, useState } from 'react'
import { getApi } from '../lib/api'
import type { ApiKey, ApiKeyInput, CreateApiKeyResponse, Quota, Route, TabKey } from '../lib/types'
import { cx, enabledModelsSummary, fmtNumber, fmtTokens, truncate } from '../lib/format'
import { Badge, Button, Card, ConfirmDialog, CopyButton, EmptyState, ErrorBanner, Field, IconButton, InfoBanner, Input, Modal, Segmented, Select, Spinner, Switch, useToast } from '../components/ui'

interface ApiKeysProps {
  refreshKey: number
  onChanged: () => void
  onNavigate: (tab: TabKey) => void
}

interface KeyForm {
  id?: string
  name: string
  secret: string
  allowedMode: 'all' | 'restricted'
  allowedModels: string[]
  requestsPerMinute: string
  requestsPerDay: string
  tokensPerMinute: string
  tokensPerDay: string
  status: 'active' | 'disabled'
}

function emptyForm(): KeyForm {
  return {
    name: '',
    secret: '',
    allowedMode: 'all',
    allowedModels: [],
    requestsPerMinute: '',
    requestsPerDay: '',
    tokensPerMinute: '',
    tokensPerDay: '',
    status: 'active',
  }
}

function formFromKey(k: ApiKey): KeyForm {
  return {
    id: k.id,
    name: k.name,
    secret: '',
    allowedMode: k.allowedModels === null ? 'all' : 'restricted',
    allowedModels: k.allowedModels || [],
    requestsPerMinute: k.quota.requestsPerMinute == null ? '' : String(k.quota.requestsPerMinute),
    requestsPerDay: k.quota.requestsPerDay == null ? '' : String(k.quota.requestsPerDay),
    tokensPerMinute: k.quota.tokensPerMinute == null ? '' : String(k.quota.tokensPerMinute),
    tokensPerDay: k.quota.tokensPerDay == null ? '' : String(k.quota.tokensPerDay),
    status: k.status,
  }
}

function parseQuotaField(value: string, label: string): number | null {
  const v = value.trim()
  if (!v) return null
  const n = Number(v)
  if (!Number.isFinite(n) || n < 1) throw new Error(`${label} 需要是大于 0 的整数，或留空表示不限`)
  return Math.round(n)
}

export default function ApiKeys({ refreshKey, onChanged, onNavigate }: ApiKeysProps) {
  const api = getApi()
  const { notify } = useToast()
  const [keys, setKeys] = useState<ApiKey[]>([])
  const [routes, setRoutes] = useState<Route[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [form, setForm] = useState<KeyForm>(emptyForm())
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [created, setCreated] = useState<CreateApiKeyResponse | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ApiKey | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    try {
      const [ks, rts] = await Promise.all([api.listApiKeys(), api.listRoutes()])
      setKeys(ks)
      setRoutes(rts)
      setError(null)
    } catch (err: any) {
      setError(err?.message || '加载 API Key 失败')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    setLoading(true)
    load()
  }, [load, refreshKey])

  const routeModels = useMemo(() => routes.map((r) => r.virtualModel).sort(), [routes])

  const openCreate = () => {
    setForm(emptyForm())
    setFormError(null)
    setModalOpen(true)
  }

  const openEdit = (k: ApiKey) => {
    setForm(formFromKey(k))
    setFormError(null)
    setModalOpen(true)
  }

  const toggleModel = (model: string) => {
    setForm((prev) => ({
      ...prev,
      allowedModels: prev.allowedModels.includes(model)
        ? prev.allowedModels.filter((m) => m !== model)
        : [...prev.allowedModels, model],
    }))
  }

  const submit = async () => {
    setFormError(null)
    if (!form.name.trim()) {
      setFormError('请填写 API Key 名称')
      return
    }
    let quota: Quota
    try {
      quota = {
        requestsPerMinute: parseQuotaField(form.requestsPerMinute, '每分钟请求数'),
        requestsPerDay: parseQuotaField(form.requestsPerDay, '每天请求数'),
        tokensPerMinute: parseQuotaField(form.tokensPerMinute, '每分钟 Token 数'),
        tokensPerDay: parseQuotaField(form.tokensPerDay, '每天 Token 数'),
      }
    } catch (err: any) {
      setFormError(err?.message || '配额格式不正确')
      return
    }
    if (!form.id && form.secret.trim() && form.secret.trim().length < 8) {
      setFormError('自定义密钥长度至少 8 位')
      return
    }
    const allowedModels = form.allowedMode === 'all' ? null : form.allowedModels
    setSaving(true)
    try {
      if (form.id) {
        const input: Partial<ApiKeyInput> = {
          name: form.name.trim(),
          quota,
          allowedModels,
          status: form.status,
        }
        await api.updateApiKey(form.id, input)
        notify('API Key 已更新', 'success')
        setModalOpen(false)
      } else {
        const input: ApiKeyInput = {
          name: form.name.trim(),
          quota,
          allowedModels,
          status: form.status,
        }
        if (form.secret.trim()) input.secret = form.secret.trim()
        const res = await api.createApiKey(input)
        setModalOpen(false)
        setCreated(res)
      }
      await load()
      onChanged()
    } catch (err: any) {
      setFormError(err?.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const toggleStatus = async (k: ApiKey, active: boolean) => {
    try {
      await api.updateApiKey(k.id, { status: active ? 'active' : 'disabled' })
      setKeys((prev) => prev.map((x) => (x.id === k.id ? { ...x, status: active ? 'active' : 'disabled' } : x)))
      toastStatus(active)
      onChanged()
    } catch (err: any) {
      notify(err?.message || '更新状态失败', 'error')
    }
  }

  const toastStatus = (active: boolean) => notify(active ? 'API Key 已启用' : 'API Key 已禁用', 'success')

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await api.deleteApiKey(deleteTarget.id)
      notify(`已删除 API Key「${deleteTarget.name}」`, 'success')
      setDeleteTarget(null)
      await load()
      onChanged()
    } catch (err: any) {
      notify(err?.message || '删除失败', 'error')
    } finally {
      setDeleting(false)
    }
  }

  if (error) return <ErrorBanner message={error} onRetry={load} />

  return (
    <div className="gw-stack">
      <div className="gw-page-head">
        <div>
          <h1>API Key</h1>
          <p>客户端认证、模型访问控制与配额限制</p>
        </div>
        <Button variant="primary" icon="plus" onClick={openCreate}>
          创建 API Key
        </Button>
      </div>

      <InfoBanner>
        支持 <code className="gw-inline-code">Authorization: Bearer</code>、<code className="gw-inline-code">x-api-key</code>、Gemini <code className="gw-inline-code">?key=</code>；未开启强制认证时允许匿名调用。
        <button className="gw-link" onClick={() => onNavigate('settings')}>前往设置</button>
      </InfoBanner>

      {loading ? (
        <div className="gw-loading">
          <Spinner size={22} />
          <span>正在加载 API Key…</span>
        </div>
      ) : keys.length === 0 ? (
        <Card>
          <EmptyState
            icon="key"
            title="还没有 API Key"
            description="限制可访问模型与请求 / Token 配额。"
            action={
              <Button variant="primary" icon="plus" onClick={openCreate}>
                创建第一个 API Key
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="gw-stack">
          {keys.map((k) => (
            <Card key={k.id} padded={false} className={cx(k.status === 'disabled' && 'gw-card--muted')}>
              <div className="gw-key-head">
                <div>
                  <div className="gw-row gw-gap-8">
                    <h3>{k.name}</h3>
                    <Badge tone={k.status === 'active' ? 'success' : 'neutral'}>{k.status === 'active' ? '启用中' : '已禁用'}</Badge>
                    {k.allowedModels === null ? (
                      <Badge tone="accent">全部模型</Badge>
                    ) : k.allowedModels.length === 0 ? (
                      <Badge tone="danger">禁止全部模型</Badge>
                    ) : (
                      <Badge tone="info" title={k.allowedModels.join('\n')}>
                        仅 {k.allowedModels.length} 个模型
                      </Badge>
                    )}
                  </div>
                  <div className="gw-row gw-gap-8" style={{ marginTop: 6 }}>
                    <code className="gw-mono gw-key-prefix">{k.keyPrefix}••••</code>
                    <span className="gw-muted">创建于 {new Date(k.createdAt).toLocaleDateString('zh-CN')}</span>
                    {k.allowedModels !== null && k.allowedModels.length > 0 && (
                      <span className="gw-muted" title={k.allowedModels.join('\n')}>
                        · 允许 {truncate(k.allowedModels.join('、'), 42)}
                      </span>
                    )}
                  </div>
                </div>
                <div className="gw-row-actions">
                  <Switch checked={k.status === 'active'} onChange={(v) => toggleStatus(k, v)} label={k.status === 'active' ? '禁用 Key' : '启用 Key'} />
                  <Button size="sm" variant="ghost" icon="edit" onClick={() => openEdit(k)}>
                    编辑
                  </Button>
                  <IconButton icon="trash" label="删除 API Key" tone="danger" onClick={() => setDeleteTarget(k)} />
                </div>
              </div>
              <div className="gw-key-body">
                <QuotaCell label="每分钟请求" used={k.usage?.requestsPerMinute} limit={k.quota.requestsPerMinute} />
                <QuotaCell label="每天请求" used={k.usage?.requestsPerDay} limit={k.quota.requestsPerDay} />
                <QuotaCell label="每分钟 Tokens" used={k.usage?.tokensPerMinute} limit={k.quota.tokensPerMinute} tokens />
                <QuotaCell label="每天 Tokens" used={k.usage?.tokensPerDay} limit={k.quota.tokensPerDay} tokens />
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={modalOpen}
        title={form.id ? '编辑 API Key' : '创建 API Key'}
        subtitle={form.id ? '修改名称、访问范围、配额与状态' : '留空密钥将自动生成并仅显示一次'}
        onClose={() => !saving && setModalOpen(false)}
        width={620}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
              取消
            </Button>
            <Button variant="primary" onClick={submit} loading={saving}>
              {form.id ? '保存修改' : '创建 API Key'}
            </Button>
          </>
        }
      >
        <div className="gw-form-grid">
          <Field label="名称" required>
            <Input autoFocus value={form.name} placeholder="例如：桌面客户端 / 团队共享" onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          {form.id ? (
            <Field label="状态">
              <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as KeyForm['status'] })}>
                <option value="active">启用</option>
                <option value="disabled">禁用</option>
              </Select>
            </Field>
          ) : (
            <Field label="自定义密钥（可选）" hint="留空自动生成；自定义至少 8 位">
              <Input
                type="password"
                value={form.secret}
                placeholder="留空自动生成 sk-lgw-…"
                onChange={(e) => setForm({ ...form, secret: e.target.value })}
              />
            </Field>
          )}

          <div className="gw-form-full">
            <Field label="模型访问范围" hint={form.allowedMode === 'restricted' ? '仅勾选的模型可访问；不勾选则全部拒绝' : '可访问所有已启用模型'}>
              <Segmented
                value={form.allowedMode}
                onChange={(v) => setForm({ ...form, allowedMode: v as KeyForm['allowedMode'] })}
                options={[
                  { value: 'all', label: '允许全部模型' },
                  { value: 'restricted', label: '仅允许指定模型' },
                ]}
              />
            </Field>
            {form.allowedMode === 'restricted' && (
              <div className="gw-model-picker">
                {routeModels.length === 0 ? (
                  <span className="gw-muted">暂无虚拟模型路由，请先创建路由。</span>
                ) : (
                  routeModels.map((m) => (
                    <label key={m} className={cx('gw-model-option', form.allowedModels.includes(m) && 'is-checked')}>
                      <input type="checkbox" checked={form.allowedModels.includes(m)} onChange={() => toggleModel(m)} />
                      <span className="gw-mono">{m}</span>
                    </label>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="gw-form-full">
            <span className="gw-field__label">配额限制（留空表示不限）</span>
            <div className="gw-quota-grid">
              <Field label="每分钟请求数">
                <Input type="number" min={1} value={form.requestsPerMinute} placeholder="不限" onChange={(e) => setForm({ ...form, requestsPerMinute: e.target.value })} />
              </Field>
              <Field label="每天请求数">
                <Input type="number" min={1} value={form.requestsPerDay} placeholder="不限" onChange={(e) => setForm({ ...form, requestsPerDay: e.target.value })} />
              </Field>
              <Field label="每分钟 Tokens">
                <Input type="number" min={1} value={form.tokensPerMinute} placeholder="不限" onChange={(e) => setForm({ ...form, tokensPerMinute: e.target.value })} />
              </Field>
              <Field label="每天 Tokens">
                <Input type="number" min={1} value={form.tokensPerDay} placeholder="不限" onChange={(e) => setForm({ ...form, tokensPerDay: e.target.value })} />
              </Field>
            </div>
          </div>
          {formError && <div className="gw-form-full gw-alert gw-alert--danger">{formError}</div>}
        </div>
      </Modal>

      <Modal
        open={!!created}
        title="API Key 已创建"
        subtitle="密钥仅显示一次，请立即保存"
        onClose={() => setCreated(null)}
        width={560}
        footer={
          <>
            <CopyButton text={created?.secret || ''} label="复制密钥" />
            <Button variant="primary" onClick={() => setCreated(null)}>
              我已保存，关闭
            </Button>
          </>
        }
      >
        {created && (
          <div className="gw-stack-sm">
            <div className="gw-key-reveal">
              <div className="gw-row-between">
                <span className="gw-muted">密钥（{created.apiKey.name}）</span>
                <CopyButton text={created.secret} label="复制" />
              </div>
              <code className="gw-mono gw-key-secret">{created.secret}</code>
            </div>
            <div className="gw-alert gw-alert--warning">
              <span className="gw-alert__text">网关只保存 SHA-256 哈希，无法找回明文。</span>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title={deleteTarget ? `删除 API Key「${deleteTarget.name}」？` : '删除 API Key'}
        message="删除后使用该密钥的客户端将立即被拒绝。此操作不可撤销。"
        confirmLabel="确认删除"
        danger
        loading={deleting}
        onCancel={() => !deleting && setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  )
}

function QuotaCell({
  label,
  used,
  limit,
  tokens,
}: {
  label: string
  used?: number
  limit: number | null
  tokens?: boolean
}) {
  const usedValue = used || 0
  const hasLimit = limit != null && limit > 0
  const pct = hasLimit ? Math.min(100, Math.round((usedValue / (limit as number)) * 100)) : 0
  const tone = pct >= 95 ? 'danger' : pct >= 75 ? 'warning' : 'accent'
  return (
    <div className="gw-quota-cell">
      <div className="gw-quota-cell__top">
        <span className="gw-muted">{label}</span>
        <span className="gw-quota-cell__value">
          {tokens ? fmtTokens(usedValue) : fmtNumber(usedValue)}
          <span className="gw-muted"> / {hasLimit ? (tokens ? fmtTokens(limit) : fmtNumber(limit)) : '不限'}</span>
        </span>
      </div>
      <div className="gw-progress">
        <div className={cx('gw-progress__bar', `gw-progress__bar--${tone}`)} style={{ width: hasLimit ? `${pct}%` : '0%' }} />
      </div>
    </div>
  )
}
