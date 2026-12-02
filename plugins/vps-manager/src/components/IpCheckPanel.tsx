import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  Check,
  Copy,
  Globe,
  Play,
  Radar,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wifi
} from 'lucide-react'
import { copyToClipboard } from '../lib/format'
import { usePreservedScroll } from '../lib/usePreservedScroll'
import type { EmbeddedProxyStatus, IpCheckProbeItem, IpCheckResult, VpsProfile } from '../types'

type CheckMode = 'proxy' | 'direct' | 'vps' | 'custom-ip'

interface IpCheckPanelProps {
  isActive: boolean
  profiles: VpsProfile[]
  selectedVpsId: string
  onSelectVps: (id: string) => void
  embeddedStatus?: EmbeddedProxyStatus | null
  onEmbeddedStatusChange?: (status: EmbeddedProxyStatus) => void
  notify: (msg: string, isError?: boolean) => void
}

interface WebRtcReport {
  checkedAt: string
  localIps: string[]
  publicIps: string[]
  leakedRealIp: boolean
  summary: string
}

interface CollectedWebRtc {
  supported: boolean
  ips: string[]
}

function isPrivateIp(ip: string): boolean {
  return (
    /^10\./.test(ip) ||
    /^127\./.test(ip) ||
    /^192\.168\./.test(ip) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    /^169\.254\./.test(ip) ||
    /^fe80:/i.test(ip) ||
    /^fc00:/i.test(ip) ||
    /^fd[0-9a-f]{2}:/i.test(ip) ||
    ip === '::1'
  )
}

function isValidCandidateIp(ip: string): boolean {
  if (!ip || ip === '0.0.0.0' || ip === '::' || ip.endsWith('.local')) return false
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) return true
  if (ip.includes(':') && /^[0-9a-f:]+$/i.test(ip)) return true
  return false
}

async function collectWebRtcCandidates(): Promise<CollectedWebRtc> {
  const RTCPC = window.RTCPeerConnection
  if (!RTCPC) {
    return { supported: false, ips: [] }
  }

  return new Promise((resolve) => {
    const ips = new Set<string>()
    let finished = false
    const pc = new RTCPC({
      iceServers: [
        { urls: 'stun:stun.cloudflare.com:3478' },
        { urls: 'stun:stun.l.google.com:19302' }
      ]
    })

    const finalize = () => {
      if (finished) return
      finished = true
      try {
        pc.close()
      } catch {
        // ignore
      }
      resolve({ supported: true, ips: Array.from(ips) })
    }

    const timer = window.setTimeout(finalize, 2600)
    pc.createDataChannel('webrtc-probe')
    pc.onicecandidate = (ev) => {
      if (!ev.candidate) {
        window.clearTimeout(timer)
        finalize()
        return
      }
      const cand = ev.candidate.candidate || ''
      // RFC 8839 SDP candidate: foundation component transport priority ip port typ type ...
      const parts = cand.trim().split(/\s+/)
      const candidateIp = parts[4] || ''
      if (isValidCandidateIp(candidateIp)) {
        ips.add(candidateIp)
      }
    }

    pc.createOffer()
      .then((offer) => pc.setLocalDescription(offer))
      .catch(() => {
        window.clearTimeout(timer)
        finalize()
      })
  })
}

