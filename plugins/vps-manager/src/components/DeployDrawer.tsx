import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronRight, Copy, FileSliders, RefreshCw, Rocket, X } from 'lucide-react'
import { copyToClipboard } from '../lib/format'
import type { ConfirmRequest, DeployBundle, DeployParams, DeployProtocol, RemoteProxyDiscovery, VpsProfile } from '../types'
import { QrCodeBox } from './QrCodeBox'

interface DeployDrawerProps {
  open: boolean
  onClose: () => void
  profiles: VpsProfile[]
  selectedVpsId: string
  onSelectVps: (id: string) => void
  discoveredProxy?: RemoteProxyDiscovery
  onImportYamlToRules: (yamlText: string, serviceName?: string) => void
  onAppendProxyToRules: (proxyObj: Record<string, unknown>) => void
  onDeployedSuccess?: (profile: VpsProfile, result?: DeployBundle) => void
  onJumpToRules?: () => void
  requestConfirm: (req: ConfirmRequest) => Promise<boolean>
  notify: (msg: string, isError?: boolean) => void
}

interface ProtocolMeta {
  id: DeployProtocol
  title: string
  desc: string
  defaultPort: number
}

const PROTOCOLS: ProtocolMeta[] = [
  { id: 'singbox-reality', title: 'sing-box', desc: 'Reality · 抗封锁', defaultPort: 443 },
  { id: 'xray-reality', title: 'Xray', desc: 'Reality · 通用', defaultPort: 443 },
  { id: 'hysteria2', title: 'Hysteria 2', desc: 'QUIC · 弱网高速', defaultPort: 8443 },
  { id: 'mihomo-node', title: 'Mihomo', desc: '服务端 + API', defaultPort: 8388 },
  { id: 'ss-rust', title: 'SS 2022', desc: 'Rust · 轻量', defaultPort: 8388 }
]

const SNI_PRESETS = ['www.apple.com', 'swdist.apple.com', 'www.microsoft.com', 'itunes.apple.com']

function createInitialParams(host = '198.51.100.10', protocol: DeployProtocol = 'singbox-reality'): DeployParams {
  const ssMethod = '2022-blake3-aes-128-gcm'
  const generated = window.vpsManager?.deploy.generateSecrets(protocol, { ssMethod }) || {
    uuid: '11111111-2222-4333-8444-555555555555',
    password: 'preview-password',
    shortId: 'a1b2c3d4',
    controllerSecret: 'preview-secret',
    realityPrivateKey: 'preview-private-key',
    realityPublicKey: 'preview-public-key'
  }
  const protoMeta = PROTOCOLS.find((p) => p.id === protocol) || PROTOCOLS[0]
  return {
    protocol,
    host,
    port: protoMeta.defaultPort,
    sni: 'www.apple.com',
    nodeName: `${host}-${protocol}`,
    uuid: generated.uuid,
    password: generated.password,
    shortId: generated.shortId,
    realityPrivateKey: generated.realityPrivateKey,
    realityPublicKey: generated.realityPublicKey,
    controllerSecret: generated.controllerSecret,
    ssMethod,
    openFirewall: true,
    exposeController: false
  }
}

