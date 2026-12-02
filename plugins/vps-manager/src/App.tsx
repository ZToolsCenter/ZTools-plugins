import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Cpu,
  FileSliders,
  Globe,
  Moon,
  Radar,
  Server,
  Sun,
  Waypoints
} from 'lucide-react'
import { ConfirmDialog } from './components/ConfirmDialog'
import { IpCheckPanel } from './components/IpCheckPanel'
import { McpSkillsModal } from './components/McpSkillsModal'
import { ProxyHomePanel } from './components/ProxyHomePanel'
import { DEFAULT_TEMPLATE_YAML, RulesPanel } from './components/RulesPanel'
import { ServersPanel } from './components/ServersPanel'
import {
  DEFAULT_LOCAL_ENDPOINT,
  loadClashEndpoints,
  loadSelectedEndpointId,
  loadSelectedVpsId,
  loadTheme,
  loadVpsProfiles,
  saveClashEndpoints,
  saveSelectedEndpointId,
  saveSelectedVpsId,
  saveTheme,
  saveVpsProfiles
} from './lib/storage'
import type {
  ClashEndpoint,
  ConfirmRequest,
  EmbeddedProxyStatus,
  RemoteProxyDiscovery,
  SshTunnelInfo,
  TabKey,
  VpsMetrics,
  VpsProfile,
  YamlSourceInfo
} from './types'

