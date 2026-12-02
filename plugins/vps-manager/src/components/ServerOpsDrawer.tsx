import { useEffect, useState } from 'react'
import {
  Activity,
  Cpu,
  FileSliders,
  HardDrive,
  Network,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Server,
  Square,
  Terminal,
  Wifi,
  X
} from 'lucide-react'
import { formatBytes, formatMb, formatUptime } from '../lib/format'
import type { ConfirmRequest, RemoteProxyDiscovery, VpsMetrics, VpsProfile } from '../types'

interface ServerOpsDrawerProps {
  open: boolean
  profile: VpsProfile | null
  metrics: VpsMetrics | undefined
  discoveredProxy?: RemoteProxyDiscovery
  liveMonitorEnabled: boolean
  onToggleLiveMonitor: () => void
  onSshConnected: (profile: VpsProfile, options?: { silent?: boolean; forceDiscover?: boolean }) => Promise<void>
  onUpdateMetrics: (profileId: string, metrics: VpsMetrics) => void
  onJumpToRules: () => void
  onClose: () => void
  requestConfirm: (req: ConfirmRequest) => Promise<boolean>
  notify: (msg: string, isError?: boolean) => void
}

const QUICK_COMMANDS = [
  { label: 'BBR 状态', cmd: 'sysctl net.ipv4.tcp_congestion_control net.core.default_qdisc', mutating: false },
  {
    label: '开启 BBR',
    cmd: 'grep -q "tcp_congestion_control=bbr" /etc/sysctl.conf || (echo "net.core.default_qdisc=fq" >> /etc/sysctl.conf && echo "net.ipv4.tcp_congestion_control=bbr" >> /etc/sysctl.conf); sysctl -p',
    mutating: true
  },
  {
    label: '防火墙',
    cmd: 'ufw status verbose 2>/dev/null || firewall-cmd --list-all 2>/dev/null || iptables -L -n | head -n 30',
    mutating: false
  },
  { label: '监听端口', cmd: 'ss -tulnp | head -n 35', mutating: false },
  { label: '系统负载', cmd: 'uptime && free -h && df -h /', mutating: false }
]

const DEFAULT_SERVICES = [
  { name: 'sing-box', active: false, status: 'inactive', installed: false },
  { name: 'xray', active: false, status: 'inactive', installed: false },
  { name: 'v2ray', active: false, status: 'inactive', installed: false },
  { name: 'mihomo', active: false, status: 'inactive', installed: false },
  { name: 'clash', active: false, status: 'inactive', installed: false },
  { name: 'hysteria-server', active: false, status: 'inactive', installed: false },
  { name: 'shadowsocks-rust', active: false, status: 'inactive', installed: false },
  { name: 'ssserver', active: false, status: 'inactive', installed: false }
]

