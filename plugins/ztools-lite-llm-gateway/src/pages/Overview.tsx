import { useCallback, useEffect, useMemo, useState } from 'react'
import { DEFAULT_GATEWAY_PORT, getApi, isDevMock } from '../lib/api'
import type { GatewayStatus, HealthEntry, OverviewResponse, Provider, Route, TabKey } from '../lib/types'
import {
  cx,
  fmtMs,
  fmtNumber,
  fmtTokens,
  fmtTps,
  fmtUptime,
  rangeForDays,
  STRATEGY_LABELS,
  truncate,
} from '../lib/format'
import { Badge, Button, Card, CopyButton, ErrorBanner, Segmented, Spinner } from '../components/ui'
import { Icon } from '../components/Icon'

const FALLBACK_BASE_URL = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/v1`

interface OverviewProps {
  status: GatewayStatus | null
  refreshKey: number
  onNavigate: (tab: TabKey) => void
  onTogglePower: () => void
  powerBusy: 'start' | 'stop' | null
}

type RangeKey = '1' | '7' | '30'

export default function Overview({ status, refreshKey, onNavigate, onTogglePower, powerBusy }: OverviewProps) {
  const api = getApi()
  const [range, setRange] = useState<RangeKey>('7')
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [providers, setProviders] = useState<Provider[]>([])
  const [routes, setRoutes] = useState<Route[]>([])
  const [health, setHealth] = useState<HealthEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const rangeOpts = rangeForDays(Number(range))
      const [ov, prov, rts, hlth] = await Promise.all([
        api.getOverview(rangeOpts),
        api.listProviders(),
        api.listRoutes(),
        api.getHealth(),
      ])
      setOverview(ov)
      setProviders(prov)
      setRoutes(rts)
      setHealth(hlth)
      setError(null)
    } catch (err: any) {
      setError(err?.message || '加载概览失败')
    } finally {
      setLoading(false)
    }
  }, [api, range])

  useEffect(() => {
    setLoading(true)
    load()
  }, [load, refreshKey])

  useEffect(() => {
    const timer = window.setInterval(() => {
      load()
    }, 6000)
    return () => window.clearInterval(timer)
  }, [load])

  const enabledProviders = providers.filter((p) => p.enabled).length
  const enabledRoutes = routes.filter((r) => r.enabled).length
  const unhealthy = health.filter((h) => !h.healthy)

  const totals = overview?.totals
  const successRate =
    totals && totals.count > 0
      ? Math.round(((totals.count - totals.error_count - totals.cancelled_count) / totals.count) * 1000) / 10
      : null
  const rateTone =
    successRate == null
      ? ''
      : successRate >= 95
        ? 'gw-kpi__value--success'
        : successRate >= 80
          ? 'gw-kpi__value--warning'
          : 'gw-kpi__value--danger'
  const sampleModel = routes.find((r) => r.enabled)?.virtualModel || '<虚拟模型>'
  const snippet = useMemo(() => {
    const lines = [
      `curl ${status?.baseUrl || FALLBACK_BASE_URL}/chat/completions \\`,
      '  -H "Content-Type: application/json" \\',
    ]
    if (status?.requireApiKey) lines.push('  -H "Authorization: Bearer <你的 API Key>" \\')
    lines.push(`  -d '{"model":"${sampleModel}","messages":[{"role":"user","content":"你好"}]}'`)
    return lines.join('\n')
  }, [status?.baseUrl, status?.requireApiKey, sampleModel])

  if (error && !overview) {
    return <ErrorBanner message={error} onRetry={load} />
  }
  if (loading && !overview) {
    return (
      <div className="gw-loading">
        <Spinner size={22} />
        <span>正在加载概览…</span>
      </div>
    )
  }

  return (
    <div className="gw-stack">
      {isDevMock && (
        <div className="gw-alert gw-alert--warning">
          <Icon name="info" size={16} />
          <div className="gw-alert__text">预览模式：当前展示模拟数据，请在 ZTools 中运行插件使用真实网关。</div>
        </div>
      )}
      {status?.lastError && <ErrorBanner message={`网关启动失败：${status.lastError.message}`} />}

      {/* 主状态卡：网关状态、连接地址、启动/停止 */}
      <div className="gw-hero">
        <div className="gw-hero__row">
          <div className="gw-hero__main">
            <div className="gw-hero__title-row">
              <div className={cx('gw-hero__pulse', status?.running ? 'is-on' : status?.lastError ? 'is-error' : 'is-off')} />
              <h1>本地 LLM 路由网关</h1>
              <Badge tone={status?.running ? 'success' : status?.lastError ? 'danger' : 'neutral'}>
                {status?.running ? '运行中' : status?.lastError ? '启动失败' : '已停止'}
              </Badge>
              {status?.running && <span className="gw-muted">已运行 {fmtUptime(status.uptimeMs)}</span>}
              {!status?.running && status?.lastError && (
                <span className="gw-hero__error-note" title={status.lastError.message}>
                  {truncate(status.lastError.message, 48)}
                </span>
              )}
            </div>
          </div>
          <div className="gw-hero__stats">
            <div className="gw-hero__stat">
              <span>服务商</span>
              <strong>
                {enabledProviders}
                <small> / {providers.length}</small>
              </strong>
            </div>
            <div className="gw-hero__stat">
              <span>虚拟模型</span>
              <strong>
                {enabledRoutes}
                <small> / {routes.length}</small>
              </strong>
            </div>
            <div className="gw-hero__stat">
              <span>异常目标</span>
              <strong className={unhealthy.length > 0 ? 'text-warning' : ''}>{unhealthy.length}</strong>
            </div>
          </div>
        </div>
        <div className="gw-hero__row gw-hero__row--bottom">
          <div className="gw-hero__endpoint">
            <Icon name="globe" size={14} />
            <code className="gw-mono">{status?.baseUrl || FALLBACK_BASE_URL}</code>
            <CopyButton text={status?.baseUrl || ''} label="复制 Base URL" />
          </div>
          <Button
            className={cx('gw-hero__power-btn', status?.running ? 'gw-hero__power-btn--stop' : 'gw-hero__power-btn--start')}
            size="sm"
            icon={status?.running ? 'stop' : 'play'}
            loading={powerBusy === 'start' || powerBusy === 'stop'}
            disabled={!!powerBusy}
            onClick={onTogglePower}
          >
            {status?.running ? '停止网关' : '启动网关'}
          </Button>
        </div>
      </div>

      {(providers.length === 0 || routes.length === 0) && (
        <Card
          title="快速开始"
          subtitle="三步完成接入"
          actions={
            <div className="gw-row">
              <Button variant="primary" icon="server" onClick={() => onNavigate('providers')}>
                添加服务商
              </Button>
              <Button icon="route" onClick={() => onNavigate('routes')}>
                创建虚拟模型
              </Button>
            </div>
          }
        >
          <div className="gw-steps">
            <div className={cx('gw-step', providers.length > 0 && 'gw-step--done')}>
              <div className="gw-step__num">{providers.length > 0 ? <Icon name="check" size={14} /> : '1'}</div>
              <div>
                <strong>添加服务商</strong>
                <p>填写 API Base 与 API Key。</p>
              </div>
            </div>
            <div className={cx('gw-step', routes.length > 0 && 'gw-step--done')}>
              <div className="gw-step__num">{routes.length > 0 ? <Icon name="check" size={14} /> : '2'}</div>
              <div>
                <strong>创建虚拟模型路由</strong>
                <p>把多个服务商 / 模型编排成故障转移链。</p>
              </div>
            </div>
            <div className="gw-step">
              <div className="gw-step__num">3</div>
              <div>
                <strong>客户端接入</strong>
                <p>把客户端 Base URL 改为网关地址。</p>
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* 运行指标：概览展示核心指标，其余明细见统计页 */}
      <div className="gw-section">
        <div className="gw-section-head">
          <h2>运行指标</h2>
          <Segmented
            value={range}
            onChange={(v) => setRange(v as RangeKey)}
            options={[
              { value: '1', label: '今日' },
              { value: '7', label: '近 7 天' },
              { value: '30', label: '近 30 天' },
            ]}
          />
        </div>
        <div className="gw-kpi-panel">
          <div className="gw-kpi-primary">
            <div className="gw-kpi">
              <span className="gw-kpi__label">请求总数</span>
              <strong className="gw-kpi__value">{fmtNumber(totals?.count)}</strong>
              <span className="gw-kpi__sub">
                失败 {fmtNumber(totals?.error_count)} · 取消 {fmtNumber(totals?.cancelled_count)}
              </span>
            </div>
            <div className="gw-kpi">
              <span className="gw-kpi__label">成功率</span>
              <strong className={cx('gw-kpi__value', rateTone)}>{successRate == null ? '—' : `${successRate}%`}</strong>
              <span className="gw-kpi__sub">{totals && totals.count > 0 ? `共 ${totals.count} 次请求` : '暂无请求'}</span>
            </div>
            <div className="gw-kpi">
              <span className="gw-kpi__label">总 Tokens</span>
              <strong className="gw-kpi__value">{fmtTokens(totals?.total_tokens)}</strong>
              <span className="gw-kpi__sub">
                输入 {fmtTokens(totals?.prompt_tokens)} · 输出 {fmtTokens(totals?.completion_tokens)}
              </span>
            </div>
          </div>
          <div className="gw-kpi-secondary">
            <div className="gw-kpi-s">
              <span>故障转移</span>
              <b>{fmtNumber(totals?.failover_count)}</b>
            </div>
            <div className="gw-kpi-s">
              <span>平均首字延迟</span>
              <b>{fmtMs(totals?.avg_ttfb_ms)}</b>
            </div>
            <div className="gw-kpi-s">
              <span>平均吞吐</span>
              <b>{fmtTps(totals?.avg_throughput_tps)}</b>
            </div>
          </div>
        </div>
      </div>

      {/* 接入说明（辅助信息） */}
      <Card
        title="客户端接入"
        subtitle="兼容 OpenAI / Anthropic / Gemini 客户端"
        actions={<CopyButton text={snippet} label="复制 cURL" />}
      >
        <div className="gw-access">
          <div className="gw-kv">
            <span>请求地址</span>
            <code className="gw-mono gw-access-url">{status?.baseUrl || FALLBACK_BASE_URL}</code>
          </div>
          <div className="gw-kv">
            <span>可用虚拟模型</span>
            <div className="gw-tags">
              {routes.filter((r) => r.enabled).length === 0 ? (
                <span className="gw-muted">暂无启用路由</span>
              ) : (
                routes
                  .filter((r) => r.enabled)
                  .slice(0, 8)
                  .map((r) => (
                    <span
                      key={r.id}
                      className="gw-tag gw-mono"
                      title={STRATEGY_LABELS[r.routingStrategy || ''] || `继承默认`}
                    >
                      {r.virtualModel}
                    </span>
                  ))
              )}
            </div>
          </div>
          <div className="gw-kv">
            <span>协议入口</span>
            <div className="gw-endpoints">
              <div className="gw-endpoint-row">
                <span className="gw-endpoint-method">POST</span>
                <code className="gw-mono">/v1/chat/completions</code>
                <span className="gw-endpoint-label">OpenAI 兼容</span>
              </div>
              <div className="gw-endpoint-row">
                <span className="gw-endpoint-method">POST</span>
                <code className="gw-mono">/v1/messages</code>
                <span className="gw-endpoint-label">Anthropic Messages</span>
              </div>
              <div className="gw-endpoint-row">
                <span className="gw-endpoint-method">POST</span>
                <code className="gw-mono">/v1beta/models/&#123;model&#125;:generateContent</code>
                <span className="gw-endpoint-label">Gemini</span>
              </div>
              <div className="gw-endpoint-row">
                <span className="gw-endpoint-method">POST</span>
                <code className="gw-mono">/v1/embeddings</code>
                <span className="gw-endpoint-label">Embeddings</span>
              </div>
              <div className="gw-endpoint-row">
                <span className="gw-endpoint-method">GET</span>
                <code className="gw-mono">/v1/models</code>
                <span className="gw-endpoint-label">模型列表</span>
              </div>
            </div>
          </div>
          <div className="gw-access-code">
            <div className="gw-code">
              <pre>{snippet}</pre>
            </div>
            <div className="gw-quickstart__foot">
              <span className="gw-muted">
                {status?.requireApiKey
                  ? '已开启客户端 API Key 认证。'
                  : '未启用客户端认证，可本地直接调用。'}
              </span>
              <Button size="sm" variant="ghost" icon="key" onClick={() => onNavigate('apiKeys')}>
                管理 API Key
              </Button>
            </div>
          </div>
        </div>
      </Card>
    </div>
  )
}