export function App() {
  const [activeTab, setActiveTabState] = useState<TabKey>('proxy')
  const [visitedTabs, setVisitedTabs] = useState<Record<TabKey, boolean>>(() => ({
    proxy: true,
    servers: false,
    rules: false,
    'ip-check': false
  }))
  const setActiveTab = useCallback((nextTab: TabKey) => {
    setActiveTabState(nextTab)
    setVisitedTabs((prev) => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }))
  }, [])
  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadTheme())
  const [profiles, setProfiles] = useState<VpsProfile[]>(() => loadVpsProfiles())
  const [selectedVpsId, setSelectedVpsId] = useState<string>(() => loadSelectedVpsId())
  const [endpoints, setEndpoints] = useState<ClashEndpoint[]>(() => loadClashEndpoints())
  const [selectedEndpointId, setSelectedEndpointId] = useState<string>(() => loadSelectedEndpointId())
  const [tunnels, setTunnels] = useState<SshTunnelInfo[]>(() => window.vpsManager?.ssh.listTunnels() || [])
  const [initialState] = useState<{ text: string; source: YamlSourceInfo }>(() => {
    const savedProfiles = loadVpsProfiles()
    if (savedProfiles.length > 0) {
      const savedVpsId = loadSelectedVpsId()
      const target = savedProfiles.find((p) => p.id === savedVpsId) || savedProfiles[0]
      return {
        text: '',
        source: { kind: 'syncing', profileId: target.id, profileName: target.name }
      }
    }
    try {
      const localPaths = window.vpsManager?.config.discoverLocalConfigs?.() || []
      if (localPaths.length > 0 && window.vpsManager?.config.readLocalFile) {
        const content = window.vpsManager.config.readLocalFile(localPaths[0])
        return { text: content, source: { kind: 'local', localPath: localPaths[0] } }
      }
    } catch {
      // fall back to default template when no VPS and no readable local config exist
    }
    return { text: DEFAULT_TEMPLATE_YAML, source: { kind: 'default' } }
  })
  const [yamlText, setYamlText] = useState<string>(() => initialState.text)
  const [yamlSource, setYamlSource] = useState<YamlSourceInfo>(() => initialState.source)
  const [yamlDirty, setYamlDirty] = useState(false)
  const [metricsMap, setMetricsMap] = useState<Record<string, VpsMetrics>>({})
  const [connectedVpsIds, setConnectedVpsIds] = useState<Record<string, boolean>>({})
  const [discoveredProxyMap, setDiscoveredProxyMap] = useState<Record<string, RemoteProxyDiscovery>>({})
  const [syncingVpsId, setSyncingVpsId] = useState<string | null>(null)
  const [proxyRefreshNonce, setProxyRefreshNonce] = useState(0)
  const [liveMonitorEnabled, setLiveMonitorEnabled] = useState(true)
  const [opsDrawerOpen, setOpsDrawerOpen] = useState(false)
  const [autoOpenDeployNonce, setAutoOpenDeployNonce] = useState(0)
  const [mcpModalOpen, setMcpModalOpen] = useState(false)
  const [embeddedStatus, setEmbeddedStatus] = useState<EmbeddedProxyStatus | null>(
    () => window.vpsManager?.embeddedProxy?.getStatus() || null
  )
  const [confirmState, setConfirmState] = useState<{
    request: ConfirmRequest
    resolve: (ok: boolean) => void
  } | null>(null)

  const [toast, setToast] = useState<{ msg: string; isError: boolean } | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const discoveredProxyRef = useRef<Record<string, RemoteProxyDiscovery>>({})
  const yamlSourceRef = useRef<YamlSourceInfo>(initialState.source)
  const yamlDirtyRef = useRef(false)
  const syncedVpsIdsRef = useRef<Set<string>>(new Set())
  const monitorErrorCountRef = useRef(0)

  discoveredProxyRef.current = discoveredProxyMap
  yamlSourceRef.current = yamlSource
  yamlDirtyRef.current = yamlDirty

  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError })
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current)
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null)
    }, 3200)
  }, [])

  const requestConfirm = useCallback((request: ConfirmRequest): Promise<boolean> => {
    return new Promise((resolve) => {
      setConfirmState((prev) => {
        if (prev) prev.resolve(false)
        return { request, resolve }
      })
    })
  }, [])

  useEffect(() => {
    window.vpsManager?.mcp?.syncContext({
      profiles,
      endpoints,
      selectedVpsId,
      selectedEndpointId
    })
  }, [profiles, endpoints, selectedVpsId, selectedEndpointId])

  useEffect(() => {
    if (embeddedStatus?.running && window.vpsManager?.embeddedProxy) {
      const next = window.vpsManager.embeddedProxy.updateRules(yamlText, {
        sourceKind: yamlSource.kind,
        sourceFormat: yamlSource.format
      })
      setEmbeddedStatus(next)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yamlText, yamlSource.kind, yamlSource.format, embeddedStatus?.running])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    saveTheme(theme)
  }, [theme])

  useEffect(() => {
    window.ztools?.onPluginEnter?.((action) => {
      if (action.code === 'proxy-controller') {
        setActiveTab('proxy')
      } else if (action.code === 'vps-manager') {
        setActiveTab('servers')
      } else if (action.code === 'deploy-proxy') {
        setActiveTab('servers')
        setAutoOpenDeployNonce((n) => n + 1)
      } else if (action.code === 'rule-editor') {
        setActiveTab('rules')
      } else if (action.code === 'ip-check') {
        setActiveTab('ip-check')
      }
    })
  }, [])

  useEffect(() => {
    const syncTunnels = () => {
      const live = window.vpsManager?.ssh.listTunnels() || []
      setTunnels(live)
      const liveIds = new Set(live.map((t) => t.tunnelId))
      setEndpoints((prev) => {
        const filtered = prev.filter((e) => !e.tunnelId || liveIds.has(e.tunnelId))
        if (filtered.length === prev.length) return prev
        const nextList = filtered.length > 0 ? filtered : [{ ...DEFAULT_LOCAL_ENDPOINT }]
        saveClashEndpoints(nextList)
        return nextList
      })
    }
    window.addEventListener('focus', syncTunnels)
    return () => {
      window.removeEventListener('focus', syncTunnels)
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current)
      }
    }
  }, [])

  const handleSelectVps = useCallback((id: string) => {
    setSelectedVpsId(id)
    saveSelectedVpsId(id)
  }, [])

  const handleSaveProfile = useCallback((profile: VpsProfile) => {
    setProfiles((prev) => {
      const idx = prev.findIndex((p) => p.id === profile.id)
      const next = idx >= 0 ? prev.map((p, i) => (i === idx ? profile : p)) : [...prev, profile]
      saveVpsProfiles(next)
      return next
    })
  }, [])

  const handleDeleteProfile = useCallback(
    (id: string) => {
      setProfiles((prev) => {
        const next = prev.filter((p) => p.id !== id)
        saveVpsProfiles(next)
        if (selectedVpsId === id) {
          const fallbackId = next[0]?.id || ''
          setSelectedVpsId(fallbackId)
          saveSelectedVpsId(fallbackId)
        }
        return next
      })
      notify('已删除 VPS 服务器配置')
    },
    [selectedVpsId, notify]
  )

  const handleSelectEndpoint = useCallback((id: string) => {
    setSelectedEndpointId(id)
    saveSelectedEndpointId(id)
  }, [])

  const handleSaveEndpoint = useCallback((ep: ClashEndpoint) => {
    setEndpoints((prev) => {
      const idx = prev.findIndex((e) => e.id === ep.id)
      const next = idx >= 0 ? prev.map((e, i) => (i === idx ? ep : e)) : [...prev, ep]
      saveClashEndpoints(next)
      return next
    })
  }, [])

  const handleDeleteEndpoint = useCallback(
    (id: string) => {
      setEndpoints((prev) => {
        const next = prev.filter((e) => e.id !== id)
        const finalList = next.length > 0 ? next : [{ ...DEFAULT_LOCAL_ENDPOINT }]
        saveClashEndpoints(finalList)
        if (selectedEndpointId === id) {
          setSelectedEndpointId(finalList[0].id)
          saveSelectedEndpointId(finalList[0].id)
        }
        return finalList
      })
      notify('已移除控制器端点')
    },
    [selectedEndpointId, notify]
  )

  const registerTunnelEndpoint = useCallback(
    (tunnel: SshTunnelInfo, secretOverride?: string): ClashEndpoint => {
      const profile = profiles.find((p) => p.id === tunnel.profileId)
      const ep: ClashEndpoint = {
        id: `tunnel-${tunnel.tunnelId}`,
        name: `SSH隧道 · ${tunnel.profileName}`,
        baseUrl: `http://127.0.0.1:${tunnel.localPort}`,
        secret: secretOverride !== undefined ? secretOverride : profile?.clashSecret || '',
        tunnelId: tunnel.tunnelId
      }
      handleSaveEndpoint(ep)
      handleSelectEndpoint(ep.id)
      return ep
    },
    [profiles, handleSaveEndpoint, handleSelectEndpoint]
  )

  const handleTunnelCreated = useCallback(
    (tunnel: SshTunnelInfo) => {
      setTunnels(window.vpsManager?.ssh.listTunnels() || [tunnel])
      registerTunnelEndpoint(tunnel)
    },
    [registerTunnelEndpoint]
  )

  const handleTunnelClosed = useCallback(
    (tunnelId: string) => {
      window.vpsManager?.ssh.closeTunnel(tunnelId)
      setTunnels(window.vpsManager?.ssh.listTunnels() || [])
      setEndpoints((prev) => {
        const next = prev.filter((e) => e.tunnelId !== tunnelId)
        const finalList = next.length > 0 ? next : [{ ...DEFAULT_LOCAL_ENDPOINT }]
        saveClashEndpoints(finalList)
        if (!finalList.some((e) => e.id === selectedEndpointId)) {
          const fallbackId = finalList[0].id
          setSelectedEndpointId(fallbackId)
          saveSelectedEndpointId(fallbackId)
        }
        return finalList
      })
      notify('已断开 SSH 端口转发隧道')
    },
    [selectedEndpointId, notify]
  )

  const handleOpenVpsTunnel = useCallback(
    async (profile: VpsProfile): Promise<ClashEndpoint | null> => {
      if (!window.vpsManager) {
        notify('当前处于浏览器预览模式，无法建立 SSH 隧道', true)
        return null
      }
      const liveTunnels = window.vpsManager.ssh.listTunnels()
      setTunnels(liveTunnels)
      const existing = liveTunnels.find((t) => t.profileId === profile.id)
      if (existing) {
        return registerTunnelEndpoint(existing)
      }
      try {
        const info = await window.vpsManager.ssh.openTunnel(profile, {
          remoteHost: '127.0.0.1',
          remotePort: profile.clashControllerPort || 9090
        })
        setTunnels(window.vpsManager.ssh.listTunnels())
        const ep = registerTunnelEndpoint(info)
        notify(`已建立隧道 127.0.0.1:${info.localPort} -> ${profile.host}:${info.remotePort}`)
        return ep
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), true)
        return null
      }
    },
    [registerTunnelEndpoint, notify]
  )

  const handleYamlChange = useCallback((nextYaml: string, nextSource?: YamlSourceInfo, markClean = false) => {
    setYamlText(nextYaml)
    if (nextSource) {
      setYamlSource(nextSource)
      setYamlDirty(!markClean && nextSource.kind === 'default')
    } else {
      setYamlDirty(!markClean)
    }
  }, [])

  const handleImportYamlToRules = useCallback((nextYaml: string, serviceName = '') => {
    setYamlText(nextYaml)
    setYamlSource({ kind: 'deploy', serviceName })
    setYamlDirty(false)
    setActiveTab('rules')
  }, [])

  const handleAppendProxyToRules = useCallback(
    (proxyObj: Record<string, unknown>) => {
      if (!window.vpsManager) return
      try {
        const updated = window.vpsManager.config.addProxyToYaml(yamlText, proxyObj)
        setYamlText(updated)
        setYamlDirty(true)
        setActiveTab('rules')
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), true)
      }
    },
    [yamlText, notify]
  )

  const handleUpdateMetrics = useCallback((profileId: string, nextMetrics: VpsMetrics) => {
    setMetricsMap((prev) => ({ ...prev, [profileId]: nextMetrics }))
    setConnectedVpsIds((prev) => (prev[profileId] ? prev : { ...prev, [profileId]: true }))
  }, [])

  const handleSshConnected = useCallback(
    async (profile: VpsProfile, options?: { silent?: boolean; forceDiscover?: boolean; configPath?: string }) => {
      if (!window.vpsManager) return
      setConnectedVpsIds((prev) => ({ ...prev, [profile.id]: true }))
      setLiveMonitorEnabled(true)
      monitorErrorCountRef.current = 0
      setSyncingVpsId(profile.id)

      try {
        try {
          const nextMetrics = await window.vpsManager.ssh.collectMetrics(profile)
          setMetricsMap((prev) => ({ ...prev, [profile.id]: nextMetrics }))
        } catch (err) {
          if (!options?.silent) {
            notify(err instanceof Error ? err.message : String(err), true)
          }
        }

        const alreadyDiscovered = discoveredProxyRef.current[profile.id]
        if (!alreadyDiscovered || options?.forceDiscover || options?.configPath) {
          try {
            const discovery = await window.vpsManager.ssh.discoverRemoteProxy(profile, {
              configPath: options?.configPath
            })
            setDiscoveredProxyMap((prev) => ({ ...prev, [profile.id]: discovery }))

            const curSource = yamlSourceRef.current
            const canOverwriteRules =
              curSource.kind === 'syncing' ||
              curSource.kind === 'unsynced' ||
              curSource.kind === 'empty' ||
              curSource.kind === 'default' ||
              curSource.profileId === profile.id ||
              !yamlDirtyRef.current ||
              Boolean(options?.forceDiscover)

            if (discovery.found) {
              const nextProfile: VpsProfile = {
                ...profile,
                ...(discovery.format === 'clash-yaml' && discovery.configPath
                  ? { clashConfigPath: discovery.configPath }
                  : {}),
                ...(discovery.controllerPort > 0
                  ? { clashControllerPort: discovery.controllerPort }
                  : {}),
                ...(discovery.controllerSecret
                  ? { clashSecret: discovery.controllerSecret }
                  : {})
              }

              if (
                nextProfile.clashConfigPath !== profile.clashConfigPath ||
                nextProfile.clashControllerPort !== profile.clashControllerPort ||
                nextProfile.clashSecret !== profile.clashSecret
              ) {
                handleSaveProfile(nextProfile)
              }

              if (canOverwriteRules) {
                setYamlText(discovery.yamlText || '')
                setYamlDirty(false)
                setYamlSource({
                  kind: 'vps',
                  profileId: profile.id,
                  profileName: profile.name,
                  serviceName: discovery.primaryService,
                  remotePath: discovery.configPath,
                  format: discovery.format,
                  writableAsYaml: discovery.writableAsYaml,
                  rawRemoteContent: discovery.rawContent
                })
                if (discovery.yamlText) {
                  notify(
                    `已同步 ${profile.name} 的 ${discovery.primaryService} 配置 (${discovery.rulesCount} 条规则)`
                  )
                } else {
                  notify(`已同步 ${profile.name} 的 ${discovery.primaryService} 服务 (${discovery.configPath || '已安装'})`)
                }
              }

              const liveTunnels = window.vpsManager.ssh.listTunnels()
              const existingTunnel = liveTunnels.find((t) => t.profileId === profile.id)
              if (discovery.controllerPort > 0) {
                if (existingTunnel) {
                  registerTunnelEndpoint(existingTunnel, nextProfile.clashSecret || '')
                  setProxyRefreshNonce((n) => n + 1)
                } else {
                  try {
                    const info = await window.vpsManager.ssh.openTunnel(nextProfile, {
                      remoteHost: '127.0.0.1',
                      remotePort: discovery.controllerPort
                    })
                    setTunnels(window.vpsManager.ssh.listTunnels())
                    registerTunnelEndpoint(info, nextProfile.clashSecret || '')
                    setProxyRefreshNonce((n) => n + 1)
                  } catch {
                    // controller tunnel is optional if host doesn't expose it
                  }
                }
              }
            } else if (canOverwriteRules) {
              setYamlText('')
              setYamlDirty(false)
              setYamlSource({
                kind: 'empty',
                profileId: profile.id,
                profileName: profile.name
              })
            }
          } catch (err) {
            if (options?.forceDiscover && !options?.silent) {
              notify(err instanceof Error ? err.message : String(err), true)
            }
          }
        }
      } finally {
        setSyncingVpsId((prev) => (prev === profile.id ? null : prev))
      }
    },
    [handleSaveProfile, notify, registerTunnelEndpoint]
  )

  const handleSyncRulesToServer = useCallback(
    async (
      profile: VpsProfile,
      remotePath: string,
      content: string,
      opts?: { isRawJson?: boolean; serviceName?: string }
    ) => {
      if (!window.vpsManager) return
      await window.vpsManager.ssh.writeRemoteFile(profile, remotePath, content, { backup: true })
      const tunnelEp = endpoints.find((e) => e.tunnelId && e.name.includes(profile.name))
      const svcName = opts?.serviceName || discoveredProxyRef.current[profile.id]?.primaryService

      let reloaded = false
      if (!opts?.isRawJson && tunnelEp) {
        try {
          await window.vpsManager.clash.reloadConfig(tunnelEp, remotePath)
          reloaded = true
        } catch {
          reloaded = false
        }
      }
      if (!reloaded && svcName) {
        try {
          await window.vpsManager.ssh.manageService(profile, svcName, 'restart')
        } catch {
          // fallback: file saved cleanly even if service restart needs manual check
        }
      }

      setYamlDirty(false)
      await handleSshConnected(profile, { silent: true, forceDiscover: true })
      setProxyRefreshNonce((n) => n + 1)
      notify(`已保存并同步配置到服务器 ${profile.name}`)
    },
    [endpoints, handleSshConnected, notify]
  )

  const handleToggleServerService = useCallback(
    async (profile: VpsProfile, serviceName: string, targetActive: boolean) => {
      if (!window.vpsManager) return
      const action = targetActive ? 'start' : 'stop'
      const res = await window.vpsManager.ssh.manageService(profile, serviceName, action)
      if (res.code !== 0 && res.stderr) {
        notify(`${serviceName} ${targetActive ? '启动' : '停止'}提示: ${res.stderr.trim()}`, true)
      } else {
        notify(`已${targetActive ? '启动' : '停止'}服务器代理 ${serviceName}`)
      }
      try {
        const nextMetrics = await window.vpsManager.ssh.collectMetrics(profile)
        setMetricsMap((prev) => ({ ...prev, [profile.id]: nextMetrics }))
      } catch {
        // ignore transient refresh failure
      }
      if (targetActive) {
        void handleSshConnected(profile, { silent: true, forceDiscover: true })
      }
      setProxyRefreshNonce((n) => n + 1)
    },
    [handleSshConnected, notify]
  )

  const activeVps = profiles.find((p) => p.id === selectedVpsId) || profiles[0] || null

  useEffect(() => {
    if (!window.vpsManager || !activeVps) return
    if (!syncedVpsIdsRef.current.has(activeVps.id)) {
      syncedVpsIdsRef.current.add(activeVps.id)
      if (yamlSourceRef.current.kind !== 'vps' && !yamlDirtyRef.current) {
        setYamlText('')
        setYamlSource({ kind: 'syncing', profileId: activeVps.id, profileName: activeVps.name })
      }
      void handleSshConnected(activeVps, { silent: true })
      return
    }
    const cachedDisc = discoveredProxyRef.current[activeVps.id]
    if (cachedDisc && !yamlDirtyRef.current && yamlSourceRef.current.profileId !== activeVps.id) {
      if (cachedDisc.found) {
        setYamlText(cachedDisc.yamlText || '')
        setYamlSource({
          kind: 'vps',
          profileId: activeVps.id,
          profileName: activeVps.name,
          serviceName: cachedDisc.primaryService,
          remotePath: cachedDisc.configPath,
          format: cachedDisc.format,
          writableAsYaml: cachedDisc.writableAsYaml,
          rawRemoteContent: cachedDisc.rawContent
        })
      } else {
        setYamlText('')
        setYamlSource({ kind: 'empty', profileId: activeVps.id, profileName: activeVps.name })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeVps?.id])
  const activeVpsConnected = Boolean(activeVps && connectedVpsIds[activeVps.id])
  const shouldPollLive =
    Boolean(window.vpsManager) &&
    liveMonitorEnabled &&
    Boolean(activeVps) &&
    (opsDrawerOpen || (activeTab === 'servers' && activeVpsConnected))

  useEffect(() => {
    if (!window.vpsManager) return
    if (activeTab === 'servers') {
      const live = window.vpsManager.ssh.listTunnels()
      setTunnels(live)
      if (activeVps && connectedVpsIds[activeVps.id] && !liveMonitorEnabled) {
        void window.vpsManager.ssh
          .collectMetrics(activeVps, { light: true })
          .then((next) => setMetricsMap((prev) => ({ ...prev, [activeVps.id]: next })))
          .catch(() => {})
      }
    } else if (activeTab === 'proxy' && window.vpsManager.embeddedProxy) {
      setEmbeddedStatus(window.vpsManager.embeddedProxy.getStatus())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab])

  useEffect(() => {
    if (!shouldPollLive || !activeVps) return
    let cancelled = false
    let timerId: number | null = null

    const tick = async () => {
      if (cancelled) return
      if (document.visibilityState === 'visible' && window.vpsManager) {
        try {
          const next = await window.vpsManager.ssh.collectMetrics(activeVps, { light: true })
          if (cancelled) return
          monitorErrorCountRef.current = 0
          setMetricsMap((prev) => ({ ...prev, [activeVps.id]: next }))
          setConnectedVpsIds((prev) => (prev[activeVps.id] ? prev : { ...prev, [activeVps.id]: true }))
        } catch (err) {
          if (cancelled) return
          monitorErrorCountRef.current += 1
          if (monitorErrorCountRef.current >= 3) {
            setLiveMonitorEnabled(false)
            notify(
              `实时监控已自动暂停：${err instanceof Error ? err.message : String(err)}`,
              true
            )
            return
          }
        }
      }
      if (!cancelled) {
        timerId = window.setTimeout(tick, 1000)
      }
    }

    timerId = window.setTimeout(tick, 1000)
    return () => {
      cancelled = true
      if (timerId !== null) window.clearTimeout(timerId)
    }
  }, [shouldPollLive, activeVps, notify])

  const activeEndpoint = endpoints.find((e) => e.id === selectedEndpointId) || endpoints[0] || null

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Globe size={16} />
          </div>
          <div>
            <div className="brand-title">VPS 代理与运维管家</div>
            <div className="brand-sub">极简代理控制 · 一键部署 · 分流编排</div>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="主导航">
          <button
            className={`nav-tab ${activeTab === 'proxy' ? 'active' : ''}`}
            onClick={() => setActiveTab('proxy')}
          >
            <Globe size={14} />
            代理
          </button>
          <button
            className={`nav-tab ${activeTab === 'servers' ? 'active' : ''}`}
            onClick={() => setActiveTab('servers')}
          >
            <Server size={14} />
            服务器
          </button>
          <button
            className={`nav-tab ${activeTab === 'rules' ? 'active' : ''}`}
            onClick={() => setActiveTab('rules')}
          >
            <FileSliders size={14} />
            分流
          </button>
          <button
            className={`nav-tab ${activeTab === 'ip-check' ? 'active' : ''}`}
            onClick={() => setActiveTab('ip-check')}
          >
            <Radar size={14} />
            IP 检测
          </button>
        </nav>

        <div className="topbar-right">
          {tunnels.length > 0 && (
            <span className="tunnel-pill" title="活跃 SSH 端口转发隧道">
              <Waypoints size={12} />
              隧道 {tunnels.length}
            </span>
          )}
          <button
            className="btn btn-xs btn-ghost"
            onClick={() => setMcpModalOpen(true)}
            title="查看内置 MCP Tools 与 Skills 文档"
          >
            <Cpu size={13} />
            MCP / Skills
          </button>
          <button
            className="btn btn-xs btn-ghost"
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            title="切换深浅主题"
          >
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
      </header>

      <main className="main-workspace">
        {visitedTabs.proxy && (
          <div className={`tab-pane ${activeTab === 'proxy' ? 'active' : 'hidden'}`} aria-hidden={activeTab !== 'proxy'}>
            <ProxyHomePanel
              isActive={activeTab === 'proxy'}
              endpoints={endpoints}
              selectedEndpointId={selectedEndpointId}
              onSelectEndpoint={handleSelectEndpoint}
              onSaveEndpoint={handleSaveEndpoint}
              onDeleteEndpoint={handleDeleteEndpoint}
              profiles={profiles}
              selectedVpsId={selectedVpsId}
              onSelectVps={handleSelectVps}
              activeVpsMetrics={activeVps ? metricsMap[activeVps.id] : undefined}
              discoveredProxy={activeVps ? discoveredProxyMap[activeVps.id] : undefined}
              syncingVps={Boolean(activeVps && syncingVpsId === activeVps.id)}
              yamlText={yamlText}
              yamlSource={yamlSource}
              refreshNonce={proxyRefreshNonce}
              onSyncServer={(profile) => handleSshConnected(profile, { forceDiscover: true })}
              onToggleServerService={handleToggleServerService}
              onOpenVpsTunnel={handleOpenVpsTunnel}
              onJumpToRules={() => setActiveTab('rules')}
              onJumpToIpCheck={() => setActiveTab('ip-check')}
              onJumpToDeploy={() => {
                setActiveTab('servers')
                setAutoOpenDeployNonce((n) => n + 1)
              }}
              embeddedStatus={embeddedStatus}
              onEmbeddedStatusChange={setEmbeddedStatus}
              onSaveProfile={handleSaveProfile}
              requestConfirm={requestConfirm}
              notify={notify}
            />
          </div>
        )}

        {visitedTabs.servers && (
          <div className={`tab-pane ${activeTab === 'servers' ? 'active' : 'hidden'}`} aria-hidden={activeTab !== 'servers'}>
            <ServersPanel
              isActive={activeTab === 'servers'}
              profiles={profiles}
              selectedVpsId={selectedVpsId}
              onSelectVps={handleSelectVps}
              onSaveProfile={handleSaveProfile}
              onDeleteProfile={handleDeleteProfile}
              tunnels={tunnels}
              onTunnelCreated={handleTunnelCreated}
              onTunnelClosed={handleTunnelClosed}
              autoOpenDeployNonce={autoOpenDeployNonce}
              metricsMap={metricsMap}
              connectedVpsIds={connectedVpsIds}
              discoveredProxyMap={discoveredProxyMap}
              liveMonitorEnabled={liveMonitorEnabled}
              onToggleLiveMonitor={() => setLiveMonitorEnabled((v) => !v)}
              opsOpen={opsDrawerOpen}
              onSetOpsOpen={setOpsDrawerOpen}
              onUpdateMetrics={handleUpdateMetrics}
              onSshConnected={handleSshConnected}
              onImportYamlToRules={handleImportYamlToRules}
              onAppendProxyToRules={handleAppendProxyToRules}
              onJumpToRules={() => setActiveTab('rules')}
              requestConfirm={requestConfirm}
              notify={notify}
            />
          </div>
        )}

        {visitedTabs.rules && (
          <div className={`tab-pane ${activeTab === 'rules' ? 'active' : 'hidden'}`} aria-hidden={activeTab !== 'rules'}>
            <RulesPanel
              isActive={activeTab === 'rules'}
              yamlText={yamlText}
              yamlSource={yamlSource}
              yamlDirty={yamlDirty}
              syncingVps={Boolean(activeVps && syncingVpsId === activeVps.id)}
              onChangeYaml={handleYamlChange}
              profiles={profiles}
              selectedVpsId={selectedVpsId}
              onSelectVps={handleSelectVps}
              activeEndpoint={activeEndpoint}
              discoveredProxy={activeVps ? discoveredProxyMap[activeVps.id] : undefined}
              onRediscoverRemoteProxy={(profile, configPath) =>
                handleSshConnected(profile, { forceDiscover: true, configPath })
              }
              onSyncToServer={handleSyncRulesToServer}
              onJumpToDeploy={() => {
                setActiveTab('servers')
                setAutoOpenDeployNonce((n) => n + 1)
              }}
              requestConfirm={requestConfirm}
              notify={notify}
            />
          </div>
        )}

        {visitedTabs['ip-check'] && (
          <div
            className={`tab-pane ${activeTab === 'ip-check' ? 'active' : 'hidden'}`}
            aria-hidden={activeTab !== 'ip-check'}
          >
            <IpCheckPanel
              isActive={activeTab === 'ip-check'}
              profiles={profiles}
              selectedVpsId={selectedVpsId}
              onSelectVps={handleSelectVps}
              embeddedStatus={embeddedStatus}
              onEmbeddedStatusChange={setEmbeddedStatus}
              notify={notify}
            />
          </div>
        )}
      </main>

      <McpSkillsModal open={mcpModalOpen} onClose={() => setMcpModalOpen(false)} notify={notify} />

      <ConfirmDialog
        request={confirmState?.request || null}
        onCancel={() => {
          confirmState?.resolve(false)
          setConfirmState(null)
        }}
        onConfirm={() => {
          confirmState?.resolve(true)
          setConfirmState(null)
        }}
      />

      {toast && (
        <div className={`toast-banner ${toast.isError ? 'error' : ''}`} role="status">
          {toast.msg}
        </div>
      )}
    </div>
  )
}
