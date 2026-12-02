import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileSliders,
  Gauge,
  Globe,
  Link2,
  ListFilter,
  Plus,
  Power,
  Radar,
  RefreshCw,
  Rocket,
  RotateCw,
  Search,
  Server,
  Shield,
  Sparkles,
  Trash2,
  Waypoints,
  X,
  Zap
} from 'lucide-react'
import { copyToClipboard, formatBytes, getDelayBadgeClass, isRemoteEndpoint } from '../lib/format'
import { usePreservedScroll } from '../lib/usePreservedScroll'
import type {
  ClashConnectionItem,
  ClashEndpoint,
  ClashOverview,
  ClashProxyItem,
  ClashRuntimeRule,
  ConfirmRequest,
  EmbeddedProxyConnection,
  EmbeddedProxyStatus,
  RemoteProxyDiscovery,
  SystemProxyState,
  VpsMetrics,
  VpsProfile,
  YamlSourceInfo
} from '../types'
import { EndpointModal } from './EndpointModal'

interface ProxyHomePanelProps {
  isActive: boolean
  endpoints: ClashEndpoint[]
  selectedEndpointId: string
  onSelectEndpoint: (id: string) => void
  onSaveEndpoint: (ep: ClashEndpoint) => void
  onDeleteEndpoint: (id: string) => void
  profiles: VpsProfile[]
  selectedVpsId: string
  onSelectVps: (id: string) => void
  activeVpsMetrics?: VpsMetrics
  discoveredProxy?: RemoteProxyDiscovery
  syncingVps: boolean
  yamlText: string
  yamlSource: YamlSourceInfo
  refreshNonce: number
  onSyncServer: (profile: VpsProfile) => Promise<void>
  onToggleServerService: (profile: VpsProfile, serviceName: string, targetActive: boolean) => Promise<void>
  onOpenVpsTunnel: (profile: VpsProfile) => Promise<ClashEndpoint | null>
  onJumpToRules: () => void
  onJumpToIpCheck: () => void
  onJumpToDeploy: () => void
  embeddedStatus: EmbeddedProxyStatus | null
  onEmbeddedStatusChange: (status: EmbeddedProxyStatus) => void
  onSaveProfile: (profile: VpsProfile) => void
  requestConfirm: (req: ConfirmRequest) => Promise<boolean>
  notify: (msg: string, isError?: boolean) => void
}

const SKIP_PROXY_GROUPS = new Set(['DIRECT', 'REJECT', 'GLOBAL', 'PASS', 'COMPATIBLE'])

const DEFAULT_SYS_PROXY: SystemProxyState = {
  supported: false,
  platform: 'unknown',
  enabled: false,
  host: '127.0.0.1',
  port: 7890
}