export function DeployDrawer({
  open,
  onClose,
  profiles,
  selectedVpsId,
  onSelectVps,
  discoveredProxy,
  onImportYamlToRules,
  onAppendProxyToRules,
  onDeployedSuccess,
  onJumpToRules,
  requestConfirm,
  notify
}: DeployDrawerProps) {
  const selectedProfile = profiles.find((p) => p.id === selectedVpsId) || profiles[0] || null
  const [params, setParams] = useState<DeployParams>(() =>
    createInitialParams(selectedProfile?.host || '198.51.100.10', 'singbox-reality')
  )
  const [portText, setPortText] = useState<string>(() => String(params.port))
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [showDetails, setShowDetails] = useState(false)
  const [detailTab, setDetailTab] = useState<'script' | 'server' | 'clash' | 'output'>('output')
  const [deploying, setDeploying] = useState(false)
  const [deployOutput, setDeployOutput] = useState('')
  const [deployedBundle, setDeployedBundle] = useState<DeployBundle | null>(null)
  const [copiedFlag, setCopiedFlag] = useState(false)
  const [confirmOverwrite, setConfirmOverwrite] = useState(false)

  useEffect(() => {
    setConfirmOverwrite(false)
    if (selectedProfile?.host) {
      setParams((prev) => ({
        ...prev,
        host: selectedProfile.host,
        nodeName: `${selectedProfile.name || selectedProfile.host}-${prev.protocol}`
      }))
      setDeployedBundle(null)
    }
  }, [selectedProfile?.id, selectedProfile?.host, selectedProfile?.name])

  const bundleResult = useMemo<{ bundle: DeployBundle | null; error: string | null }>(() => {
    if (!window.vpsManager) return { bundle: null, error: null }
    const parsedPort = portText.trim() === '' ? NaN : Number(portText)
    try {
      const built = window.vpsManager.deploy.buildBundle({ ...params, port: parsedPort })
      return { bundle: built, error: null }
    } catch (err) {
      return {
        bundle: null,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }, [params, portText])

  if (!open) return null

  const activeBundle = deployedBundle || bundleResult.bundle
  const isReality = params.protocol === 'singbox-reality' || params.protocol === 'xray-reality'

  const updateParams = (updater: (prev: DeployParams) => DeployParams) => {
    setDeployedBundle(null)
    setParams(updater)
  }

  const handleSelectProtocol = (protocol: DeployProtocol) => {
    const meta = PROTOCOLS.find((p) => p.id === protocol) || PROTOCOLS[0]
    const secrets = window.vpsManager?.deploy.generateSecrets(protocol, { ssMethod: params.ssMethod })
    setPortText(String(meta.defaultPort))
    updateParams((prev) => ({
      ...prev,
      protocol,
      port: meta.defaultPort,
      nodeName: `${selectedProfile?.name || prev.host}-${protocol}`,
      ...(secrets || {})
    }))
  }

  const handleRegenerateSecrets = () => {
    if (!window.vpsManager) {
      notify('当前处于浏览器预览模式，无法调用本地密钥生成', true)
      return
    }
    const secrets = window.vpsManager.deploy.generateSecrets(params.protocol, { ssMethod: params.ssMethod })
    updateParams((prev) => ({ ...prev, ...secrets }))
    notify('已重新生成随机密钥')
  }

  const handleCopyYaml = async () => {
    if (!activeBundle) return
    const ok = await copyToClipboard(activeBundle.clashConfigYaml)
    if (ok) {
      setCopiedFlag(true)
      setTimeout(() => setCopiedFlag(false), 1600)
      notify('已复制完整 Clash YAML')
    }
  }

  const handleDeploy = async () => {
    if (!selectedProfile) {
      notify('请先添加并选择目标 VPS 服务器', true)
      return
    }
    if (!window.vpsManager) {
      notify('当前处于浏览器预览模式，请在 ZTools 中执行一键部署', true)
      return
    }
    if (bundleResult.error) {
      notify(bundleResult.error, true)
      return
    }

    if (discoveredProxy?.found && !confirmOverwrite) {
      notify(`检测到该服务器已存在 ${discoveredProxy.primaryService}，请先勾选“确认覆盖/并行安装”或前往「分流」加载现有配置`, true)
      return
    }

    const deployPayload: DeployParams = { ...params, port: Number(portText) }
    const confirmed = await requestConfirm({
      title: '确认在服务器部署代理服务',
      target: `${selectedProfile.name} (${selectedProfile.username}@${selectedProfile.host}:${selectedProfile.port})`,
      description: `即将在目标 VPS 上安装/覆盖 ${params.protocol} 代理服务，写入配置文件、创建 systemd 服务并${
        params.openFirewall ? '放行防火墙端口' : '保持现有防火墙规则'
      }。`,
      details: [
        `协议与端口：${params.protocol} · TCP/UDP ${deployPayload.port}`,
        ...(discoveredProxy?.found
          ? [`⚠️ 注意：服务器已存在 ${discoveredProxy.primaryService} (${discoveredProxy.configPath || '已安装服务'})`]
          : []),
        ...(params.exposeController ? ['⚠️ 已启用开放 Clash Controller 外网监听'] : [])
      ],
      danger: true,
      confirmText: '确认部署到服务器'
    })
    if (!confirmed) return

    setDeploying(true)
    setShowDetails(true)
    setDetailTab('output')
    setDeployOutput(`正在通过 SSH (${selectedProfile.username}@${selectedProfile.host}:${selectedProfile.port}) 部署 ${params.protocol}...\n`)
    try {
      const res = await window.vpsManager.deploy.executeDeploy(selectedProfile, deployPayload)
      setDeployedBundle(res)
      const log = [res.execRes.stdout, res.execRes.stderr ? `[stderr]\n${res.execRes.stderr}` : '']
        .filter(Boolean)
        .join('\n')
      setDeployOutput(log || `部署命令完成，退出码: ${res.execRes.code}`)
      if (res.execRes.code === 0) {
        onDeployedSuccess?.(selectedProfile, res)
        notify(`部署 ${res.serviceName} 成功！已自动绑定高速协议用于内置代理智能切换`)
      } else {
        notify(`部署脚本返回非零状态 (${res.execRes.code})，请查看日志`, true)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setDeployOutput((prev) => `${prev}\n[ERROR] ${msg}`)
      notify(msg, true)
    } finally {
      setDeploying(false)
    }
  }

  return (
    <div className="qx-drawer-backdrop" onClick={onClose}>
      <div className="qx-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="qx-drawer-header">
          <div className="row-gap">
            <Rocket size={16} style={{ color: 'var(--accent)' }} />
            <span style={{ fontWeight: 700, fontSize: 14 }}>一键部署代理与导入</span>
          </div>
          <button className="btn btn-xs btn-ghost" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="qx-drawer-body">
          {discoveredProxy?.found && (
            <div className="qx-warn-banner" style={{ alignItems: 'flex-start', flexDirection: 'column' }}>
              <div className="row-between" style={{ width: '100%' }}>
                <div className="row-gap">
                  <AlertTriangle size={15} style={{ color: 'var(--warning)' }} />
                  <strong>
                    该服务器已安装/运行 {discoveredProxy.primaryService}
                    {discoveredProxy.rulesCount > 0 ? `（含 ${discoveredProxy.rulesCount} 条规则）` : ''}
                  </strong>
                </div>
                {onJumpToRules && (
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      onClose()
                      onJumpToRules()
                    }}
                  >
                    <FileSliders size={12} /> 查看现有分流规则
                  </button>
                )}
              </div>
              <div className="muted-text mono" style={{ fontSize: 11.5 }}>
                配置文件：{discoveredProxy.configPath || '已检测到服务进程'}
              </div>
              <label className="row-gap" style={{ cursor: 'pointer', fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={confirmOverwrite}
                  onChange={(e) => setConfirmOverwrite(e.target.checked)}
                />
                <span>确认继续部署（若部署同名服务将覆盖其原配置，建议先导出或确认无需保留）</span>
              </label>
            </div>
          )}

          {/* Step 1 */}
          <div className="qx-card">
            <div className="row-between" style={{ marginBottom: 10 }}>
              <span className="qx-section-title">1. 目标服务器与协议</span>
              <select
                className="select"
                style={{ width: 220 }}
                value={selectedProfile?.id || ''}
                onChange={(e) => onSelectVps(e.target.value)}
              >
                {profiles.length === 0 ? (
                  <option value="">离线生成预览（无 VPS）</option>
                ) : (
                  profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.host})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="protocol-grid">
              {PROTOCOLS.map((proto) => (
                <button
                  key={proto.id}
                  type="button"
                  className={`protocol-card ${params.protocol === proto.id ? 'active' : ''}`}
                  onClick={() => handleSelectProtocol(proto.id)}
                >
                  <div className="protocol-title">{proto.title}</div>
                  <div className="protocol-desc">{proto.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Step 2 */}
          <div className="qx-card">
            <div className="row-between" style={{ marginBottom: 10 }}>
              <span className="qx-section-title">2. 基础配置</span>
              <button
                type="button"
                className="qx-collapse-toggle"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                {showAdvanced ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                高级参数
              </button>
            </div>

            <div className="form-grid">
              <div className="field">
                <label>监听端口</label>
                <input
                  className="input mono"
                  type="number"
                  min={1}
                  max={65535}
                  value={portText}
                  onChange={(e) => {
                    const raw = e.target.value
                    setPortText(raw)
                    const n = Number(raw)
                    if (Number.isInteger(n) && n >= 1 && n <= 65535) {
                      updateParams((p) => ({ ...p, port: n }))
                    } else {
                      setDeployedBundle(null)
                    }
                  }}
                />
              </div>
              <div className="field">
                <label>节点名称</label>
                <input
                  className="input"
                  value={params.nodeName}
                  onChange={(e) => updateParams((p) => ({ ...p, nodeName: e.target.value }))}
                />
              </div>
            </div>

            {showAdvanced && (
              <div className="form-grid" style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
                <div className="field">
                  <label>节点地址 (Host / IP)</label>
                  <input
                    className="input mono"
                    value={params.host}
                    onChange={(e) => updateParams((p) => ({ ...p, host: e.target.value }))}
                  />
                </div>
                <div className="field">
                  <label>防火墙端口放行</label>
                  <select
                    className="select"
                    value={params.openFirewall ? 'yes' : 'no'}
                    onChange={(e) => updateParams((p) => ({ ...p, openFirewall: e.target.value === 'yes' }))}
                  >
                    <option value="yes">自动放行</option>
                    <option value="no">不修改</option>
                  </select>
                </div>

                {isReality && (
                  <>
                    <div className="field full">
                      <label>伪装域名 SNI</label>
                      <div className="row-gap">
                        <input
                          className="input mono"
                          style={{ flex: 1 }}
                          value={params.sni}
                          onChange={(e) => updateParams((p) => ({ ...p, sni: e.target.value }))}
                        />
                        <select
                          className="select"
                          style={{ width: 135 }}
                          value=""
                          onChange={(e) => e.target.value && updateParams((p) => ({ ...p, sni: e.target.value }))}
                        >
                          <option value="">常用预设</option>
                          {SNI_PRESETS.map((s) => (
                            <option key={s} value={s}>{s}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="field">
                      <label>UUID</label>
                      <input
                        className="input mono"
                        value={params.uuid}
                        onChange={(e) => updateParams((p) => ({ ...p, uuid: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label>Short ID</label>
                      <input
                        className="input mono"
                        value={params.shortId}
                        onChange={(e) => updateParams((p) => ({ ...p, shortId: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label>Reality Private Key</label>
                      <input
                        className="input mono"
                        value={params.realityPrivateKey}
                        onChange={(e) => updateParams((p) => ({ ...p, realityPrivateKey: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label>Reality Public Key</label>
                      <input
                        className="input mono"
                        value={params.realityPublicKey}
                        onChange={(e) => updateParams((p) => ({ ...p, realityPublicKey: e.target.value }))}
                      />
                    </div>
                  </>
                )}

                {params.protocol === 'hysteria2' && (
                  <>
                    <div className="field">
                      <label>认证密码</label>
                      <input
                        className="input mono"
                        value={params.password}
                        onChange={(e) => updateParams((p) => ({ ...p, password: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label>伪装域名 SNI</label>
                      <input
                        className="input mono"
                        value={params.sni}
                        onChange={(e) => updateParams((p) => ({ ...p, sni: e.target.value }))}
                      />
                    </div>
                  </>
                )}

                {params.protocol === 'ss-rust' && (
                  <>
                    <div className="field">
                      <label>加密方式</label>
                      <select
                        className="select mono"
                        value={params.ssMethod}
                        onChange={(e) => {
                          const nextMethod = e.target.value
                          const secrets = window.vpsManager?.deploy.generateSecrets('ss-rust', { ssMethod: nextMethod })
                          updateParams((p) => ({
                            ...p,
                            ssMethod: nextMethod,
                            password: secrets?.password ?? p.password
                          }))
                        }}
                      >
                        <option value="2022-blake3-aes-128-gcm">2022-blake3-aes-128-gcm</option>
                        <option value="2022-blake3-aes-256-gcm">2022-blake3-aes-256-gcm</option>
                        <option value="aes-256-gcm">aes-256-gcm</option>
                        <option value="chacha20-ietf-poly1305">chacha20-ietf-poly1305</option>
                      </select>
                    </div>
                    <div className="field">
                      <label>连接密码 / PSK</label>
                      <input
                        className="input mono"
                        value={params.password}
                        onChange={(e) => updateParams((p) => ({ ...p, password: e.target.value }))}
                      />
                    </div>
                  </>
                )}

                {params.protocol === 'mihomo-node' && (
                  <>
                    <div className="field">
                      <label>Controller Secret</label>
                      <input
                        className="input mono"
                        value={params.controllerSecret}
                        onChange={(e) => updateParams((p) => ({ ...p, controllerSecret: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label>Controller 暴露方式</label>
                      <select
                        className="select"
                        value={params.exposeController ? 'public' : 'local'}
                        onChange={(e) => updateParams((p) => ({ ...p, exposeController: e.target.value === 'public' }))}
                      >
                        <option value="local">仅本机 127.0.0.1:9090</option>
                        <option value="public">公网 0.0.0.0:9090</option>
                      </select>
                    </div>
                  </>
                )}

                <div className="field full">
                  <button type="button" className="btn btn-xs" onClick={handleRegenerateSecrets}>
                    <RefreshCw size={12} /> 重新生成随机密钥
                  </button>
                </div>
              </div>
            )}
          </div>

          {bundleResult.error && (
            <div className="qx-card" style={{ borderColor: 'var(--danger)' }}>
              <span className="badge badge-danger">参数校验错误</span>
              <div style={{ marginTop: 6, color: 'var(--danger)' }}>{bundleResult.error}</div>
            </div>
          )}

          {/* Step 3 */}
          <div className="qx-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="row-between">
              <span className="qx-section-title">3. 部署与客户端导入</span>
              <button
                className="btn btn-primary"
                onClick={handleDeploy}
                disabled={deploying || !selectedProfile || Boolean(bundleResult.error)}
              >
                <Rocket size={14} />
                {deploying ? '正在远端部署…' : selectedProfile ? '一键部署到 VPS' : '请先添加 VPS'}
              </button>
            </div>

            {activeBundle && (
              <>
                <QrCodeBox value={activeBundle.shadowrocketUri} title="Shadowrocket (小火箭) 扫码导入" />
                <div className="row-gap">
                  <button className="btn btn-sm" onClick={handleCopyYaml}>
                    {copiedFlag ? <Check size={13} /> : <Copy size={13} />}
                    复制 Clash YAML
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      onAppendProxyToRules(activeBundle.clashProxy)
                      onClose()
                      notify('已追加节点到「分流」配置')
                    }}
                  >
                    仅追加节点
                  </button>
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      onImportYamlToRules(activeBundle.clashConfigYaml, activeBundle.serviceName)
                      onClose()
                      notify('已将完整配置导入「分流」编辑器')
                    }}
                  >
                    导入完整配置到分流
                  </button>
                </div>
              </>
            )}

            <div>
              <button
                type="button"
                className="qx-collapse-toggle"
                onClick={() => setShowDetails((v) => !v)}
              >
                {showDetails ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                查看安装脚本 / 服务端配置 / 部署日志
              </button>

              {showDetails && (
                <div style={{ marginTop: 8 }}>
                  <div className="qx-segment" style={{ marginBottom: 8 }}>
                    <button
                      className={`qx-segment-btn ${detailTab === 'output' ? 'active' : ''}`}
                      onClick={() => setDetailTab('output')}
                    >
                      部署日志
                    </button>
                    <button
                      className={`qx-segment-btn ${detailTab === 'script' ? 'active' : ''}`}
                      onClick={() => setDetailTab('script')}
                    >
                      安装脚本
                    </button>
                    <button
                      className={`qx-segment-btn ${detailTab === 'server' ? 'active' : ''}`}
                      onClick={() => setDetailTab('server')}
                    >
                      服务端配置
                    </button>
                    <button
                      className={`qx-segment-btn ${detailTab === 'clash' ? 'active' : ''}`}
                      onClick={() => setDetailTab('clash')}
                    >
                      Clash YAML
                    </button>
                  </div>

                  <pre className="terminal-box" style={{ margin: 0, maxHeight: 220 }}>
                    {detailTab === 'output'
                      ? deployOutput || '尚未执行一键部署。点击「一键部署到 VPS」即可开始安装并启动服务。'
                      : !activeBundle
                        ? bundleResult.error || '预览依赖 preload 桥接'
                        : detailTab === 'script'
                          ? activeBundle.installScript
                          : detailTab === 'server'
                            ? activeBundle.serverConfig
                            : activeBundle.clashConfigYaml}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
