import { useCallback, useEffect, useRef, useState } from 'react'
import { getApi, isDevMock } from '../lib/api'
import type { GatewayStatus, TabKey } from '../lib/types'
import { cx } from '../lib/format'
import { Icon, type IconName } from './Icon'
import { ErrorBanner, Spinner, useToast } from './ui'
import Overview from '../pages/Overview'
import Providers from '../pages/Providers'
import RoutesPage from '../pages/Routes'
import ApiKeys from '../pages/ApiKeys'
import Logs from '../pages/Logs'
import Stats from '../pages/Stats'
import SettingsPage from '../pages/Settings'

interface TabDef {
  key: TabKey
  label: string
  icon: IconName
}

const TABS: TabDef[] = [
  { key: 'overview', label: '概览', icon: 'activity' },
  { key: 'providers', label: '服务商', icon: 'server' },
  { key: 'routes', label: '虚拟模型', icon: 'route' },
  { key: 'apiKeys', label: 'API Key', icon: 'key' },
  { key: 'logs', label: '请求日志', icon: 'fileText' },
  { key: 'stats', label: '统计', icon: 'barChart' },
  { key: 'settings', label: '设置', icon: 'settings' },
]

export default function GatewayApp() {
  const api = getApi()
  const { notify } = useToast()
  const [status, setStatus] = useState<GatewayStatus | null>(null)
  const [tab, setTab] = useState<TabKey>('overview')
  const [refreshKey, setRefreshKey] = useState(0)
  const [busy, setBusy] = useState<'start' | 'stop' | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const [counts, setCounts] = useState<{ providers: number; routes: number; apiKeys: number } | null>(null)
  const mainRef = useRef<HTMLDivElement | null>(null)

  const loadStatus = useCallback(async () => {
    try {
      const s = await api.getStatus()
      setStatus(s)
      setBootError(null)
    } catch (err: any) {
      setBootError(err?.message || '无法获取网关状态')
    }
  }, [api])

  const loadCounts = useCallback(async () => {
    try {
      const [providers, routes, keys] = await Promise.all([api.listProviders(), api.listRoutes(), api.listApiKeys()])
      setCounts({ providers: providers.length, routes: routes.length, apiKeys: keys.length })
    } catch {
      // counts are decorative
    }
  }, [api])

  const refreshAll = useCallback(() => {
    setRefreshKey((k) => k + 1)
    loadStatus()
    loadCounts()
  }, [loadStatus, loadCounts])

  useEffect(() => {
    loadStatus()
    loadCounts()
    const timer = window.setInterval(() => {
      loadStatus()
    }, 2500)
    return () => window.clearInterval(timer)
  }, [loadStatus, loadCounts])

  useEffect(() => {
    loadCounts()
  }, [refreshKey, loadCounts])

  const doAction = async (action: 'start' | 'stop') => {
    setBusy(action)
    try {
      const next = action === 'start' ? await api.start() : await api.stop()
      setStatus(next)
      if (action === 'start') notify('网关已启动，可以开始转发 LLM 请求', 'success')
      else notify('网关已停止', 'info')
      loadCounts()
    } catch (err: any) {
      notify(err?.message || (action === 'start' ? '启动失败' : '停止失败'), 'error')
      await loadStatus()
    } finally {
      setBusy(null)
    }
  }

  const navigate = useCallback((next: TabKey) => {
    setTab(next)
    if (mainRef.current) mainRef.current.scrollTop = 0
  }, [])

  const running = !!status?.running
  const page = (() => {
    switch (tab) {
      case 'overview':
        return (
          <Overview
            status={status}
            refreshKey={refreshKey}
            onNavigate={navigate}
            onTogglePower={() => doAction(running ? 'stop' : 'start')}
            powerBusy={busy}
          />
        )
      case 'providers':
        return <Providers refreshKey={refreshKey} onChanged={refreshAll} onNavigate={navigate} />
      case 'routes':
        return <RoutesPage refreshKey={refreshKey} onChanged={refreshAll} onNavigate={navigate} />
      case 'apiKeys':
        return <ApiKeys refreshKey={refreshKey} onChanged={refreshAll} onNavigate={navigate} />
      case 'logs':
        return <Logs refreshKey={refreshKey} onChanged={refreshAll} />
      case 'stats':
        return <Stats refreshKey={refreshKey} onNavigate={navigate} />
      case 'settings':
        return <SettingsPage status={status} refreshKey={refreshKey} onChanged={refreshAll} />
      default:
        return null
    }
  })()

  if (!status && !bootError) {
    return (
      <div className="gw-shell gw-shell--loading">
        <Spinner size={24} />
        <span>正在连接网关…</span>
      </div>
    )
  }

  return (
    <div className="gw-shell">
      <header className="gw-header">
        <nav className="gw-tabs" aria-label="网关功能导航">
          {TABS.map((t) => {
            const badge =
              t.key === 'providers'
                ? counts?.providers
                : t.key === 'routes'
                  ? counts?.routes
                  : t.key === 'apiKeys'
                    ? counts?.apiKeys
                    : undefined
            return (
              <button
                key={t.key}
                type="button"
                className={cx('gw-tab', tab === t.key && 'gw-tab--active')}
                onClick={() => navigate(t.key)}
                role="tab"
                aria-selected={tab === t.key}
              >
                <Icon name={t.icon} size={15} />
                <span>{t.label}</span>
                {badge != null && badge > 0 && <span className="gw-tab__badge">{badge}</span>}
              </button>
            )
          })}
        </nav>
      </header>

      <main className="gw-main" ref={mainRef}>
        <div className="gw-container">
          {bootError ? (
            <ErrorBanner message={bootError} onRetry={loadStatus} />
          ) : (
            page
          )}
          {isDevMock && (
            <div className="gw-footer-note">
              预览模式使用模拟数据；在 ZTools 中运行将连接真实网关服务。
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
