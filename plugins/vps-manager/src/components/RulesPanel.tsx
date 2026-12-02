import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  CloudDownload,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Link2,
  Plus,
  Radar,
  RotateCw,
  Save,
  Search,
  Upload,
  X
} from 'lucide-react'
import {
  copyToClipboard,
  createId,
  deriveRuleGroups,
  inferRuleType,
  isRemoteEndpoint
} from '../lib/format'
import { usePreservedScroll } from '../lib/usePreservedScroll'
import type {
  ClashEndpoint,
  ConfirmRequest,
  EditableRule,
  ParsedClashYaml,
  RemoteProxyDiscovery,
  RulePreset,
  VpsProfile,
  YamlSourceInfo
} from '../types'
import { RulesTable } from './RulesTable'

interface RulesPanelProps {
  isActive: boolean
  yamlText: string
  yamlSource: YamlSourceInfo
  yamlDirty: boolean
  syncingVps: boolean
  onChangeYaml: (nextYaml: string, nextSource?: YamlSourceInfo, markClean?: boolean) => void
  profiles: VpsProfile[]
  selectedVpsId: string
  onSelectVps: (id: string) => void
  activeEndpoint: ClashEndpoint | null
  discoveredProxy?: RemoteProxyDiscovery
  onRediscoverRemoteProxy: (profile: VpsProfile, configPath?: string) => Promise<void>
  onSyncToServer: (
    profile: VpsProfile,
    remotePath: string,
    content: string,
    opts?: { isRawJson?: boolean; serviceName?: string }
  ) => Promise<void>
  onJumpToDeploy: () => void
  requestConfirm: (req: ConfirmRequest) => Promise<boolean>
  notify: (msg: string, isError?: boolean) => void
}

const RULE_TYPES = [
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN',
  'IP-CIDR',
  'IP-CIDR6',
  'GEOIP',
  'GEOSITE',
  'PROCESS-NAME',
  'DST-PORT',
  'MATCH'
]

const PACK_BADGES: Record<string, string> = {
  ai: '🤖 AI 服务',
  streaming: '🎬 流媒体',
  dev: '💻 GitHub / 开发',
  'direct-cn': '🇨🇳 国内直连'
}

const FALLBACK_RULE_PRESETS: RulePreset[] = [
  { id: 'ai', name: 'AI 服务分流', rules: ['DOMAIN-SUFFIX,openai.com', 'DOMAIN-SUFFIX,chatgpt.com', 'DOMAIN-SUFFIX,anthropic.com', 'DOMAIN-SUFFIX,claude.ai'] },
  { id: 'streaming', name: '流媒体分流', rules: ['DOMAIN-SUFFIX,youtube.com', 'DOMAIN-SUFFIX,netflix.com', 'DOMAIN-SUFFIX,spotify.com'] },
  { id: 'dev', name: '开发者生态', rules: ['DOMAIN-SUFFIX,github.com', 'DOMAIN-SUFFIX,githubusercontent.com', 'DOMAIN-SUFFIX,docker.io'] },
  { id: 'direct-cn', name: '国内与局域网直连', rules: ['DOMAIN-SUFFIX,cn', 'GEOIP,LAN,DIRECT,no-resolve', 'GEOIP,CN,DIRECT,no-resolve'] }
]

export const DEFAULT_TEMPLATE_YAML = `mixed-port: 7890
allow-lan: false
mode: rule
log-level: info
external-controller: 127.0.0.1:9090
proxies: []
proxy-groups:
  - name: 🚀 节点选择
    type: select
    proxies:
      - DIRECT
  - name: 🤖 AI 服务
    type: select
    proxies:
      - 🚀 节点选择
      - DIRECT
rules:
  - DOMAIN-SUFFIX,openai.com,🤖 AI 服务
  - DOMAIN-SUFFIX,anthropic.com,🤖 AI 服务
  - DOMAIN-SUFFIX,github.com,🚀 节点选择
  - GEOIP,LAN,DIRECT,no-resolve
  - GEOIP,CN,DIRECT,no-resolve
  - MATCH,🚀 节点选择
`

