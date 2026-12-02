import { useEffect, useState } from 'react'
import {
  Activity,
  FileSliders,
  Pause,
  Pencil,
  Play,
  Plus,
  Rocket,
  Server,
  Trash2,
  Waypoints
} from 'lucide-react'
import { formatBytes, formatMb } from '../lib/format'
import { usePreservedScroll } from '../lib/usePreservedScroll'
import type { ConfirmRequest, RemoteProxyDiscovery, SshTunnelInfo, VpsMetrics, VpsProfile } from '../types'
import { DeployDrawer } from './DeployDrawer'
import { ServerOpsDrawer } from './ServerOpsDrawer'
import { VpsProfileModal } from './VpsProfileModal'

interface ServersPanelProps {
  isActive: boolean
  profiles: VpsProfile[]
  selectedVpsId: string
  onSelectVps: (id: string) => void
  onSaveProfile: (profile: VpsProfile) => void
  onDeleteProfile: (id: string) => void
  tunnels: SshTunnelInfo[]
  onTunnelCreated: (tunnel: SshTunnelInfo) => void
  onTunnelClosed: (tunnelId: string) => void
  autoOpenDeployNonce: number
  metricsMap: Record<string, VpsMetrics>
  connectedVpsIds: Record<string, boolean>
  discoveredProxyMap: Record<string, RemoteProxyDiscovery>
  liveMonitorEnabled: boolean
  onToggleLiveMonitor: () => void
  opsOpen: boolean
  onSetOpsOpen: (open: boolean) => void
  onUpdateMetrics: (profileId: string, metrics: VpsMetrics) => void
  onSshConnected: (profile: VpsProfile, options?: { silent?: boolean; forceDiscover?: boolean }) => Promise<void>
  onImportYamlToRules: (yamlText: string, serviceName?: string) => void
  onAppendProxyToRules: (proxyObj: Record<string, unknown>) => void
  onJumpToRules: () => void
  requestConfirm: (req: ConfirmRequest) => Promise<boolean>
  notify: (msg: string, isError?: boolean) => void
}