export function ProxyHomePanel({
  isActive,
  endpoints,
  selectedEndpointId,
  onSelectEndpoint,
  onSaveEndpoint,
  onDeleteEndpoint,
  profiles,
  selectedVpsId,
  onSelectVps,
  activeVpsMetrics,
  discoveredProxy,
  syncingVps,
  yamlText,
  yamlSource,
  refreshNonce,
  onSyncServer,
  onToggleServerService,
  onOpenVpsTunnel,
  onJumpToRules,
  onJumpToIpCheck,
  onJumpToDeploy,
  embeddedStatus,
  onEmbeddedStatusChange,
  onSaveProfile,
  requestConfirm,
  notify
}: ProxyHomePanelProps) {
  const [engineMode, setEngineMode] = useState<'embedded' | 'clash'>('embedded')
  const [embeddedBusy, setEmbeddedBusy] = useState(false)
  const [embeddedDraftMode, setEmbeddedDraftMode] = useState<'direct' | 'rule' | 'global'>(
    () => embeddedStatus?.mode || 'rule'
  )
  const [transportDraftPolicy, setTransportDraftPolicy] = useState<'auto' | 'native' | 'ssh'>(
    () => embeddedStatus?.transportPolicy || 'auto'
  )
  const [showNativeBind, setShowNativeBind] = useState(false)
  const [nativeUriInput, setNativeUriInput] = useState('')
  const [embeddedConns, setEmbeddedConns] = useState<EmbeddedProxyConnection[]>([])
  const [overview, setOverview] = useState<ClashOverview | null>(null)
  const [rules, setRules] = useState<ClashRuntimeRule[]>([])
  const [connState, setConnState] = useState<{
    downloadTotal: number
    uploadTotal: number
    connections: ClashConnectionItem[]
  }>({ downloadTotal: 0, uploadTotal: 0, connections: [] })
  const [delayMap, setDelayMap] = useState<Record<string, number | null>>({})
  const [loading, setLoading] = useState(false)
  const [testingGroup, setTestingGroup] = useState<string | null>(null)
  const [testingAll, setTestingAll] = useState(false)
  const [batchSwitching, setBatchSwitching] = useState(false)
  const scrollRef = usePreservedScroll(isActive)
  const [nodeSearch, setNodeSearch] = useState('')
  const [connDrawerSearch, setConnDrawerSearch] = useState('')
  const [ruleDrawerSearch, setRuleDrawerSearch] = useState('')
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [drawer, setDrawer] = useState<'connections' | 'rules' | null>(null)
  const drawerSearch = drawer === 'connections' ? connDrawerSearch : ruleDrawerSearch
  const setDrawerSearch = (value: string) => {
    if (drawer === 'connections') setConnDrawerSearch(value)
    else setRuleDrawerSearch(value)
  }
  const [addModalOpen, setAddModalOpen] = useState(false)
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const [sysProxy, setSysProxy] = useState<SystemProxyState>(
    () => window.vpsManager?.proxy.getSystemProxy() || DEFAULT_SYS_PROXY
  )
  const [proxyBusy, setProxyBusy] = useState(false)
  const [serverSvcBusy, setServerSvcBusy] = useState(false)
  const overviewReqIdRef = useRef(0)
  const overviewEndpointIdRef = useRef('')
  const autoProbedRef = useRef(false)

  const activeEndpoint = endpoints.find((e) => e.id === selectedEndpointId) || endpoints[0] || null
  const activeVps = profiles.find((p) => p.id === selectedVpsId) || profiles[0] || null
  const activeMixedPort =
    overview?.configs?.['mixed-port'] ||
    overview?.configs?.port ||
    discoveredProxy?.mixedPort ||
    sysProxy.port ||
    7890

  const refreshSystemProxy = () => {
    if (window.vpsManager?.proxy) {
      setSysProxy(window.vpsManager.proxy.getSystemProxy())
    }
  }

  useEffect(() => {
    refreshSystemProxy()
    window.addEventListener('focus', refreshSystemProxy)
    return () => window.removeEventListener('focus', refreshSystemProxy)
  }, [])

  const fetchOverview = async (targetEp = activeEndpoint, options?: { silent?: boolean }) => {
    if (!targetEp || !window.vpsManager) return false
    const reqId = ++overviewReqIdRef.current
    setLoading(true)
    try {
      const data = await window.vpsManager.clash.getOverview(targetEp)
      if (reqId !== overviewReqIdRef.current) return false
      overviewEndpointIdRef.current = targetEp.id
      setOverview(data)
      setConnectionError(null)
      const nextDelays: Record<string, number | null> = {}
      for (const [name, item] of Object.entries(data.proxies || {})) {
        const last = item.history?.[item.history.length - 1]
        if (last && typeof last.delay === 'number') {
          nextDelays[name] = last.delay > 0 ? last.delay : null
        }
      }
      setDelayMap((prev) => ({ ...prev, ...nextDelays }))
      return true
    } catch (err) {
      if (reqId !== overviewReqIdRef.current) return false
      const msg = err instanceof Error ? err.message : String(err)
      if (!options?.silent || overviewEndpointIdRef.current !== targetEp.id) {
        setOverview(null)
      }
      setConnectionError(msg)
      if (!options?.silent) {
        notify(msg, true)
      }
      return false
    } finally {
      if (reqId === overviewReqIdRef.current) {
        setLoading(false)
      }
    }
  }

  const syncedConfigRules = useMemo<ClashRuntimeRule[]>(() => {
    if (!yamlText.trim() || !window.vpsManager) return []
    try {
      const parsed = window.vpsManager.config.parseYaml(yamlText)
      return parsed.parsedRules
        .filter((r) => r.enabled)
        .map((r) => ({ type: r.type, payload: r.value, proxy: r.policy }))
    } catch {
      return []
    }
  }, [yamlText])

  const fetchEmbeddedTelemetry = () => {
    const api = window.vpsManager?.embeddedProxy
    if (!api) return
    onEmbeddedStatusChange(api.getStatus())
    setEmbeddedConns(api.getConnections())
  }

  useEffect(() => {
    if (!isActive || !embeddedStatus?.running || !window.vpsManager?.embeddedProxy) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchEmbeddedTelemetry()
      }
    }, 1200)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, embeddedStatus?.running])

  const handleToggleEmbeddedProxy = async () => {
    const api = window.vpsManager?.embeddedProxy
    if (!api) {
      notify('当前处于浏览器预览模式，请在 ZTools 中开启内置一键代理', true)
      return
    }
    setEmbeddedBusy(true)
    try {
      if (embeddedStatus?.running) {
        const next = await api.stop()
        onEmbeddedStatusChange(next)
        refreshSystemProxy()
        notify('已关闭内置代理并自动还原系统代理')
      } else {
        if (!activeVps) {
          notify('请先在「服务器」添加一台 VPS 作为出口节点', true)
          onJumpToDeploy()
          return
        }
        const next = await api.start({
          profile: activeVps,
          mode: embeddedDraftMode,
          transportPolicy: transportDraftPolicy,
          nativeProxyNode: activeVps.nativeProxyNode,
          yamlText,
          sourceKind: yamlSource.kind,
          sourceFormat: yamlSource.format,
          enableSystemProxy: true
        })
        onEmbeddedStatusChange(next)
        refreshSystemProxy()
        if (next.systemProxyWarning) {
          notify(`内置代理已启动 (127.0.0.1:${next.port})，但自动接管系统代理需手动/环境变量: ${next.systemProxyWarning}`, true)
        } else {
          notify(`已开启一键代理（经 ${activeVps.name} 出口，已自动接管系统代理）`)
        }
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setEmbeddedBusy(false)
    }
  }

  const handleTransportPolicyChange = async (nextPolicy: 'auto' | 'native' | 'ssh') => {
    setTransportDraftPolicy(nextPolicy)
    const api = window.vpsManager?.embeddedProxy
    if (!embeddedStatus?.running || !api?.setTransportPolicy) return
    setEmbeddedBusy(true)
    try {
      const next = await api.setTransportPolicy(nextPolicy)
      onEmbeddedStatusChange(next)
      if (next.switchReason) {
        notify(next.switchReason)
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setEmbeddedBusy(false)
    }
  }

  const handleOptimizeTransportNow = async () => {
    const api = window.vpsManager?.embeddedProxy
    if (!api?.triggerSmartSwitch) return
    setEmbeddedBusy(true)
    try {
      const next = await api.triggerSmartSwitch()
      onEmbeddedStatusChange(next)
      notify(
        next.switchReason ||
          `当前使用 ${next.activeTransport === 'native' ? '原生高速通道' : 'SSH 隧道'} (${
            next.activeTransport === 'native' ? next.nativeLatencyMs || '—' : next.sshLatencyMs || '—'
          }ms)`
      )
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setEmbeddedBusy(false)
    }
  }

  const handleBindNativeUri = () => {
    if (!activeVps || !window.vpsManager?.config) return
    const raw = nativeUriInput.trim()
    if (!raw) {
      notify('请粘贴 vless:// / hy2:// / ss:// / trojan:// / vmess:// 节点链接', true)
      return
    }
    try {
      const proxyObj = window.vpsManager.config.parseShareUri(raw)
      onSaveProfile({
        ...activeVps,
        nativeProxyNode: proxyObj,
        nativeProxyUri: raw
      })
      if (window.vpsManager.embeddedProxy?.setNativeNode) {
        const next = window.vpsManager.embeddedProxy.setNativeNode(proxyObj)
        onEmbeddedStatusChange(next)
      }
      setNativeUriInput('')
      setShowNativeBind(false)
      notify(`已绑定原生高速节点 ${String(proxyObj.name || proxyObj.type)}（SSH 限速时自动无感切换）`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
  }

  const handleClearNativeNode = () => {
    if (!activeVps) return
    onSaveProfile({
      ...activeVps,
      nativeProxyNode: undefined,
      nativeProxyUri: undefined
    })
    if (window.vpsManager?.embeddedProxy?.setNativeNode) {
      const next = window.vpsManager.embeddedProxy.setNativeNode(null)
      onEmbeddedStatusChange(next)
    }
    notify('已解除绑定原生高速节点')
  }

  const handleEmbeddedModeChange = (nextMode: 'direct' | 'rule' | 'global') => {
    setEmbeddedDraftMode(nextMode)
    const label = nextMode === 'direct' ? '全部直连 (Direct)' : nextMode === 'rule' ? '分流模式 (Rule)' : '全部代理 (Global)'
    if (embeddedStatus?.running && window.vpsManager?.embeddedProxy) {
      const next = window.vpsManager.embeddedProxy.setMode(nextMode)
      onEmbeddedStatusChange(next)
      notify(`内置代理已切换为「${label}」`)
    }
  }

  const fetchRules = async () => {
    if (!window.vpsManager) return
    if (engineMode === 'embedded' || !activeEndpoint || !overview) {
      setRules(syncedConfigRules)
      return
    }
    setLoading(true)
    try {
      const list = await window.vpsManager.clash.getRules(activeEndpoint)
      setRules(list)
    } catch (err) {
      if (syncedConfigRules.length > 0) {
        setRules(syncedConfigRules)
      } else {
        notify(err instanceof Error ? err.message : String(err), true)
      }
    } finally {
      setLoading(false)
    }
  }

  const fetchConnections = async () => {
    if (!window.vpsManager) return
    if (engineMode === 'embedded') {
      fetchEmbeddedTelemetry()
      return
    }
    if (!activeEndpoint) return
    setLoading(true)
    try {
      const data = await window.vpsManager.clash.getConnections(activeEndpoint)
      setConnState({
        downloadTotal: data.downloadTotal || 0,
        uploadTotal: data.uploadTotal || 0,
        connections: data.connections || []
      })
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!activeEndpoint || !window.vpsManager) return
    let cancelled = false
    fetchOverview(activeEndpoint, { silent: true }).then(async (ok) => {
      if (cancelled || ok || autoProbedRef.current || activeEndpoint.id !== 'local-default') return
      autoProbedRef.current = true
      const detected = await window.vpsManager?.clash.probeLocal().catch(() => [])
      if (cancelled || !detected || detected.length === 0) return
      const first = detected[0]
      if (first.baseUrl !== activeEndpoint.baseUrl) {
        const ep: ClashEndpoint = {
          id: `local-${first.port}`,
          name: `本机探测 (${first.port} · ${first.version})`,
          baseUrl: first.baseUrl,
          secret: ''
        }
        onSaveEndpoint(ep)
        onSelectEndpoint(ep.id)
      }
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEndpoint?.id, activeEndpoint?.baseUrl, refreshNonce])

  useEffect(() => {
    if (!window.vpsManager) return
    if (drawer === 'rules') fetchRules()
    if (drawer === 'connections' && (engineMode === 'embedded' || activeEndpoint)) fetchConnections()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawer, engineMode])

  useEffect(() => {
    if (!isActive || !window.vpsManager) return
    refreshSystemProxy()
    if (engineMode === 'embedded') {
      fetchEmbeddedTelemetry()
    } else if (activeEndpoint) {
      void fetchOverview(activeEndpoint, { silent: true })
    }
    if (drawer === 'connections') {
      void fetchConnections()
    } else if (drawer === 'rules') {
      void fetchRules()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, engineMode])

  const proxyGroups = useMemo(() => {
    if (!overview?.proxies) return [] as ClashProxyItem[]
    const list = Object.values(overview.proxies).filter(
      (item) => Array.isArray(item.all) && item.all.length > 0 && !SKIP_PROXY_GROUPS.has(item.name)
    )
    const globalItem = overview.proxies.GLOBAL
    if (overview.configs?.mode === 'global' && globalItem && Array.isArray(globalItem.all)) {
      return [globalItem, ...list]
    }
    return list
  }, [overview])

  const selectorGroups = useMemo(
    () => proxyGroups.filter((g) => String(g.type || '').toLowerCase() === 'selector'),
    [proxyGroups]
  )

  const batchCandidateOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const group of selectorGroups) {
      for (const name of group.all || []) {
        counts.set(name, (counts.get(name) || 0) + 1)
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name)
      .slice(0, 30)
  }, [selectorGroups])

  const filteredRules = useMemo(() => {
    const q = drawerSearch.trim().toLowerCase()
    const matched = q
      ? rules.filter(
          (r) =>
            r.type.toLowerCase().includes(q) ||
            r.payload.toLowerCase().includes(q) ||
            r.proxy.toLowerCase().includes(q)
        )
      : rules
    return { total: matched.length, items: matched.slice(0, 300) }
  }, [rules, drawerSearch])

  const filteredConnections = useMemo(() => {
    const q = drawerSearch.trim().toLowerCase()
    if (!q) return connState.connections
    return connState.connections.filter((c) => {
      const target = `${c.metadata.host} ${c.metadata.destinationIP} ${c.chains.join(' ')} ${c.rule}`.toLowerCase()
      return target.includes(q)
    })
  }, [connState.connections, drawerSearch])

  const handleToggleSystemProxy = () => {
    if (!window.vpsManager?.proxy) {
      notify('当前处于浏览器预览模式，请在 ZTools 中切换系统代理', true)
      return
    }
    setProxyBusy(true)
    try {
      const next = window.vpsManager.proxy.setSystemProxy({
        enabled: !sysProxy.enabled,
        host: '127.0.0.1',
        port: activeMixedPort
      })
      setSysProxy(next)
      notify(
        next.enabled
          ? `系统代理已开启 (127.0.0.1:${next.port}${next.service ? ` · ${next.service}` : ''})`
          : '系统代理已关闭'
      )
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setProxyBusy(false)
    }
  }

  const handleModeChange = async (mode: 'direct' | 'rule' | 'global') => {
    if (!activeEndpoint || !window.vpsManager) return
    const label = mode === 'direct' ? '全部直连 (Direct)' : mode === 'rule' ? '分流模式 (Rule)' : '全部代理 (Global)'
    if (isRemoteEndpoint(activeEndpoint)) {
      const confirmed = await requestConfirm({
        title: '确认修改远端服务器代理模式',
        target: `${activeEndpoint.name} (${activeEndpoint.baseUrl})`,
        description: `即将把远端代理控制器运行模式切换为「${label}」。`,
        danger: mode === 'direct',
        confirmText: '确认切换模式'
      })
      if (!confirmed) return
    }
    try {
      await window.vpsManager.clash.patchConfigs(activeEndpoint, { mode })
      await fetchOverview()
      notify(`运行模式已切换为「${label}」`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
  }

  const handleToggleAllowLan = async () => {
    if (!activeEndpoint || !window.vpsManager || !overview) return
    const next = !overview.configs['allow-lan']
    if (isRemoteEndpoint(activeEndpoint)) {
      const confirmed = await requestConfirm({
        title: `确认${next ? '开启' : '关闭'}远端局域网共享`,
        target: `${activeEndpoint.name} (${activeEndpoint.baseUrl})`,
        description: next
          ? '开启 allow-lan 后，远端服务器代理端口将接受局域网/外部来源连接，请注意防火墙安全。'
          : '关闭 allow-lan 后，远端代理端口仅允许本机回环访问。',
        danger: next,
        confirmText: `确认${next ? '开启' : '关闭'}`
      })
      if (!confirmed) return
    }
    try {
      await window.vpsManager.clash.patchConfigs(activeEndpoint, { 'allow-lan': next })
      await fetchOverview()
      notify(`已${next ? '开启' : '关闭'}局域网共享`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
  }

  const handleSelectNode = async (groupName: string, nodeName: string) => {
    if (!activeEndpoint || !window.vpsManager) return
    if (isRemoteEndpoint(activeEndpoint)) {
      const confirmed = await requestConfirm({
        title: '确认切换远端服务器出口节点',
        target: `${activeEndpoint.name} (${activeEndpoint.baseUrl})`,
        description: `即将把策略组「${groupName}」的出站节点切换为「${nodeName}」。`,
        confirmText: '确认切换节点'
      })
      if (!confirmed) return
    }
    try {
      await window.vpsManager.clash.selectProxy(activeEndpoint, groupName, nodeName)
      setOverview((prev) => {
        if (!prev) return prev
        const group = prev.proxies[groupName]
        if (!group) return prev
        return {
          ...prev,
          proxies: {
            ...prev.proxies,
            [groupName]: { ...group, now: nodeName }
          }
        }
      })
      notify(`「${groupName}」→ ${nodeName}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
  }

  const handleBatchSwitchAll = async (targetName: string) => {
    if (!targetName || !activeEndpoint || !window.vpsManager) return
    const targets = selectorGroups.filter((g) => (g.all || []).includes(targetName) && g.now !== targetName)
    if (targets.length === 0) {
      notify(`包含「${targetName}」的策略组已全部选中该项`)
      return
    }
    if (isRemoteEndpoint(activeEndpoint)) {
      const confirmed = await requestConfirm({
        title: '确认批量切换远端策略组',
        target: `${activeEndpoint.name} (${activeEndpoint.baseUrl})`,
        description: `即将把远端服务器上的 ${targets.length} 个策略组全部切换为「${targetName}」。`,
        details: targets.slice(0, 6).map((g) => `${g.name} → ${targetName}`),
        danger: true,
        confirmText: '确认批量切换'
      })
      if (!confirmed) return
    }
    setBatchSwitching(true)
    try {
      const results = await Promise.allSettled(
        targets.map((g) => window.vpsManager!.clash.selectProxy(activeEndpoint, g.name, targetName))
      )
      const okCount = results.filter((r) => r.status === 'fulfilled').length
      await fetchOverview()
      notify(`已将 ${okCount} 个策略组批量切换为「${targetName}」`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setBatchSwitching(false)
    }
  }

  const handleBatchPickFastest = async () => {
    if (!activeEndpoint || !window.vpsManager || selectorGroups.length === 0) return
    const tasks: Array<{ groupName: string; nodeName: string; delay: number }> = []
    for (const g of selectorGroups) {
      let bestName = ''
      let bestDelay = Infinity
      for (const n of g.all || []) {
        if (['DIRECT', 'REJECT', 'PASS'].includes(n)) continue
        const d = delayMap[n]
        if (typeof d === 'number' && d > 0 && d < bestDelay) {
          bestDelay = d
          bestName = n
        }
      }
      if (bestName && g.now !== bestName) {
        tasks.push({ groupName: g.name, nodeName: bestName, delay: bestDelay })
      }
    }

    if (tasks.length === 0) {
      notify('请先点击「全部测速」，或所有策略组已处于最低延迟节点')
      return
    }

    if (isRemoteEndpoint(activeEndpoint)) {
      const confirmed = await requestConfirm({
        title: '确认批量优选远端最低延迟节点',
        target: `${activeEndpoint.name} (${activeEndpoint.baseUrl})`,
        description: `即将在远端控制器上为 ${tasks.length} 个策略组自动切换至测速最低延迟节点。`,
        details: tasks.slice(0, 6).map((t) => `${t.groupName} → ${t.nodeName} (${t.delay}ms)`),
        danger: true,
        confirmText: '确认应用优选'
      })
      if (!confirmed) return
    }

    setBatchSwitching(true)
    try {
      const results = await Promise.allSettled(
        tasks.map((t) => window.vpsManager!.clash.selectProxy(activeEndpoint, t.groupName, t.nodeName))
      )
      const okCount = results.filter((r) => r.status === 'fulfilled').length
      await fetchOverview()
      notify(`已为 ${okCount} 个策略组自动优选最低延迟节点`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setBatchSwitching(false)
    }
  }

  const handleTestSingle = async (nodeName: string) => {
    if (!activeEndpoint || !window.vpsManager) return
    try {
      const res = await window.vpsManager.clash.testProxyDelay(activeEndpoint, nodeName)
      const d = typeof res.delay === 'number' && res.delay > 0 ? res.delay : null
      setDelayMap((prev) => ({ ...prev, [nodeName]: d }))
    } catch {
      setDelayMap((prev) => ({ ...prev, [nodeName]: null }))
    }
  }

  const handleTestGroup = async (group: ClashProxyItem) => {
    if (!activeEndpoint || !window.vpsManager || !group.all) return
    setTestingGroup(group.name)
    try {
      const targets = group.all.filter((n) => !['DIRECT', 'REJECT', 'PASS'].includes(n))
      const results = await window.vpsManager.clash.testGroupDelay(activeEndpoint, targets)
      const mapped: Record<string, number | null> = {}
      for (const [k, v] of Object.entries(results)) {
        mapped[k] = v.ok && v.delay ? v.delay : null
      }
      setDelayMap((prev) => ({ ...prev, ...mapped }))
      notify(`「${group.name}」测速完成`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setTestingGroup(null)
    }
  }

  const handleTestAllGroups = async () => {
    if (!activeEndpoint || !window.vpsManager || proxyGroups.length === 0) return
    setTestingAll(true)
    try {
      const seen = new Set<string>()
      const targets: string[] = []
      for (const g of proxyGroups) {
        for (const n of g.all || []) {
          if (!['DIRECT', 'REJECT', 'PASS'].includes(n) && !seen.has(n)) {
            seen.add(n)
            targets.push(n)
          }
        }
      }
      const results = await window.vpsManager.clash.testGroupDelay(activeEndpoint, targets)
      const mapped: Record<string, number | null> = {}
      for (const [k, v] of Object.entries(results)) {
        mapped[k] = v.ok && v.delay ? v.delay : null
      }
      setDelayMap((prev) => ({ ...prev, ...mapped }))
      notify(`已完成 ${targets.length} 个节点的并发测速`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setTestingAll(false)
    }
  }

  const handleProbeLocal = async () => {
    if (!window.vpsManager) return
    const detected = await window.vpsManager.clash.probeLocal()
    if (detected.length === 0) {
      notify('未在 9090/9097/53000/9091 探测到本机控制器', true)
      return
    }
    const first = detected[0]
    const ep: ClashEndpoint = {
      id: `local-${first.port}`,
      name: `本机探测 (${first.port} · ${first.version})`,
      baseUrl: first.baseUrl,
      secret: ''
    }
    onSaveEndpoint(ep)
    onSelectEndpoint(ep.id)
    notify(`已连接本机控制器 ${first.baseUrl}`)
  }

  const handleConnectViaVpsTunnel = async () => {
    if (!activeVps) {
      notify('请先在「服务器」添加一台 VPS', true)
      return
    }
    const createdEp = await onOpenVpsTunnel(activeVps)
    if (createdEp) {
      await fetchOverview(createdEp)
    }
  }

  const handleReload = async () => {
    if (!activeEndpoint || !window.vpsManager) return
    if (isRemoteEndpoint(activeEndpoint)) {
      const confirmed = await requestConfirm({
        title: '确认重载远端服务器代理配置',
        target: `${activeEndpoint.name} (${activeEndpoint.baseUrl})`,
        description: '将通知远端 Clash / Mihomo 控制器重新加载配置文件，可能短暂中断现有连接。',
        danger: true,
        confirmText: '确认重载'
      })
      if (!confirmed) return
    }
    try {
      await window.vpsManager.clash.reloadConfig(activeEndpoint)
      await fetchOverview()
      notify('控制器已重载配置')
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
  }

  const handleSaveNewEndpoint = (ep: ClashEndpoint) => {
    onSaveEndpoint(ep)
    onSelectEndpoint(ep.id)
    setAddModalOpen(false)
    notify(`已添加控制器 ${ep.name}`)
  }

  const currentMode = String(overview?.configs?.mode || discoveredProxy?.mode || 'rule').toLowerCase()
  const isOnline = Boolean(overview)

  const serverServiceItem =
    (discoveredProxy?.primaryService &&
      activeVpsMetrics?.services.find((s) => s.name === discoveredProxy.primaryService)) ||
    activeVpsMetrics?.services.find((s) => s.active) ||
    activeVpsMetrics?.services.find((s) => s.installed) ||
    null

  const serverProxyName = discoveredProxy?.primaryService || serverServiceItem?.name || ''
  const serverProxyRunning = serverServiceItem
    ? serverServiceItem.active
    : Boolean(discoveredProxy?.services.find((s) => s.name === serverProxyName)?.active)

  const handleToggleServerProxy = async () => {
    if (!activeVps || !serverProxyName) return
    const targetActive = !serverProxyRunning
    const actionLabel = targetActive ? '启动' : '停止'
    const confirmed = await requestConfirm({
      title: `确认${actionLabel}服务器代理服务`,
      target: `${activeVps.name} (${activeVps.username}@${activeVps.host}:${activeVps.port}) · ${serverProxyName}`,
      description: `即将在远端 VPS 上执行 systemctl ${targetActive ? 'start' : 'stop'} ${serverProxyName}。`,
      details: targetActive
        ? [`启动后 ${serverProxyName} 将开始监听并代理流量。`]
        : [`⚠️ 停止 ${serverProxyName} 会立即断开所有经由该服务器转发的代理连接。`],
      danger: !targetActive,
      confirmText: `确认${actionLabel}服务`
    })
    if (!confirmed) return

    setServerSvcBusy(true)
    try {
      await onToggleServerService(activeVps, serverProxyName, targetActive)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setServerSvcBusy(false)
    }
  }

  const filteredEmbeddedConnections = useMemo(() => {
    const q = drawerSearch.trim().toLowerCase()
    if (!q) return embeddedConns
    return embeddedConns.filter((c) =>
      `${c.host} ${c.port} ${c.protocol} ${c.action} ${c.policy} ${c.rule}`.toLowerCase().includes(q)
    )
  }, [embeddedConns, drawerSearch])

  const embeddedActiveMode = embeddedStatus?.running ? embeddedStatus.mode : embeddedDraftMode

  return (
    <div ref={scrollRef} className="content-scroll">
      <div className="qx-container">
        <div className="qx-hero">
          <div className="row-between">
            <div className="qx-segment">
              <button
                type="button"
                className={`qx-segment-btn ${engineMode === 'embedded' ? 'active' : ''}`}
                onClick={() => setEngineMode('embedded')}
              >
                内置一键代理（零依赖）
              </button>
              <button
                type="button"
                className={`qx-segment-btn ${engineMode === 'clash' ? 'active' : ''}`}
                onClick={() => setEngineMode('clash')}
              >
                外部 Clash 控制器
              </button>
            </div>

            {engineMode === 'embedded' ? (
              <span className={`badge ${embeddedStatus?.running ? 'badge-success' : 'badge-muted'} mono`}>
                {embeddedStatus?.running
                  ? `已接管系统代理 · 127.0.0.1:${embeddedStatus.port}`
                  : '内置零依赖引擎就绪'}
              </span>
            ) : (
              <span className={`badge ${isOnline ? 'badge-success' : 'badge-muted'} mono`}>
                {overview?.version?.version ? `${overview.version.version}` : '外部控制器'}
              </span>
            )}
          </div>

          {engineMode === 'embedded' ? (
            <div key="embedded" className="subtab-pane" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className={`qx-master-bar ${embeddedStatus?.running ? 'enabled' : ''}`}>
                <div className="qx-master-left">
                  <div className="qx-master-icon">
                    <Power size={16} />
                  </div>
                  <div>
                    <div className="row-gap" style={{ gap: 6 }}>
                      <span style={{ fontWeight: 700, fontSize: 13.5 }}>
                        内置一键代理 · {embeddedBusy ? '切换中…' : embeddedStatus?.running ? '已开启上网' : '未开启'}
                      </span>
                      {profiles.length > 0 && (
                        <select
                          className="select"
                          style={{ width: 155, padding: '2px 6px', fontSize: 11.5 }}
                          value={activeVps?.id || ''}
                          disabled={Boolean(embeddedStatus?.running) || embeddedBusy}
                          onChange={(e) => onSelectVps(e.target.value)}
                        >
                          {profiles.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.host})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    <div className="muted-text" style={{ fontSize: 11.5, marginTop: 2 }}>
                      {embeddedStatus?.running
                        ? `直连 VPS「${embeddedStatus.profileName || embeddedStatus.profileHost}」出口 · 自动托管系统代理与分流（关闭或退出自动还原）`
                        : '无需安装外部客户端，无需关心 7890 端口 · 打开开关即可直接按服务器规则分流上网'}
                    </div>
                  </div>
                </div>

                <div className="row-gap">
                  <span className={`badge ${embeddedStatus?.running ? 'badge-success' : 'badge-muted'} mono`}>
                    {embeddedStatus?.running ? `自动端口 ${embeddedStatus.port}` : '零配置接管'}
                  </span>
                  <label className="qx-switch" title="一键开启/关闭内置代理并自动托管系统代理">
                    <input
                      type="checkbox"
                      checked={Boolean(embeddedStatus?.running)}
                      disabled={embeddedBusy}
                      onChange={() => void handleToggleEmbeddedProxy()}
                    />
                    <span className="qx-switch-track" />
                  </label>
                </div>
              </div>

              <div className="qx-mode-bar" role="group" aria-label="内置代理模式">
                <button
                  type="button"
                  className={`qx-mode-btn mode-direct ${embeddedActiveMode === 'direct' ? 'active' : ''}`}
                  onClick={() => handleEmbeddedModeChange('direct')}
                >
                  <Shield size={15} />
                  <span>全部直连</span>
                  <span className="qx-mode-sub">Direct</span>
                </button>
                <button
                  type="button"
                  className={`qx-mode-btn mode-rule ${embeddedActiveMode === 'rule' ? 'active' : ''}`}
                  onClick={() => handleEmbeddedModeChange('rule')}
                >
                  <Zap size={15} />
                  <span>分流模式</span>
                  <span className="qx-mode-sub">Rule</span>
                </button>
                <button
                  type="button"
                  className={`qx-mode-btn mode-global ${embeddedActiveMode === 'global' ? 'active' : ''}`}
                  onClick={() => handleEmbeddedModeChange('global')}
                >
                  <Globe size={15} />
                  <span>全部代理</span>
                  <span className="qx-mode-sub">Global</span>
                </button>
              </div>

              <div className="qx-action-strip">
                <div className="row-gap">
                  <button className="btn btn-sm" onClick={() => setDrawer('connections')}>
                    <Activity size={13} />
                    实时连接 ({embeddedStatus?.activeConnections || 0})
                  </button>
                  <button className="btn btn-sm" onClick={() => setDrawer('rules')}>
                    <ListFilter size={13} />
                    生效规则 ({embeddedStatus?.rulesCount ?? syncedConfigRules.length})
                  </button>
                  {!activeVps && (
                    <button className="btn btn-sm" onClick={onJumpToRules}>
                      <FileSliders size={13} />
                      编辑分流
                    </button>
                  )}
                  <button className="btn btn-sm btn-primary" onClick={onJumpToIpCheck}>
                    <Radar size={13} />
                    IP 纯净度检测
                  </button>
                </div>

                <div className="row-gap">
                  <span className="badge badge-info mono">
                    ↑ {formatBytes(embeddedStatus?.uploadTotal || 0)}
                  </span>
                  <span className="badge badge-success mono">
                    ↓ {formatBytes(embeddedStatus?.downloadTotal || 0)}
                  </span>
                </div>
              </div>

              {/* Smart Transport Switcher (SSH <-> Native VLESS/HY2) & Optional Native Node Binding */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  paddingTop: 8,
                  borderTop: '1px solid var(--border-subtle)'
                }}
              >
                <div className="row-gap">
                  <div className="qx-segment">
                    <button
                      type="button"
                      className={`qx-segment-btn ${(embeddedStatus?.running ? embeddedStatus.transportPolicy : transportDraftPolicy) === 'auto' ? 'active' : ''}`}
                      disabled={embeddedBusy}
                      onClick={() => void handleTransportPolicyChange('auto')}
                    >
                      智能切换 (推荐)
                    </button>
                    <button
                      type="button"
                      className={`qx-segment-btn ${(embeddedStatus?.running ? embeddedStatus.transportPolicy : transportDraftPolicy) === 'native' ? 'active' : ''}`}
                      disabled={embeddedBusy}
                      onClick={() => void handleTransportPolicyChange('native')}
                    >
                      原生高速
                    </button>
                    <button
                      type="button"
                      className={`qx-segment-btn ${(embeddedStatus?.running ? embeddedStatus.transportPolicy : transportDraftPolicy) === 'ssh' ? 'active' : ''}`}
                      disabled={embeddedBusy}
                      onClick={() => void handleTransportPolicyChange('ssh')}
                    >
                      纯 SSH
                    </button>
                  </div>

                  <span
                    className={`badge ${
                      embeddedStatus?.activeTransport === 'native' ? 'badge-success' : 'badge-info'
                    }`}
                  >
                    当前通道：
                    {embeddedStatus?.activeTransport === 'native'
                      ? `原生高速 (${embeddedStatus.nativeProtocol || 'VLESS/HY2'})`
                      : 'SSH 零依赖'}
                  </span>

                  {embeddedStatus?.running && (embeddedStatus.activeTransport === 'native' ? embeddedStatus.nativeLatencyMs : embeddedStatus.sshLatencyMs) ? (
                    <span className="badge badge-muted mono">
                      {embeddedStatus.activeTransport === 'native'
                        ? embeddedStatus.nativeLatencyMs
                        : embeddedStatus.sshLatencyMs}
                      ms
                    </span>
                  ) : null}

                  {embeddedStatus?.nativeCoreState === 'downloading' && (
                    <span className="badge badge-warning">正在后台拉取跨平台内核…</span>
                  )}
                </div>

                <div className="row-gap">
                  {embeddedStatus?.running && activeVps?.nativeProxyNode && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={embeddedBusy}
                      onClick={() => void handleOptimizeTransportNow()}
                      title="立即检测当前 SSH 延迟并在限速时自动无感切换至原生高速协议"
                    >
                      <Zap size={11} /> 测速优选通道
                    </button>
                  )}

                  {activeVps && (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => setShowNativeBind((v) => !v)}
                    >
                      <Link2 size={11} />
                      {activeVps.nativeProxyNode
                        ? `已绑原生: ${String(activeVps.nativeProxyNode.type || '节点')}`
                        : '绑定原生链接'}
                    </button>
                  )}

                  {embeddedStatus?.running && (embeddedStatus.systemProxyWarning || embeddedStatus.fallbackEnv) && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={async () => {
                        const snippet =
                          embeddedStatus.fallbackEnv ||
                          window.vpsManager?.proxy.getProxyEnvSnippet?.('127.0.0.1', embeddedStatus.port) ||
                          `export http_proxy=http://127.0.0.1:${embeddedStatus.port}`
                        if (await copyToClipboard(snippet)) {
                          notify('已复制终端代理环境变量命令')
                        }
                      }}
                      title="复制终端/命令行环境变量代理命令（Linux/macOS/Windows 通用）"
                    >
                      <Copy size={11} /> 复制终端命令
                    </button>
                  )}
                </div>
              </div>

              {embeddedStatus?.switchReason && (
                <div className="qx-info-banner" style={{ padding: '6px 10px', fontSize: 11.5 }}>
                  <span>{embeddedStatus.switchReason}</span>
                </div>
              )}

              {embeddedStatus?.running && embeddedStatus.ruleAdapted && embeddedStatus.ruleAdaptReason && (
                <div className="qx-info-banner" style={{ padding: '6px 10px', fontSize: 11.5 }}>
                  <span>{embeddedStatus.ruleAdaptReason}</span>
                </div>
              )}

              {showNativeBind && activeVps && (
                <div className="row-gap" style={{ paddingTop: 4 }}>
                  <input
                    className="input mono"
                    style={{ flex: 1 }}
                    value={nativeUriInput}
                    onChange={(e) => setNativeUriInput(e.target.value)}
                    placeholder={
                      activeVps.nativeProxyUri ||
                      '粘贴 vless:// / hy2:// / ss:// / trojan:// 链接（一键部署后会自动绑定）'
                    }
                  />
                  <button type="button" className="btn btn-xs btn-primary" onClick={handleBindNativeUri}>
                    保存绑定
                  </button>
                  {activeVps.nativeProxyNode && (
                    <button type="button" className="btn btn-xs btn-danger" onClick={handleClearNativeNode}>
                      解绑
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div key="clash" className="subtab-pane" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* One-click Local OS System Proxy Master Switch (External Clash Mode) */}
              <div className={`qx-master-bar ${sysProxy.enabled ? 'enabled' : ''}`}>
                <div className="qx-master-left">
                  <div className="qx-master-icon">
                    <Power size={16} />
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                      本机系统代理 · {sysProxy.enabled ? '已开启' : '已关闭'}
                    </div>
                    <div className="muted-text" style={{ fontSize: 11.5 }}>
                      {sysProxy.supported
                        ? sysProxy.enabled
                          ? `接管 HTTP / HTTPS / SOCKS5 → ${sysProxy.host}:${sysProxy.port}${sysProxy.service ? ` (${sysProxy.service})` : ''}`
                          : `点击右侧开关一键将系统流量转发至 127.0.0.1:${activeMixedPort}`
                        : sysProxy.error || `桌面端一键接管系统代理（目标端口 ${activeMixedPort}）`}
                    </div>
                  </div>
                </div>

                <div className="row-gap">
                  <span className={`badge ${sysProxy.enabled ? 'badge-success' : 'badge-muted'} mono`}>
                    {sysProxy.enabled ? `${sysProxy.host}:${sysProxy.port}` : `端口 ${activeMixedPort}`}
                  </span>
                  <label className="qx-switch" title="一键开启/关闭系统代理">
                    <input
                      type="checkbox"
                      checked={sysProxy.enabled}
                      disabled={proxyBusy}
                      onChange={handleToggleSystemProxy}
                    />
                    <span className="qx-switch-track" />
                  </label>
                </div>
              </div>

              <div className="row-between">
                <div className="row-gap">
                  <span className={`qx-status-dot ${isOnline ? 'online' : ''}`} />
                  <select
                    className="select"
                    style={{ width: 235 }}
                    value={activeEndpoint?.id || ''}
                    onChange={(e) => onSelectEndpoint(e.target.value)}
                  >
                    {endpoints.map((ep) => (
                      <option key={ep.id} value={ep.id}>
                        {ep.name} ({ep.baseUrl})
                      </option>
                    ))}
                  </select>
                  <button className="btn btn-xs" onClick={() => setAddModalOpen(true)} title="添加控制器端点">
                    <Plus size={13} />
                  </button>
                  {activeEndpoint && endpoints.length > 1 && (
                    <button
                      className="btn btn-xs btn-ghost"
                      style={{ color: 'var(--danger)' }}
                      onClick={() => onDeleteEndpoint(activeEndpoint.id)}
                      title="移除当前端点"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                  <span className={`badge ${isOnline ? 'badge-success' : 'badge-muted'} mono`}>
                    {overview?.version?.version ? `${overview.version.version}` : '未连接'}
                  </span>
                </div>

                <div className="row-gap">
                  <button className="btn btn-xs" onClick={handleProbeLocal}>
                    <Radar size={12} />
                    自动探测
                  </button>
                  {profiles.length > 0 && (
                    <button className="btn btn-xs" onClick={handleConnectViaVpsTunnel}>
                      <Waypoints size={12} />
                      连 VPS 隧道
                    </button>
                  )}
                  <button className="btn btn-xs" onClick={handleReload} disabled={!isOnline}>
                    <RotateCw size={12} />
                    重载
                  </button>
                  <button className="btn btn-xs btn-primary" onClick={() => fetchOverview()} disabled={loading}>
                    <RefreshCw size={12} className={loading ? 'icon-spin' : ''} />
                    {loading ? '刷新中' : '刷新'}
                  </button>
                </div>
              </div>

              <div className="qx-mode-bar" role="group" aria-label="运行模式">
                <button
                  type="button"
                  className={`qx-mode-btn mode-direct ${currentMode === 'direct' ? 'active' : ''}`}
                  onClick={() => handleModeChange('direct')}
                >
                  <Shield size={15} />
                  <span>全部直连</span>
                  <span className="qx-mode-sub">Direct</span>
                </button>
                <button
                  type="button"
                  className={`qx-mode-btn mode-rule ${currentMode === 'rule' ? 'active' : ''}`}
                  onClick={() => handleModeChange('rule')}
                >
                  <Zap size={15} />
                  <span>分流模式</span>
                  <span className="qx-mode-sub">Rule</span>
                </button>
                <button
                  type="button"
                  className={`qx-mode-btn mode-global ${currentMode === 'global' ? 'active' : ''}`}
                  onClick={() => handleModeChange('global')}
                >
                  <Globe size={15} />
                  <span>全部代理</span>
                  <span className="qx-mode-sub">Global</span>
                </button>
              </div>

              <div className="qx-action-strip">
                <div className="row-gap">
                  <button
                    className="btn btn-sm"
                    onClick={handleTestAllGroups}
                    disabled={testingAll || proxyGroups.length === 0}
                  >
                    <Gauge size={13} />
                    {testingAll ? '测速中…' : '全部测速'}
                  </button>
                  <button className="btn btn-sm" onClick={() => setDrawer('connections')}>
                    <Activity size={13} />
                    实时连接
                  </button>
                  <button className="btn btn-sm" onClick={() => setDrawer('rules')}>
                    <ListFilter size={13} />
                    运行规则
                  </button>
                  <button className="btn btn-sm" onClick={onJumpToDeploy}>
                    <Rocket size={13} />
                    部署新节点
                  </button>
                </div>

                <label className="row-gap" style={{ cursor: 'pointer' }}>
                  <span className="muted-text">局域网共享</span>
                  <span className="qx-switch">
                    <input
                      type="checkbox"
                      checked={Boolean(overview?.configs?.['allow-lan'])}
                      onChange={handleToggleAllowLan}
                      disabled={!overview}
                    />
                    <span className="qx-switch-track" />
                  </span>
                </label>
              </div>
            </div>
          )}

          {/* Authoritative VPS Server Proxy Sync & Switch (always visible for quick server daemon inspection) */}
          {activeVps && (
            <div className={`qx-master-bar ${serverProxyRunning ? 'enabled' : ''}`}>
              <div className="qx-master-left">
                <div className="qx-master-icon">
                  <Server size={16} />
                </div>
                <div>
                  <div className="row-gap" style={{ gap: 6 }}>
                    <span style={{ fontWeight: 700, fontSize: 13.5 }}>
                      服务器代理{serverProxyName ? ` (${serverProxyName})` : ''} ·{' '}
                      {syncingVps
                        ? '同步中…'
                        : !discoveredProxy
                          ? '待同步'
                          : serverProxyName
                            ? serverProxyRunning
                              ? '运行中'
                              : '已停止'
                            : '未检测到代理'}
                    </span>
                    {engineMode === 'clash' && profiles.length > 1 && (
                      <select
                        className="select"
                        style={{ width: 145, padding: '2px 6px', fontSize: 11.5 }}
                        value={activeVps.id}
                        onChange={(e) => onSelectVps(e.target.value)}
                      >
                        {profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="muted-text mono" style={{ fontSize: 11.5, marginTop: 2 }}>
                    {syncingVps
                      ? `正在连接 ${activeVps.name} 同步运行状态与分流规则…`
                      : discoveredProxy?.found
                        ? `${activeVps.name} · ${discoveredProxy.configPath || '已安装服务'} · ${
                            discoveredProxy.rulesCount || syncedConfigRules.length
                          } 条规则`
                        : `${activeVps.name} (${activeVps.host}) · 点击右侧「同步服务器」检查已有配置`}
                  </div>
                </div>
              </div>

              <div className="row-gap">
                <button
                  className="btn btn-xs"
                  disabled={syncingVps || !window.vpsManager}
                  onClick={() => void onSyncServer(activeVps)}
                  title="从服务器重新读取代理状态与分流规则"
                >
                  <RefreshCw size={12} className={syncingVps ? 'icon-spin' : ''} />
                  {syncingVps ? '同步中' : '同步服务器'}
                </button>
                <button
                  className="btn btn-xs"
                  onClick={onJumpToRules}
                  title="查看并编辑服务器分流规则"
                >
                  <FileSliders size={12} />
                  规则 ({discoveredProxy?.rulesCount ?? syncedConfigRules.length})
                </button>
                <label
                  className="qx-switch"
                  title={serverProxyName ? `启停服务器上的 ${serverProxyName} 服务` : '未检测到可控制的代理服务'}
                >
                  <input
                    type="checkbox"
                    checked={serverProxyRunning}
                    disabled={serverSvcBusy || syncingVps || !serverProxyName || !window.vpsManager}
                    onChange={() => void handleToggleServerProxy()}
                  />
                  <span className="qx-switch-track" />
                </label>
              </div>
            </div>
          )}
        </div>

        {engineMode === 'clash' && (
          <div key="clash-body" className="subtab-pane" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

        <div className="row-between">
          <span className="qx-section-title">策略组与节点 ({proxyGroups.length})</span>
          <div className="row-gap">
            <button
              className="btn btn-xs"
              disabled={batchSwitching || selectorGroups.length === 0}
              onClick={handleBatchPickFastest}
              title="根据测速结果将所有手动策略组批量切换为延迟最低节点"
            >
              <Sparkles size={12} />
              一键优选最快
            </button>
            <select
              className="select"
              style={{ width: 165, padding: '4px 8px', fontSize: 12 }}
              value=""
              disabled={batchSwitching || batchCandidateOptions.length === 0}
              onChange={(e) => {
                if (e.target.value) handleBatchSwitchAll(e.target.value)
              }}
            >
              <option value="">批量切组…</option>
              {batchCandidateOptions.map((opt) => (
                <option key={opt} value={opt}>
                  全部切至 {opt}
                </option>
              ))}
            </select>
            <div style={{ position: 'relative', width: 195 }}>
              <Search size={13} style={{ position: 'absolute', left: 9, top: 8, color: 'var(--text-muted)' }} />
              <input
                className="input"
                style={{ paddingLeft: 26, paddingTop: 4, paddingBottom: 4, fontSize: 12 }}
                value={nodeSearch}
                onChange={(e) => setNodeSearch(e.target.value)}
                placeholder="筛选策略组或节点…"
              />
            </div>
          </div>
        </div>

        {proxyGroups.length === 0 ? (
          discoveredProxy?.found ? (
            <div className="empty-state">
              <Server size={28} style={{ color: 'var(--accent)', marginBottom: 8 }} />
              <div style={{ fontWeight: 650, marginBottom: 6 }}>
                已同步服务器代理：{discoveredProxy.primaryService} ({serverProxyRunning ? '运行中' : '已停止'})
              </div>
              <div className="muted-text">
                {discoveredProxy.controllerPort > 0
                  ? `检测到控制器端口 ${discoveredProxy.controllerPort}，请点击上方「连 VPS 隧道」加载策略组节点切分，或在「服务器代理」栏查看规则。`
                  : `当前服务格式为 ${discoveredProxy.format}（已同步 ${
                      discoveredProxy.rulesCount || syncedConfigRules.length
                    } 条分流规则与 ${discoveredProxy.proxiesCount} 个出站节点），可通过上方「服务器代理」栏查看规则或重新同步。`}
              </div>
            </div>
          ) : (
            <div className="empty-state">
              <Globe size={28} style={{ opacity: 0.55, marginBottom: 8 }} />
              <div style={{ fontWeight: 650, marginBottom: 6 }}>尚未连接到本地或远端代理控制器</div>
              <div className="muted-text" style={{ marginBottom: connectionError ? 8 : 0 }}>
                {activeVps
                  ? syncingVps
                    ? `正在连接「${activeVps.name}」同步配置与控制器…`
                    : '可使用上方「同步服务器」读取服务器现有代理，或点击「自动探测」「连 VPS 隧道」「部署新节点」。'
                  : '可使用上方「自动探测」查找本机 Clash / Mihomo，或前往「服务器」添加 VPS。'}
              </div>
              {connectionError && (
                <div className="muted-text mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  {connectionError}
                </div>
              )}
            </div>
          )
        ) : (
          proxyGroups.map((group, idx) => {
            const q = nodeSearch.trim().toLowerCase()
            const nodes = (group.all || []).filter(
              (n) => !q || n.toLowerCase().includes(q) || group.name.toLowerCase().includes(q)
            )
            if (nodes.length === 0) return null
            const isExpanded = q ? true : (expandedGroups[group.name] ?? idx < 2)

            return (
              <div key={group.name} className="qx-group-card">
                <div
                  className="qx-group-header"
                  onClick={() =>
                    setExpandedGroups((prev) => ({
                      ...prev,
                      [group.name]: !isExpanded
                    }))
                  }
                >
                  <div className="row-gap">
                    {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    <span style={{ fontWeight: 650, fontSize: 13.5 }}>{group.name}</span>
                    <span className="badge badge-muted">{group.type}</span>
                    <span className="muted-text">{nodes.length} 项</span>
                  </div>
                  <div className="row-gap" onClick={(e) => e.stopPropagation()}>
                    {group.now && <span className="badge badge-info">{group.now}</span>}
                    <button
                      className="btn btn-xs btn-ghost"
                      disabled={testingGroup !== null}
                      onClick={() => handleTestGroup(group)}
                      title="测速当前策略组"
                    >
                      <Zap size={12} />
                      {testingGroup === group.name ? '测速中' : '测速'}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="qx-group-body">
                    <div className="nodes-grid">
                      {nodes.map((nodeName) => {
                        const isSelected = group.now === nodeName
                        const delay = delayMap[nodeName]
                        const nodeMeta = overview?.proxies?.[nodeName]
                        return (
                          <div
                            key={`${group.name}:${nodeName}`}
                            className={`qx-node-pill ${isSelected ? 'selected' : ''}`}
                            onClick={() => handleSelectNode(group.name, nodeName)}
                          >
                            <div className="row-between" style={{ gap: 6 }}>
                              <span className="node-name" title={nodeName}>
                                {nodeName}
                              </span>
                              {isSelected && <Check size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />}
                            </div>
                            <div className="node-meta">
                              <span>{nodeMeta?.type || 'Proxy'}</span>
                              <button
                                type="button"
                                className={`badge ${delay !== undefined ? getDelayBadgeClass(delay) : 'badge-muted'}`}
                                style={{ border: 'none', cursor: 'pointer' }}
                                title="点击单独测速"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleTestSingle(nodeName)
                                }}
                              >
                                {delay === undefined ? '测速' : delay === null ? '超时' : `${delay} ms`}
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
          </div>
        )}

        {engineMode === 'embedded' && (
          <div key="embedded-body" className="qx-card subtab-pane" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="row-between">
              <span className="qx-section-title" style={{ padding: 0 }}>
                零依赖内置代理工作方式
              </span>
              <span className="badge badge-info">HTTP · HTTPS · SOCKS5 自动分流</span>
            </div>
            <div className="muted-text" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
              开启上方 <strong>「内置一键代理」</strong> 后，插件直接复用你 VPS 的 SSH 加密通道提供本机混合代理，并自动写入当前电脑系统代理。
              关闭开关或退出插件时自动恢复直连，不会残留无效系统代理。
            </div>
            <div className="row-gap">
              <span className="badge badge-muted">分流规则源：{yamlSource.kind === 'vps' ? `已同步服务器 (${yamlSource.profileName})` : yamlSource.kind === 'local' ? '本地配置' : '默认模板'}</span>
              <span className="badge badge-muted">国内常见网站 & 局域网默认直连</span>
              <span className="badge badge-muted">需要时可随时切换右上「外部 Clash 控制器」</span>
            </div>
          </div>
        )}
      </div>

      {drawer && (
        <div className="qx-drawer-backdrop" onClick={() => setDrawer(null)}>
          <div className="qx-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="qx-drawer-header">
              <div className="row-gap">
                <span className="card-title">
                  {drawer === 'connections' ? <Activity size={15} /> : <ListFilter size={15} />}
                  {drawer === 'connections'
                    ? `实时连接 (${engineMode === 'embedded' ? filteredEmbeddedConnections.length : filteredConnections.length})`
                    : `运行中规则 (${filteredRules.total})`}
                </span>
                {drawer === 'connections' && (
                  <>
                    <span className="badge badge-success">
                      ↓ {formatBytes(engineMode === 'embedded' ? embeddedStatus?.downloadTotal || 0 : connState.downloadTotal)}
                    </span>
                    <span className="badge badge-info">
                      ↑ {formatBytes(engineMode === 'embedded' ? embeddedStatus?.uploadTotal || 0 : connState.uploadTotal)}
                    </span>
                  </>
                )}
              </div>

              <div className="row-gap">
                {drawer === 'connections' && (
                  <button
                    className="btn btn-xs btn-danger"
                    onClick={async () => {
                      if (!window.vpsManager) return
                      if (engineMode === 'embedded') {
                        window.vpsManager.embeddedProxy?.closeAllConnections()
                        fetchEmbeddedTelemetry()
                        notify('已断开所有内置代理连接')
                        return
                      }
                      if (!activeEndpoint) return
                      const confirmed = await requestConfirm({
                        title: isRemoteEndpoint(activeEndpoint)
                          ? '确认断开远端服务器所有活跃连接'
                          : '确认断开所有活跃连接',
                        target: `${activeEndpoint.name} (${activeEndpoint.baseUrl})`,
                        description: `将立即关闭当前全部 ${connState.connections.length} 条活跃代理连接。`,
                        danger: true,
                        confirmText: '确认断开全部'
                      })
                      if (!confirmed) return
                      try {
                        await window.vpsManager.clash.closeAllConnections(activeEndpoint)
                        await fetchConnections()
                        notify('已断开所有活跃连接')
                      } catch (err) {
                        notify(err instanceof Error ? err.message : String(err), true)
                      }
                    }}
                  >
                    断开全部
                  </button>
                )}
                <button
                  className="btn btn-xs"
                  disabled={loading}
                  onClick={() => (drawer === 'connections' ? fetchConnections() : fetchRules())}
                >
                  <RefreshCw size={12} className={loading ? 'icon-spin' : ''} /> 刷新
                </button>
                <button className="btn btn-xs btn-ghost" onClick={() => setDrawer(null)}>
                  <X size={14} />
                </button>
              </div>
            </div>

            <div className="qx-drawer-body">
              <div style={{ position: 'relative' }}>
                <Search size={13} style={{ position: 'absolute', left: 10, top: 9, color: 'var(--text-muted)' }} />
                <input
                  className="input"
                  style={{ paddingLeft: 28 }}
                  value={drawerSearch}
                  onChange={(e) => setDrawerSearch(e.target.value)}
                  placeholder={drawer === 'connections' ? '搜索域名、目标 IP 或链路…' : '搜索域名、规则类型或策略…'}
                />
              </div>

              {drawer === 'connections' ? (
                <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>目标</th>
                        <th>规则 / 链路</th>
                        <th>流量</th>
                        <th style={{ width: 60 }}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {engineMode === 'embedded'
                        ? filteredEmbeddedConnections.map((c) => (
                            <tr key={c.id}>
                              <td className="mono">
                                {c.host}:{c.port}
                              </td>
                              <td>
                                <div className="mono" style={{ fontSize: 11 }}>{c.rule}</div>
                                <div className="muted-text" style={{ fontSize: 11 }}>
                                  {c.protocol} → {c.action} ({c.policy})
                                </div>
                              </td>
                              <td className="mono" style={{ fontSize: 11 }}>
                                ↑{formatBytes(c.upload)} / ↓{formatBytes(c.download)}
                              </td>
                              <td>
                                <button
                                  className="btn btn-xs btn-ghost"
                                  style={{ color: 'var(--danger)' }}
                                  onClick={() => {
                                    window.vpsManager?.embeddedProxy?.closeConnection(c.id)
                                    fetchEmbeddedTelemetry()
                                  }}
                                >
                                  断开
                                </button>
                              </td>
                            </tr>
                          ))
                        : filteredConnections.map((c) => (
                            <tr key={c.id}>
                              <td className="mono">
                                {c.metadata.host || c.metadata.destinationIP}:{c.metadata.destinationPort}
                              </td>
                              <td>
                                <div className="mono" style={{ fontSize: 11 }}>{c.rule}</div>
                                <div className="muted-text" style={{ fontSize: 11 }}>
                                  {c.chains.slice().reverse().join(' → ')}
                                </div>
                              </td>
                              <td className="mono" style={{ fontSize: 11 }}>
                                ↑{formatBytes(c.upload)} / ↓{formatBytes(c.download)}
                              </td>
                              <td>
                                <button
                                  className="btn btn-xs btn-ghost"
                                  style={{ color: 'var(--danger)' }}
                                  onClick={async () => {
                                    if (!activeEndpoint || !window.vpsManager) return
                                    if (isRemoteEndpoint(activeEndpoint)) {
                                      const confirmed = await requestConfirm({
                                        title: '确认断开远端连接',
                                        target: `${c.metadata.host || c.metadata.destinationIP}:${c.metadata.destinationPort}`,
                                        description: `即将关闭远端控制器 (${activeEndpoint.name}) 上的该条连接。`,
                                        danger: true,
                                        confirmText: '确认断开'
                                      })
                                      if (!confirmed) return
                                    }
                                    try {
                                      await window.vpsManager.clash.closeConnection(activeEndpoint, c.id)
                                      await fetchConnections()
                                    } catch (err) {
                                      notify(err instanceof Error ? err.message : String(err), true)
                                    }
                                  }}
                                >
                                  断开
                                </button>
                              </td>
                            </tr>
                          ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th style={{ width: 130 }}>类型</th>
                        <th>匹配条件</th>
                        <th style={{ width: 140 }}>策略</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRules.items.map((r, idx) => (
                        <tr key={`${r.type}-${r.payload}-${idx}`}>
                          <td className="mono">{r.type}</td>
                          <td className="mono">{r.payload || '—'}</td>
                          <td>
                            <span className="badge badge-info">{r.proxy}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <EndpointModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onSave={handleSaveNewEndpoint}
      />
    </div>
  )
}
