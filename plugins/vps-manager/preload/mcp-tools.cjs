const fs = require('node:fs')
const path = require('node:path')
const sshClient = require('./ssh-client.cjs')
const deployTemplates = require('./deploy-templates.cjs')
const clashApi = require('./clash-api.cjs')
const configStore = require('./config-store.cjs')
const ipCheck = require('./ip-check.cjs')

const STORAGE_KEYS = {
  vpsProfiles: 'vps_manager_profiles_v1',
  clashEndpoints: 'vps_manager_clash_endpoints_v1',
  selectedVpsId: 'vps_manager_selected_vps_v1',
  selectedEndpointId: 'vps_manager_selected_endpoint_v1'
}

const DEFAULT_LOCAL_ENDPOINT = {
  id: 'local-default',
  name: '本地 Clash / Mihomo',
  baseUrl: 'http://127.0.0.1:9090',
  secret: ''
}

const TOOL_NAMES = Object.freeze({
  listServers: 'vps_list_servers',
  getMetrics: 'vps_get_metrics',
  discoverProxy: 'vps_discover_proxy',
  manageService: 'vps_manage_service',
  deployProxy: 'vps_deploy_proxy',
  execCommand: 'vps_exec_command',
  clashGetStatus: 'clash_get_status',
  clashSwitchProxy: 'clash_switch_proxy',
  clashTestDelay: 'clash_test_delay',
  vpsSyncRules: 'vps_sync_rules',
  ipCheck: 'ip_check',
  loadSkill: 'vps_load_skill'
})

const TOOL_DEFINITIONS = Object.freeze([
  {
    name: TOOL_NAMES.listServers,
    title: '列出 VPS 服务器与隧道',
    description: '只读列出插件已保存的 VPS 服务器档案（自动脱敏密码与私钥）、活跃 SSH 隧道，以及可选本机 ~/.ssh/config 主机。',
    mutating: false,
    requiresConfirmation: false
  },
  {
    name: TOOL_NAMES.getMetrics,
    title: '采集 VPS 运维监控',
    description: '只读采集目标 VPS 的 CPU、内存、磁盘、网速、BBR、监听端口和代理 systemd 服务状态。',
    mutating: false,
    requiresConfirmation: false
  },
  {
    name: TOOL_NAMES.discoverProxy,
    title: '扫描服务器已有代理配置',
    description: '只读探测目标 VPS 上运行的代理服务、配置文件路径、端口、节点数及前 50 条分流规则摘要。',
    mutating: false,
    requiresConfirmation: false
  },
  {
    name: TOOL_NAMES.clashGetStatus,
    title: '获取 Clash / Mihomo 状态',
    description: '只读查询本地或远端 Clash 控制器版本、运行模式、策略组与当前选中节点（可选规则/连接摘要）。',
    mutating: false,
    requiresConfirmation: false
  },
  {
    name: TOOL_NAMES.clashTestDelay,
    title: '代理节点延迟测速',
    description: '只读测试单个代理节点或整个策略组的延迟并返回排序结果。',
    mutating: false,
    requiresConfirmation: false
  },
  {
    name: TOOL_NAMES.ipCheck,
    title: 'IP 纯净度与分流检测',
    description: '只读执行多维度 IP 检测（proxy / direct / vps / custom-ip）：Claude 风险评分、流媒体解锁、网站真实分流与 DNS 泄露排查。',
    mutating: false,
    requiresConfirmation: false
  },
  {
    name: TOOL_NAMES.loadSkill,
    title: '读取内置 Skill 指南',
    description: '只读加载本插件内置 vps-manager Skill 的 SKILL.md 主规范或指定场景参考手册。',
    mutating: false,
    requiresConfirmation: false
  },
  {
    name: TOOL_NAMES.manageService,
    title: '控制 VPS 代理服务',
    description: 'status/logs 为只读；start/stop/restart 修改远端 systemd 服务状态，强制要求先预览确认并传 confirm=true 与 confirmHost。',
    mutating: true,
    requiresConfirmation: true
  },
  {
    name: TOOL_NAMES.deployProxy,
    title: '一键部署代理服务',
    description: '生成部署配置、Shadowrocket URI 与 Clash YAML；仅当 execute=true 且携带 confirm=true 与 confirmHost 时才通过 SSH 部署到服务器。',
    mutating: true,
    requiresConfirmation: true
  },
  {
    name: TOOL_NAMES.execCommand,
    title: 'SSH 执行运维命令',
    description: '在指定 VPS 上执行 Shell 命令。始终强制两步二次确认：未传 confirm=true 与匹配 confirmHost 时仅返回命令确认预览。',
    mutating: true,
    requiresConfirmation: true
  },
  {
    name: TOOL_NAMES.clashSwitchProxy,
    title: '切换 Clash 节点或模式',
    description: '切换运行模式、策略组出站节点或重载配置。本地回环可直接执行；远端或 SSH 隧道控制器强制要求 confirm=true 与 confirmHost。',
    mutating: true,
    requiresConfirmation: true
  },
  {
    name: TOOL_NAMES.vpsSyncRules,
    title: '预览或同步远端分流规则',
    description: 'preview 为只读预览；add_rule/remove_rule/push_yaml 会修改服务器配置文件（自动 .bak 备份），强制要求 confirm=true 与 confirmHost。',
    mutating: true,
    requiresConfirmation: true
  }
])

