export type TabKey = 'proxy' | 'servers' | 'rules' | 'ip-check'

export type SshAuthType = 'password' | 'key'

export interface VpsProfile {
  id: string
  name: string
  host: string
  port: number
  username: string
  authType: SshAuthType
  password?: string
  privateKey?: string
  privateKeyPath?: string
  passphrase?: string
  saveCredentials?: boolean
  notes?: string
  clashConfigPath?: string
  clashControllerPort?: number
  clashSecret?: string
  nativeProxyNode?: Record<string, unknown>
  nativeProxyUri?: string
}

export interface VpsServiceStatus {
  name: string
  active: boolean
  status: string
  installed: boolean
}

export interface VpsMetrics {
  collectedAt: string
  hostname: string
  os: string
  kernel: string
  arch: string
  uptimeSeconds: number
  loadAvg: string
  cpuCores: number
  cpuModel: string
  cpuUsage: number
  memTotalMb: number
  memUsedMb: number
  memAvailMb: number
  swapTotalMb: number
  swapUsedMb: number
  diskTotalMb: number
  diskUsedMb: number
  diskAvailMb: number
  diskPercent: number
  rxBytes: number
  txBytes: number
  rxSpeedBps?: number
  txSpeedBps?: number
  interfaces: Array<{ name: string; rxBytes: number; txBytes: number }>
  bbr: string
  publicIp: string
  services: VpsServiceStatus[]
  ports: string[]
}

export interface RemoteProxyServiceInfo {
  name: string
  active: boolean
  installed: boolean
  configPath: string
}

export interface RemoteProxyDiscovery {
  found: boolean
  services: RemoteProxyServiceInfo[]
  candidates?: Array<{
    serviceName: string
    configPath: string
    active: boolean
    isDir?: boolean
  }>
  primaryService: string
  configPath: string
  format: 'clash-yaml' | 'sing-box-json' | 'xray-json' | 'other'
  writableAsYaml: boolean
  yamlText: string
  rawContent: string
  proxiesCount: number
  rulesCount: number
  proxyGroupsCount: number
  controllerHost: string
  controllerPort: number
  controllerSecret: string
  mixedPort: number
  mode: string
}

export interface YamlSourceInfo {
  kind: 'unsynced' | 'syncing' | 'empty' | 'default' | 'local' | 'vps' | 'sub' | 'deploy'
  profileId?: string
  profileName?: string
  serviceName?: string
  remotePath?: string
  localPath?: string
  format?: 'clash-yaml' | 'sing-box-json' | 'xray-json' | 'other'
  writableAsYaml?: boolean
  rawRemoteContent?: string
}

export interface SshTunnelInfo {
  tunnelId: string
  profileId: string
  profileName: string
  host: string
  localHost: string
  localPort: number
  remoteHost: string
  remotePort: number
  createdAt: string
}

export type DeployProtocol =
  | 'singbox-reality'
  | 'xray-reality'
  | 'hysteria2'
  | 'mihomo-node'
  | 'ss-rust'

export interface DeployParams {
  protocol: DeployProtocol
  host: string
  port: number
  sni: string
  nodeName: string
  uuid: string
  password: string
  shortId: string
  realityPrivateKey: string
  realityPublicKey: string
  controllerSecret: string
  ssMethod: string
  openFirewall: boolean
  exposeController?: boolean
}

export interface DeployBundle {
  protocol: DeployProtocol
  serviceName: string
  configPath: string
  serverConfig: string
  installScript: string
  shadowrocketUri: string
  clashProxy: Record<string, unknown>
  clashConfigYaml: string
  clientMeta: Record<string, unknown>
}

export interface DeployExecutionResult extends DeployBundle {
  execRes: {
    code: number
    stdout: string
    stderr: string
  }
}

export interface ClashEndpoint {
  id: string
  name: string
  baseUrl: string
  secret?: string
  tunnelId?: string
}

export interface ClashProxyItem {
  name: string
  type: string
  now?: string
  all?: string[]
  history?: Array<{ time: string; delay: number }>
  udp?: boolean
}

