import { useCallback, useEffect, useMemo, useState } from 'react'
import { getApi } from '../lib/api'
import type { HealthEntry, Provider, Route, RouteInput, RoutingStrategy, Settings, TabKey, TestRouteResult } from '../lib/types'
import {
  cx,
  errorClassLabel,
  fmtMs,
  fmtTokens,
  healthStateLabel,
  PROTOCOL_SHORT,
  STRATEGY_DESCRIPTIONS,
  STRATEGY_LABELS,
} from '../lib/format'
import { STRATEGY_OPTIONS } from '../lib/presets'
import { Badge, Button, Card, ConfirmDialog, EmptyState, ErrorBanner, Field, IconButton, InfoBanner, Input, Modal, Select, Spinner, Switch, useToast } from '../components/ui'

interface RoutesProps {
  refreshKey: number
  onChanged: () => void
  onNavigate: (tab: TabKey) => void
}

interface FormTarget {
  providerId: string
  modelId: string
  weight: string
  enabled: boolean
}

interface RouteForm {
  id?: string
  virtualModel: string
  routingStrategy: '' | RoutingStrategy
  targets: FormTarget[]
  enabled: boolean
}

function newTarget(providerId = ''): FormTarget {
  return { providerId, modelId: '', weight: '1', enabled: true }
}

function emptyForm(defaultProviderId = ''): RouteForm {
  return {
    virtualModel: '',
    routingStrategy: '',
    targets: [newTarget(defaultProviderId)],
    enabled: true,
  }
}

function formFromRoute(r: Route): RouteForm {
  return {
    id: r.id,
    virtualModel: r.virtualModel,
    routingStrategy: r.routingStrategy || '',
    targets: r.targets.map((t) => ({
      providerId: t.providerId,
      modelId: t.modelId,
      weight: String(t.weight ?? 1),
      enabled: t.enabled !== false,
    })),
    enabled: r.enabled,
  }
}