const SKILLS_DIR = path.resolve(__dirname, '..', 'skills', 'vps-manager')

const SKILL_FILES = Object.freeze([
  {
    id: 'overview',
    title: '主技能总览 (SKILL.md)',
    description: '工具列表、强制两步二次确认规范与场景路由',
    relativePath: 'SKILL.md'
  },
  {
    id: 'vps-ops',
    title: 'SSH 运维与服务控制',
    description: '系统指标采集、systemd 服务启停与 SSH 命令二次确认流程',
    relativePath: 'references/vps-ops.md'
  },
  {
    id: 'proxy-routing',
    title: '代理切换与分流同步',
    description: 'Clash 控制器切换、延迟测速与远端规则配置安全同步',
    relativePath: 'references/proxy-routing.md'
  },
  {
    id: 'safe-deploy',
    title: '五协议安全部署',
    description: 'sing-box / Xray / Hysteria2 / Mihomo / SS-2022 预览与部署流程',
    relativePath: 'references/safe-deploy.md'
  },
  {
    id: 'ip-diagnostics',
    title: 'IP 纯净度与泄露诊断',
    description: '四模式检测、Claude 风险评估、流媒体与真分流结果解读',
    relativePath: 'references/ip-diagnostics.md'
  }
])

const VALID_PROTOCOLS = new Set(['singbox-reality', 'xray-reality', 'hysteria2', 'mihomo-node', 'ss-rust'])
const registeredHosts = new WeakSet()

function parseEndpointHost(baseUrl) {
  const raw = String(baseUrl || '').trim()
  if (!raw) return ''
  try {
    const parsed = new URL(raw.includes('://') ? raw : `http://${raw}`)
    return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch {
    return ''
  }
}

function isRemoteEndpointUrl(baseUrl, endpointObj = null) {
  if (endpointObj && endpointObj.tunnelId) return true
  const host = parseEndpointHost(baseUrl)
  if (!host) return false
  return host !== '127.0.0.1' && host !== 'localhost' && host !== '::1'
}

function sanitizeProfile(profile) {
  if (!profile || typeof profile !== 'object') return null
  return {
    id: String(profile.id || ''),
    name: String(profile.name || profile.host || ''),
    host: String(profile.host || ''),
    port: Number(profile.port) || 22,
    username: String(profile.username || 'root'),
    authType: profile.authType === 'key' ? 'key' : 'password',
    privateKeyPath: profile.privateKeyPath || '',
    notes: profile.notes || '',
    clashConfigPath: profile.clashConfigPath || '',
    clashControllerPort: Number(profile.clashControllerPort) || 9090,
    hasCredentials: Boolean(profile.password || profile.privateKey || profile.privateKeyPath)
  }
}

function readDbStorageJson(hostApi, key, fallback) {
  try {
    const db = hostApi?.dbStorage
    if (!db || typeof db.getItem !== 'function') return fallback
    const raw = db.getItem(key)
    if (raw === null || raw === undefined) return fallback
    if (typeof raw === 'string') return JSON.parse(raw)
    return raw
  } catch {
    return fallback
  }
}

function loadSkillDocument(skillId = 'overview') {
  const cleanId = String(skillId || 'overview').trim() || 'overview'
  const meta = SKILL_FILES.find((item) => item.id === cleanId)
  if (!meta) {
    throw new Error(`未知内置 Skill: ${cleanId}，可用值: ${SKILL_FILES.map((s) => s.id).join(', ')}`)
  }
  const fullPath = path.resolve(SKILLS_DIR, meta.relativePath)
  const relCheck = path.relative(SKILLS_DIR, fullPath)
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw new Error('非法的 Skill 文件路径')
  }
  const content = fs.readFileSync(fullPath, 'utf8')
  return {
    ...meta,
    fullPath,
    content
  }
}