export interface ClashOverview {
  version: { version?: string; meta?: boolean }
  configs: {
    port?: number
    'mixed-port'?: number
    'allow-lan'?: boolean
    mode?: 'rule' | 'global' | 'direct' | string
    'log-level'?: string
  }
  proxies: Record<string, ClashProxyItem>
}

export interface ClashRuntimeRule {
  type: string
  payload: string
  proxy: string
}

export interface ClashConnectionItem {
  id: string
  metadata: {
    network: string
    type: string
    sourceIP: string
    destinationIP: string
    sourcePort: string
    destinationPort: string
    host: string
    processPath?: string
  }
  upload: number
  download: number
  start: string
  chains: string[]
  rule: string
  rulePayload: string
}

export interface EditableRule {
  id: string
  type: string
  value: string
  policy: string
  noResolve: boolean
  enabled: boolean
  raw?: string
}

export interface RulePreset {
  id: string
  name: string
  rules: string[]
}

export interface ParsedClashYaml {
  doc: Record<string, unknown>
  proxies: Array<Record<string, unknown>>
  proxyGroups: Array<{ name: string; type: string; proxies?: string[] }>
  rules: string[]
  parsedRules: EditableRule[]
  general: {
    port: number
    mode: string
    allowLan: boolean
    externalController: string
    secret: string
  }
}

export interface LocalSshKeyInfo {
  path: string
  displayPath: string
  name: string
  keyType: string
  encrypted: boolean
}

export interface SshConfigHostItem {
  alias: string
  host: string
  port: number
  username: string
  identityFile?: string
}

export interface SystemProxyState {
  supported: boolean
  platform: string
  enabled: boolean
  host: string
  port: number
  service?: string
  fallbackEnv?: string
  error?: string
}

export interface IpCheckGeo {
  ip: string
  country: string
  countryCode: string
  region: string
  city: string
  isp: string
  org: string
  as: string
  asname: string
  mobile: boolean
  proxy: boolean
  hosting: boolean
  riskFieldsAvailable?: boolean
}

export interface IpCheckRisk {
  score: number
  level: 'excellent' | 'good' | 'medium' | 'high-risk' | 'unknown'
  ipType: string
  isNative: boolean | null
  claudeScore: number
  claudeAdvice: string
  reasons: string[]
}

export interface IpCheckProbeItem {
  id: string
  name: string
  category?: string
  group?: string
  url: string
  status: 'ok' | 'warn' | 'blocked' | 'fail'
  badgeText?: string
  httpCode: number
  latencyMs: number
  detail: string
  direct?: boolean
}

export interface IpCheckResult {
  checkedAt: string
  mode: 'proxy' | 'direct' | 'custom-ip' | 'vps'
  proxyUrl?: string
  exit: {
    primaryIp: string
    ipv4: string
    ipv6: string
    trace: {
      ip: string
      loc: string
      colo: string
      warp: string
      tls: string
      http: string
    }
    geo: IpCheckGeo | null
  }
  domestic: {
    ip: string
    location: string
    viaProxyIp?: string
    splitStatus?: 'direct-ok' | 'proxied' | 'same-exit' | 'unknown'
  } | null
  risk: IpCheckRisk
  services: IpCheckProbeItem[]
  splitTests: IpCheckProbeItem[]
  dnsLeak: {
    servers: string[]
    hasFakeIp: boolean
    verdict: string
    records: Array<{ domain: string; ips: string[]; ok: boolean; error?: string }>
  } | null
}