export function RulesPanel({
  isActive,
  yamlText,
  yamlSource,
  yamlDirty,
  syncingVps,
  onChangeYaml,
  profiles,
  selectedVpsId,
  onSelectVps,
  activeEndpoint,
  discoveredProxy,
  onRediscoverRemoteProxy,
  onSyncToServer,
  onJumpToDeploy,
  requestConfirm,
  notify
}: RulesPanelProps) {
  const activeVps = profiles.find((p) => p.id === selectedVpsId) || profiles[0] || null
  const [sourceMode, setSourceMode] = useState<'local' | 'vps' | 'sub'>(() =>
    profiles.length > 0 || yamlSource.kind === 'vps' || yamlSource.kind === 'syncing' || yamlSource.kind === 'empty'
      ? 'vps'
      : 'local'
  )
  const [localPath, setLocalPath] = useState('')
  const [discoveredPaths, setDiscoveredPaths] = useState<string[]>([])
  const [remotePath, setRemotePath] = useState(
    yamlSource.remotePath || activeVps?.clashConfigPath || '/etc/mihomo/config.yaml'
  )
  const [subUrl, setSubUrl] = useState('')
  const [ruleSearch, setRuleSearch] = useState('')
  const [activeGroup, setActiveGroup] = useState<string>('__ALL__')
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set())
  const [batchPolicy, setBatchPolicy] = useState('')
  const [shareInput, setShareInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [copiedYaml, setCopiedYaml] = useState(false)

  const [nodesModalOpen, setNodesModalOpen] = useState(false)
  const [yamlDrawerOpen, setYamlDrawerOpen] = useState(false)
  const [sourceDrawerMode, setSourceDrawerMode] = useState<'yaml' | 'raw'>('yaml')
  const [rawEditText, setRawEditText] = useState(yamlSource.rawRemoteContent || '')

  const scrollRef = usePreservedScroll(isActive)
  const prevSyncMetaRef = useRef({
    kind: yamlSource.kind,
    vpsId: activeVps?.id || ''
  })

  const [ruleInput, setRuleInput] = useState('')
  const [ruleTypeOverride, setRuleTypeOverride] = useState('auto')
  const [newRulePolicy, setNewRulePolicy] = useState('')

  useEffect(() => {
    setRawEditText(yamlSource.rawRemoteContent || '')
  }, [yamlSource.rawRemoteContent, yamlSource.remotePath])

  useEffect(() => {
    const prev = prevSyncMetaRef.current
    const curVpsId = activeVps?.id || ''
    const switchedVps = curVpsId !== prev.vpsId
    const transitionedIntoVps =
      (yamlSource.kind === 'vps' || yamlSource.kind === 'syncing' || yamlSource.kind === 'empty') &&
      prev.kind !== yamlSource.kind

    if (switchedVps || transitionedIntoVps) {
      if (yamlSource.kind === 'vps' || yamlSource.kind === 'syncing' || yamlSource.kind === 'empty') {
        setSourceMode('vps')
      }
    }
    if (yamlSource.remotePath) {
      setRemotePath(yamlSource.remotePath)
    } else if (switchedVps && activeVps?.clashConfigPath) {
      setRemotePath(activeVps.clashConfigPath)
    }
    prevSyncMetaRef.current = { kind: yamlSource.kind, vpsId: curVpsId }
  }, [yamlSource.kind, yamlSource.remotePath, activeVps?.id, activeVps?.clashConfigPath])

  useEffect(() => {
    if (!window.vpsManager) return
    if (isActive || sourceMode === 'local') {
      const found = window.vpsManager.config.discoverLocalConfigs()
      setDiscoveredPaths(found)
      if (found.length > 0 && !localPath) {
        setLocalPath(found[0])
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, sourceMode])

  const presets: RulePreset[] = useMemo(() => {
    return window.vpsManager?.config.getRulePresets() || FALLBACK_RULE_PRESETS
  }, [])

  const parseResult = useMemo<{ parsed: ParsedClashYaml | null; error: string | null }>(() => {
    if (!window.vpsManager || !yamlText.trim()) return { parsed: null, error: null }
    try {
      const parsed = window.vpsManager.config.parseYaml(yamlText)
      return { parsed, error: null }
    } catch (err) {
      return { parsed: null, error: err instanceof Error ? err.message : String(err) }
    }
  }, [yamlText])

  const policyOptions = useMemo(() => {
    const names = parseResult.parsed?.proxyGroups.map((g) => g.name) || []
    return Array.from(new Set([...names, 'DIRECT', 'REJECT']))
  }, [parseResult.parsed])

  useEffect(() => {
    if (policyOptions.length > 0 && !policyOptions.includes(newRulePolicy)) {
      setNewRulePolicy(policyOptions[0])
    }
    if (policyOptions.length > 0 && !policyOptions.includes(batchPolicy)) {
      setBatchPolicy(policyOptions[0])
    }
  }, [policyOptions, newRulePolicy, batchPolicy])

  const applyRuleList = (nextRules: EditableRule[]) => {
    if (!window.vpsManager) {
      notify('当前处于浏览器预览模式，请在 ZTools 中编辑保存规则', true)
      return
    }
    try {
      const updated = window.vpsManager.config.updateRulesInYaml(yamlText, nextRules)
      onChangeYaml(updated)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
  }

  const handleSmartAddRule = () => {
    if (!parseResult.parsed) {
      notify('当前 YAML 存在语法错误，请先在「YAML 源码」中修复', true)
      return
    }
    const raw = ruleInput.trim()
    if (ruleTypeOverride !== 'MATCH' && !raw) {
      notify('请输入域名、关键词、IP 段或国家代码', true)
      return
    }

    const inferred =
      ruleTypeOverride === 'auto'
        ? inferRuleType(raw)
        : {
            type: ruleTypeOverride,
            value: ruleTypeOverride === 'MATCH' ? '' : raw,
            noResolve: ruleTypeOverride === 'IP-CIDR' || ruleTypeOverride === 'IP-CIDR6' || ruleTypeOverride === 'GEOIP'
          }

    const item: EditableRule = {
      id: createId('rule'),
      type: inferred.type,
      value: inferred.value,
      policy: newRulePolicy,
      noResolve: inferred.noResolve,
      enabled: true
    }

    const current = [...parseResult.parsed.parsedRules]
    const matchIdx = current.findIndex((r) => r.type === 'MATCH' || r.type === 'FINAL')
    if (matchIdx >= 0 && item.type !== 'MATCH') {
      current.splice(matchIdx, 0, item)
    } else {
      current.unshift(item)
    }
    applyRuleList(current)
    setRuleInput('')
    notify(`已添加 ${item.type}${item.value ? ` · ${item.value}` : ''} → ${item.policy}`)
  }

  const getPresetKeys = (preset: RulePreset): Set<string> => {
    const keys = new Set<string>()
    for (const raw of preset.rules) {
      const parts = raw.split(',').map((s) => s.trim())
      if (parts[0]) keys.add(`${parts[0].toUpperCase()}:${parts[1] || ''}`)
    }
    return keys
  }

  const isPresetEnabled = (preset: RulePreset): boolean => {
    const rules = parseResult.parsed?.parsedRules || []
    const keys = getPresetKeys(preset)
    return rules.some((r) => r.enabled && keys.has(`${r.type}:${r.value}`))
  }

  const handleTogglePreset = (preset: RulePreset) => {
    if (!parseResult.parsed) {
      notify('当前 YAML 无法解析，请先检查源码', true)
      return
    }
    const enabled = isPresetEnabled(preset)
    const keys = getPresetKeys(preset)
    const current = [...parseResult.parsed.parsedRules]

    if (enabled) {
      const remaining = current.filter((r) => !keys.has(`${r.type}:${r.value}`))
      setSelectedIndices(new Set())
      applyRuleList(remaining)
      notify(`已关闭规则包「${PACK_BADGES[preset.id] || preset.name}」`)
      return
    }

    const targetPolicy =
      preset.id === 'direct-cn'
        ? 'DIRECT'
        : preset.id === 'ai' && policyOptions.includes('🤖 AI 服务')
          ? '🤖 AI 服务'
          : policyOptions[0] || 'DIRECT'

    const updated = current.map((r) => (keys.has(`${r.type}:${r.value}`) ? { ...r, enabled: true } : r))
    const existingKeys = new Set(updated.map((r) => `${r.type}:${r.value}`))
    const toInsert: EditableRule[] = []

    for (const raw of preset.rules) {
      const parts = raw.split(',').map((s) => s.trim())
      const type = parts[0].toUpperCase()
      const value = parts[1] || ''
      if (existingKeys.has(`${type}:${value}`)) continue
      toInsert.push({
        id: createId('rule'),
        type,
        value,
        policy: parts[2] || targetPolicy,
        noResolve: parts.includes('no-resolve'),
        enabled: true
      })
    }

    const matchIdx = updated.findIndex((r) => r.type === 'MATCH' || r.type === 'FINAL')
    if (matchIdx >= 0) {
      updated.splice(matchIdx, 0, ...toInsert)
    } else {
      updated.push(...toInsert)
    }
    setSelectedIndices(new Set())
    applyRuleList(updated)
    notify(`已开启规则包「${PACK_BADGES[preset.id] || preset.name}」`)
  }

  const handleMoveRule = (index: number, delta: -1 | 1) => {
    if (!parseResult.parsed) return
    const list = [...parseResult.parsed.parsedRules]
    const targetIdx = index + delta
    if (targetIdx < 0 || targetIdx >= list.length) return
    const [moved] = list.splice(index, 1)
    list.splice(targetIdx, 0, moved)
    setSelectedIndices(new Set())
    applyRuleList(list)
  }

  const handleDeleteRule = (index: number) => {
    if (!parseResult.parsed) return
    const list = parseResult.parsed.parsedRules.filter((_, i) => i !== index)
    setSelectedIndices(new Set())
    applyRuleList(list)
  }

  const handleToggleRule = (index: number) => {
    if (!parseResult.parsed) return
    const list = parseResult.parsed.parsedRules.map((r, i) =>
      i === index ? { ...r, enabled: !r.enabled } : r
    )
    applyRuleList(list)
  }

  const handleChangeRulePolicy = (index: number, policy: string) => {
    if (!parseResult.parsed) return
    const list = parseResult.parsed.parsedRules.map((r, i) => (i === index ? { ...r, policy } : r))
    applyRuleList(list)
  }

  const handleUpdateRule = (index: number, nextRule: EditableRule) => {
    if (!parseResult.parsed) return
    const list = parseResult.parsed.parsedRules.map((r, i) => (i === index ? nextRule : r))
    applyRuleList(list)
    notify(`已更新规则 ${nextRule.type}${nextRule.value ? ` · ${nextRule.value}` : ''}`)
  }

  const handleBatchPolicyChange = () => {
    if (!parseResult.parsed || selectedIndices.size === 0) return
    const list = parseResult.parsed.parsedRules.map((r, i) =>
      selectedIndices.has(i) ? { ...r, policy: batchPolicy } : r
    )
    applyRuleList(list)
    notify(`已将选中的 ${selectedIndices.size} 条规则批量切换至「${batchPolicy}」`)
  }

  const handleBatchToggleEnabled = (enabled: boolean) => {
    if (!parseResult.parsed || selectedIndices.size === 0) return
    const list = parseResult.parsed.parsedRules.map((r, i) =>
      selectedIndices.has(i) ? { ...r, enabled } : r
    )
    applyRuleList(list)
    notify(`已批量${enabled ? '启用' : '禁用'} ${selectedIndices.size} 条规则`)
  }

  const handleBatchDelete = () => {
    if (!parseResult.parsed || selectedIndices.size === 0) return
    const count = selectedIndices.size
    const list = parseResult.parsed.parsedRules.filter((_, i) => !selectedIndices.has(i))
    setSelectedIndices(new Set())
    applyRuleList(list)
    notify(`已批量删除 ${count} 条规则`)
  }

  const handleImportShareUris = () => {
    if (!window.vpsManager) return
    const lines = shareInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    if (lines.length === 0) {
      notify('请先粘贴节点分享链接', true)
      return
    }
    let nextYaml = yamlText
    let okCount = 0
    const errors: string[] = []
    for (const line of lines) {
      try {
        const proxyObj = window.vpsManager.config.parseShareUri(line)
        nextYaml = window.vpsManager.config.addProxyToYaml(nextYaml, proxyObj)
        okCount++
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
      }
    }
    if (okCount > 0) {
      onChangeYaml(nextYaml)
      setShareInput('')
      notify(`成功导入 ${okCount} 个节点${errors.length ? `（跳过 ${errors.length} 条）` : ''}`)
    } else {
      notify(errors[0] || '未能解析出有效分享链接', true)
    }
  }

  const handleLoadLocal = () => {
    if (!window.vpsManager) return
    if (!localPath.trim()) {
      notify('请填写或选择本地配置文件路径', true)
      return
    }
    try {
      const content = window.vpsManager.config.readLocalFile(localPath)
      setSelectedIndices(new Set())
      onChangeYaml(content, { kind: 'local', localPath }, true)
      notify(`已读取本地配置: ${localPath}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
  }

  const handleSaveLocal = () => {
    if (!window.vpsManager) return
    let target = localPath.trim()
    if (!target && window.ztools?.showSaveDialog) {
      target =
        window.ztools.showSaveDialog({
          title: '保存 Clash / Mihomo 配置文件',
          defaultPath: 'config.yaml',
          filters: [{ name: 'YAML', extensions: ['yaml', 'yml'] }]
        }) || ''
    }
    if (!target) {
      notify('请填写保存路径', true)
      return
    }
    try {
      const res = window.vpsManager.config.writeLocalFile(target, yamlText)
      setLocalPath(res.filePath)
      notify(`已保存至本地: ${res.filePath}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
  }

  const handlePullRemote = async () => {
    if (!window.vpsManager || !activeVps) {
      notify('请先在「服务器」选择一台 VPS', true)
      return
    }
    setBusy(true)
    try {
      const content = await window.vpsManager.ssh.readRemoteFile(activeVps, remotePath)
      setSelectedIndices(new Set())
      onChangeYaml(
        content,
        {
          kind: 'vps',
          profileId: activeVps.id,
          profileName: activeVps.name,
          remotePath,
          format: 'clash-yaml',
          writableAsYaml: true
        },
        true
      )
      notify(`已从 ${activeVps.name} 拉取 ${remotePath}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setBusy(false)
    }
  }

  const handlePushRemote = async () => {
    if (!window.vpsManager || !activeVps) {
      notify('请先在「服务器」选择一台 VPS', true)
      return
    }
    if (yamlSource.kind === 'vps' && yamlSource.writableAsYaml === false) {
      notify(
        `当前远端配置为 ${yamlSource.format || '非 Clash YAML'}，已禁止用 Clash YAML 直接覆盖，请先保存为本地 Clash 配置或手改原文件`,
        true
      )
      return
    }
    if (parseResult.error) {
      notify(`配置存在语法错误，已阻止推送: ${parseResult.error}`, true)
      return
    }
    const rulesCount = parseResult.parsed?.parsedRules.length || 0
    const svcName = yamlSource.serviceName || discoveredProxy?.primaryService || '代理服务'
    const confirmed = await requestConfirm({
      title: '确认写入并同步规则到服务器',
      target: `${activeVps.name} (${activeVps.username}@${activeVps.host}:${activeVps.port})`,
      description: `即将在远端服务器写入 ${remotePath}（保留原文件 .bak 备份），并触发 ${svcName} 热重载或重启服务。`,
      details: [
        `远端文件路径：${remotePath}`,
        `本次写入规则数：${rulesCount} 条`
      ],
      danger: true,
      confirmText: '确认写入并同步服务器'
    })
    if (!confirmed) return

    setBusy(true)
    try {
      await onSyncToServer(activeVps, remotePath, yamlText, {
        serviceName: yamlSource.serviceName
      })
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setBusy(false)
    }
  }

  const handleFetchSubscription = async () => {
    if (!window.vpsManager) return
    setBusy(true)
    try {
      const res = await window.vpsManager.config.fetchSubscription(subUrl)
      setSelectedIndices(new Set())
      onChangeYaml(res.yamlText, { kind: 'sub' }, true)
      notify(`已拉取订阅 (${res.proxiesCount} 个节点，${res.rulesCount} 条规则)`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setBusy(false)
    }
  }

  const handleHotReload = async () => {
    if (!window.vpsManager || !activeEndpoint) {
      notify('请先在「代理」页面选择控制器端点', true)
      return
    }
    if (isRemoteEndpoint(activeEndpoint)) {
      const confirmed = await requestConfirm({
        title: '确认热重载远端服务器配置',
        target: `${activeEndpoint.name} (${activeEndpoint.baseUrl})`,
        description: '将通知远端控制器重新加载当前生效的配置文件，可能短暂影响转发连接。',
        danger: true,
        confirmText: '确认热重载'
      })
      if (!confirmed) return
    }
    setBusy(true)
    try {
      await window.vpsManager.clash.reloadConfig(activeEndpoint, localPath || undefined)
      notify(`已通知控制器 (${activeEndpoint.name}) 热重载配置`)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      setBusy(false)
    }
  }

  const serverGroups = useMemo(() => {
    return deriveRuleGroups(parseResult.parsed?.proxyGroups || [], parseResult.parsed?.parsedRules || [])
  }, [parseResult.parsed])

  useEffect(() => {
    if (activeGroup !== '__ALL__' && !serverGroups.some((g) => g.name === activeGroup)) {
      setActiveGroup('__ALL__')
    }
  }, [activeGroup, serverGroups])

  const handleToggleServerGroup = (groupName: string) => {
    if (!parseResult.parsed) {
      notify('当前配置无法解析，请先检查源码', true)
      return
    }
    if (yamlSource.kind === 'vps' && yamlSource.writableAsYaml === false) {
      notify('当前服务器配置为非 YAML 原生格式，请点击「编辑原始 JSON」修改', true)
      return
    }
    const rulesInGroup = parseResult.parsed.parsedRules.filter((r) => (r.policy.trim() || 'DIRECT') === groupName)
    if (rulesInGroup.length === 0) {
      notify(`分组「${groupName}」暂无可启停的规则`, true)
      return
    }
    const targetEnabled = !rulesInGroup.some((r) => r.enabled)
    const nextRules = parseResult.parsed.parsedRules.map((r) =>
      (r.policy.trim() || 'DIRECT') === groupName ? { ...r, enabled: targetEnabled } : r
    )
    setSelectedIndices(new Set())
    applyRuleList(nextRules)
    notify(`已${targetEnabled ? '启用' : '禁用'}分组「${groupName}」下的 ${rulesInGroup.length} 条规则`)
  }

  const visibleRules = useMemo(() => {
    const all = parseResult.parsed?.parsedRules || []
    const q = ruleSearch.trim().toLowerCase()
    return all
      .map((rule, index) => ({ rule, index }))
      .filter(({ rule }) => {
        if (activeGroup !== '__ALL__' && (rule.policy.trim() || 'DIRECT') !== activeGroup) {
          return false
        }
        if (!q) return true
        return (
          rule.type.toLowerCase().includes(q) ||
          rule.value.toLowerCase().includes(q) ||
          rule.policy.toLowerCase().includes(q)
        )
      })
  }, [parseResult.parsed, activeGroup, ruleSearch])

  const isTemplateMode =
    yamlSource.kind === 'default' || yamlSource.kind === 'deploy' || yamlSource.kind === 'empty'

  const allVisibleSelected =
    visibleRules.length > 0 && visibleRules.every(({ index }) => selectedIndices.has(index))

  const handleToggleSelect = (index: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  const handleToggleSelectAll = () => {
    setSelectedIndices((prev) => {
      const next = new Set(prev)
      if (allVisibleSelected) {
        for (const { index } of visibleRules) next.delete(index)
      } else {
        for (const { index } of visibleRules) next.add(index)
      }
      return next
    })
  }

  return (
    <div ref={scrollRef} className="content-scroll">
      <div className="qx-container">
        {/* Compact Source Bar */}
        <div className="qx-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row-between">
            <div className="qx-segment">
              <button
                className={`qx-segment-btn ${sourceMode === 'local' ? 'active' : ''}`}
                onClick={() => setSourceMode('local')}
              >
                本地文件
              </button>
              <button
                className={`qx-segment-btn ${sourceMode === 'vps' ? 'active' : ''}`}
                onClick={() => setSourceMode('vps')}
              >
                VPS 同步
              </button>
              <button
                className={`qx-segment-btn ${sourceMode === 'sub' ? 'active' : ''}`}
                onClick={() => setSourceMode('sub')}
              >
                订阅导入
              </button>
            </div>

            <div className="row-gap">
              {parseResult.error ? (
                <span className="badge badge-danger">YAML 错误</span>
              ) : (
                <span className="badge badge-success">
                  {parseResult.parsed?.proxies.length || 0} 节点 · {parseResult.parsed?.parsedRules.length || 0} 规则
                </span>
              )}
              <button className="btn btn-xs" onClick={() => setNodesModalOpen(true)}>
                <Link2 size={12} /> 节点导入 ({parseResult.parsed?.proxies.length || 0})
              </button>
              <button
                className="btn btn-xs"
                onClick={() => {
                  if (yamlSource.kind === 'vps' && yamlSource.writableAsYaml === false && yamlSource.rawRemoteContent) {
                    setSourceDrawerMode('raw')
                  } else {
                    setSourceDrawerMode('yaml')
                  }
                  setYamlDrawerOpen(true)
                }}
              >
                <FileCode2 size={12} />{' '}
                {yamlSource.kind === 'vps' && yamlSource.writableAsYaml === false ? '原始 JSON / YAML' : 'YAML 源码'}
              </button>
              <button className="btn btn-xs btn-primary" disabled={busy || !activeEndpoint} onClick={handleHotReload}>
                <RotateCw size={12} className={busy ? 'icon-spin' : ''} /> 热重载
              </button>
            </div>
          </div>

          {sourceMode === 'local' && (
            <div key="source-local" className="row-gap subtab-pane">
              <input
                className="input mono"
                style={{ flex: 1 }}
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder="/Users/.../.config/mihomo/config.yaml"
              />
              {discoveredPaths.length > 0 && (
                <select
                  className="select"
                  style={{ width: 130 }}
                  value=""
                  onChange={(e) => e.target.value && setLocalPath(e.target.value)}
                >
                  <option value="">自动发现</option>
                  {discoveredPaths.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              )}
              <button
                className="btn btn-sm"
                onClick={() => {
                  const picked = window.ztools?.showOpenDialog?.({
                    title: '选择 Clash/Mihomo 配置文件',
                    filters: [{ name: 'YAML', extensions: ['yaml', 'yml'] }],
                    properties: ['openFile']
                  })
                  if (picked && picked[0]) setLocalPath(picked[0])
                }}
              >
                <FolderOpen size={13} />
              </button>
              <button className="btn btn-sm" onClick={handleLoadLocal}>
                <Download size={13} /> 读取
              </button>
              <button className="btn btn-sm btn-primary" onClick={handleSaveLocal}>
                <Save size={13} /> 保存
              </button>
            </div>
          )}

          {sourceMode === 'vps' && (
            <div key="source-vps" className="row-gap subtab-pane">
              {profiles.length > 0 ? (
                <select
                  className="select"
                  style={{ width: 165 }}
                  value={activeVps?.id || ''}
                  onChange={(e) => onSelectVps(e.target.value)}
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.host})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="badge badge-muted">未添 VPS</span>
              )}
              <input
                className="input mono"
                style={{ flex: 1 }}
                value={remotePath}
                onChange={(e) => setRemotePath(e.target.value)}
                placeholder="/etc/mihomo/config.yaml"
              />
              {discoveredProxy?.candidates && discoveredProxy.candidates.length > 1 && (
                <select
                  className="select mono"
                  style={{ width: 175 }}
                  value={remotePath}
                  onChange={(e) => {
                    const nextPath = e.target.value
                    if (nextPath && activeVps) {
                      setRemotePath(nextPath)
                      void onRediscoverRemoteProxy(activeVps, nextPath)
                    }
                  }}
                  title="切换服务器上已发现的代理配置文件"
                >
                  {discoveredProxy.candidates.map((c) => (
                    <option key={c.configPath} value={c.configPath}>
                      [{c.serviceName}] {c.configPath}
                    </option>
                  ))}
                </select>
              )}
              <button
                className="btn btn-sm"
                disabled={busy || syncingVps || !activeVps}
                onClick={async () => {
                  if (!activeVps) return
                  setBusy(true)
                  try {
                    await onRediscoverRemoteProxy(activeVps)
                  } finally {
                    setBusy(false)
                  }
                }}
                title="从当前 VPS 重新识别代理程序并同步其真实规则"
              >
                <Radar size={13} /> {syncingVps ? '同步中…' : '扫描同步'}
              </button>
              <button className="btn btn-sm" disabled={busy || syncingVps || !activeVps} onClick={handlePullRemote}>
                <Download size={13} /> 拉取
              </button>
              <button
                className="btn btn-sm btn-primary"
                disabled={busy || syncingVps || !activeVps || (yamlSource.kind === 'vps' && yamlSource.writableAsYaml === false)}
                onClick={handlePushRemote}
                title={
                  yamlSource.kind === 'vps' && yamlSource.writableAsYaml === false
                    ? '远端为 JSON 格式配置，请点击「YAML / 源码」切换至“远端原始配置”直接编辑保存'
                    : '写入服务器（自动备份 .bak）并热重载/重启服务'
                }
              >
                <Upload size={13} /> {yamlDirty ? '保存并同步到服务器' : '推送到 VPS'}
              </button>
            </div>
          )}

          {sourceMode === 'sub' && (
            <div key="source-sub" className="row-gap subtab-pane">
              <input
                className="input mono"
                style={{ flex: 1 }}
                value={subUrl}
                onChange={(e) => setSubUrl(e.target.value)}
                placeholder="https://example.com/subscribe?token=... (支持 Clash YAML / Base64)"
              />
              <button className="btn btn-sm btn-primary" disabled={busy || !subUrl.trim()} onClick={handleFetchSubscription}>
                <CloudDownload size={13} /> 拉取订阅
              </button>
            </div>
          )}

          {yamlSource.kind === 'syncing' && (
            <div className="qx-info-banner" style={{ padding: '8px 12px', fontSize: 12 }}>
              <span>
                正在连接服务器 <strong>{yamlSource.profileName || activeVps?.name || 'VPS'}</strong> 同步现有代理程序与分流规则（不显示占位默认规则）…
              </span>
              {activeVps && sourceMode !== 'vps' && (
                <button
                  className="btn btn-xs btn-primary"
                  disabled={busy || syncingVps}
                  onClick={() => void onRediscoverRemoteProxy(activeVps)}
                >
                  {syncingVps ? '同步中…' : '立即同步'}
                </button>
              )}
            </div>
          )}

          {yamlSource.kind === 'empty' && (
            <div className="qx-warn-banner" style={{ padding: '8px 12px', fontSize: 12 }}>
              <span>
                服务器 <strong>{yamlSource.profileName || activeVps?.name || 'VPS'}</strong> 尚未检测到已部署的代理配置文件
              </span>
              <div className="row-gap">
                {activeVps && sourceMode !== 'vps' && (
                  <button
                    className="btn btn-xs"
                    disabled={busy || syncingVps}
                    onClick={() => void onRediscoverRemoteProxy(activeVps)}
                  >
                    重新扫描
                  </button>
                )}
                <button className="btn btn-xs" onClick={onJumpToDeploy}>
                  前往一键部署
                </button>
                <button
                  className="btn btn-xs btn-primary"
                  onClick={() => {
                    onChangeYaml(DEFAULT_TEMPLATE_YAML, { kind: 'default' }, true)
                    notify('已载入标准分流模板')
                  }}
                >
                  载入标准模板
                </button>
              </div>
            </div>
          )}

          {yamlSource.kind === 'vps' && (
            <div className="qx-info-banner" style={{ padding: '7px 12px', fontSize: 12 }}>
              <span>
                已与服务器 <strong>{yamlSource.profileName || 'VPS'}</strong> 同步：{' '}
                <span className="mono">{yamlSource.serviceName || '代理'}</span>
                {yamlSource.remotePath ? ` (${yamlSource.remotePath})` : ''}
              </span>
              <div className="row-gap">
                {yamlDirty && yamlSource.writableAsYaml !== false && activeVps && (
                  sourceMode === 'vps' ? (
                    <span className="badge badge-warning">有未同步修改</span>
                  ) : (
                    <button
                      className="btn btn-xs btn-primary"
                      disabled={busy}
                      onClick={() => void handlePushRemote()}
                    >
                      <Upload size={11} /> 同步修改到服务器
                    </button>
                  )
                )}
                {yamlSource.writableAsYaml === false && (
                  <span className="badge badge-muted">
                    非 YAML 原生格式 · 可点击上方「原始 JSON / YAML」编辑保存
                  </span>
                )}
              </div>
            </div>
          )}

          {yamlSource.kind === 'default' && discoveredProxy?.found && (
            <div className="qx-warn-banner" style={{ padding: '7px 12px', fontSize: 12 }}>
              <span>
                检测到当前服务器已有 {discoveredProxy.primaryService} 配置 ({discoveredProxy.configPath})
                {sourceMode === 'vps' ? ' · 可点击上方「扫描同步」以服务器配置为准加载' : ''}
              </span>
              {sourceMode !== 'vps' && (
                <button
                  className="btn btn-xs btn-primary"
                  disabled={busy || !activeVps}
                  onClick={() => activeVps && void onRediscoverRemoteProxy(activeVps)}
                >
                  以服务器配置为准加载
                </button>
              )}
            </div>
          )}
        </div>

        {/* Real Server Groups OR Fallback Preset Packs (only when no server proxy deployed) */}
        {!isTemplateMode ? (
          <>
            <div className="row-between">
              <span className="qx-section-title">
                {yamlSource.kind === 'vps'
                  ? `服务器真实分流分组（共 ${serverGroups.length} 组 · 点击卡片筛选 / 开关启停）`
                  : `当前配置分流分组（共 ${serverGroups.length} 组 · 点击卡片筛选 / 开关启停）`}
              </span>
              {serverGroups.length > 0 && (
                <button
                  type="button"
                  className={`qx-category-pill ${activeGroup === '__ALL__' ? 'active' : ''}`}
                  onClick={() => setActiveGroup('__ALL__')}
                >
                  <span>显示全部</span>
                  <span className="qx-category-count">{parseResult.parsed?.parsedRules.length || 0}</span>
                </button>
              )}
            </div>
            {serverGroups.length > 0 && (
              <div className="qx-pack-grid">
                {serverGroups.map((grp) => {
                  const hasRules = grp.totalCount > 0
                  const enabled = hasRules && grp.enabledCount > 0
                  const isActiveFilter = activeGroup === grp.name
                  return (
                    <div
                      key={grp.name}
                      className={`qx-pack-item ${enabled ? 'enabled' : ''} ${isActiveFilter ? 'active' : ''}`}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setActiveGroup((prev) => (prev === grp.name ? '__ALL__' : grp.name))}
                      title={`点击${isActiveFilter ? '取消筛选' : '按该分组筛选'}：${grp.name}`}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontWeight: 650,
                            fontSize: 12.5,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis'
                          }}
                        >
                          {grp.name}
                        </div>
                        <div className="muted-text" style={{ fontSize: 11 }}>
                          {grp.type} · {grp.enabledCount}/{grp.totalCount} 条规则
                        </div>
                      </div>
                      <label
                        className="qx-switch"
                        onClick={(e) => e.stopPropagation()}
                        title={
                          yamlSource.kind === 'vps' && yamlSource.writableAsYaml === false
                            ? '非 YAML 配置请在「编辑原始 JSON」中修改'
                            : hasRules
                              ? `一键${enabled ? '禁用' : '启用'}分组「${grp.name}」的规则`
                              : '该分组下暂无规则条目'
                        }
                      >
                        <input
                          type="checkbox"
                          checked={enabled}
                          disabled={!hasRules || (yamlSource.kind === 'vps' && yamlSource.writableAsYaml === false)}
                          onChange={() => handleToggleServerGroup(grp.name)}
                        />
                        <span className="qx-switch-track" />
                      </label>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="qx-section-title">常用分流规则包（模板一键开关 · 服务器未部署代理时使用）</div>
            <div className="qx-pack-grid">
              {presets.map((preset) => {
                const enabled = isPresetEnabled(preset)
                return (
                  <div key={preset.id} className={`qx-pack-item ${enabled ? 'enabled' : ''}`}>
                    <div>
                      <div style={{ fontWeight: 650, fontSize: 12.5 }}>{PACK_BADGES[preset.id] || preset.name}</div>
                      <div className="muted-text" style={{ fontSize: 11 }}>{preset.rules.length} 条规则</div>
                    </div>
                    <label className="qx-switch">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={() => handleTogglePreset(preset)}
                      />
                      <span className="qx-switch-track" />
                    </label>
                  </div>
                )
              })}
            </div>
          </>
        )}

        {/* Smart Single-line Rule Add Bar */}
        <div className="qx-card">
          <div className="row-gap">
            <input
              className="input mono"
              style={{ flex: 1, minWidth: 220 }}
              value={ruleInput}
              onChange={(e) => setRuleInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSmartAddRule()}
              placeholder="输入域名、关键词、IP段或国家代码（如 claude.ai、192.168.0.0/16、CN）按 Enter 添加…"
            />
            <select
              className="select"
              style={{ width: 138 }}
              value={ruleTypeOverride}
              onChange={(e) => setRuleTypeOverride(e.target.value)}
            >
              <option value="auto">自动识别类型</option>
              {RULE_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 155 }}
              value={newRulePolicy}
              onChange={(e) => setNewRulePolicy(e.target.value)}
            >
              {policyOptions.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
            <button className="btn btn-sm btn-primary" onClick={handleSmartAddRule}>
              <Plus size={13} /> 添加
            </button>
          </div>
        </div>

        {/* Filter Summary / Group Pills (no duplicate pills when top group cards already render) + Search */}
        <div className="row-between">
          {!isTemplateMode && serverGroups.length > 0 ? (
            <div className="row-gap">
              <span className="qx-section-title" style={{ padding: 0 }}>
                规则明细 ({visibleRules.length} / {parseResult.parsed?.parsedRules.length || 0})
              </span>
              {activeGroup !== '__ALL__' && (
                <span className="badge badge-info">当前筛选：{activeGroup}</span>
              )}
            </div>
          ) : (
            <div className="qx-category-bar" role="tablist" aria-label="服务器分流分组">
              <button
                type="button"
                className={`qx-category-pill ${activeGroup === '__ALL__' ? 'active' : ''}`}
                onClick={() => setActiveGroup('__ALL__')}
              >
                <span>全部</span>
                <span className="qx-category-count">{parseResult.parsed?.parsedRules.length || 0}</span>
              </button>
              {serverGroups.map((grp) => (
                <button
                  key={grp.name}
                  type="button"
                  className={`qx-category-pill ${activeGroup === grp.name ? 'active' : ''}`}
                  onClick={() => setActiveGroup(grp.name)}
                >
                  <span>{grp.name}</span>
                  <span className="qx-category-count">{grp.totalCount}</span>
                </button>
              ))}
            </div>
          )}

          <div style={{ position: 'relative', width: 200 }}>
            <Search size={13} style={{ position: 'absolute', left: 9, top: 8, color: 'var(--text-muted)' }} />
            <input
              className="input"
              style={{ paddingLeft: 26, paddingTop: 5, paddingBottom: 5 }}
              value={ruleSearch}
              onChange={(e) => setRuleSearch(e.target.value)}
              placeholder="筛选规则…"
            />
          </div>
        </div>

        {/* Batch Operations Bar */}
        {selectedIndices.size > 0 && (
          <div className="qx-batch-bar">
            <div className="row-gap">
              <span style={{ fontWeight: 650, color: 'var(--accent)' }}>
                已选 {selectedIndices.size} 条规则
              </span>
              <select
                className="select"
                style={{ width: 155, padding: '4px 8px', fontSize: 12 }}
                value={batchPolicy}
                onChange={(e) => setBatchPolicy(e.target.value)}
              >
                {policyOptions.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
              <button className="btn btn-xs btn-primary" onClick={handleBatchPolicyChange}>
                批量切换策略
              </button>
              <button className="btn btn-xs" onClick={() => handleBatchToggleEnabled(true)}>
                批量启用
              </button>
              <button className="btn btn-xs" onClick={() => handleBatchToggleEnabled(false)}>
                批量禁用
              </button>
              <button className="btn btn-xs btn-danger" onClick={handleBatchDelete}>
                批量删除
              </button>
            </div>
            <button className="btn btn-xs btn-ghost" onClick={() => setSelectedIndices(new Set())}>
              取消选择
            </button>
          </div>
        )}

        <RulesTable
          visibleRules={visibleRules}
          totalCount={parseResult.parsed?.parsedRules.length || 0}
          ruleTypes={RULE_TYPES}
          policyOptions={policyOptions}
          selectedIndices={selectedIndices}
          allVisibleSelected={allVisibleSelected}
          onToggleSelect={handleToggleSelect}
          onToggleSelectAll={handleToggleSelectAll}
          onToggleRule={handleToggleRule}
          onChangeRulePolicy={handleChangeRulePolicy}
          onUpdateRule={handleUpdateRule}
          onMoveRule={handleMoveRule}
          onDeleteRule={handleDeleteRule}
        />
      </div>

      {/* Share URI & Nodes Modal */}
      {nodesModalOpen && (
        <div className="modal-backdrop" onClick={() => setNodesModalOpen(false)}>
          <div className="modal-card" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span className="card-title">
                <Link2 size={15} />
                节点与分享链接导入 ({parseResult.parsed?.proxies.length || 0})
              </span>
              <button className="btn btn-xs btn-ghost" onClick={() => setNodesModalOpen(false)}>
                <X size={14} />
              </button>
            </div>

            <div className="field" style={{ marginBottom: 12 }}>
              <label>粘贴分享链接（支持 vless / vmess / trojan / hysteria2 / ss，每行一条）</label>
              <textarea
                className="textarea"
                rows={3}
                value={shareInput}
                onChange={(e) => setShareInput(e.target.value)}
                placeholder="vless://... 或 hysteria2://... 或 ss://..."
              />
              <div className="row-between" style={{ marginTop: 6 }}>
                <span className="muted-text">导入后自动追加到 proxies 与策略组</span>
                <button className="btn btn-sm btn-primary" onClick={handleImportShareUris}>
                  <Plus size={13} /> 解析并写入
                </button>
              </div>
            </div>

            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
              <div style={{ maxHeight: 240, overflow: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>节点名称</th>
                      <th style={{ width: 95 }}>协议</th>
                      <th>地址</th>
                      <th style={{ width: 70 }}>端口</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(parseResult.parsed?.proxies || []).map((proxy, idx) => (
                      <tr key={`${String(proxy.name)}-${idx}`}>
                        <td style={{ fontWeight: 600 }}>{String(proxy.name || '未命名')}</td>
                        <td><span className="badge badge-info mono">{String(proxy.type || '—')}</span></td>
                        <td className="mono">{String(proxy.server || '—')}</td>
                        <td className="mono">{String(proxy.port || '—')}</td>
                      </tr>
                    ))}
                    {(!parseResult.parsed || parseResult.parsed.proxies.length === 0) && (
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>
                          暂无节点，可从上方粘贴分享链接或在「服务器」一键部署后导入
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* YAML Source Drawer */}
      {yamlDrawerOpen && (
        <div className="qx-drawer-backdrop" onClick={() => setYamlDrawerOpen(false)}>
          <div className="qx-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="qx-drawer-header">
              <div className="row-gap">
                <FileCode2 size={15} style={{ color: 'var(--accent)' }} />
                <span style={{ fontWeight: 700, fontSize: 14 }}>YAML 源码</span>
                {parseResult.error ? (
                  <span className="badge badge-danger">{parseResult.error}</span>
                ) : (
                  <span className="badge badge-success">语法有效</span>
                )}
              </div>
              <div className="row-gap">
                <button
                  className="btn btn-xs"
                  onClick={() => {
                    setSelectedIndices(new Set())
                    onChangeYaml(DEFAULT_TEMPLATE_YAML, { kind: 'default' }, true)
                    notify('已重置为标准分流模板')
                  }}
                >
                  重置模板
                </button>
                <button
                  className="btn btn-xs"
                  onClick={async () => {
                    const ok = await copyToClipboard(yamlText)
                    if (ok) {
                      setCopiedYaml(true)
                      setTimeout(() => setCopiedYaml(false), 1600)
                      notify('已复制 YAML 源码')
                    }
                  }}
                >
                  {copiedYaml ? <Check size={12} /> : <Copy size={12} />}
                  {copiedYaml ? '已复制' : '复制'}
                </button>
                <button className="btn btn-xs btn-ghost" onClick={() => setYamlDrawerOpen(false)}>
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="qx-drawer-body">
              {yamlSource.kind === 'vps' && yamlSource.writableAsYaml === false && yamlSource.rawRemoteContent && (
                <div className="row-between">
                  <div className="qx-segment">
                    <button
                      type="button"
                      className={`qx-segment-btn ${sourceDrawerMode === 'yaml' ? 'active' : ''}`}
                      onClick={() => setSourceDrawerMode('yaml')}
                    >
                      映射规则 YAML
                    </button>
                    <button
                      type="button"
                      className={`qx-segment-btn ${sourceDrawerMode === 'raw' ? 'active' : ''}`}
                      onClick={() => setSourceDrawerMode('raw')}
                    >
                      远端原始配置 ({yamlSource.format})
                    </button>
                  </div>
                  {sourceDrawerMode === 'raw' && activeVps && (
                    <button
                      className="btn btn-xs btn-primary"
                      disabled={busy}
                      onClick={async () => {
                        const isJson = yamlSource.format === 'sing-box-json' || yamlSource.format === 'xray-json'
                          if (isJson) {
                            try {
                              JSON.parse(rawEditText)
                            } catch (err) {
                              notify(`JSON 语法错误，未推送: ${err instanceof Error ? err.message : String(err)}`, true)
                              return
                            }
                          }
                          const targetRemotePath = yamlSource.remotePath || remotePath
                          const confirmed = await requestConfirm({
                            title: '确认覆盖远端服务器原始配置文件',
                            target: `${activeVps.name} (${activeVps.username}@${activeVps.host}:${activeVps.port})`,
                            description: `即将在远端服务器写入原始配置文件 ${targetRemotePath}（自动保留 .bak 备份），并重启 ${
                              yamlSource.serviceName || '对应代理服务'
                            } 使配置生效。`,
                            details: [
                              `配置格式：${yamlSource.format || 'raw'}`,
                              `文件字节数：${rawEditText.length} 字符`
                            ],
                            danger: true,
                            confirmText: '确认覆盖并同步服务器'
                          })
                          if (!confirmed) return

                          setBusy(true)
                        try {
                          await onSyncToServer(
                            activeVps,
                            yamlSource.remotePath || remotePath,
                            rawEditText,
                            { isRawJson: isJson, serviceName: yamlSource.serviceName }
                          )
                        } catch (err) {
                          notify(err instanceof Error ? err.message : String(err), true)
                        } finally {
                          setBusy(false)
                        }
                      }}
                    >
                      <Upload size={11} /> {busy ? '同步中…' : '保存并同步到服务器'}
                    </button>
                  )}
                </div>
              )}

              {sourceDrawerMode === 'raw' && yamlSource.rawRemoteContent !== undefined ? (
                <textarea
                  className="textarea"
                  style={{ flex: 1, minHeight: 500 }}
                  value={rawEditText}
                  onChange={(e) => setRawEditText(e.target.value)}
                />
              ) : (
                <textarea
                  className="textarea"
                  style={{ flex: 1, minHeight: 520 }}
                  value={yamlText}
                  onChange={(e) => onChangeYaml(e.target.value)}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