function createDefaultBridge() {
  return {
    ssh: {
      collectMetrics: (profile, options) => sshClient.collectSystemMetrics(profile, options),
      discoverRemoteProxy: (profile, options) => sshClient.discoverRemoteProxy(profile, options),
      manageService: (profile, serviceName, action) => sshClient.manageService(profile, serviceName, action),
      execCommand: (profile, command, options) => sshClient.execCommand(profile, command, options),
      readRemoteFile: (profile, remotePath) => sshClient.readRemoteFile(profile, remotePath),
      writeRemoteFile: (profile, remotePath, content, options) =>
        sshClient.writeRemoteFile(profile, remotePath, content, options),
      listTunnels: () => sshClient.listTunnels(),
      discoverSshConfigHosts: () => sshClient.discoverSshConfigHosts()
    },
    deploy: {
      generateSecrets: (protocol, options) => deployTemplates.generateSecrets(protocol, options),
      buildBundle: (params) => deployTemplates.buildDeploymentBundle(params),
      executeDeploy: async (profile, params) => {
        const bundle = deployTemplates.buildDeploymentBundle(params)
        const encodedScript = Buffer.from(bundle.installScript, 'utf8').toString('base64')
        const cmd = `echo ${sshClient.shellQuote(encodedScript)} | base64 -d | (if [ "$(id -u)" -eq 0 ]; then bash; else sudo bash; fi)`
        const execRes = await sshClient.execCommand(profile, cmd, { timeoutMs: 180000 })
        return { ...bundle, execRes }
      }
    },
    clash: {
      getOverview: (ep) => clashApi.getOverview(ep),
      patchConfigs: (ep, patch) => clashApi.patchConfigs(ep, patch),
      reloadConfig: (ep, configPath) => clashApi.reloadConfig(ep, configPath),
      selectProxy: (ep, groupName, proxyName) => clashApi.selectProxy(ep, groupName, proxyName),
      testProxyDelay: (ep, proxyName, testUrl, timeout) => clashApi.testProxyDelay(ep, proxyName, testUrl, timeout),
      testGroupDelay: (ep, proxyNames, testUrl, timeout) => clashApi.testGroupDelay(ep, proxyNames, testUrl, timeout),
      getRules: (ep) => clashApi.getRules(ep),
      getConnections: (ep) => clashApi.getConnections(ep)
    },
    config: {
      parseYaml: (yamlText) => configStore.parseClashYaml(yamlText),
      updateRulesInYaml: (yamlText, ruleItems) => configStore.updateRulesInYaml(yamlText, ruleItems)
    },
    ipCheck: {
      runCheck: (options) => ipCheck.runFullIpCheck(options)
    }
  }
}