function buildWebRtcReport(
  collected: CollectedWebRtc,
  expectedExitIp: string,
  checkMode: 'proxy' | 'direct'
): WebRtcReport {
  if (!collected.supported) {
    return {
      checkedAt: new Date().toISOString(),
      localIps: [],
      publicIps: [],
      leakedRealIp: false,
      summary: '当前运行环境不支持 WebRTC ICE 探测'
    }
  }

  const localIps = collected.ips.filter((ip) => isPrivateIp(ip))
  const publicIps = collected.ips.filter((ip) => !isPrivateIp(ip))

  if (checkMode === 'direct') {
    const summary =
      publicIps.length === 0
        ? '未暴露公网 IP（WebRTC 仅见内网/mDNS 候选）'
        : `本机直连模式：WebRTC 暴露公网 IP (${publicIps.join(', ')})，开启代理后可再复测是否泄露`
    return {
      checkedAt: new Date().toISOString(),
      localIps,
      publicIps,
      leakedRealIp: false,
      summary
    }
  }

  const leakedRealIp = Boolean(expectedExitIp) && publicIps.some((ip) => ip !== expectedExitIp)
  const summary =
    publicIps.length === 0
      ? '未暴露公网 IP（WebRTC 仅见内网/mDNS 候选）'
      : leakedRealIp
        ? `发现与代理出口不一致的公网候选 IP：${publicIps.join(', ')}`
        : `公网候选 IP 与当前代理出口一致 (${publicIps.join(', ')})`

  return {
    checkedAt: new Date().toISOString(),
    localIps,
    publicIps,
    leakedRealIp,
    summary
  }
}

function getStatusBadge(item: IpCheckProbeItem): { cls: string; text: string } {
  const cls =
    item.status === 'ok'
      ? 'badge-success'
      : item.status === 'warn'
        ? 'badge-warning'
        : item.status === 'blocked'
          ? 'badge-danger'
          : 'badge-muted'

  if (item.badgeText) {
    return { cls, text: item.badgeText }
  }
  if (item.status === 'ok') return { cls, text: '可用' }
  if (item.status === 'warn') return { cls, text: '受限/注意' }
  if (item.status === 'blocked') return { cls, text: '拦截' }
  return { cls, text: '超时/失败' }
}

function getSplitBannerBadge(splitStatus?: string): { cls: string; text: string } {
  if (splitStatus === 'direct-ok') return { cls: 'badge-success', text: '国内直连分流生效' }
  if (splitStatus === 'proxied') return { cls: 'badge-warning', text: '国内流量走代理（疑似全局模式）' }
  if (splitStatus === 'same-exit') return { cls: 'badge-muted', text: '同出口' }
  return { cls: 'badge-muted', text: '未能对比' }
}