export function ServersPanel({
  isActive,
  profiles,
  selectedVpsId,
  onSelectVps,
  onSaveProfile,
  onDeleteProfile,
  tunnels,
  onTunnelCreated,
  onTunnelClosed,
  autoOpenDeployNonce,
  metricsMap,
  connectedVpsIds,
  discoveredProxyMap,
  liveMonitorEnabled,
  onToggleLiveMonitor,
  opsOpen,
  onSetOpsOpen,
  onUpdateMetrics,
  onSshConnected,
  onImportYamlToRules,
  onAppendProxyToRules,
  onJumpToRules,
  requestConfirm,
  notify
}: ServersPanelProps) {
  const [modalOpen, setModalOpen] = useState(false)
  const [editingProfile, setEditingProfile] = useState<VpsProfile | null>(null)
  const [deployOpen, setDeployOpen] = useState(false)
  const [busyTunnelId, setBusyTunnelId] = useState<string | null>(null)
  const scrollRef = usePreservedScroll(isActive)

  const activeProfile = profiles.find((p) => p.id === selectedVpsId) || profiles[0] || null

  useEffect(() => {
    if (!selectedVpsId && profiles.length > 0) {
      onSelectVps(profiles[0].id)
    }
  }, [profiles, selectedVpsId, onSelectVps])

  useEffect(() => {
    if (autoOpenDeployNonce > 0) {
      setDeployOpen(true)
    }
  }, [autoOpenDeployNonce])

  const handleSubmitProfile = (profile: VpsProfile, isEdit: boolean) => {
    onSaveProfile(profile)
    onSelectVps(profile.id)
    setModalOpen(false)
    notify(isEdit ? `已更新服务器 ${profile.name}，正在后台刷新监控与代理配置…` : `已添加服务器 ${profile.name}，正在连接刷新监控…`)
    void onSshConnected(profile, { silent: false, forceDiscover: !isEdit })
  }

  const handleOpenTunnel = async (profile: VpsProfile) => {
    if (!window.vpsManager) {
      notify('当前处于浏览器预览模式，请在 ZTools 中建立 SSH 隧道', true)
      return
    }
    setBusyTunnelId(profile.id)
    try {
      const info = await window.vpsManager.ssh.openTunnel(profile, {
        remoteHost: '127.0.0.1',
        remotePort: profile.clashControllerPort || 9090
      })
      onTunnelCreated(info)
      notify(`已建立 SSH 隧道 127.0.0.1:${info.localPort} → ${profile.host}:${info.remotePort}`)
      void onSshConnected(profile, { silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setBusyTunnelId(null)
    }
  }

  return (
    <div ref={scrollRef} className="content-scroll">
      <div className="qx-container">
        <div className="row-between">
          <div>
            <div style={{ fontSize: 15.5, fontWeight: 700 }}>服务器与一键部署</div>
            <div className="muted-text">管理 VPS 节点、一键部署 sing-box / Xray / Hysteria2 / Mihomo 并生成二维码</div>
          </div>

          <div className="row-gap">
            {profiles.length === 0 && (
              <button
                className="btn btn-sm"
                onClick={() => setDeployOpen(true)}
              >
                <Rocket size={13} />
                离线生成部署配置
              </button>
            )}
            <button
              className="btn btn-sm btn-primary"
              onClick={() => {
                setEditingProfile(null)
                setModalOpen(true)
              }}
            >
              <Plus size={13} />
              添加 VPS
            </button>
          </div>
        </div>

        {tunnels.length > 0 && (
          <div className="qx-card">
            <div className="row-between" style={{ marginBottom: 8 }}>
              <span className="qx-section-title">
                <Waypoints size={12} style={{ marginRight: 5 }} />
                活跃 SSH 端口转发隧道 ({tunnels.length})
              </span>
            </div>
            <div className="row-gap">
              {tunnels.map((t) => (
                <div
                  key={t.tunnelId}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '5px 10px',
                    borderRadius: 8,
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)'
                  }}
                >
                  <span className="badge badge-success mono">
                    127.0.0.1:{t.localPort} → {t.host}:{t.remotePort}
                  </span>
                  <span className="muted-text">{t.profileName}</span>
                  <button className="btn btn-xs btn-danger" onClick={() => onTunnelClosed(t.tunnelId)}>
                    断开
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {profiles.length === 0 ? (
          <div className="empty-state">
            <Server size={30} style={{ opacity: 0.55, marginBottom: 8 }} />
            <div style={{ fontWeight: 650, marginBottom: 6 }}>还没有添加 VPS 服务器</div>
            <div className="muted-text">
              请点击右上角「添加 VPS」添加 Linux 服务器，或先点击「离线生成部署配置」预览安装脚本与分享配置。
            </div>
          </div>
        ) : (
          <div className="qx-server-grid">
            {profiles.map((item) => {
              const isSelected = activeProfile?.id === item.id
              const metrics = metricsMap[item.id]
              const discovered = discoveredProxyMap[item.id]
              const isConnected = Boolean(connectedVpsIds[item.id] || metrics)
              const isLiveHere = isConnected && isSelected && liveMonitorEnabled
              const memPercent =
                metrics && metrics.memTotalMb > 0
                  ? Math.round((metrics.memUsedMb / metrics.memTotalMb) * 100)
                  : 0
              const activeSvcCount = metrics ? metrics.services.filter((s) => s.active).length : 0

              return (
                <div
                  key={item.id}
                  className={`qx-server-card ${isSelected ? 'active' : ''}`}
                  onClick={() => onSelectVps(item.id)}
                >
                  <div className="qx-server-header">
                    <div className="qx-server-title-group">
                      <span className="qx-server-name" title={item.name}>{item.name}</span>
                      <span className="badge badge-muted">{item.authType === 'key' ? 'KEY' : 'PWD'}</span>
                      {isLiveHere ? (
                        <span className="qx-live-pill" title="每 1 秒自动刷新监控">
                          <span className="qx-live-dot" />
                          实时 1s
                        </span>
                      ) : (
                        isConnected && <span className="badge badge-success">已连接</span>
                      )}
                    </div>
                    <div className="qx-server-icon-actions" onClick={(e) => e.stopPropagation()}>
                      {isConnected && isSelected && (
                        <button
                          className="btn btn-xs btn-ghost"
                          onClick={onToggleLiveMonitor}
                          title={liveMonitorEnabled ? '暂停 1s 实时监控' : '恢复 1s 实时监控'}
                        >
                          {liveMonitorEnabled ? <Pause size={12} /> : <Play size={12} />}
                        </button>
                      )}
                      <button
                        className="btn btn-xs btn-ghost"
                        onClick={() => {
                          setEditingProfile(item)
                          setModalOpen(true)
                        }}
                        title="编辑配置"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        className="btn btn-xs btn-ghost"
                        style={{ color: 'var(--danger)' }}
                        onClick={async () => {
                          const confirmed = await requestConfirm({
                            title: '确认删除 VPS 服务器配置',
                            target: `${item.name} (${item.username}@${item.host}:${item.port})`,
                            description: '仅从本插件中移除该服务器连接档案，不会删除远端服务器上的文件或代理服务。',
                            danger: true,
                            confirmText: '确认删除配置'
                          })
                          if (confirmed) onDeleteProfile(item.id)
                        }}
                        title="删除服务器"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  <div className="qx-server-meta">
                    <span className="mono muted-text" style={{ fontSize: 12 }}>
                      {item.username}@{item.host}:{item.port}
                      {item.notes ? ` · ${item.notes}` : ''}
                    </span>
                    <div className="row-gap" style={{ gap: 5 }}>
                      {discovered?.found && (
                        <span
                          className="badge badge-info"
                          title={`已检测到 ${discovered.primaryService} (${discovered.configPath || '已安装'})`}
                        >
                          {discovered.primaryService}
                          {discovered.rulesCount > 0 ? ` · ${discovered.rulesCount} 规则` : ''}
                        </span>
                      )}
                      {metrics && <span className="badge badge-success">运行服务 {activeSvcCount}</span>}
                    </div>
                  </div>

                  {metrics ? (
                    <div className="qx-server-metrics">
                      <div className="qx-metric-cell">
                        <span className="qx-metric-label">CPU</span>
                        <span className="qx-metric-value">{metrics.cpuUsage}%</span>
                      </div>
                      <div className="qx-metric-cell" title={`${formatMb(metrics.memUsedMb)} / ${formatMb(metrics.memTotalMb)}`}>
                        <span className="qx-metric-label">内存</span>
                        <span className="qx-metric-value">{memPercent}%</span>
                      </div>
                      <div className="qx-metric-cell" title={`${formatMb(metrics.diskUsedMb)} / ${formatMb(metrics.diskTotalMb)}`}>
                        <span className="qx-metric-label">磁盘</span>
                        <span className="qx-metric-value">{metrics.diskPercent}%</span>
                      </div>
                      <div className="qx-metric-cell" title={typeof metrics.rxSpeedBps === 'number' ? `上行 ↑${formatBytes(metrics.txSpeedBps || 0)}/s` : undefined}>
                        <span className="qx-metric-label">实时下行</span>
                        <span className="qx-metric-value">
                          {typeof metrics.rxSpeedBps === 'number'
                            ? `↓${formatBytes(metrics.rxSpeedBps)}/s`
                            : `↓${formatBytes(metrics.rxBytes)}`}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="muted-text" style={{ fontSize: 11.5 }}>
                      点击下方「运维监控」连接 SSH 并自动每秒刷新监控与识别已有代理规则
                    </div>
                  )}

                  <div className="qx-server-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => {
                        onSelectVps(item.id)
                        setDeployOpen(true)
                      }}
                    >
                      <Rocket size={13} /> 一键部署
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        onSelectVps(item.id)
                        onSetOpsOpen(true)
                      }}
                    >
                      <Activity size={13} /> 运维监控
                    </button>
                    <button
                      className="btn btn-sm"
                      disabled={busyTunnelId === item.id}
                      onClick={() => handleOpenTunnel(item)}
                      title="转发远端 Clash Controller 到本地"
                    >
                      <Waypoints size={13} /> {busyTunnelId === item.id ? '连接中' : 'SSH 隧道'}
                    </button>
                    {discovered?.found && (
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          onSelectVps(item.id)
                          onJumpToRules()
                        }}
                      >
                        <FileSliders size={13} /> 分流 ({discovered.rulesCount})
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <VpsProfileModal
        open={modalOpen}
        editingProfile={editingProfile}
        onClose={() => setModalOpen(false)}
        onSubmit={handleSubmitProfile}
        notify={notify}
      />

      <DeployDrawer
        open={deployOpen}
        onClose={() => setDeployOpen(false)}
        profiles={profiles}
        selectedVpsId={activeProfile?.id || ''}
        onSelectVps={onSelectVps}
        discoveredProxy={activeProfile ? discoveredProxyMap[activeProfile.id] : undefined}
        onImportYamlToRules={onImportYamlToRules}
        onAppendProxyToRules={onAppendProxyToRules}
        onDeployedSuccess={(p, deployRes) => {
          if (deployRes?.clashProxy) {
            onSaveProfile({
              ...p,
              nativeProxyNode: deployRes.clashProxy,
              nativeProxyUri: deployRes.shadowrocketUri || p.nativeProxyUri
            })
          }
          void onSshConnected(p, { silent: true, forceDiscover: true })
        }}
        onJumpToRules={onJumpToRules}
        requestConfirm={requestConfirm}
        notify={notify}
      />

      <ServerOpsDrawer
        open={opsOpen}
        profile={activeProfile}
        metrics={activeProfile ? metricsMap[activeProfile.id] : undefined}
        discoveredProxy={activeProfile ? discoveredProxyMap[activeProfile.id] : undefined}
        liveMonitorEnabled={liveMonitorEnabled}
        onToggleLiveMonitor={onToggleLiveMonitor}
        onSshConnected={onSshConnected}
        onUpdateMetrics={onUpdateMetrics}
        onJumpToRules={onJumpToRules}
        onClose={() => onSetOpsOpen(false)}
        requestConfirm={requestConfirm}
        notify={notify}
      />
    </div>
  )
}