export default function RoutesPage({ refreshKey, onChanged, onNavigate }: RoutesProps) {
  const api = getApi()
  const { notify } = useToast()
  const [routes, setRoutes] = useState<Route[]>([])
  const [providers, setProviders] = useState<Provider[]>([])
  const [health, setHealth] = useState<HealthEntry[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [form, setForm] = useState<RouteForm>(emptyForm())
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Route | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [testTarget, setTestTarget] = useState<Route | null>(null)
  const [testPrompt, setTestPrompt] = useState('请只回复 OK')
  const [testLoading, setTestLoading] = useState(false)
  const [testResult, setTestResult] = useState<TestRouteResult | null>(null)

  const load = useCallback(async () => {
    try {
      const [rts, provs, hlth, cfg] = await Promise.all([
        api.listRoutes(),
        api.listProviders(),
        api.getHealth(),
        api.getSettings(),
      ])
      setRoutes(rts)
      setProviders(provs)
      setHealth(hlth)
      setSettings(cfg)
      setError(null)
    } catch (err: any) {
      setError(err?.message || '加载路由失败')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    setLoading(true)
    load()
  }, [load, refreshKey])

  const providerById = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers])
  const healthByKey = useMemo(() => new Map(health.map((h) => [h.key, h])), [health])
  const defaultStrategy = settings?.defaultStrategy || 'priority'

  const openCreate = () => {
    setForm(emptyForm(providers.find((p) => p.enabled)?.id || providers[0]?.id || ''))
    setFormError(null)
    setModalOpen(true)
  }

  const openEdit = (r: Route) => {
    setForm(formFromRoute(r))
    setFormError(null)
    setModalOpen(true)
  }

  const updateTarget = (index: number, patch: Partial<FormTarget>) => {
    setForm((prev) => ({
      ...prev,
      targets: prev.targets.map((t, i) => (i === index ? { ...t, ...patch } : t)),
    }))
  }

  const moveTarget = (index: number, delta: number) => {
    setForm((prev) => {
      const next = prev.targets.slice()
      const j = index + delta
      if (j < 0 || j >= next.length) return prev
      ;[next[index], next[j]] = [next[j], next[index]]
      return { ...prev, targets: next }
    })
  }

  const addTarget = () => {
    setForm((prev) => ({ ...prev, targets: [...prev.targets, newTarget('')] }))
  }

  const removeTarget = (index: number) => {
    setForm((prev) => ({ ...prev, targets: prev.targets.filter((_, i) => i !== index) }))
  }

  const submit = async () => {
    setFormError(null)
    const virtualModel = form.virtualModel.trim()
    if (!virtualModel) {
      setFormError('请填写虚拟模型名称')
      return
    }
    if (form.targets.length === 0) {
      setFormError('至少需要配置一个上游目标')
      return
    }
    const targets: RouteInput['targets'] = []
    const seen = new Set<string>()
    for (let i = 0; i < form.targets.length; i++) {
      const t = form.targets[i]
      if (!t.providerId || !t.modelId.trim()) {
        setFormError(`第 ${i + 1} 个目标需要选择服务商并填写模型 ID`)
        return
      }
      const dedupe = `${t.providerId}::${t.modelId.trim()}`
      if (seen.has(dedupe)) {
        setFormError(`第 ${i + 1} 个目标与前面的目标重复（同一服务商 + 同一模型）`)
        return
      }
      seen.add(dedupe)
      const weight = t.weight.trim() === '' ? 1 : Number(t.weight)
      if (!Number.isFinite(weight) || weight < 0) {
        setFormError(`第 ${i + 1} 个目标的权重需要是大于等于 0 的数字`)
        return
      }
      targets.push({ providerId: t.providerId, modelId: t.modelId.trim(), weight, enabled: t.enabled })
    }
    const input: RouteInput = {
      virtualModel,
      targets,
      routingStrategy: form.routingStrategy === '' ? null : form.routingStrategy,
      enabled: form.enabled,
    }
    setSaving(true)
    try {
      if (form.id) {
        await api.updateRoute(form.id, input)
        notify('虚拟模型路由已更新', 'success')
      } else {
        await api.createRoute(input)
        notify('虚拟模型路由已创建', 'success')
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

  const toggleEnabled = async (r: Route, enabled: boolean) => {
    try {
      await api.updateRoute(r.id, {
        virtualModel: r.virtualModel,
        targets: r.targets,
        routingStrategy: r.routingStrategy,
        enabled,
      })
      setRoutes((prev) => prev.map((x) => (x.id === r.id ? { ...x, enabled } : x)))
      onChanged()
    } catch (err: any) {
      notify(err?.message || '更新状态失败', 'error')
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await api.deleteRoute(deleteTarget.id)
      notify(`已删除虚拟模型 ${deleteTarget.virtualModel}`, 'success')
      setDeleteTarget(null)
      await load()
      onChanged()
    } catch (err: any) {
      notify(err?.message || '删除失败', 'error')
    } finally {
      setDeleting(false)
    }
  }

  const openTest = (r: Route) => {
    setTestTarget(r)
    setTestResult(null)
    setTestPrompt('请只回复 OK')
  }

  const runTest = async () => {
    if (!testTarget) return
    setTestLoading(true)
    setTestResult(null)
    try {
      const result = await api.testRoute({ virtualModel: testTarget.virtualModel, prompt: testPrompt, maxTokens: 32 })
      setTestResult(result)
      load()
    } catch (err: any) {
      setTestResult({ ok: false, error: err?.message || '测试失败', attempts: [] })
    } finally {
      setTestLoading(false)
    }
  }

  if (error) return <ErrorBanner message={error} onRetry={load} />

  const strategyHelp = form.routingStrategy === ''
    ? `继承默认策略「${STRATEGY_LABELS[defaultStrategy] || defaultStrategy}」：${STRATEGY_DESCRIPTIONS[defaultStrategy] || ''}`
    : STRATEGY_DESCRIPTIONS[form.routingStrategy] || ''

  return (
    <div className="gw-stack">
      <div className="gw-page-head">
        <div>
          <h1>虚拟模型路由</h1>
          <p>虚拟模型名 → 上游目标链，按策略路由与故障转移</p>
        </div>
        <Button variant="primary" icon="plus" onClick={openCreate} disabled={providers.length === 0}>
          新建虚拟模型
        </Button>
      </div>

      {providers.length === 0 && (
        <InfoBanner tone="warning">
          还没有可用的服务商。请先前往
          <button className="gw-link" onClick={() => onNavigate('providers')}>服务商</button>
          页面添加上游服务商，然后回来创建路由。
        </InfoBanner>
      )}

      {loading ? (
        <div className="gw-loading">
          <Spinner size={22} />
          <span>正在加载路由…</span>
        </div>
      ) : routes.length === 0 ? (
        <Card>
          <EmptyState
            icon="route"
            title="还没有虚拟模型路由"
            description="把多个服务商 / 模型编排为一个虚拟模型，实现自动故障转移。"
            action={
              <Button variant="primary" icon="plus" onClick={openCreate} disabled={providers.length === 0}>
                创建第一条路由
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="gw-stack">
          {routes.map((r) => {
            const strategyKey = r.routingStrategy || defaultStrategy
            const enabledTargets = r.targets.filter((t) => t.enabled !== false)
            return (
              <Card key={r.id} padded={false} className={cx(!r.enabled && 'gw-card--muted')}>
                <div className="gw-route-head">
                  <div className="gw-route-head__title">
                    <div className="gw-route-icon">
                      <span className="gw-mono">/</span>
                    </div>
                    <div>
                      <div className="gw-row gw-gap-8">
                        <h3 className="gw-mono gw-route-model">{r.virtualModel}</h3>
                        {!r.enabled && <Badge tone="neutral">已禁用</Badge>}
                        <Badge tone="accent" title={STRATEGY_DESCRIPTIONS[strategyKey]}>
                          {STRATEGY_LABELS[strategyKey] || strategyKey}
                          {r.routingStrategy ? '' : ' · 默认'}
                        </Badge>
                      </div>
                      <p className="gw-muted gw-route-sub">
                        {enabledTargets.length} 个启用目标 / 共 {r.targets.length} 个
                        {r.updatedAt ? ` · 更新于 ${new Date(r.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="gw-row-actions">
                    <Button size="sm" variant="ghost" icon="zap" onClick={() => openTest(r)}>
                      测试
                    </Button>
                    <Button size="sm" variant="ghost" icon="edit" onClick={() => openEdit(r)}>
                      编辑
                    </Button>
                    <Switch checked={r.enabled} onChange={(v) => toggleEnabled(r, v)} label={r.enabled ? '禁用路由' : '启用路由'} />
                    <IconButton icon="trash" label="删除路由" tone="danger" onClick={() => setDeleteTarget(r)} />
                  </div>
                </div>
                <div className="gw-target-chain">
                  {r.targets.map((t, i) => {
                    const provider = providerById.get(t.providerId)
                    const h = healthByKey.get(`${t.providerId}::${t.modelId}`)
                    const targetEnabled = t.enabled !== false
                    return (
                      <div key={`${t.providerId}-${t.modelId}-${i}`} className={cx('gw-target-row', (!targetEnabled || (provider && !provider.enabled)) && 'gw-target-row--off')}>
                        <div className="gw-target-order">{i + 1}</div>
                        <div className="gw-target-main">
                          <div className="gw-row gw-gap-6">
                            <strong>{provider?.name || t.providerId}</strong>
                            {provider && <Badge tone="accent">{PROTOCOL_SHORT[provider.protocol]}</Badge>}
                            {provider && !provider.enabled && <Badge tone="warning">服务商已禁用</Badge>}
                            {!targetEnabled && <Badge tone="neutral">目标已禁用</Badge>}
                          </div>
                          <span className="gw-mono gw-muted">{t.modelId}</span>
                        </div>
                        <div className="gw-target-meta">
                          <Badge tone={strategyKey === 'weighted' ? 'info' : 'neutral'} title="优先级策略按权重降序尝试；加权随机按权重比例选择">
                            {(strategyKey === 'weighted' || strategyKey === 'priority') ? '权重' : '参考权重'} {t.weight}
                          </Badge>
                          {h ? (
                            <Badge tone={h.state === 'healthy' ? 'success' : h.state === 'cooling' ? 'warning' : 'danger'} title={h.lastError || undefined}>
                              {healthStateLabel(h.state)}
                              {h.latencyMs != null ? ` · ${fmtMs(h.latencyMs)}` : ''}
                            </Badge>
                          ) : (
                            <span className="gw-muted">未采样</span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </Card>
            )
          })}
        </div>
      )}

      <Modal
        open={modalOpen}
        title={form.id ? '编辑虚拟模型路由' : '新建虚拟模型路由'}
        subtitle={`未指定策略时继承默认：${STRATEGY_LABELS[defaultStrategy] || defaultStrategy}`}
        onClose={() => !saving && setModalOpen(false)}
        width={760}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
              取消
            </Button>
            <Button variant="primary" onClick={submit} loading={saving}>
              {form.id ? '保存修改' : '创建路由'}
            </Button>
          </>
        }
      >
        <div className="gw-form-grid">
          <Field label="虚拟模型名称" required hint="例如 gpt-4o-smart、claude-sonnet">
            <Input
              className="gw-mono"
              value={form.virtualModel}
              autoFocus
              placeholder="gpt-4o-smart"
              onChange={(e) => setForm({ ...form, virtualModel: e.target.value })}
            />
          </Field>
          <Field label="路由策略" hint={strategyHelp}>
            <Select
              value={form.routingStrategy}
              onChange={(e) => setForm({ ...form, routingStrategy: e.target.value as RouteForm['routingStrategy'] })}
            >
              {STRATEGY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>

          <div className="gw-form-full">
            <div className="gw-row-between" style={{ marginBottom: 8 }}>
              <div>
                <span className="gw-field__label">上游目标链</span>
                <span className="gw-field__hint" style={{ display: 'block' }}>
                  按策略排序后依次尝试；权重用于优先级排序或加权随机比例。
                </span>
              </div>
              <Button size="sm" icon="plus" onClick={addTarget}>
                添加目标
              </Button>
            </div>
            <div className="gw-target-editor">
              {form.targets.map((t, i) => {
                const provider = providerById.get(t.providerId)
                const listId = `provider-models-${form.id || 'new'}-${i}`
                return (
                  <div key={i} className="gw-target-editor__row">
                    <div className="gw-target-editor__index">{i + 1}</div>
                    <Select
                      value={t.providerId}
                      onChange={(e) => updateTarget(i, { providerId: e.target.value, modelId: '' })}
                      aria-label="服务商"
                    >
                      <option value="">选择服务商…</option>
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}（{PROTOCOL_SHORT[p.protocol]}{p.enabled ? '' : ' · 已禁用'}）
                        </option>
                      ))}
                    </Select>
                    <Input
                      className="gw-mono"
                      value={t.modelId}
                      list={listId}
                      placeholder={provider ? `上游模型 ID（如 ${provider.models[0] || 'gpt-4o'}）` : '上游模型 ID'}
                      onChange={(e) => updateTarget(i, { modelId: e.target.value })}
                      aria-label="上游模型 ID"
                    />
                    <datalist id={listId}>
                      {(provider?.models || []).map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                    <div className="gw-target-editor__weight" title="权重 / 优先级数值（越大越靠前）">
                      <Input
                        type="number"
                        min={0}
                        step={0.1}
                        value={t.weight}
                        onChange={(e) => updateTarget(i, { weight: e.target.value })}
                        aria-label="权重"
                      />
                    </div>
                    <label className="gw-target-editor__enabled" title="启用该目标">
                      <input
                        type="checkbox"
                        checked={t.enabled}
                        onChange={(e) => updateTarget(i, { enabled: e.target.checked })}
                      />
                      <span>启用</span>
                    </label>
                    <div className="gw-target-editor__actions">
                      <IconButton icon="arrowUp" label="上移" onClick={() => moveTarget(i, -1)} disabled={i === 0} />
                      <IconButton icon="arrowDown" label="下移" onClick={() => moveTarget(i, 1)} disabled={i === form.targets.length - 1} />
                      <IconButton icon="trash" label="移除目标" tone="danger" onClick={() => removeTarget(i)} />
                    </div>
                  </div>
                )
              })}
            </div>
            {form.targets.length === 0 && <p className="gw-muted">至少需要一个上游目标，点击右上角“添加目标”。</p>}
          </div>

          <div className="gw-form-full gw-row-between">
            <div>
              <strong style={{ fontSize: 13 }}>启用该虚拟模型</strong>
              <p className="gw-muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                禁用后 /v1/models 不再展示该模型，请求会返回 404 route_not_found。
              </p>
            </div>
            <Switch checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label="启用路由" />
          </div>
          {formError && <div className="gw-form-full gw-alert gw-alert--danger">{formError}</div>}
        </div>
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title={deleteTarget ? `删除虚拟模型「${deleteTarget.virtualModel}」？` : '删除路由'}
        message="删除后客户端将无法再通过该虚拟模型发起请求，此操作不可撤销。"
        confirmLabel="确认删除"
        danger
        loading={deleting}
        onCancel={() => !deleting && setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />

      <Modal
        open={!!testTarget}
        title={testTarget ? `测试路由：${testTarget.virtualModel}` : '测试路由'}
        subtitle="发送一次真实请求，不计入日志与统计"
        onClose={() => !testLoading && setTestTarget(null)}
        width={640}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTestTarget(null)} disabled={testLoading}>
              关闭
            </Button>
            <Button variant="primary" icon="zap" onClick={runTest} loading={testLoading}>
              发送测试请求
            </Button>
          </>
        }
      >
        <div className="gw-stack-sm">
          <Field label="测试提示词" hint="走完整路由与故障转移链路">
            <Input value={testPrompt} onChange={(e) => setTestPrompt(e.target.value)} disabled={testLoading} />
          </Field>
          {testLoading && !testResult && (
            <div className="gw-loading">
              <Spinner size={20} />
              <span>正在请求上游…</span>
            </div>
          )}
          {testResult && (
            <div className={cx('gw-test-result', testResult.ok ? 'gw-test-result--ok' : 'gw-test-result--fail')}>
              <div className="gw-test-result__head">
                <Badge tone={testResult.ok ? 'success' : 'danger'}>{testResult.ok ? '测试成功' : '测试失败'}</Badge>
                {testResult.latencyMs != null && <span className="gw-muted">{fmtMs(testResult.latencyMs)}</span>}
                {testResult.providerName && (
                  <span className="gw-muted">
                    {testResult.providerName} / <span className="gw-mono">{testResult.resolvedModel}</span>
                  </span>
                )}
              </div>
              {testResult.ok ? (
                <>
                  <div className="gw-code">
                    <pre>{testResult.content || '（空响应）'}</pre>
                  </div>
                  {testResult.usage && (
                    <div className="gw-muted" style={{ fontSize: 12 }}>
                      Tokens：输入 {fmtTokens(testResult.usage.promptTokens)} · 输出 {fmtTokens(testResult.usage.completionTokens)} · 合计 {fmtTokens(testResult.usage.totalTokens)}
                    </div>
                  )}
                </>
              ) : (
                <div className="gw-alert gw-alert--danger" style={{ marginTop: 8 }}>
                  <span className="gw-alert__text">
                    {errorClassLabel(testResult.errorClass)}：{testResult.error}
                  </span>
                </div>
              )}
            </div>
          )}
          {testResult && testResult.attempts.length > 0 && (
            <div className="gw-table-wrap">
              <table className="gw-table gw-table--compact">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>服务商</th>
                    <th>上游模型</th>
                    <th>结果</th>
                    <th>耗时</th>
                    <th>错误</th>
                  </tr>
                </thead>
                <tbody>
                  {testResult.attempts.map((a, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      <td>{a.providerName}</td>
                      <td className="gw-mono">{a.modelId}</td>
                      <td>
                        <Badge tone={a.ok ? 'success' : 'danger'}>{a.ok ? (a.resolved ? '命中' : '成功') : '失败'}</Badge>
                      </td>
                      <td>{fmtMs(a.latencyMs)}</td>
                      <td className="gw-muted">{a.errorClass ? errorClassLabel(a.errorClass) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Modal>
    </div>
  )
}
