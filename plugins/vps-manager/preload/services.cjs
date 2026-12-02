const sshClient = require('./ssh-client.cjs')
const deployTemplates = require('./deploy-templates.cjs')
const clashApi = require('./clash-api.cjs')
const configStore = require('./config-store.cjs')
const systemProxy = require('./system-proxy.cjs')
const ipCheck = require('./ip-check.cjs')
const embeddedProxy = require('./embedded-proxy.cjs')
const mcpTools = require('./mcp-tools.cjs')

window.addEventListener('beforeunload', () => {
  embeddedProxy.defaultController.stopSync()
  sshClient.closeAllTunnels()
  sshClient.closeAllSessions()
})

window.vpsManager = {
  ssh: {
    testConnection: (profile) => sshClient.testSshConnection(profile),
    execCommand: (profile, command, options) => sshClient.execCommand(profile, command, options),
    collectMetrics: (profile, options) => sshClient.collectSystemMetrics(profile, options),
    discoverRemoteProxy: (profile, options) => sshClient.discoverRemoteProxy(profile, options),
    closeSession: (profile) => sshClient.closeSession(profile),
    manageService: (profile, serviceName, action) => sshClient.manageService(profile, serviceName, action),
    readRemoteFile: (profile, remotePath) => sshClient.readRemoteFile(profile, remotePath),
    writeRemoteFile: (profile, remotePath, content, options) => sshClient.writeRemoteFile(profile, remotePath, content, options),
    openTunnel: (profile, options) => sshClient.openTunnel(profile, options),
    closeTunnel: (tunnelId) => sshClient.closeTunnel(tunnelId),
    listTunnels: () => sshClient.listTunnels(),
    discoverLocalKeys: () => sshClient.discoverLocalSshKeys(),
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
      return {
        ...bundle,
        execRes
      }
    }
  },
  clash: {
    probeLocal: () => clashApi.probeLocalControllers(),
    getOverview: (endpoint) => clashApi.getOverview(endpoint),
    patchConfigs: (endpoint, patch) => clashApi.patchConfigs(endpoint, patch),
    reloadConfig: (endpoint, configPath) => clashApi.reloadConfig(endpoint, configPath),
    selectProxy: (endpoint, groupName, proxyName) => clashApi.selectProxy(endpoint, groupName, proxyName),
    testProxyDelay: (endpoint, proxyName, testUrl, timeout) =>
      clashApi.testProxyDelay(endpoint, proxyName, testUrl, timeout),
    testGroupDelay: (endpoint, proxyNames, testUrl, timeout) =>
      clashApi.testGroupDelay(endpoint, proxyNames, testUrl, timeout),
    getRules: (endpoint) => clashApi.getRules(endpoint),
    getConnections: (endpoint) => clashApi.getConnections(endpoint),
    closeConnection: (endpoint, id) => clashApi.closeConnection(endpoint, id),
    closeAllConnections: (endpoint) => clashApi.closeAllConnections(endpoint)
  },
  config: {
    getRulePresets: () => configStore.RULE_PRESETS,
    parseYaml: (yamlText) => configStore.parseClashYaml(yamlText),
    updateRulesInYaml: (yamlText, ruleItems) => configStore.updateRulesInYaml(yamlText, ruleItems),
    parseShareUri: (uri) => configStore.parseShareUri(uri),
    addProxyToYaml: (yamlText, proxyObj) => configStore.addProxyToYaml(yamlText, proxyObj),
    fetchSubscription: (url) => configStore.fetchSubscription(url),
    readLocalFile: (filePath) => configStore.readLocalFile(filePath),
    writeLocalFile: (filePath, content) => configStore.writeLocalFile(filePath, content),
    discoverLocalConfigs: () => configStore.discoverLocalConfigs()
  },
  proxy: {
    getSystemProxy: () => systemProxy.getSystemProxy(),
    setSystemProxy: (options) => systemProxy.setSystemProxy(options),
    getProxyEnvSnippet: (host, port) => systemProxy.buildProxyEnvSnippet(host, port)
  },
  ipCheck: {
    runCheck: (options) => ipCheck.runFullIpCheck(options),
    lookupIp: (ip) => ipCheck.lookupGeoIp(ip)
  },
  embeddedProxy: {
    start: (options) => embeddedProxy.defaultController.start(options),
    stop: () => embeddedProxy.defaultController.stop(),
    getStatus: () => embeddedProxy.defaultController.getStatus(),
    setMode: (mode) => embeddedProxy.defaultController.setMode(mode),
    setTransportPolicy: (policy) => embeddedProxy.defaultController.setTransportPolicy(policy),
    setNativeNode: (proxyObj) => embeddedProxy.defaultController.setNativeNode(proxyObj),
    triggerSmartSwitch: () => embeddedProxy.defaultController.triggerSmartSwitch(),
    updateRules: (yamlText, options) => embeddedProxy.defaultController.updateRules(yamlText, options),
    getConnections: () => embeddedProxy.defaultController.getConnections(),
    closeConnection: (id) => embeddedProxy.defaultController.closeConnection(id),
    closeAllConnections: () => embeddedProxy.defaultController.closeAllConnections()
  }
}

const mcpService = mcpTools.registerTools(window, window.vpsManager) || mcpTools.createMcpService({ bridge: window.vpsManager })
window.vpsManager.mcp = {
  getStatus: () => mcpService.getStatus(),
  listTools: () => mcpService.listTools(),
  listSkills: () => mcpService.listSkills(),
  loadSkill: (skillId) => mcpService.loadSkill(skillId),
  syncContext: (ctx) => mcpService.syncContext(ctx),
  invokeTool: (name, params) => mcpService.invokeTool(name, params)
}

console.log('[vps-manager] preload ready')