export function ServerOpsDrawer({
  open,
  profile,
  metrics,
  discoveredProxy,
  liveMonitorEnabled,
  onToggleLiveMonitor,
  onSshConnected,
  onUpdateMetrics,
  onJumpToRules,
  onClose,
  requestConfirm,
  notify
}: ServerOpsDrawerProps) {
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [terminalByVps, setTerminalByVps] = useState<
    Record<string, { input: string; title: string; output: string }>
  >({})

  const profileId = profile?.id || '__default__'
  const termState = terminalByVps[profileId] || {
    input: 'uname -a && uptime && free -h',
    title: '命令与日志输出',
    output: ''
  }
  const commandInput = termState.input
  const terminalTitle = termState.title
  const terminalOutput = termState.output

  const updateTermState = (patch: Partial<{ input: string; title: string; output: string }>) => {
    setTerminalByVps((prev) => {
      const current = prev[profileId] || {
        input: 'uname -a && uptime && free -h',
        title: '命令与日志输出',
        output: ''
      }
      return { ...prev, [profileId]: { ...current, ...patch } }
    })
  }
  const setCommandInput = (input: string) => updateTermState({ input })
  const setTerminalTitle = (title: string) => updateTermState({ title })
  const setTerminalOutput = (output: string) => updateTermState({ output })

  useEffect(() => {
    if (open && profile && window.vpsManager) {
      void onSshConnected(profile, { silent: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, profile?.id])

  if (!open || !profile) return null

  const requireBridge = () => {
    if (!window.vpsManager) {
      notify('当前处于浏览器预览模式，请在 ZTools 中运行以启用 SSH 能力', true)
      return null
    }
    return window.vpsManager
  }

  const handleTestSsh = async () => {
    const bridge = requireBridge()
    if (!bridge) return
    setBusyAction('test')
    try {
      const res = await bridge.ssh.testConnection(profile)
      setTerminalTitle(`SSH 连通性测试 · ${profile.name}`)
      setTerminalOutput(`连接成功！延迟: ${res.latencyMs} ms\n系统: ${res.os}\n内核: ${res.kernel}`)
      notify(`SSH 连接成功 (${res.latencyMs} ms)，正在刷新监控与已有代理配置…`)
      void onSshConnected(profile, { silent: true, forceDiscover: true })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setTerminalTitle('连接失败')
      setTerminalOutput(msg)
      notify(msg, true)
    } finally {
      setBusyAction(null)
    }
  }

  const handleRefreshMetrics = async () => {
    const bridge = requireBridge()
    if (!bridge) return
    setBusyAction('metrics')
    try {
      const next = await bridge.ssh.collectMetrics(profile)
      onUpdateMetrics(profile.id, next)
      notify(`已刷新 ${profile.name} 监控`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setBusyAction(null)
    }
  }

  const handleServiceAction = async (serviceName: string, action: string) => {
    const bridge = requireBridge()
    if (!bridge) return
    if (action !== 'logs' && action !== 'status') {
      const actionLabel = action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启'
      const confirmed = await requestConfirm({
        title: `确认${actionLabel}服务器代理服务`,
        target: `${profile.name} (${profile.username}@${profile.host}:${profile.port})`,
        description: `将在远端服务器上执行 systemctl ${action} ${serviceName}。`,
        details:
          action === 'stop'
            ? [`停止 ${serviceName} 会立即中断通过该节点转发的网络连接。`]
            : action === 'restart'
              ? [`重启 ${serviceName} 会短暂中断当前连接。`]
              : [`将启动 ${serviceName} systemd 服务。`],
        danger: action === 'stop',
        confirmText: `确认${actionLabel} ${serviceName}`
      })
      if (!confirmed) return
    }
    setBusyAction(`svc:${serviceName}:${action}`)
    try {
      const res = await bridge.ssh.manageService(profile, serviceName, action)
      setTerminalTitle(`${serviceName} · ${action}`)
      setTerminalOutput([res.stdout, res.stderr].filter(Boolean).join('\n') || `(exit code ${res.code})`)
      if (action !== 'logs' && action !== 'status') {
        const next = await bridge.ssh.collectMetrics(profile)
        onUpdateMetrics(profile.id, next)
      }
      notify(`服务 ${serviceName} 执行 ${action} 完成`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setBusyAction(null)
    }
  }

  const handleExecCommand = async (cmdOverride?: string, options?: { skipConfirm?: boolean }) => {
    const bridge = requireBridge()
    if (!bridge) return
    const cmd = (cmdOverride ?? commandInput).trim()
    if (!cmd) {
      notify('请输入要执行的命令', true)
      return
    }
    if (!options?.skipConfirm) {
      const confirmed = await requestConfirm({
        title: '确认在服务器执行 Shell 命令',
        target: `${profile.name} (${profile.username}@${profile.host}:${profile.port})`,
        description: '即将在远端 VPS 上执行以下 Shell 命令，该操作可能修改服务器配置、进程状态或文件，请确认无误后继续。',
        commandPreview: cmd,
        danger: true,
        confirmText: '确认执行命令'
      })
      if (!confirmed) return
    }
    setBusyAction('exec')
    try {
      const res = await bridge.ssh.execCommand(profile, cmd, { timeoutMs: 45000 })
      setTerminalTitle(`$ ${cmd}`)
      setTerminalOutput(
        [res.stdout, res.stderr ? `[stderr]\n${res.stderr}` : ''].filter(Boolean).join('\n') ||
          `(命令完成，退出码: ${res.code})`
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setTerminalTitle(`$ ${cmd}`)
      setTerminalOutput(msg)
      notify(msg, true)
    } finally {
      setBusyAction(null)
    }
  }

  const memPercent =
    metrics && metrics.memTotalMb > 0 ? Math.round((metrics.memUsedMb / metrics.memTotalMb) * 100) : 0

  return (
    <div className="qx-drawer-backdrop" onClick={onClose}>
      <div className="qx-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="qx-drawer-header">
          <div>
            <div className="row-gap">
              <Server size={15} style={{ color: 'var(--accent)' }} />
              <span style={{ fontWeight: 700, fontSize: 14 }}>{profile.name}</span>
              <span className="badge badge-info mono">
                {profile.username}@{profile.host}:{profile.port}
              </span>
              {liveMonitorEnabled ? (
                <span className="qx-live-pill">
                  <span className="qx-live-dot" />
                  实时 1s
                </span>
              ) : (
                <span className="badge badge-muted">监控已暂停</span>
              )}
            </div>
            {metrics && (
              <div className="muted-text" style={{ marginTop: 3, fontSize: 11.5 }}>
                {metrics.os} · {metrics.arch} · BBR: {metrics.bbr} · 运行 {formatUptime(metrics.uptimeSeconds)}
              </div>
            )}
          </div>

          <div className="row-gap">
            <button
              className="btn btn-xs"
              onClick={onToggleLiveMonitor}
              title={liveMonitorEnabled ? '暂停每秒自动刷新' : '开启每秒自动刷新'}
            >
              {liveMonitorEnabled ? <Pause size={12} /> : <Play size={12} />}
              {liveMonitorEnabled ? '暂停' : '实时 1s'}
            </button>
            <button className="btn btn-xs" onClick={handleTestSsh} disabled={busyAction !== null}>
              <Wifi size={12} /> {busyAction === 'test' ? '测试中' : '测试连接'}
            </button>
            <button className="btn btn-xs btn-primary" onClick={handleRefreshMetrics} disabled={busyAction !== null}>
              <RefreshCw size={12} className={busyAction === 'metrics' ? 'icon-spin' : ''} /> {busyAction === 'metrics' ? '采集中' : '刷新监控'}
            </button>
            <button className="btn btn-xs btn-ghost" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="qx-drawer-body">
          {discoveredProxy?.found && (
            <div className="qx-info-banner">
              <div>
                <div style={{ fontWeight: 650 }}>
                  检测到已有代理程序：{discoveredProxy.primaryService}
                </div>
                <div className="muted-text mono" style={{ fontSize: 11.5, marginTop: 2 }}>
                  {discoveredProxy.configPath || '已安装服务'}
                  {discoveredProxy.rulesCount > 0 ? ` · ${discoveredProxy.rulesCount} 条规则` : ''}
                  {discoveredProxy.proxiesCount > 0 ? ` · ${discoveredProxy.proxiesCount} 个节点` : ''}
                </div>
              </div>
              <button
                className="btn btn-xs btn-primary"
                onClick={() => {
                  onClose()
                  onJumpToRules()
                }}
              >
                <FileSliders size={12} /> 查看分流规则
              </button>
            </div>
          )}

          <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
            <div className="kpi-card">
              <div className="kpi-label">
                <span>CPU</span>
                <Cpu size={13} />
              </div>
              <div className="kpi-value">{metrics ? `${metrics.cpuUsage}%` : '—'}</div>
              <div className="kpi-sub">
                {metrics ? `${metrics.cpuCores} 核 · 负载 ${metrics.loadAvg}` : '连接 SSH 自动采集中…'}
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>内存</span>
                <Activity size={13} />
              </div>
              <div className="kpi-value">{metrics ? `${memPercent}%` : '—'}</div>
              <div className="kpi-sub">
                {metrics ? `${formatMb(metrics.memUsedMb)} / ${formatMb(metrics.memTotalMb)}` : '等待采集'}
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>磁盘</span>
                <HardDrive size={13} />
              </div>
              <div className="kpi-value">{metrics ? `${metrics.diskPercent}%` : '—'}</div>
              <div className="kpi-sub">
                {metrics ? `${formatMb(metrics.diskUsedMb)} / ${formatMb(metrics.diskTotalMb)}` : '等待采集'}
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>实时网速 / 流量</span>
                <Network size={13} />
              </div>
              <div className="kpi-value" style={{ fontSize: 15 }}>
                {metrics
                  ? typeof metrics.rxSpeedBps === 'number'
                    ? `↓ ${formatBytes(metrics.rxSpeedBps)}/s · ↑ ${formatBytes(metrics.txSpeedBps || 0)}/s`
                    : `↓ ${formatBytes(metrics.rxBytes)}`
                  : '—'}
              </div>
              <div className="kpi-sub">
                {metrics
                  ? `累计 ↓ ${formatBytes(metrics.rxBytes)} · ↑ ${formatBytes(metrics.txBytes)}`
                  : '等待采集'}
              </div>
            </div>
          </div>

          <div className="qx-card">
            <div className="card-header">
              <span className="qx-section-title">代理服务进程 (systemd)</span>
            </div>
            <div className="services-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
              {(metrics?.services || DEFAULT_SERVICES).map((svc) => (
                <div key={svc.name} className="service-card">
                  <div className="service-top">
                    <span className="service-name">{svc.name}</span>
                    <span
                      className={`badge ${
                        svc.active ? 'badge-success' : svc.installed ? 'badge-warning' : 'badge-muted'
                      }`}
                    >
                      {svc.active ? '运行中' : svc.installed ? (svc.status === 'inactive' ? '已停止' : svc.status) : '未安装'}
                    </span>
                  </div>
                  <div className="service-actions">
                    <button
                      className="btn btn-xs"
                      disabled={busyAction !== null}
                      onClick={() => handleServiceAction(svc.name, 'start')}
                    >
                      <Play size={11} /> 启动
                    </button>
                    <button
                      className="btn btn-xs"
                      disabled={busyAction !== null}
                      onClick={() => handleServiceAction(svc.name, 'restart')}
                    >
                      <RotateCw size={11} /> 重启
                    </button>
                    <button
                      className="btn btn-xs"
                      disabled={busyAction !== null}
                      onClick={() => handleServiceAction(svc.name, 'stop')}
                    >
                      <Square size={11} /> 停止
                    </button>
                    <button
                      className="btn btn-xs btn-ghost"
                      disabled={busyAction !== null}
                      onClick={() => handleServiceAction(svc.name, 'logs')}
                    >
                      日志
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="qx-card">
            <div className="card-header">
              <span className="qx-section-title">
                <Terminal size={12} style={{ marginRight: 5 }} />
                快捷运维与命令执行
              </span>
            </div>
            <div className="row-gap" style={{ marginBottom: 10 }}>
              {QUICK_COMMANDS.map((q) => (
                <button
                  key={q.label}
                  className="btn btn-xs btn-ghost"
                  disabled={busyAction !== null}
                  onClick={() => {
                    setCommandInput(q.cmd)
                    handleExecCommand(q.cmd, { skipConfirm: !q.mutating })
                  }}
                >
                  {q.label}
                </button>
              ))}
            </div>
            <div className="row-gap" style={{ marginBottom: 8 }}>
              <input
                className="input mono"
                style={{ flex: 1 }}
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleExecCommand()
                }}
                placeholder="输入远端 Shell 命令…"
              />
              <button
                className="btn btn-sm btn-primary"
                disabled={busyAction !== null}
                onClick={() => handleExecCommand()}
              >
                {busyAction === 'exec' ? '执行中…' : '执行'}
              </button>
            </div>
            <div className="muted-text" style={{ marginBottom: 4, fontSize: 11.5 }}>{terminalTitle}</div>
            <pre className="terminal-box" style={{ margin: 0, maxHeight: 190 }}>
              {terminalOutput || '等待执行命令或查看服务日志…'}
            </pre>

            {metrics && metrics.ports.length > 0 && (
              <details style={{ marginTop: 10 }}>
                <summary style={{ cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 12 }}>
                  监听端口 ({metrics.ports.length} 条)
                </summary>
                <pre className="terminal-box" style={{ marginTop: 6 }}>
                  {metrics.ports.join('\n')}
                </pre>
              </details>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