export interface ConfirmRequest {
  title: string
  target?: string
  description: string
  details?: string[]
  commandPreview?: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

export interface McpToolDescriptor {
  name: string
  title: string
  description: string
  mutating: boolean
  requiresConfirmation: boolean
}

export interface BuiltinSkillSummary {
  id: string
  title: string
  description: string
  relativePath: string
}

export interface BuiltinSkillDocument extends BuiltinSkillSummary {
  content: string
  fullPath: string
}

export interface McpStatusInfo {
  registered: boolean
  registeredCount: number
  supportsRegisterTool: boolean
  skillsDir: string
  tools: McpToolDescriptor[]
  skills: BuiltinSkillSummary[]
}

export interface EmbeddedProxyStatus {
  running: boolean
  mode: 'direct' | 'rule' | 'global'
  port: number
  host: string
  profileId: string
  profileName: string
  profileHost: string
  rulesCount: number
  ruleAdapted?: boolean
  ruleAdaptReason?: string
  activeConnections: number
  uploadTotal: number
  downloadTotal: number
  managedSystemProxy: boolean
  systemProxyWarning?: string
  lastError?: string
  startedAt?: string
  transportPolicy?: 'auto' | 'native' | 'ssh'
  activeTransport?: 'ssh' | 'native'
  nativeCoreState?: 'idle' | 'downloading' | 'running' | 'unavailable' | 'error'
  nativeNodeName?: string
  nativeProtocol?: string
  sshLatencyMs?: number | null
  nativeLatencyMs?: number | null
  switchReason?: string
  fallbackEnv?: string
}

export interface EmbeddedProxyConnection {
  id: string
  host: string
  port: number
  protocol: string
  action: 'DIRECT' | 'PROXY' | 'REJECT'
  policy: string
  rule: string
  upload: number
  download: number
  startedAt: string
}

export interface VpsManagerBridge {
  ssh: {
    testConnection: (profile: VpsProfile) => Promise<{ ok: boolean; latencyMs: number; kernel: string; os: string }>
    execCommand: (profile: VpsProfile, command: string, options?: { timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>
    collectMetrics: (profile: VpsProfile, options?: { light?: boolean }) => Promise<VpsMetrics>
    discoverRemoteProxy: (profile: VpsProfile, options?: { configPath?: string }) => Promise<RemoteProxyDiscovery>
    closeSession: (profile: VpsProfile) => boolean
    manageService: (profile: VpsProfile, serviceName: string, action: string) => Promise<{ code: number; stdout: string; stderr: string }>
    readRemoteFile: (profile: VpsProfile, remotePath: string) => Promise<string>
    writeRemoteFile: (profile: VpsProfile, remotePath: string, content: string, options?: { backup?: boolean }) => Promise<{ ok: boolean; remotePath: string }>
    openTunnel: (profile: VpsProfile, options?: { remoteHost?: string; remotePort?: number; localPort?: number }) => Promise<SshTunnelInfo>
    closeTunnel: (tunnelId: string) => boolean
    listTunnels: () => SshTunnelInfo[]
    discoverLocalKeys: () => LocalSshKeyInfo[]
    discoverSshConfigHosts: () => SshConfigHostItem[]
  }
  deploy: {
    generateSecrets: (
      protocol: DeployProtocol,
      options?: { ssMethod?: string }
    ) => {
      uuid: string
      password: string
      shortId: string
      controllerSecret: string
      realityPrivateKey: string
      realityPublicKey: string
    }
    buildBundle: (params: DeployParams) => DeployBundle
    executeDeploy: (profile: VpsProfile, params: DeployParams) => Promise<DeployExecutionResult>
  }
  clash: {
    probeLocal: () => Promise<Array<{ baseUrl: string; port: number; requiresSecret: boolean; version: string }>>
    getOverview: (endpoint: { baseUrl: string; secret?: string }) => Promise<ClashOverview>
    patchConfigs: (endpoint: { baseUrl: string; secret?: string }, patch: Record<string, unknown>) => Promise<unknown>
    reloadConfig: (endpoint: { baseUrl: string; secret?: string }, configPath?: string) => Promise<unknown>
    selectProxy: (endpoint: { baseUrl: string; secret?: string }, groupName: string, proxyName: string) => Promise<unknown>
    testProxyDelay: (endpoint: { baseUrl: string; secret?: string }, proxyName: string, testUrl?: string, timeout?: number) => Promise<{ delay?: number }>
    testGroupDelay: (
      endpoint: { baseUrl: string; secret?: string },
      proxyNames: string[],
      testUrl?: string,
      timeout?: number
    ) => Promise<Record<string, { delay: number | null; ok: boolean; error?: string }>>
    getRules: (endpoint: { baseUrl: string; secret?: string }) => Promise<ClashRuntimeRule[]>
    getConnections: (endpoint: { baseUrl: string; secret?: string }) => Promise<{
      downloadTotal: number
      uploadTotal: number
      connections: ClashConnectionItem[]
    }>
    closeConnection: (endpoint: { baseUrl: string; secret?: string }, id: string) => Promise<unknown>
    closeAllConnections: (endpoint: { baseUrl: string; secret?: string }) => Promise<unknown>
  }
  config: {
    getRulePresets: () => RulePreset[]
    parseYaml: (yamlText: string) => ParsedClashYaml
    updateRulesInYaml: (yamlText: string, ruleItems: EditableRule[]) => string
    parseShareUri: (uri: string) => Record<string, unknown>
    addProxyToYaml: (yamlText: string, proxyObj: Record<string, unknown>) => string
    fetchSubscription: (url: string) => Promise<{ sourceType: string; yamlText: string; proxiesCount: number; rulesCount: number }>
    readLocalFile: (filePath: string) => string
    writeLocalFile: (filePath: string, content: string) => { ok: boolean; filePath: string }
    discoverLocalConfigs: () => string[]
  }
  proxy: {
    getSystemProxy: () => SystemProxyState
    setSystemProxy: (options: { enabled: boolean; host?: string; port?: number }) => SystemProxyState
    getProxyEnvSnippet?: (host?: string, port?: number) => string
  }
  ipCheck: {
    runCheck: (options: {
      mode: 'proxy' | 'direct' | 'custom-ip' | 'vps'
      proxyUrl?: string
      customIp?: string
      vpsProfile?: VpsProfile
    }) => Promise<IpCheckResult>
    lookupIp: (ip: string) => Promise<IpCheckGeo | null>
  }
  embeddedProxy?: {
    start: (options: {
      profile: VpsProfile
      mode?: 'direct' | 'rule' | 'global'
      transportPolicy?: 'auto' | 'native' | 'ssh'
      nativeProxyNode?: Record<string, unknown>
      yamlText?: string
      sourceKind?: YamlSourceInfo['kind']
      sourceFormat?: YamlSourceInfo['format']
      enableSystemProxy?: boolean
      port?: number
    }) => Promise<EmbeddedProxyStatus>
    stop: () => Promise<EmbeddedProxyStatus>
    getStatus: () => EmbeddedProxyStatus
    setMode: (mode: 'direct' | 'rule' | 'global') => EmbeddedProxyStatus
    setTransportPolicy?: (policy: 'auto' | 'native' | 'ssh') => Promise<EmbeddedProxyStatus>
    setNativeNode?: (proxyObj: Record<string, unknown> | null) => EmbeddedProxyStatus
    triggerSmartSwitch?: () => Promise<EmbeddedProxyStatus>
    updateRules: (
      yamlText: string,
      options?: { sourceKind?: YamlSourceInfo['kind']; sourceFormat?: YamlSourceInfo['format'] }
    ) => EmbeddedProxyStatus
    getConnections: () => EmbeddedProxyConnection[]
    closeConnection: (id: string) => boolean
    closeAllConnections: () => number
  }
  mcp?: {
    getStatus: () => McpStatusInfo
    listTools: () => McpToolDescriptor[]
    listSkills: () => BuiltinSkillSummary[]
    loadSkill: (skillId?: string) => BuiltinSkillDocument
    syncContext: (ctx: {
      profiles?: VpsProfile[]
      endpoints?: ClashEndpoint[]
      selectedVpsId?: string
      selectedEndpointId?: string
    }) => boolean
    invokeTool: (name: string, params?: Record<string, unknown>) => Promise<unknown>
  }
}

declare global {
  interface Window {
    vpsManager?: VpsManagerBridge
  }
}
