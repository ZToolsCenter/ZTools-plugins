import { useCallback, useEffect, useMemo, useState } from 'react'
import { getApi } from '../lib/api'
import type { ApiKey, HealthEntry, OverviewResponse, Provider, RequestLog, Route, StatBucket, StatsResponse, TabKey } from '../lib/types'
import {
  addDays,
  cx,
  errorClassLabel,
  fmtMs,
  fmtNumber,
  fmtTime,
  fmtTokens,
  fmtTps,
  healthStateLabel,
  localDateKey,
  rangeForDays,
  statusLabel,
  STRATEGY_LABELS,
  truncate,
} from '../lib/format'
import { Badge, Button, Card, EmptyState, ErrorBanner, Segmented, Spinner } from '../components/ui'

interface StatsProps {
  refreshKey: number
  onNavigate: (tab: TabKey) => void
}

type RangeKey = '1' | '7' | '30'
type GroupKey = 'model' | 'provider' | 'apiKey' | 'target'

export default function Stats({ refreshKey, onNavigate }: StatsProps) {
  const api = getApi()
  const [range, setRange] = useState<RangeKey>('7')
  const [groupBy, setGroupBy] = useState<GroupKey>('model')
  const [stats, setStats] = useState<StatsResponse | null>(null)
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [overview14, setOverview14] = useState<OverviewResponse | null>(null)
  const [providers, setProviders] = useState<Provider[]>([])
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([])
  const [routes, setRoutes] = useState<Route[]>([])
  const [health, setHealth] = useState<HealthEntry[]>([])
  const [recentLogs, setRecentLogs] = useState<RequestLog[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const rangeOpts = rangeForDays(Number(range))
      const opts14 = rangeForDays(14)
      const [st, ov, ov14, provs, keys, rts, hlth, logs] = await Promise.all([
        api.queryStats({ groupBy, ...rangeOpts }),
        api.getOverview(rangeOpts),
        api.getOverview(opts14),
        api.listProviders(),
        api.listApiKeys(),
        api.listRoutes(),
        api.getHealth(),
        api.listLogs({ limit: 6 }),
      ])
      setStats(st)
      setOverview(ov)
      setOverview14(ov14)
      setProviders(provs)
      setApiKeys(keys)
      setRoutes(rts)
      setHealth(hlth)
      setRecentLogs(logs.entries)
      setError(null)
    } catch (err: any) {
      setError(err?.message || '加载统计失败')
    } finally {
      setLoading(false)
    }
  }, [api, range, groupBy])

  useEffect(() => {
    setLoading(true)
    load()
  }, [load, refreshKey])

  useEffect(() => {
    const timer = window.setInterval(() => load(), 8000)
    return () => window.clearInterval(timer)
  }, [load])

  const providerById = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers])
  const keyById = useMemo(() => new Map(apiKeys.map((k) => [k.id, k])), [apiKeys])
  const routeStrategy = useMemo(() => new Map(routes.map((r) => [r.virtualModel, r])), [routes])

  const chartDays = useMemo(() => {
    const today = new Date()
    const days: Array<{ date: string; label: string; count: number; errors: number; tokens: number }> = []
    const byDate = new Map((overview14?.series || []).map((s) => [s.date, s]))
    for (let i = 13; i >= 0; i--) {
      const d = addDays(today, -i)
      const key = localDateKey(d)
      const row = byDate.get(key)
      days.push({
        date: key,
        label: `${d.getMonth() + 1}/${d.getDate()}`,
        count: row?.count || 0,
        errors: row?.error_count || 0,
        tokens: row?.total_tokens || 0,
      })
    }
    return days
  }, [overview14])

  const maxCount = Math.max(1, ...chartDays.map((d) => d.count))

  function resolveBucket(bucket: string): { primary: string; secondary?: string } {
    if (groupBy === 'model') {
      const arrow = routeStrategy.get(bucket)
      return {
        primary: bucket,
        secondary: arrow ? `默认策略：${STRATEGY_LABELS[arrow.routingStrategy || 'priority'] || ''}` : undefined,
      }
    }
    if (groupBy === 'provider') {
      const p = providerById.get(bucket)
      return { primary: p?.name || bucket, secondary: p ? `${p.vendor} · ${p.protocol}` : bucket }
    }
    if (groupBy === 'apiKey') {
      if (bucket === 'anonymous') return { primary: '匿名调用', secondary: '未携带或未匹配 API Key' }
      const k = keyById.get(bucket)
      return { primary: k?.name || bucket, secondary: k?.keyPrefix || bucket }
    }
    const idx = bucket.indexOf('/')
    const pid = idx >= 0 ? bucket.slice(0, idx) : bucket
    const modelId = idx >= 0 ? bucket.slice(idx + 1) : ''
    const p = providerById.get(pid)
    return { primary: `${p?.name || pid} / ${modelId}`, secondary: bucket }
  }

  const totals = overview?.totals
  const successRate =
    totals && totals.count > 0
      ? Math.round(((totals.count - totals.error_count - totals.cancelled_count) / totals.count) * 1000) / 10
      : null

  if (error) return <ErrorBanner message={error} onRetry={load} />

  return (
    <div className="gw-stack">
      <div className="gw-page-head">
        <div>
          <h1>数据统计</h1>
          <p>按模型、服务商、API Key 与目标汇总用量与性能</p>
        </div>
        <div className="gw-row">
          <Segmented
            value={range}
            onChange={(v) => setRange(v as RangeKey)}
            options={[
              { value: '1', label: '今日' },
              { value: '7', label: '近 7 天' },
              { value: '30', label: '近 30 天' },
            ]}
          />
          <Button size="sm" icon="refresh" variant="ghost" onClick={() => load()}>
            刷新
          </Button>
        </div>
      </div>

      <div className="gw-metrics gw-metrics--compact">
        <MiniMetric label="请求总数" value={fmtNumber(totals?.count)} sub={`成功 ${fmtNumber(totals?.success_count)} · 失败 ${fmtNumber(totals?.error_count)}`} />
        <MiniMetric label="成功率" value={successRate == null ? '—' : `${successRate}%`} sub={`取消 ${fmtNumber(totals?.cancelled_count)}`} />
        <MiniMetric label="总 Tokens" value={fmtTokens(totals?.total_tokens)} sub={`输入 ${fmtTokens(totals?.prompt_tokens)} · 输出 ${fmtTokens(totals?.completion_tokens)}`} />
        <MiniMetric label="故障转移" value={fmtNumber(totals?.failover_count)} />
        <MiniMetric label="平均首字延迟" value={fmtMs(totals?.avg_ttfb_ms)} />
        <MiniMetric label="平均吞吐" value={fmtTps(totals?.avg_throughput_tps)} />
      </div>

      <Card
        title="最近请求"
        actions={
          <Button size="sm" variant="ghost" onClick={() => onNavigate('logs')}>
            全部日志
          </Button>
        }
        padded={false}
      >
        {recentLogs.length === 0 ? (
          <div className="gw-card__pad">
            <EmptyState icon="fileText" title="暂无请求记录" description="发起请求后这里会实时显示记录" />
          </div>
        ) : (
          <div className="gw-table-wrap gw-table-wrap--borderless">
            <table className="gw-table gw-table--compact gw-recent-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>状态</th>
                  <th>虚拟模型</th>
                  <th>上游</th>
                  <th>延迟</th>
                  <th>Tokens</th>
                  <th>备注</th>
                </tr>
              </thead>
              <tbody>
                {recentLogs.map((log) => (
                  <tr key={log.requestId} onClick={() => onNavigate('logs')} className="gw-row-click">
                    <td className="gw-mono">{fmtTime(log.ts)}</td>
                    <td>
                      <Badge tone={log.status === 'success' ? 'success' : log.status === 'cancelled' ? 'neutral' : 'danger'}>
                        {statusLabel(log.status)}
                      </Badge>
                    </td>
                    <td className="gw-strong gw-mono">{log.virtualModel || '—'}</td>
                    <td>
                      <div className="gw-cell-stack">
                        <span>{log.resolvedProviderName || '—'}</span>
                        <span className="gw-muted gw-mono">{log.resolvedModel || ''}</span>
                      </div>
                    </td>
                    <td>{fmtMs(log.totalLatencyMs)}</td>
                    <td>{log.totalTokens > 0 ? fmtTokens(log.totalTokens) : <span className="gw-muted">—</span>}</td>
                    <td>
                      {log.attempts.length > 1 ? (
                        <Badge tone="warning">转移 {log.attempts.length - 1}</Badge>
                      ) : log.status === 'error' ? (
                        <span className="gw-muted" title={log.errorClass || undefined}>
                          {errorClassLabel(log.errorClass)}
                        </span>
                      ) : (
                        <span className="gw-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="gw-grid gw-grid--2">
        <Card
          title="目标健康状态"
          subtitle="异常目标自动排后"
          actions={
            <Button size="sm" variant="ghost" onClick={() => onNavigate('settings')}>
              熔断参数
            </Button>
          }
        >
          {health.length === 0 ? (
            <EmptyState icon="shield" title="暂无健康采样" description="发起请求后显示各目标的延迟与熔断状态。" />
          ) : (
            <div className="gw-health-list">
              {[...health]
                .sort((a, b) => Number(a.healthy) - Number(b.healthy) || b.consecutiveFailures - a.consecutiveFailures)
                .slice(0, 5)
                .map((h) => (
                  <div key={h.key} className="gw-health-row">
                    <div className="gw-health-row__main">
                      <div className="gw-health-row__title">
                        <span
                          className={cx(
                            'gw-dot',
                            h.state === 'healthy' ? 'gw-dot--success' : h.state === 'cooling' ? 'gw-dot--warning' : 'gw-dot--danger'
                          )}
                        />
                        <strong>{h.providerName || h.providerId}</strong>
                        <span className="gw-mono gw-muted">{h.modelId}</span>
                      </div>
                      <div className="gw-health-row__sub">
                        {h.route ? `路由 ${h.route}` : '未被路由引用'}
                        {h.remainingSeconds > 0 ? ` · 剩余 ${h.remainingSeconds}s` : ''}
                        {h.lastError ? ` · ${truncate(h.lastError, 40)}` : ''}
                      </div>
                    </div>
                    <div className="gw-health-row__meta">
                      <Badge tone={h.state === 'healthy' ? 'success' : h.state === 'cooling' ? 'warning' : 'danger'}>
                        {healthStateLabel(h.state)}
                      </Badge>
                      <span className="gw-muted">{h.latencyMs != null ? `EWMA ${fmtMs(h.latencyMs)}` : '无延迟样本'}</span>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </Card>

        <Card
          title="近 14 天请求趋势"
          subtitle="按天汇总请求数"
          actions={<span className="gw-muted">共 {fmtNumber(chartDays.reduce((s, d) => s + d.count, 0))} 次</span>}
        >
          <div className="gw-chart">
            {chartDays.map((d) => {
              const height = d.count > 0 ? Math.max(6, Math.round((d.count / maxCount) * 100)) : 0
              return (
                <div
                  key={d.date}
                  className="gw-chart__col"
                  title={`${d.date}\n请求 ${d.count} · 失败 ${d.errors}\nToken ${fmtTokens(d.tokens)}`}
                >
                  <div className="gw-chart__track">
                    <div
                      className={cx('gw-chart__bar', d.errors > 0 && 'gw-chart__bar--warn')}
                      style={{ height: `${height}%` }}
                    />
                  </div>
                  <span className="gw-chart__label">{d.label}</span>
                </div>
              )
            })}
          </div>
        </Card>
      </div>

      <Card
        title="分组统计"
        subtitle={stats ? `${stats.since} 至 ${stats.until}` : ''}
        actions={
          <Segmented
            value={groupBy}
            onChange={(v) => setGroupBy(v as GroupKey)}
            options={[
              { value: 'model', label: '按模型' },
              { value: 'provider', label: '按服务商' },
              { value: 'apiKey', label: '按 API Key' },
              { value: 'target', label: '按目标' },
            ]}
          />
        }
        padded={false}
      >
        {loading && !stats ? (
          <div className="gw-loading">
            <Spinner size={22} />
            <span>正在计算统计…</span>
          </div>
        ) : !stats || stats.buckets.length === 0 ? (
          <div className="gw-card__pad">
            <EmptyState icon="barChart" title="该时间范围内暂无统计数据" description="发起请求后按所选维度汇总" />
          </div>
        ) : (
          <div className="gw-table-wrap gw-table-wrap--borderless">
            <table className="gw-table">
              <thead>
                <tr>
                  <th>分组</th>
                  <th className="gw-num">请求</th>
                  <th className="gw-num">成功</th>
                  <th className="gw-num">失败</th>
                  <th className="gw-num">转移</th>
                  <th className="gw-num">输入 Tokens</th>
                  <th className="gw-num">输出 Tokens</th>
                  <th className="gw-num">总 Tokens</th>
                  <th className="gw-num">平均延迟</th>
                  <th className="gw-num">平均吞吐</th>
                </tr>
              </thead>
              <tbody>
                {stats.buckets.map((b: StatBucket) => {
                  const resolved = resolveBucket(b.bucket)
                  return (
                    <tr key={b.bucket}>
                      <td>
                        <div className="gw-cell-stack">
                          <span className="gw-strong">{resolved.primary}</span>
                          {resolved.secondary && <span className="gw-muted gw-mono">{resolved.secondary}</span>}
                        </div>
                      </td>
                      <td className="gw-num gw-strong">{fmtNumber(b.count)}</td>
                      <td className="gw-num">{fmtNumber(b.success_count)}</td>
                      <td className="gw-num">{b.error_count > 0 ? <span className="gw-text-danger">{fmtNumber(b.error_count)}</span> : '0'}</td>
                      <td className="gw-num">{b.failover_count > 0 ? <Badge tone="warning">{fmtNumber(b.failover_count)}</Badge> : '0'}</td>
                      <td className="gw-num">{fmtTokens(b.prompt_tokens)}</td>
                      <td className="gw-num">{fmtTokens(b.completion_tokens)}</td>
                      <td className="gw-num gw-strong">{fmtTokens(b.total_tokens)}</td>
                      <td className="gw-num">{fmtMs(b.avg_latency_ms)}</td>
                      <td className="gw-num">{fmtTps(b.avg_throughput_tps)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="每日明细" subtitle="按本地日期汇总" padded={false}>
        {loading && !overview ? (
          <div className="gw-loading">
            <Spinner size={20} />
            <span>加载中…</span>
          </div>
        ) : !overview || overview.series.length === 0 ? (
          <div className="gw-card__pad">
            <EmptyState icon="clock" title="暂无每日数据" />
          </div>
        ) : (
          <div className="gw-table-wrap gw-table-wrap--borderless">
            <table className="gw-table gw-table--compact">
              <thead>
                <tr>
                  <th>日期</th>
                  <th className="gw-num">请求</th>
                  <th className="gw-num">成功</th>
                  <th className="gw-num">失败</th>
                  <th className="gw-num">转移</th>
                  <th className="gw-num">输入 Tokens</th>
                  <th className="gw-num">输出 Tokens</th>
                  <th className="gw-num">总 Tokens</th>
                  <th className="gw-num">平均延迟</th>
                  <th className="gw-num">平均吞吐</th>
                </tr>
              </thead>
              <tbody>
                {[...overview.series].reverse().map((d) => (
                  <tr key={d.date}>
                    <td className="gw-mono">{d.date}</td>
                    <td className="gw-num gw-strong">{fmtNumber(d.count)}</td>
                    <td className="gw-num">{fmtNumber(d.success_count)}</td>
                    <td className="gw-num">{d.error_count > 0 ? <span className="gw-text-danger">{fmtNumber(d.error_count)}</span> : '0'}</td>
                    <td className="gw-num">{fmtNumber(d.failover_count)}</td>
                    <td className="gw-num">{fmtTokens(d.prompt_tokens)}</td>
                    <td className="gw-num">{fmtTokens(d.completion_tokens)}</td>
                    <td className="gw-num gw-strong">{fmtTokens(d.total_tokens)}</td>
                    <td className="gw-num">{fmtMs(d.avg_latency_ms)}</td>
                    <td className="gw-num">{fmtTps(d.avg_throughput_tps)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}

function MiniMetric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className={cx('gw-mini-metric')}>
      <span className="gw-mini-metric__label">{label}</span>
      <strong className="gw-mini-metric__value">{value}</strong>
      {sub && <span className="gw-mini-metric__sub">{sub}</span>}
    </div>
  )
}