function createMcpService(options = {}) {
  const hostProvider = typeof options.getHost === 'function' ? options.getHost : () => (typeof window !== 'undefined' ? window.ztools : null)
  const bridge = options.bridge || createDefaultBridge()

  const runtimeContext = {
    profiles: Array.isArray(options.initialProfiles) ? options.initialProfiles : null,
    endpoints: Array.isArray(options.initialEndpoints) ? options.initialEndpoints : null,
    selectedVpsId: options.initialSelectedVpsId || '',
    selectedEndpointId: options.initialSelectedEndpointId || ''
  }

  function syncContext(ctx = {}) {
    if (Array.isArray(ctx.profiles)) runtimeContext.profiles = ctx.profiles
    if (Array.isArray(ctx.endpoints)) runtimeContext.endpoints = ctx.endpoints
    if (typeof ctx.selectedVpsId === 'string') runtimeContext.selectedVpsId = ctx.selectedVpsId
    if (typeof ctx.selectedEndpointId === 'string') runtimeContext.selectedEndpointId = ctx.selectedEndpointId
    return true
  }

  function getProfiles() {
    if (runtimeContext.profiles && runtimeContext.profiles.length > 0) {
      return runtimeContext.profiles
    }
    const stored = readDbStorageJson(hostProvider(), STORAGE_KEYS.vpsProfiles, [])
    return Array.isArray(stored) ? stored : []
  }

  function getSelectedVpsId() {
    if (runtimeContext.selectedVpsId) return runtimeContext.selectedVpsId
    return String(readDbStorageJson(hostProvider(), STORAGE_KEYS.selectedVpsId, '') || '')
  }

  function getEndpoints() {
    if (runtimeContext.endpoints && runtimeContext.endpoints.length > 0) {
      return runtimeContext.endpoints
    }
    const stored = readDbStorageJson(hostProvider(), STORAGE_KEYS.clashEndpoints, [])
    if (Array.isArray(stored) && stored.length > 0) return stored
    return [{ ...DEFAULT_LOCAL_ENDPOINT }]
  }

  function getSelectedEndpointId() {
    if (runtimeContext.selectedEndpointId) return runtimeContext.selectedEndpointId
    return String(readDbStorageJson(hostProvider(), STORAGE_KEYS.selectedEndpointId, DEFAULT_LOCAL_ENDPOINT.id) || DEFAULT_LOCAL_ENDPOINT.id)
  }

  function resolveServer(serverRef) {
    const profiles = getProfiles()
    if (profiles.length === 0) {
      throw new Error('尚未在插件中添加任何 VPS 服务器，请先在「服务器」界面添加并保存配置')
    }
    if (!serverRef || !String(serverRef).trim()) {
      const selectedId = getSelectedVpsId()
      return profiles.find((p) => p.id === selectedId) || profiles[0]
    }
    const q = String(serverRef).trim().toLowerCase()
    const matched =
      profiles.find((p) => String(p.id || '').toLowerCase() === q) ||
      profiles.find((p) => String(p.name || '').toLowerCase() === q) ||
      profiles.find((p) => String(p.host || '').toLowerCase() === q)
    if (!matched) {
      throw new Error(`未找到匹配的 VPS 服务器 "${serverRef}"，请先调用 vps_list_servers 查看可用服务器`)
    }
    return matched
  }

  function resolveEndpoint(endpointRef) {
    const endpoints = getEndpoints()
    const ref = String(endpointRef || '').trim()
    if (!ref) {
      const selectedId = getSelectedEndpointId()
      return endpoints.find((e) => e.id === selectedId) || endpoints[0]
    }
    if (/^https?:\/\//i.test(ref) || /^[a-zA-Z0-9.-]+:\d+$/.test(ref)) {
      const normalized = clashApi.normalizeBaseUrl(ref)
      return endpoints.find((e) => clashApi.normalizeBaseUrl(e.baseUrl) === normalized) || {
        id: 'adhoc',
        name: ref,
        baseUrl: normalized,
        secret: ''
      }
    }
    const q = ref.toLowerCase()
    return (
      endpoints.find((e) => String(e.id || '').toLowerCase() === q) ||
      endpoints.find((e) => String(e.name || '').toLowerCase() === q) ||
      endpoints.find((e) => String(e.baseUrl || '').toLowerCase().includes(q)) ||
      (() => {
        throw new Error(`未找到匹配的 Clash 控制器端点: ${endpointRef}`)
      })()
    )
  }

  function isConfirmedForHost(params, expectedHosts) {
    if (!params || params.confirm !== true) return false
    const actual = String(params.confirmHost || '').trim().toLowerCase()
    if (!actual) return false
    return expectedHosts.some((h) => h && String(h).trim().toLowerCase() === actual)
  }

  const handlers = {
    async [TOOL_NAMES.listServers](params = {}) {
      const profiles = getProfiles().map(sanitizeProfile).filter(Boolean)
      const tunnels = bridge.ssh.listTunnels ? bridge.ssh.listTunnels() : []
      const includeLocalSsh = Boolean(params.includeLocalSsh)
      const localSshHosts =
        includeLocalSsh && bridge.ssh.discoverSshConfigHosts ? bridge.ssh.discoverSshConfigHosts() : undefined

      return {
        ok: true,
        selectedVpsId: getSelectedVpsId(),
        servers: profiles,
        tunnels,
        ...(localSshHosts ? { localSshHosts } : {})
      }
    },

    async [TOOL_NAMES.getMetrics](params = {}) {
      const profile = resolveServer(params.server)
      const metrics = await bridge.ssh.collectMetrics(profile, { light: Boolean(params.light) })
      return {
        ok: true,
        server: sanitizeProfile(profile),
        metrics
      }
    },

    async [TOOL_NAMES.discoverProxy](params = {}) {
      const profile = resolveServer(params.server)
      const discovery = await bridge.ssh.discoverRemoteProxy(profile, {
        configPath: params.configPath ? String(params.configPath) : undefined
      })

      let rulesPreview = []
      if (discovery.yamlText && bridge.config?.parseYaml) {
        try {
          const parsed = bridge.config.parseYaml(discovery.yamlText)
          rulesPreview = (parsed.parsedRules || []).slice(0, 50).map((r) => ({
            type: r.type,
            value: r.value,
            policy: r.policy,
            enabled: r.enabled
          }))
        } catch {
          rulesPreview = []
        }
      }

      return {
        ok: true,
        server: sanitizeProfile(profile),
        found: discovery.found,
        primaryService: discovery.primaryService,
        configPath: discovery.configPath,
        format: discovery.format,
        writableAsYaml: discovery.writableAsYaml,
        proxiesCount: discovery.proxiesCount,
        rulesCount: discovery.rulesCount,
        proxyGroupsCount: discovery.proxyGroupsCount,
        controllerHost: discovery.controllerHost,
        controllerPort: discovery.controllerPort,
        mixedPort: discovery.mixedPort,
        mode: discovery.mode,
        services: discovery.services,
        candidates: discovery.candidates || [],
        rulesPreview
      }
    },

    async [TOOL_NAMES.manageService](params = {}) {
      const profile = resolveServer(params.server)
      const serviceName = sshClient.validateServiceName(params.serviceName)
      const action = String(params.action || '').trim().toLowerCase()
      if (!['status', 'logs', 'start', 'stop', 'restart'].includes(action)) {
        throw new Error(`不支持的服务操作: ${action}`)
      }

      const isMutating = action !== 'status' && action !== 'logs'
      if (isMutating && !isConfirmedForHost(params, [profile.host])) {
        const impact =
          action === 'stop'
            ? `停止 ${serviceName} 会立即中断该 VPS 上的代理流量转发`
            : action === 'restart'
              ? `重启 ${serviceName} 会短暂中断当前活跃代理连接`
              : `将启动 ${serviceName} systemd 服务并开放对应代理端口`
        return {
          ok: true,
          requiresConfirmation: true,
          dryRun: true,
          target: `${profile.name} (${profile.username}@${profile.host}:${profile.port})`,
          confirmHost: profile.host,
          serviceName,
          action,
          commandPreview: `systemctl ${action} ${serviceName}`,
          impact,
          nextStep: `请向用户确认后，重新调用 vps_manage_service 并传入 confirm: true, confirmHost: "${profile.host}"`
        }
      }

      const execRes = await bridge.ssh.manageService(profile, serviceName, action)
      return {
        ok: true,
        requiresConfirmation: false,
        dryRun: false,
        server: sanitizeProfile(profile),
        serviceName,
        action,
        code: execRes.code,
        stdout: execRes.stdout,
        stderr: execRes.stderr
      }
    },

    async [TOOL_NAMES.deployProxy](params = {}) {
      const protocol = String(params.protocol || '').trim()
      if (!VALID_PROTOCOLS.has(protocol)) {
        throw new Error(`不支持的部署协议: ${protocol}`)
      }

      const profile = params.server || params.execute ? resolveServer(params.server) : null
      const host = String(params.host || profile?.host || '198.51.100.10').trim()
      const secrets = bridge.deploy.generateSecrets(protocol, { ssMethod: params.ssMethod })
      const defaultPort = protocol === 'hysteria2' ? 8443 : protocol === 'mihomo-node' || protocol === 'ss-rust' ? 8388 : 443
      const port = Number(params.port) || defaultPort

      const deployParams = {
        protocol,
        host,
        port,
        sni: params.sni || 'www.apple.com',
        nodeName: params.nodeName || `${profile?.name || host}-${protocol}`,
        openFirewall: params.openFirewall !== false,
        exposeController: Boolean(params.exposeController),
        ssMethod: params.ssMethod || '2022-blake3-aes-128-gcm',
        ...secrets
      }

      const bundle = bridge.deploy.buildBundle(deployParams)
      const execute = Boolean(params.execute)

      if (!execute || !profile || !isConfirmedForHost(params, [profile.host])) {
        return {
          ok: true,
          requiresConfirmation: execute,
          dryRun: true,
          target: profile ? `${profile.name} (${profile.username}@${profile.host}:${profile.port})` : host,
          confirmHost: profile?.host || host,
          protocol,
          port,
          serviceName: bundle.serviceName,
          openFirewall: deployParams.openFirewall,
          exposeController: deployParams.exposeController,
          shadowrocketUri: bundle.shadowrocketUri,
          clashMetaProxy: bundle.clashMetaProxy,
          instructions: bundle.instructions,
          impact: execute
            ? `将在远端服务器安装并覆写 ${bundle.serviceName} 配置与 systemd 单元，且${
                deployParams.openFirewall ? `放行 ${port} 端口` : '保持现有防火墙'
              }`
            : '当前仅生成配置预览，未对服务器做任何更改',
          nextStep: execute && profile
            ? `请向用户确认后，重新调用 vps_deploy_proxy 并传入 execute: true, confirm: true, confirmHost: "${profile.host}"`
            : '若要真实部署到 VPS，请确认参数后传入 execute: true, confirm: true 与对应的 confirmHost'
        }
      }

      const execOut = await bridge.deploy.executeDeploy(profile, deployParams)
      return {
        ok: true,
        requiresConfirmation: false,
        dryRun: false,
        server: sanitizeProfile(profile),
        serviceName: execOut.serviceName,
        shadowrocketUri: execOut.shadowrocketUri,
        clashMetaProxy: execOut.clashMetaProxy,
        code: execOut.execRes?.code,
        stdout: execOut.execRes?.stdout,
        stderr: execOut.execRes?.stderr
      }
    },

    async [TOOL_NAMES.execCommand](params = {}) {
      const profile = resolveServer(params.server)
      const command = String(params.command || '').trim()
      if (!command) {
        throw new Error('请输入要执行的 Shell 命令 (command)')
      }

      if (!isConfirmedForHost(params, [profile.host])) {
        return {
          ok: true,
          requiresConfirmation: true,
          dryRun: true,
          target: `${profile.name} (${profile.username}@${profile.host}:${profile.port})`,
          confirmHost: profile.host,
          commandPreview: command,
          warning: '远端 Shell 命令可能修改系统配置、文件或运行中进程，必须经用户明确确认后才可执行。',
          nextStep: `请向用户展示以上命令并确认后，重新调用 vps_exec_command 并传入 confirm: true, confirmHost: "${profile.host}"`
        }
      }

      const timeoutMs = Number(params.timeoutMs) > 0 ? Number(params.timeoutMs) : 45000
      const execRes = await bridge.ssh.execCommand(profile, command, { timeoutMs })
      return {
        ok: true,
        requiresConfirmation: false,
        dryRun: false,
        server: sanitizeProfile(profile),
        command,
        code: execRes.code,
        stdout: execRes.stdout,
        stderr: execRes.stderr
      }
    },

    async [TOOL_NAMES.clashGetStatus](params = {}) {
      const endpoint = resolveEndpoint(params.endpoint)
      const overview = await bridge.clash.getOverview(endpoint)
      const groups = Object.values(overview.proxies || {})
        .filter((g) => Array.isArray(g.all) && g.all.length > 0)
        .map((g) => ({
          name: g.name,
          type: g.type,
          now: g.now || '',
          optionsCount: g.all.length,
          options: g.all.slice(0, 30)
        }))

      const result = {
        ok: true,
        endpoint: {
          id: endpoint.id,
          name: endpoint.name,
          baseUrl: endpoint.baseUrl,
          remote: isRemoteEndpointUrl(endpoint.baseUrl, endpoint)
        },
        version: overview.version,
        configs: overview.configs,
        groups
      }

      if (params.includeRules) {
        const rules = await bridge.clash.getRules(endpoint)
        result.rulesCount = rules.length
        result.rulesSample = rules.slice(0, 40)
      }
      if (params.includeConnections) {
        const conns = await bridge.clash.getConnections(endpoint)
        result.connectionsSummary = {
          count: (conns.connections || []).length,
          downloadTotal: conns.downloadTotal || 0,
          uploadTotal: conns.uploadTotal || 0
        }
      }
      return result
    },

    async [TOOL_NAMES.clashSwitchProxy](params = {}) {
      const endpoint = resolveEndpoint(params.endpoint)
      const action = String(params.action || '').trim()
      if (!['set_mode', 'select_proxy', 'reload'].includes(action)) {
        throw new Error(`不支持的 Clash 动作: ${action}`)
      }

      if (action === 'set_mode' && !['direct', 'rule', 'global'].includes(String(params.mode || ''))) {
        throw new Error('action="set_mode" 时必须提供 mode: "direct" | "rule" | "global"')
      }
      if (action === 'select_proxy' && (!params.groupName || !params.proxyName)) {
        throw new Error('action="select_proxy" 时必须提供 groupName 与 proxyName')
      }

      const remote = isRemoteEndpointUrl(endpoint.baseUrl, endpoint)
      const endpointHost = parseEndpointHost(endpoint.baseUrl)
      if (remote && !isConfirmedForHost(params, [endpointHost, endpoint.name])) {
        const expectedHost = endpoint.tunnelId ? endpoint.name || endpointHost : endpointHost
        return {
          ok: true,
          requiresConfirmation: true,
          dryRun: true,
          target: `${endpoint.name} (${endpoint.baseUrl})`,
          confirmHost: expectedHost,
          action,
          details: {
            mode: params.mode,
            groupName: params.groupName,
            proxyName: params.proxyName
          },
          impact: '目标控制器位于远端服务器或 SSH 隧道，修改将直接影响服务器端转发策略或连接。',
          nextStep: `请向用户确认后，重新调用 clash_switch_proxy 并传入 confirm: true, confirmHost: "${expectedHost}"`
        }
      }

      if (action === 'set_mode') {
        await bridge.clash.patchConfigs(endpoint, { mode: params.mode })
      } else if (action === 'select_proxy') {
        await bridge.clash.selectProxy(endpoint, String(params.groupName), String(params.proxyName))
      } else {
        await bridge.clash.reloadConfig(endpoint, params.configPath ? String(params.configPath) : undefined)
      }

      return {
        ok: true,
        requiresConfirmation: false,
        dryRun: false,
        endpoint: { id: endpoint.id, name: endpoint.name, baseUrl: endpoint.baseUrl, remote },
        action
      }
    },

    async [TOOL_NAMES.clashTestDelay](params = {}) {
      const endpoint = resolveEndpoint(params.endpoint)
      const testUrl = params.testUrl ? String(params.testUrl) : undefined
      const timeout = Number(params.timeout) > 0 ? Number(params.timeout) : 4500

      if (params.proxyName) {
        const res = await bridge.clash.testProxyDelay(endpoint, String(params.proxyName), testUrl, timeout)
        return {
          ok: true,
          endpoint: endpoint.baseUrl,
          proxyName: String(params.proxyName),
          delay: typeof res.delay === 'number' ? res.delay : null
        }
      }

      const overview = await bridge.clash.getOverview(endpoint)
      const groupName = String(params.groupName || '').trim()
      const group = groupName
        ? overview.proxies?.[groupName]
        : Object.values(overview.proxies || {}).find((g) => Array.isArray(g.all) && g.all.length > 0)

      if (!group || !Array.isArray(group.all)) {
        throw new Error(`未找到可测速的策略组${groupName ? `: ${groupName}` : ''}`)
      }

      const candidates = group.all.filter((n) => !['DIRECT', 'REJECT', 'PASS'].includes(n))
      const results = await bridge.clash.testGroupDelay(endpoint, candidates, testUrl, timeout)
      const sorted = Object.entries(results)
        .map(([name, info]) => ({ name, delay: info.delay ?? null, ok: Boolean(info.ok), error: info.error }))
        .sort((a, b) => (a.delay || 999999) - (b.delay || 999999))

      return {
        ok: true,
        endpoint: endpoint.baseUrl,
        groupName: group.name,
        results: sorted
      }
    },

    async [TOOL_NAMES.vpsSyncRules](params = {}) {
      const profile = resolveServer(params.server)
      const action = String(params.action || 'preview').trim()
      if (!['preview', 'add_rule', 'remove_rule', 'push_yaml'].includes(action)) {
        throw new Error(`不支持的规则操作: ${action}`)
      }

      const discovery = await bridge.ssh.discoverRemoteProxy(profile, {
        configPath: params.remotePath ? String(params.remotePath) : undefined
      })
      const targetPath = String(params.remotePath || discovery.configPath || profile.clashConfigPath || '').trim()
      if (!targetPath) {
        throw new Error('未能识别远端配置文件路径，请显式传入 remotePath')
      }

      if (action === 'preview') {
        const parsed = discovery.yamlText ? bridge.config.parseYaml(discovery.yamlText) : null
        return {
          ok: true,
          dryRun: true,
          server: sanitizeProfile(profile),
          remotePath: targetPath,
          format: discovery.format,
          writableAsYaml: discovery.writableAsYaml,
          rulesCount: parsed ? parsed.parsedRules.length : discovery.rulesCount,
          rulesSample: parsed ? parsed.parsedRules.slice(0, 50) : []
        }
      }

      if (discovery.found && discovery.writableAsYaml === false && action !== 'push_yaml') {
        throw new Error(`远端配置格式为 ${discovery.format}，不支持直接按 Clash YAML 增删规则`)
      }

      let nextYaml = ''
      let changeSummary = ''
      if (action === 'push_yaml') {
        nextYaml = String(params.yamlText || '')
        if (!nextYaml.trim()) throw new Error('action="push_yaml" 时必须提供非空 yamlText')
        const parsedCheck = bridge.config.parseYaml(nextYaml)
        changeSummary = `整份替换远端 YAML 配置（共 ${parsedCheck.parsedRules.length} 条规则）`
      } else {
        const rawBaseYaml = discovery.rawContent || discovery.yamlText || (await bridge.ssh.readRemoteFile(profile, targetPath))
        const parsed = bridge.config.parseYaml(rawBaseYaml)
        const ruleLine = String(params.rule || '').trim()
        if (!ruleLine) throw new Error(`${action} 必须提供 rule 参数`)

        const currentRules = [...parsed.parsedRules]
        if (action === 'add_rule') {
          const parsedRule = configStore.parseRuleLine(ruleLine)
          if (!parsedRule) throw new Error(`无法解析规则: ${ruleLine}`)
          const matchIdx = currentRules.findIndex((r) => r.type === 'MATCH' || r.type === 'FINAL')
          if (matchIdx >= 0 && parsedRule.type !== 'MATCH') {
            currentRules.splice(matchIdx, 0, parsedRule)
          } else {
            currentRules.unshift(parsedRule)
          }
          nextYaml = bridge.config.updateRulesInYaml(rawBaseYaml, currentRules)
          changeSummary = `新增分流规则: ${configStore.formatRuleLine(parsedRule)}`
        } else {
          const needle = ruleLine.toLowerCase()
          const remaining = currentRules.filter(
            (r) =>
              configStore.formatRuleLine(r).toLowerCase() !== needle &&
              String(r.value || '').toLowerCase() !== needle
          )
          const removedCount = currentRules.length - remaining.length
          if (removedCount === 0) {
            throw new Error(`未在配置中找到匹配规则: ${ruleLine}`)
          }
          nextYaml = bridge.config.updateRulesInYaml(rawBaseYaml, remaining)
          changeSummary = `移除 ${removedCount} 条匹配 "${ruleLine}" 的规则`
        }
      }

      if (!isConfirmedForHost(params, [profile.host])) {
        const previewParsed = bridge.config.parseYaml(nextYaml)
        return {
          ok: true,
          requiresConfirmation: true,
          dryRun: true,
          target: `${profile.name} (${profile.username}@${profile.host}:${profile.port})`,
          confirmHost: profile.host,
          remotePath: targetPath,
          action,
          changeSummary,
          totalRulesAfter: previewParsed.parsedRules.length,
          backupNotice: '写入前将在远端自动创建 .bak 备份并重启/重载服务',
          nextStep: `请向用户确认以上变更后，重新调用 vps_sync_rules 并传入 confirm: true, confirmHost: "${profile.host}"`
        }
      }

      await bridge.ssh.writeRemoteFile(profile, targetPath, nextYaml, { backup: true })
      const svcName = discovery.primaryService
      let serviceRestarted = false
      if (svcName) {
        try {
          await bridge.ssh.manageService(profile, svcName, 'restart')
          serviceRestarted = true
        } catch {
          serviceRestarted = false
        }
      }

      return {
        ok: true,
        requiresConfirmation: false,
        dryRun: false,
        server: sanitizeProfile(profile),
        remotePath: targetPath,
        changeSummary,
        serviceRestarted
      }
    },

    async [TOOL_NAMES.ipCheck](params = {}) {
      const mode = String(params.mode || 'proxy').trim()
      if (!['proxy', 'direct', 'vps', 'custom-ip'].includes(mode)) {
        throw new Error(`不支持的检测模式: ${mode}`)
      }
      const vpsProfile = mode === 'vps' ? resolveServer(params.server) : undefined
      const res = await bridge.ipCheck.runCheck({
        mode,
        proxyUrl: mode === 'proxy' ? String(params.proxyUrl || 'http://127.0.0.1:7890').trim() : '',
        customIp: params.customIp ? String(params.customIp).trim() : '',
        vpsProfile
      })
      return { ok: true, ...res }
    },

    async [TOOL_NAMES.loadSkill](params = {}) {
      const doc = loadSkillDocument(params.skill || 'overview')
      return {
        ok: true,
        skillsDir: SKILLS_DIR,
        availableSkills: SKILL_FILES,
        skill: doc
      }
    }
  }

  function getStatus(hostOverride) {
    const hostApi = hostOverride || hostProvider()
    const supportsRegisterTool = Boolean(hostApi && typeof hostApi.registerTool === 'function')
    const registered = Boolean(hostApi && registeredHosts.has(hostApi))
    return {
      registered,
      registeredCount: registered ? TOOL_DEFINITIONS.length : 0,
      supportsRegisterTool,
      skillsDir: SKILLS_DIR,
      tools: TOOL_DEFINITIONS,
      skills: SKILL_FILES
    }
  }

  async function invokeTool(name, params = {}) {
    const fn = handlers[name]
    if (typeof fn !== 'function') {
      throw new Error(`未知 MCP 工具: ${name}`)
    }
    return fn(params)
  }

  return {
    TOOL_NAMES,
    TOOL_DEFINITIONS,
    SKILL_FILES,
    handlers,
    syncContext,
    getStatus,
    listTools: () => TOOL_DEFINITIONS,
    listSkills: () => SKILL_FILES,
    loadSkill: (skillId) => loadSkillDocument(skillId),
    invokeTool
  }
}

function registerTools(target, bridge) {
  const ztools = target?.ztools
  if (!ztools || typeof ztools.registerTool !== 'function') return false
  if (registeredHosts.has(ztools)) return false

  const mcpService = createMcpService({
    getHost: () => ztools,
    bridge
  })

  for (const def of TOOL_DEFINITIONS) {
    const handler = mcpService.handlers[def.name]
    if (typeof handler === 'function') {
      ztools.registerTool.call(ztools, def.name, (input) => handler(input || {}))
    }
  }

  registeredHosts.add(ztools)
  return mcpService
}

module.exports = {
  TOOL_NAMES,
  TOOL_DEFINITIONS,
  SKILL_FILES,
  SKILLS_DIR,
  isRemoteEndpointUrl,
  sanitizeProfile,
  loadSkillDocument,
  createMcpService,
  registerTools
}