export function IpCheckPanel({
  isActive,
  profiles,
  selectedVpsId,
  onSelectVps,
  embeddedStatus,
  onEmbeddedStatusChange,
  notify
}: IpCheckPanelProps) {
  const scrollRef = usePreservedScroll(isActive)
  const [initialSysProxy] = useState(() => window.vpsManager?.proxy.getSystemProxy() || null)
  const activeVps = profiles.find((p) => p.id === selectedVpsId) || profiles[0] || null

  const [mode, setMode] = useState<CheckMode>(() =>
    embeddedStatus?.running || initialSysProxy?.enabled ? 'proxy' : 'direct'
  )
  const [proxyPortText, setProxyPortText] = useState(() =>
    String(embeddedStatus?.running && embeddedStatus.port ? embeddedStatus.port : initialSysProxy?.port || 7890)
  )
  const [customIp, setCustomIp] = useState('')
  const [loadingMode, setLoadingMode] = useState<CheckMode | null>(null)
  const loading = loadingMode !== null
  const [resultsByMode, setResultsByMode] = useState<Partial<Record<CheckMode, IpCheckResult>>>({})
  const [webrtcByMode, setWebrtcByMode] = useState<Partial<Record<CheckMode, WebRtcReport | null>>>({})
  const [splitFilterByMode, setSplitFilterByMode] = useState<Partial<Record<CheckMode, string>>>({})
  const [copiedIp, setCopiedIp] = useState(false)

  const prevEmbeddedRunningRef = useRef(Boolean(embeddedStatus?.running))
  const proxyPortDirtyRef = useRef(false)
  const reqIdRef = useRef(0)
  const copiedTimerRef = useRef<number | null>(null)

  const result = resultsByMode[mode] || null
  const webrtc = webrtcByMode[mode] || null
  const splitFilter = splitFilterByMode[mode] || '全部'
  const setSplitFilter = (val: string) => {
    setSplitFilterByMode((prev) => ({ ...prev, [mode]: val }))
  }

  useEffect(() => {
    const isRunning = Boolean(embeddedStatus?.running)
    if (isRunning && !prevEmbeddedRunningRef.current) {
      setMode('proxy')
    }
    prevEmbeddedRunningRef.current = isRunning
    if (isRunning && embeddedStatus && embeddedStatus.port > 0) {
      setProxyPortText(String(embeddedStatus.port))
    }
  }, [embeddedStatus?.running, embeddedStatus?.port, embeddedStatus])

  useEffect(() => {
    if (!isActive || embeddedStatus?.running || !window.vpsManager?.proxy) return
    const latest = window.vpsManager.proxy.getSystemProxy()
    if (latest.enabled && latest.port > 0 && !proxyPortDirtyRef.current) {
      setProxyPortText(String(latest.port))
    }
  }, [isActive, mode, embeddedStatus?.running])

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  const handleModeChange = (nextMode: CheckMode) => {
    setMode(nextMode)
  }

  const handleRunCheck = async () => {
    if (!window.vpsManager?.ipCheck) {
      notify('当前处于浏览器预览模式，请在 ZTools 中运行 IP 检测', true)
      return
    }
    if (mode === 'vps' && !activeVps) {
      notify('请先在「服务器」添加一台 VPS', true)
      return
    }
    if (mode === 'custom-ip' && !customIp.trim()) {
      notify('请输入要查询的 IP 地址', true)
      return
    }

    let proxyUrl = ''
    if (mode === 'proxy') {
      const trimmedPort = proxyPortText.trim()
      const portNum = Number(trimmedPort)
      if (!trimmedPort || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        notify('请输入 1-65535 之间的有效本地 HTTP 代理端口', true)
        return
      }
      proxyUrl = `http://127.0.0.1:${portNum}`
    }

    const reqId = ++reqIdRef.current
    await executeCheck(mode, proxyUrl, reqId)
  }

  const executeCheck = async (targetMode: CheckMode, proxyUrl: string, reqId: number) => {
    setSplitFilterByMode((prev) => ({ ...prev, [targetMode]: '全部' }))
    setLoadingMode(targetMode)

    try {
      const needRtc = targetMode === 'proxy' || targetMode === 'direct'
      const rtcPromise = needRtc ? collectWebRtcCandidates() : Promise.resolve(null)
      const res = await window.vpsManager!.ipCheck.runCheck({
        mode: targetMode,
        proxyUrl,
        customIp: customIp.trim(),
        vpsProfile: targetMode === 'vps' && activeVps ? activeVps : undefined
      })
      const rtcCollected = await rtcPromise
      if (reqId !== reqIdRef.current) return

      setResultsByMode((prev) => ({ ...prev, [targetMode]: res }))
      setWebrtcByMode((prev) => ({
        ...prev,
        [targetMode]: needRtc && rtcCollected ? buildWebRtcReport(rtcCollected, res.exit.primaryIp, targetMode) : null
      }))

      notify(
        res.exit.primaryIp
          ? `检测完成：${res.exit.primaryIp}${res.risk.level !== 'unknown' ? ` · 纯净度 ${res.risk.score}/100` : ''}`
          : '检测完成'
      )
    } catch (err) {
      if (reqId !== reqIdRef.current) return
      notify(err instanceof Error ? err.message : String(err), true)
    } finally {
      if (reqId === reqIdRef.current) {
        setLoadingMode(null)
      }
    }
  }

  const handleSwitchEmbeddedModeAndRecheck = async (nextMode: 'rule' | 'global') => {
    const api = window.vpsManager?.embeddedProxy
    if (!api) return
    const nextStatus = api.setMode(nextMode)
    onEmbeddedStatusChange?.(nextStatus)
    notify(`已切换内置代理为${nextMode === 'global' ? '全部代理 (Global)' : '分流模式 (Rule)'}`)
    if (nextStatus.running && nextStatus.port > 0 && window.vpsManager?.ipCheck) {
      setMode('proxy')
      setProxyPortText(String(nextStatus.port))
      const reqId = ++reqIdRef.current
      await executeCheck('proxy', `http://127.0.0.1:${nextStatus.port}`, reqId)
    }
  }

  const splitGroups = result
    ? ['全部', ...Array.from(new Set(result.splitTests.map((s) => s.group || '其他')))]
    : ['全部']

  const visibleSplitTests =
    result?.splitTests.filter((item) => splitFilter === '全部' || item.group === splitFilter) || []

  const claudeProbe = result?.services.find((s) => s.id === 'claude')
  const hasValidScore = Boolean(result?.exit.primaryIp) && result?.risk.level !== 'unknown'

  return (
    <div ref={scrollRef} className="content-scroll">
      <div className="qx-container">
        {/* Top Control Card */}
        <div className="qx-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="row-between">
            <div>
              <div style={{ fontSize: 15.5, fontWeight: 700 }}>IP 纯净度与分流检测</div>
              <div className="muted-text" style={{ fontSize: 12 }}>
                多维度归属地与 ASN · Claude AI 风险评分 · 流媒体解锁 · 网站分流 · DNS / WebRTC 泄露自查
              </div>
            </div>

            <button className="btn btn-primary" disabled={loading} onClick={handleRunCheck}>
              {loading ? <RefreshCw size={14} className="icon-spin" /> : <Play size={14} />}
              {loading ? '正在多线检测…' : result ? '重新检测' : '开始检测'}
            </button>
          </div>

          <div className="row-between">
            <div className="qx-segment">
              <button
                type="button"
                className={`qx-segment-btn ${mode === 'proxy' ? 'active' : ''}`}
                onClick={() => handleModeChange('proxy')}
              >
                本机代理
              </button>
              <button
                type="button"
                className={`qx-segment-btn ${mode === 'direct' ? 'active' : ''}`}
                onClick={() => handleModeChange('direct')}
              >
                本机直连
              </button>
              <button
                type="button"
                className={`qx-segment-btn ${mode === 'vps' ? 'active' : ''}`}
                onClick={() => handleModeChange('vps')}
              >
                VPS 出口实测
              </button>
              <button
                type="button"
                className={`qx-segment-btn ${mode === 'custom-ip' ? 'active' : ''}`}
                onClick={() => handleModeChange('custom-ip')}
              >
                查指定 IP
              </button>
            </div>

            <div className="row-gap">
              {mode === 'proxy' && (
                <>
                  {embeddedStatus?.running && embeddedStatus.port > 0 && (
                    <span className="badge badge-success mono">
                      已自动对接内置代理 ({embeddedStatus.profileName || embeddedStatus.profileHost})
                    </span>
                  )}
                  <span className="muted-text">HTTP 代理端口</span>
                  <input
                    className="input mono"
                    style={{ width: 92, padding: '4px 8px' }}
                    value={proxyPortText}
                    onChange={(e) => {
                      proxyPortDirtyRef.current = true
                      setProxyPortText(e.target.value)
                    }}
                    placeholder="7890"
                  />
                </>
              )}

              {mode === 'vps' && (
                <select
                  className="select"
                  style={{ width: 210, padding: '4px 8px' }}
                  value={activeVps?.id || ''}
                  onChange={(e) => onSelectVps(e.target.value)}
                >
                  {profiles.length === 0 ? (
                    <option value="">请先添加 VPS</option>
                  ) : (
                    profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.host})
                      </option>
                    ))
                  )}
                </select>
              )}

              {mode === 'custom-ip' && (
                <input
                  className="input mono"
                  style={{ width: 230, padding: '4px 8px' }}
                  value={customIp}
                  onChange={(e) => setCustomIp(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleRunCheck()}
                  placeholder="输入 IPv4 / IPv6，例如 1.1.1.1"
                />
              )}
            </div>
          </div>

          {mode === 'proxy' && embeddedStatus?.running && embeddedStatus.mode === 'direct' && (
            <div className="qx-info-banner" style={{ padding: '7px 10px', fontSize: 12 }}>
              <span>
                当前内置代理处于「全部直连 (Direct)」模式，所有请求会绕过 VPS 直接走本机/软路由出口。
              </span>
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={loading}
                onClick={() => void handleSwitchEmbeddedModeAndRecheck('rule')}
              >
                切换为分流模式
              </button>
            </div>
          )}

          {mode === 'proxy' &&
            embeddedStatus?.running &&
            embeddedStatus.mode !== 'direct' &&
            result?.domestic?.splitStatus === 'same-exit' && (
              <div className="qx-info-banner" style={{ padding: '7px 10px', fontSize: 12 }}>
                <span>
                  检测到当前代理出口 IP 与本机直连相同（可能受本机自定义直连规则或软路由网关分流影响）。
                </span>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  disabled={loading}
                  onClick={() => void handleSwitchEmbeddedModeAndRecheck('global')}
                >
                  切至全局代理重测
                </button>
              </div>
            )}
        </div>

        <div key={mode} className="subtab-pane" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {!result ? (
          <div className="empty-state">
            <Radar size={32} style={{ opacity: 0.6, marginBottom: 10 }} />
            <div style={{ fontWeight: 650, fontSize: 14, marginBottom: 6 }}>
              一键体检当前代理节点、VPS 出口或指定 IP 质量
            </div>
            <div className="muted-text">
              支持对比国内直连与国际代理双出口、评估 Claude AI / ChatGPT 信任评分、检测 Netflix/YouTube 解锁及 DNS/WebRTC 泄露；请点击右上角「开始检测」。
            </div>
          </div>
        ) : (
          <>
            {/* Hero Overview: Exit IP Info + Purity / Claude Risk Score */}
            <div className="ip-hero-grid">
              <div className="qx-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="row-between">
                  <div className="row-gap">
                    <Globe size={16} style={{ color: 'var(--accent)' }} />
                    <span className="mono" style={{ fontSize: 18, fontWeight: 800 }}>
                      {result.exit.primaryIp || '未获取到出口 IP'}
                    </span>
                    {result.exit.primaryIp && (
                      <button
                        className="btn btn-xs btn-ghost"
                        onClick={async () => {
                          const ok = await copyToClipboard(result.exit.primaryIp)
                          if (ok) {
                            setCopiedIp(true)
                            if (copiedTimerRef.current !== null) {
                              window.clearTimeout(copiedTimerRef.current)
                            }
                            copiedTimerRef.current = window.setTimeout(() => {
                              setCopiedIp(false)
                              copiedTimerRef.current = null
                            }, 1500)
                          }
                        }}
                        title="复制出口 IP"
                      >
                        {copiedIp ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    )}
                  </div>
                  <div className="row-gap">
                    <span className="badge badge-info">{result.risk.ipType}</span>
                    {result.risk.isNative !== null && (
                      <span className={`badge ${result.risk.isNative ? 'badge-success' : 'badge-warning'}`}>
                        {result.risk.isNative ? '原生宽带倾向' : '机房/非住宅倾向'}
                      </span>
                    )}
                  </div>
                </div>

                <div className="ip-kv-grid">
                  <div className="ip-kv-item">
                    <span className="ip-kv-label">国家 / 地区</span>
                    <span className="ip-kv-val">
                      {[result.exit.geo?.country, result.exit.geo?.region, result.exit.geo?.city]
                        .filter(Boolean)
                        .join(' · ') || '—'}
                      {result.exit.geo?.countryCode ? ` (${result.exit.geo.countryCode})` : ''}
                    </span>
                  </div>
                  <div className="ip-kv-item">
                    <span className="ip-kv-label">ASN / 运营商</span>
                    <span className="ip-kv-val mono">
                      {result.exit.geo?.as || '—'} {result.exit.geo?.isp ? `· ${result.exit.geo.isp}` : ''}
                    </span>
                  </div>
                  <div className="ip-kv-item">
                    <span className="ip-kv-label">IPv4 / IPv6 双栈</span>
                    <span className="ip-kv-val mono">
                      v4: {result.exit.ipv4 || '无'} · v6: {result.exit.ipv6 || '不支持'}
                    </span>
                  </div>
                  <div className="ip-kv-item">
                    <span className="ip-kv-label">Cloudflare Edge / 组织</span>
                    <span className="ip-kv-val mono">
                      {result.exit.trace.colo ? `Edge ${result.exit.trace.colo}` : '—'}
                      {result.exit.geo?.org ? ` · ${result.exit.geo.org}` : ''}
                    </span>
                  </div>
                </div>

                {result.domestic && (
                  <div className="qx-info-banner" style={{ padding: '7px 11px', fontSize: 12 }}>
                    <span>
                      <strong>双出口对比</strong> · 国内直连：<span className="mono">{result.domestic.ip || '未知'}</span>
                      {result.domestic.location ? ` (${result.domestic.location})` : ''}
                      {result.domestic.viaProxyIp ? (
                        <>
                          {' · 经代理国内站：'}
                          <span className="mono">{result.domestic.viaProxyIp}</span>
                        </>
                      ) : null}
                    </span>
                    {(() => {
                      const splitBadge = getSplitBannerBadge(result.domestic.splitStatus)
                      return <span className={`badge ${splitBadge.cls}`}>{splitBadge.text}</span>
                    })()}
                  </div>
                )}
              </div>

              {/* Risk & Claude Purity Card */}
              <div className="qx-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="row-between">
                  <div className="row-gap">
                    <div className={`ip-score-badge ${result.risk.level}`}>
                      {hasValidScore ? result.risk.score : '—'}
                    </div>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>IP 纯净度与 Claude 风险评估</div>
                      <div className="muted-text" style={{ fontSize: 12 }}>
                        Claude AI 信任度：<strong className="mono">{hasValidScore ? `${result.risk.claudeScore}/100` : '—'}</strong>
                        {claudeProbe ? ` · ${claudeProbe.detail}` : ''}
                      </div>
                    </div>
                  </div>
                  <Sparkles size={16} style={{ color: 'var(--accent)' }} />
                </div>

                <div className="progress-bar">
                  <div className="progress-fill" style={{ width: hasValidScore ? `${result.risk.score}%` : '0%' }} />
                </div>

                <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 550 }}>
                  {result.risk.claudeAdvice}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {result.risk.reasons.map((r, i) => (
                    <div key={i} className="muted-text" style={{ fontSize: 11.5 }}>
                      • {r}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* AI & Streaming Unlock Matrix */}
            {result.services.length > 0 && (
              <>
                <div className="qx-section-title">AI 平台与流媒体解锁矩阵 ({result.services.length})</div>
                <div className="ip-probe-grid">
                  {result.services.map((svc) => {
                    const badge = getStatusBadge(svc)
                    return (
                      <div key={svc.id} className="ip-probe-card">
                        <div className="row-between">
                          <span style={{ fontWeight: 650, fontSize: 13 }}>{svc.name}</span>
                          <span className={`badge ${badge.cls}`}>{badge.text}</span>
                        </div>
                        <div className="row-between">
                          <span className="muted-text" style={{ fontSize: 11.5 }}>{svc.detail}</span>
                          <span className="badge badge-muted mono">
                            {svc.latencyMs > 0 ? `${svc.latencyMs}ms` : '—'}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </>
            )}

            {/* Split-Routing Connectivity Test */}
            {result.splitTests.length > 0 && (
              <div className="qx-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="row-between">
                  <span className="qx-section-title" style={{ padding: 0 }}>
                    网站分流连通测试 ({visibleSplitTests.length})
                  </span>
                  <div className="qx-category-bar">
                    {splitGroups.map((grp) => (
                      <button
                        key={grp}
                        type="button"
                        className={`qx-category-pill ${splitFilter === grp ? 'active' : ''}`}
                        onClick={() => setSplitFilter(grp)}
                      >
                        {grp}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ip-probe-grid">
                  {visibleSplitTests.map((site) => {
                    const badge = getStatusBadge(site)
                    return (
                      <div key={site.id} className="ip-probe-card">
                        <div className="row-between">
                          <span style={{ fontWeight: 600, fontSize: 12.5 }}>{site.name}</span>
                          <span className={`badge ${badge.cls}`}>
                            {site.status === 'ok' && site.latencyMs > 0 ? `${site.latencyMs}ms` : badge.text}
                          </span>
                        </div>
                        <div className="row-between">
                          <span className="muted-text" style={{ fontSize: 11 }}>
                            {site.group} · {site.status === 'ok' ? badge.text : site.detail}
                          </span>
                          <span className="muted-text mono" style={{ fontSize: 11 }}>
                            {result.mode === 'proxy' ? '经代理端口' : '本机直连'}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Privacy: DNS & WebRTC Leak Check */}
            {(result.dnsLeak || webrtc) && (
              <div className="qx-server-grid">
                {result.dnsLeak && (
                  <div className="qx-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="row-between">
                      <span className="card-title">
                        {result.dnsLeak.hasFakeIp ? (
                          <ShieldCheck size={15} style={{ color: 'var(--success)' }} />
                        ) : (
                          <Activity size={15} style={{ color: 'var(--accent)' }} />
                        )}
                        DNS 解析与泄露检测
                      </span>
                      <span className={`badge ${result.dnsLeak.hasFakeIp ? 'badge-success' : 'badge-info'}`}>
                        {result.dnsLeak.hasFakeIp ? 'Fake-IP 已接管' : '系统 DNS'}
                      </span>
                    </div>
                    <div style={{ fontSize: 12 }}>{result.dnsLeak.verdict}</div>
                    <div className="muted-text mono" style={{ fontSize: 11.5 }}>
                      DNS 服务器：{result.dnsLeak.servers.join(', ') || '自动/DHCP'}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                      {result.dnsLeak.records.map((rec) => (
                        <div key={rec.domain} className="row-between" style={{ fontSize: 11.5 }}>
                          <span className="mono">{rec.domain}</span>
                          <span className="mono muted-text">
                            {rec.ok ? rec.ips.join(', ') : rec.error || '解析失败'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {webrtc && (
                  <div className="qx-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="row-between">
                      <span className="card-title">
                        {webrtc.leakedRealIp ? (
                          <ShieldAlert size={15} style={{ color: 'var(--danger)' }} />
                        ) : (
                          <Wifi size={15} style={{ color: 'var(--success)' }} />
                        )}
                        WebRTC 真实 IP 泄露检测
                      </span>
                      <span className={`badge ${webrtc.leakedRealIp ? 'badge-danger' : 'badge-success'}`}>
                        {webrtc.leakedRealIp ? '存在泄露风险' : '无公网泄露'}
                      </span>
                    </div>
                    <div style={{ fontSize: 12 }}>{webrtc.summary}</div>
                    <div className="muted-text mono" style={{ fontSize: 11.5 }}>
                      公网 ICE 候选：{webrtc.publicIps.length > 0 ? webrtc.publicIps.join(', ') : '未检测到'}
                    </div>
                    <div className="muted-text mono" style={{ fontSize: 11.5 }}>
                      内网 ICE 候选：{webrtc.localIps.length > 0 ? webrtc.localIps.join(', ') : '已隐藏 / mDNS'}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
        </div>
      </div>
    </div>
  )
}
