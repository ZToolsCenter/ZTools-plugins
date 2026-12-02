const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const yaml = require('js-yaml')
const httpClient = require('./http-client.cjs')

const MAX_YAML_BYTES = 10 * 1024 * 1024
const YAML_EXT_RE = /\.(ya?ml)$/i
const DISABLED_RULE_TOKEN_PREFIX = '__VPS_MGR_DISABLED_RULE_'

const RULE_PRESETS = [
  {
    id: 'ai',
    name: 'AI 服务分流 (OpenAI / Claude / Gemini)',
    rules: [
      'DOMAIN-SUFFIX,openai.com',
      'DOMAIN-SUFFIX,chatgpt.com',
      'DOMAIN-SUFFIX,oaistatic.com',
      'DOMAIN-SUFFIX,oaiusercontent.com',
      'DOMAIN-SUFFIX,anthropic.com',
      'DOMAIN-SUFFIX,claude.ai',
      'DOMAIN-SUFFIX,generativelanguage.googleapis.com',
      'DOMAIN-SUFFIX,perplexity.ai'
    ]
  },
  {
    id: 'streaming',
    name: '流媒体分流 (YouTube / Netflix / Spotify)',
    rules: [
      'DOMAIN-SUFFIX,youtube.com',
      'DOMAIN-SUFFIX,googlevideo.com',
      'DOMAIN-SUFFIX,ytimg.com',
      'DOMAIN-SUFFIX,netflix.com',
      'DOMAIN-SUFFIX,nflxvideo.net',
      'DOMAIN-SUFFIX,spotify.com',
      'DOMAIN-SUFFIX,disneyplus.com'
    ]
  },
  {
    id: 'dev',
    name: '开发者生态 (GitHub / Docker / npm)',
    rules: [
      'DOMAIN-SUFFIX,github.com',
      'DOMAIN-SUFFIX,githubusercontent.com',
      'DOMAIN-SUFFIX,githubassets.com',
      'DOMAIN-SUFFIX,docker.io',
      'DOMAIN-SUFFIX,npmjs.org',
      'DOMAIN-SUFFIX,huggingface.co'
    ]
  },
  {
    id: 'direct-cn',
    name: '国内与局域网直连',
    rules: [
      'DOMAIN-SUFFIX,cn',
      'DOMAIN-SUFFIX,qq.com',
      'DOMAIN-SUFFIX,weixin.qq.com',
      'DOMAIN-SUFFIX,taobao.com',
      'DOMAIN-SUFFIX,jd.com',
      'DOMAIN-SUFFIX,bilibili.com',
      'GEOIP,LAN,DIRECT,no-resolve',
      'GEOIP,CN,DIRECT,no-resolve'
    ]
  }
]

function parseRuleLine(rawLine, index = 0) {
  const trimmed = String(rawLine || '').trim()
  const enabled = !trimmed.startsWith('#')
  const clean = enabled ? trimmed : trimmed.replace(/^#+\s*/, '')
  const parts = clean.split(',').map((p) => p.trim())
  const type = (parts[0] || 'DOMAIN-SUFFIX').toUpperCase()

  if (type === 'MATCH' || type === 'FINAL') {
    return {
      id: `rule-${index}`,
      type,
      value: '',
      policy: parts[1] || 'DIRECT',
      noResolve: false,
      enabled,
      raw: trimmed
    }
  }

  return {
    id: `rule-${index}`,
    type,
    value: parts[1] || '',
    policy: parts[2] || 'DIRECT',
    noResolve: parts.slice(3).some((p) => p.toLowerCase() === 'no-resolve'),
    enabled,
    raw: trimmed
  }
}

function formatRuleLine(rule) {
  const type = String(rule.type || 'DOMAIN-SUFFIX').trim().toUpperCase()
  const policy = String(rule.policy || 'DIRECT').trim()
  const value = String(rule.value || '').trim()

  let line
  if (type === 'MATCH' || type === 'FINAL') {
    line = `${type},${policy}`
  } else {
    const parts = [type, value, policy]
    if (rule.noResolve) parts.push('no-resolve')
    line = parts.join(',')
  }

  return rule.enabled === false ? `# ${line}` : line
}

function extractRulesFromYamlBlock(yamlText) {
  const lines = String(yamlText || '').split(/\r?\n/)
  const extracted = []
  let inRulesBlock = false

  for (const line of lines) {
    if (!inRulesBlock) {
      if (/^rules\s*:\s*(?:#.*)?$/.test(line)) {
        inRulesBlock = true
      }
      continue
    }

    if (!line.trim()) continue
    if (/^[^\s#]/.test(line)) break

    const commentedItem = /^\s*#\s*-\s*(.+)$/.exec(line)
    if (commentedItem) {
      const inner = commentedItem[1].trim()
      if (inner) {
        let ruleStr = inner
        try {
          const loaded = yaml.load(`- ${inner}`)
          if (Array.isArray(loaded) && typeof loaded[0] === 'string') {
            ruleStr = loaded[0]
          }
        } catch {
          // keep inner string
        }
        extracted.push(parseRuleLine(`# ${ruleStr}`, extracted.length))
      }
      continue
    }

    const activeItem = /^\s*-\s*(.+)$/.exec(line)
    if (activeItem) {
      const inner = activeItem[1].trim()
      let ruleStr = inner
      try {
        const loaded = yaml.load(`- ${inner}`)
        if (Array.isArray(loaded) && typeof loaded[0] === 'string') {
          ruleStr = loaded[0]
        }
      } catch {
        // keep inner string
      }
      extracted.push(parseRuleLine(ruleStr, extracted.length))
    }
  }

  return extracted
}

function parseClashYaml(yamlText) {
  const doc = yaml.load(String(yamlText || ''))
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('YAML 配置无效：根节点必须是对象')
  }

  const proxies = Array.isArray(doc.proxies) ? doc.proxies : []
  const proxyGroups = Array.isArray(doc['proxy-groups']) ? doc['proxy-groups'] : []
  const rawRules = Array.isArray(doc.rules) ? doc.rules : []
  const blockRules = extractRulesFromYamlBlock(yamlText)
  const parsedRules =
    blockRules.length >= rawRules.length ? blockRules : rawRules.map((line, i) => parseRuleLine(line, i))

  return {
    doc,
    proxies,
    proxyGroups,
    rules: rawRules,
    parsedRules,
    general: {
      port: doc.port ?? doc['mixed-port'] ?? 7890,
      mode: doc.mode || 'rule',
      allowLan: Boolean(doc['allow-lan']),
      externalController: doc['external-controller'] || '',
      secret: doc.secret || ''
    }
  }
}

function serializeClashYaml(doc) {
  return yaml.dump(doc, { lineWidth: 120, noRefs: true })
}

function updateRulesInYaml(yamlText, ruleItems) {
  const doc = yaml.load(String(yamlText || '')) || {}
  if (typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('YAML 配置无效')
  }

  const items = Array.isArray(ruleItems) ? ruleItems : []
  const disabledTokenMap = new Map()

  doc.rules = items.map((item, idx) => {
    if (item && item.enabled === false) {
      const token = `${DISABLED_RULE_TOKEN_PREFIX}${idx}__`
      disabledTokenMap.set(token, formatRuleLine({ ...item, enabled: true }))
      return token
    }
    return formatRuleLine(item)
  })

  let dumped = serializeClashYaml(doc)
  if (disabledTokenMap.size > 0) {
    dumped = dumped.replace(
      /^([ \t]*)-\s*['"]?(__VPS_MGR_DISABLED_RULE_\d+__)['"]?\s*$/gm,
      (match, indent, token) => {
        const ruleStr = disabledTokenMap.get(token)
        return ruleStr ? `${indent}# - ${ruleStr}` : match
      }
    )
  }

  return dumped
}

function decodeBase64Safe(input) {
  const norm = String(input || '').trim().replace(/-/g, '+').replace(/_/g, '/')
  const pad = norm.length % 4 === 0 ? norm : norm + '='.repeat(4 - (norm.length % 4))
  return Buffer.from(pad, 'base64').toString('utf8')
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(String(value || ''))
  } catch {
    return String(value || '')
  }
}

function parseValidPort(rawPort, fallback) {
  const port = Number(rawPort ?? fallback)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`分享链接端口无效: ${rawPort}`)
  }
  return port
}

function parseShareUri(rawUri) {
  const uri = String(rawUri || '').trim()
  if (!uri) throw new Error('分享链接不能为空')

  if (uri.startsWith('vmess://')) {
    const payload = JSON.parse(decodeBase64Safe(uri.slice(8)))
    if (!payload.add || !payload.id) {
      throw new Error('vmess 链接缺少服务器或 UUID')
    }
    return {
      name: payload.ps || `${payload.add}:${payload.port}`,
      type: 'vmess',
      server: payload.add,
      port: parseValidPort(payload.port, 443),
      uuid: payload.id,
      alterId: Number(payload.aid || 0),
      cipher: payload.scy || 'auto',
      udp: true,
      tls: payload.tls === 'tls',
      servername: payload.sni || payload.host || undefined,
      network: payload.net || 'tcp',
      ...(payload.net === 'ws'
        ? {
            'ws-opts': {
              path: payload.path || '/',
              headers: payload.host ? { Host: payload.host } : undefined
            }
          }
        : {})
    }
  }

  if (uri.startsWith('vless://')) {
    const url = new URL(uri)
    const params = url.searchParams
    const port = parseValidPort(url.port || 443, 443)
    const name = safeDecodeURIComponent(url.hash.replace(/^#/, '')) || `${url.hostname}:${port}`
    const proxy = {
      name,
      type: 'vless',
      server: url.hostname,
      port,
      uuid: safeDecodeURIComponent(url.username),
      network: params.get('type') || 'tcp',
      udp: true
    }
    const sec = params.get('security')
    if (sec === 'tls' || sec === 'reality') {
      proxy.tls = true
      if (params.get('sni')) proxy.servername = params.get('sni')
      if (params.get('fp')) proxy['client-fingerprint'] = params.get('fp')
    }
    if (params.get('flow')) proxy.flow = params.get('flow')
    if (sec === 'reality') {
      proxy['reality-opts'] = {
        'public-key': params.get('pbk') || '',
        'short-id': params.get('sid') || ''
      }
    }
    if (proxy.network === 'ws') {
      proxy['ws-opts'] = {
        path: params.get('path') || '/',
        headers: params.get('host') ? { Host: params.get('host') } : undefined
      }
    }
    return proxy
  }

  if (uri.startsWith('trojan://')) {
    const url = new URL(uri)
    const params = url.searchParams
    const port = parseValidPort(url.port || 443, 443)
    return {
      name: safeDecodeURIComponent(url.hash.replace(/^#/, '')) || `${url.hostname}:${port}`,
      type: 'trojan',
      server: url.hostname,
      port,
      password: safeDecodeURIComponent(url.username),
      sni: params.get('sni') || undefined,
      'skip-cert-verify': params.get('allowInsecure') === '1',
      udp: true
    }
  }

  if (uri.startsWith('hysteria2://') || uri.startsWith('hy2://')) {
    const normUri = uri.replace(/^hy2:\/\//, 'hysteria2://')
    const url = new URL(normUri)
    const params = url.searchParams
    const port = parseValidPort(url.port || 443, 443)
    return {
      name: safeDecodeURIComponent(url.hash.replace(/^#/, '')) || `${url.hostname}:${port}`,
      type: 'hysteria2',
      server: url.hostname,
      port,
      password: safeDecodeURIComponent(url.username),
      sni: params.get('sni') || undefined,
      'skip-cert-verify': params.get('insecure') === '1'
    }
  }

  if (uri.startsWith('ss://')) {
    const hashIdx = uri.indexOf('#')
    const tag = hashIdx >= 0 ? safeDecodeURIComponent(uri.slice(hashIdx + 1)) : ''
    const beforeHash = hashIdx >= 0 ? uri.slice(5, hashIdx) : uri.slice(5)
    const queryIdx = beforeHash.indexOf('?')
    const mainPart = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash

    let method = ''
    let password = ''
    let server = ''
    let port = 8388

    if (mainPart.includes('@')) {
      const atIdx = mainPart.lastIndexOf('@')
      const userInfo = mainPart.slice(0, atIdx)
      const hostPort = mainPart.slice(atIdx + 1)
      const decoded = userInfo.includes(':') ? safeDecodeURIComponent(userInfo) : decodeBase64Safe(userInfo)
      const sep = decoded.indexOf(':')
      if (sep <= 0) throw new Error('ss:// 链接凭据格式无效')
      method = decoded.slice(0, sep)
      password = decoded.slice(sep + 1)
      const hpUrl = new URL(`http://${hostPort}`)
      server = hpUrl.hostname
      port = parseValidPort(hpUrl.port || 8388, 8388)
    } else {
      const decoded = decodeBase64Safe(mainPart)
      const atIdx = decoded.lastIndexOf('@')
      if (atIdx <= 0) throw new Error('ss:// 链接格式无效')
      const userInfo = decoded.slice(0, atIdx)
      const hostPort = decoded.slice(atIdx + 1)
      const sep = userInfo.indexOf(':')
      if (sep <= 0) throw new Error('ss:// 链接凭据格式无效')
      method = userInfo.slice(0, sep)
      password = userInfo.slice(sep + 1)
      const hpUrl = new URL(`http://${hostPort}`)
      server = hpUrl.hostname
      port = parseValidPort(hpUrl.port || 8388, 8388)
    }

    if (!server) throw new Error('ss:// 链接缺少服务器地址')

    return {
      name: tag || `${server}:${port}`,
      type: 'ss',
      server,
      port,
      cipher: method,
      password,
      udp: true
    }
  }

  throw new Error('暂不支持的分享链接协议（支持 vless / vmess / trojan / hysteria2 / ss）')
}

function addProxyToYaml(yamlText, proxyObj) {
  const doc = yaml.load(String(yamlText || '')) || {}
  if (typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('YAML 配置无效')
  }
  doc.proxies = Array.isArray(doc.proxies) ? doc.proxies : []
  const existingIdx = doc.proxies.findIndex((p) => p && p.name === proxyObj.name)
  if (existingIdx >= 0) {
    doc.proxies[existingIdx] = proxyObj
  } else {
    doc.proxies.push(proxyObj)
  }

  if (Array.isArray(doc['proxy-groups'])) {
    for (const group of doc['proxy-groups']) {
      if (group && Array.isArray(group.proxies) && !group.proxies.includes(proxyObj.name)) {
        if (group.type === 'select' || group.type === 'url-test' || group.type === 'fallback') {
          group.proxies.push(proxyObj.name)
        }
      }
    }
  }

  return serializeClashYaml(doc)
}

async function fetchSubscription(subUrl) {
  const url = String(subUrl || '').trim()
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('订阅地址必须以 http:// 或 https:// 开头')
  }

  const res = await httpClient.request(url, {
    method: 'GET',
    headers: { 'User-Agent': 'clash-verge/v2.0.0' },
    timeoutMs: 15000,
    maxBytes: MAX_YAML_BYTES
  })
  if (!res.ok) {
    throw new Error(`订阅拉取失败: HTTP ${res.status}`)
  }

  const rawText = res.text || ''
  try {
    const parsed = parseClashYaml(rawText)
    if (parsed.proxies.length > 0 || parsed.proxyGroups.length > 0) {
      return {
        sourceType: 'clash-yaml',
        yamlText: rawText,
        proxiesCount: parsed.proxies.length,
        rulesCount: parsed.rules.length
      }
    }
  } catch {
    // try base64 URI list
  }

  const decoded = decodeBase64Safe(rawText)
  const lines = decoded.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const proxies = []
  for (const line of lines) {
    try {
      proxies.push(parseShareUri(line))
    } catch {
      // skip unsupported line
    }
  }
  if (proxies.length === 0) {
    throw new Error('未能从订阅中解析出有效 Clash YAML 或代理节点')
  }

  const names = proxies.map((p) => p.name)
  const generatedDoc = {
    'mixed-port': 7890,
    mode: 'rule',
    'external-controller': '127.0.0.1:9090',
    proxies,
    'proxy-groups': [
      { name: '🚀 节点选择', type: 'select', proxies: ['⚡ 自动测速', ...names, 'DIRECT'] },
      { name: '⚡ 自动测速', type: 'url-test', proxies: names, url: 'https://www.gstatic.com/generate_204', interval: 300 }
    ],
    rules: [
      'GEOIP,LAN,DIRECT,no-resolve',
      'GEOIP,CN,DIRECT,no-resolve',
      'MATCH,🚀 节点选择'
    ]
  }

  return {
    sourceType: 'base64-uris',
    yamlText: serializeClashYaml(generatedDoc),
    proxiesCount: proxies.length,
    rulesCount: generatedDoc.rules.length
  }
}

function validateLocalYamlPath(filePath) {
  const raw = String(filePath || '').trim()
  if (!raw || raw.includes('\0')) {
    throw new Error('本地文件路径无效')
  }
  const target = path.resolve(raw)
  if (!YAML_EXT_RE.test(target)) {
    throw new Error('安全限制：仅允许读写 .yaml 或 .yml 配置文件')
  }
  return target
}

function readLocalFile(filePath) {
  const target = validateLocalYamlPath(filePath)
  if (!fs.existsSync(target)) {
    throw new Error(`本地文件不存在: ${target}`)
  }
  const stat = fs.statSync(target)
  if (!stat.isFile()) {
    throw new Error(`目标路径不是普通文件: ${target}`)
  }
  if (stat.size > MAX_YAML_BYTES) {
    throw new Error('文件过大，超过 10MB 限制')
  }
  return fs.readFileSync(target, 'utf8')
}

function writeLocalFile(filePath, content) {
  const target = validateLocalYamlPath(filePath)
  const text = String(content ?? '')
  if (Buffer.byteLength(text, 'utf8') > MAX_YAML_BYTES) {
    throw new Error('写入内容过大，超过 10MB 限制')
  }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text, 'utf8')
  return { ok: true, filePath: target }
}

function discoverLocalConfigs() {
  const home = os.homedir()
  const candidates = [
    path.join(home, '.config', 'mihomo', 'config.yaml'),
    path.join(home, '.config', 'clash', 'config.yaml'),
    path.join(home, 'Library', 'Application Support', 'io.github.clash-verge-rev.clash-verge-rev', 'clash-verge.yaml'),
    path.join(home, '.config', 'clash-verge', 'clash-verge.yaml')
  ]
  for (const envRoot of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
    if (!envRoot) continue
    candidates.push(
      path.join(envRoot, 'io.github.clash-verge-rev.clash-verge-rev', 'clash-verge.yaml'),
      path.join(envRoot, 'clash-verge', 'clash-verge.yaml'),
      path.join(envRoot, 'mihomo', 'config.yaml'),
      path.join(envRoot, 'clash', 'config.yaml')
    )
  }
  return Array.from(new Set(candidates)).filter((p) => fs.existsSync(p))
}

function parseControllerAddr(rawAddr) {
  const raw = String(rawAddr || '').trim()
  if (!raw) return { host: '', port: 0 }
  const idx = raw.lastIndexOf(':')
  if (idx === -1) return { host: raw, port: 0 }
  const host = raw.slice(0, idx) || '127.0.0.1'
  const port = Number(raw.slice(idx + 1))
  return {
    host,
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0
  }
}

function mapOutboundToPolicy(outbound, fallback = 'PROXY') {
  const raw = String(outbound || '').trim()
  if (!raw) return fallback
  const lower = raw.toLowerCase()
  if (lower === 'direct' || lower === 'freedom') return 'DIRECT'
  if (lower === 'block' || lower === 'blackhole' || lower === 'reject') return 'REJECT'
  return raw
}

function stripJsonComments(input) {
  let out = ''
  let inString = false
  let escape = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    const next = input[i + 1]
    if (inString) {
      out += ch
      if (escape) {
        escape = false
      } else if (ch === '\\') {
        escape = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < input.length && input[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i++
      i++
      continue
    }
    out += ch
  }
  return out
}

function parseJsonSafe(rawText) {
  const trimmed = String(rawText || '').trim()
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    try {
      return JSON.parse(stripJsonComments(trimmed))
    } catch {
      return null
    }
  }
}

function convertSingBoxToResult(serviceName, configPath, rawContent, json) {
  const outbounds = Array.isArray(json.outbounds) ? json.outbounds : []
  const inbounds = Array.isArray(json.inbounds) ? json.inbounds : []
  const route = json.route && typeof json.route === 'object' ? json.route : {}
  const finalOutbound = mapOutboundToPolicy(route.final || 'direct', 'DIRECT')
  const clashApi = json.experimental?.clash_api || {}
  const ctrl = parseControllerAddr(clashApi.external_controller || '')

  let mixedPort = 7890
  for (const ib of inbounds) {
    if (ib && typeof ib === 'object' && (ib.type === 'mixed' || ib.type === 'socks' || ib.type === 'http') && ib.listen_port) {
      mixedPort = Number(ib.listen_port) || mixedPort
      break
    }
  }

  const ruleLines = []
  const toArray = (v) => (Array.isArray(v) ? v : v !== undefined && v !== null ? [v] : [])

  for (const rule of Array.isArray(route.rules) ? route.rules : []) {
    if (!rule || typeof rule !== 'object') continue
    const policy = mapOutboundToPolicy(
      rule.action === 'reject' ? 'REJECT' : rule.outbound || (rule.action === 'hijack-dns' ? 'DIRECT' : ''),
      finalOutbound
    )
    for (const d of toArray(rule.domain_suffix)) ruleLines.push(`DOMAIN-SUFFIX,${d},${policy}`)
    for (const d of toArray(rule.domain)) ruleLines.push(`DOMAIN,${d},${policy}`)
    for (const d of toArray(rule.domain_keyword)) ruleLines.push(`DOMAIN-KEYWORD,${d},${policy}`)
    for (const cidr of toArray(rule.ip_cidr)) ruleLines.push(`IP-CIDR,${cidr},${policy},no-resolve`)
    for (const g of toArray(rule.geoip)) ruleLines.push(`GEOIP,${String(g).toUpperCase()},${policy},no-resolve`)
    for (const gs of toArray(rule.geosite)) ruleLines.push(`GEOSITE,${gs},${policy}`)
    for (const rs of toArray(rule.rule_set)) ruleLines.push(`RULE-SET,${rs},${policy}`)
    for (const p of toArray(rule.port)) ruleLines.push(`DST-PORT,${p},${policy}`)
    for (const proc of toArray(rule.process_name)) ruleLines.push(`PROCESS-NAME,${proc},${policy}`)
    if (rule.ip_is_private) ruleLines.push(`GEOIP,LAN,${policy},no-resolve`)
  }
  ruleLines.push(`MATCH,${finalOutbound}`)

  const customOutbounds = outbounds
    .filter((o) => o && typeof o === 'object' && o.tag && !['direct', 'block', 'dns'].includes(String(o.type || '').toLowerCase()))
    .map((o) => ({
      name: String(o.tag),
      type: String(o.type || 'custom'),
      server: o.server || '-',
      port: Number(o.server_port) || 443
    }))

  const groupNames = Array.from(
    new Set([
      ...customOutbounds.map((o) => o.name),
      ...ruleLines
        .map((line) => line.split(',')[2])
        .filter((p) => p && p !== 'DIRECT' && p !== 'REJECT')
    ])
  )

  const outboundTypeMap = new Map(customOutbounds.map((o) => [o.name, o.type]))

  const doc = {
    'mixed-port': mixedPort,
    mode: 'rule',
    ...(ctrl.port ? { 'external-controller': clashApi.external_controller } : {}),
    ...(clashApi.secret ? { secret: clashApi.secret } : {}),
    proxies: customOutbounds,
    'proxy-groups': (groupNames.length > 0 ? groupNames : ['PROXY']).map((name) => ({
      name,
      type: outboundTypeMap.get(name) || 'select',
      proxies: ['DIRECT']
    })),
    rules: ruleLines
  }

  return {
    found: true,
    primaryService: serviceName || 'sing-box',
    configPath: configPath || '',
    format: 'sing-box-json',
    writableAsYaml: false,
    yamlText: serializeClashYaml(doc),
    rawContent,
    proxiesCount: customOutbounds.length,
    rulesCount: ruleLines.length,
    proxyGroupsCount: doc['proxy-groups'].length,
    controllerHost: ctrl.host,
    controllerPort: ctrl.port,
    controllerSecret: String(clashApi.secret || ''),
    mixedPort,
    mode: 'rule'
  }
}

function convertXrayToResult(serviceName, configPath, rawContent, json) {
  const outbounds = Array.isArray(json.outbounds) ? json.outbounds : []
  const inbounds = Array.isArray(json.inbounds) ? json.inbounds : []
  const routing = json.routing && typeof json.routing === 'object' ? json.routing : {}

  let mixedPort = 7890
  for (const ib of inbounds) {
    if (ib && typeof ib === 'object' && (ib.protocol === 'socks' || ib.protocol === 'http') && ib.port) {
      mixedPort = Number(ib.port) || mixedPort
      break
    }
  }

  const ruleLines = []
  for (const rule of Array.isArray(routing.rules) ? routing.rules : []) {
    if (!rule || typeof rule !== 'object') continue
    const policy = mapOutboundToPolicy(rule.outboundTag || rule.balancerTag, 'PROXY')
    for (const d of Array.isArray(rule.domain) ? rule.domain : []) {
      const s = String(d || '').trim()
      if (!s) continue
      if (s.startsWith('geosite:')) ruleLines.push(`GEOSITE,${s.slice(8)},${policy}`)
      else if (s.startsWith('full:')) ruleLines.push(`DOMAIN,${s.slice(5)},${policy}`)
      else if (s.startsWith('domain:')) ruleLines.push(`DOMAIN-SUFFIX,${s.slice(7)},${policy}`)
      else if (s.startsWith('keyword:')) ruleLines.push(`DOMAIN-KEYWORD,${s.slice(8)},${policy}`)
      else if (s.startsWith('regexp:')) ruleLines.push(`DOMAIN-KEYWORD,${s.slice(7)},${policy}`)
      else ruleLines.push(`DOMAIN-SUFFIX,${s},${policy}`)
    }
    for (const ip of Array.isArray(rule.ip) ? rule.ip : []) {
      const s = String(ip || '').trim()
      if (!s) continue
      if (s.startsWith('geoip:')) {
        const cc = s.slice(6).toUpperCase()
        ruleLines.push(`GEOIP,${cc === 'PRIVATE' ? 'LAN' : cc},${policy},no-resolve`)
      } else {
        ruleLines.push(`IP-CIDR,${s.includes('/') ? s : `${s}/32`},${policy},no-resolve`)
      }
    }
    if (rule.port !== undefined) {
      ruleLines.push(`DST-PORT,${rule.port},${policy}`)
    }
  }
  const defaultOutbound = mapOutboundToPolicy(outbounds[0]?.tag, 'DIRECT')
  ruleLines.push(`MATCH,${defaultOutbound}`)

  const customOutbounds = outbounds
    .filter((o) => o && typeof o === 'object' && !['freedom', 'blackhole'].includes(String(o.protocol || '').toLowerCase()))
    .map((o, idx) => ({
      name: String(o.tag || `${o.protocol || 'outbound'}-${idx + 1}`),
      type: String(o.protocol || 'xray'),
      server: o.settings?.vnext?.[0]?.address || o.settings?.servers?.[0]?.address || '-',
      port: Number(o.settings?.vnext?.[0]?.port || o.settings?.servers?.[0]?.port) || 443
    }))

  const groupNames = Array.from(
    new Set([
      ...customOutbounds.map((o) => o.name),
      ...ruleLines
        .map((line) => line.split(',')[2])
        .filter((p) => p && p !== 'DIRECT' && p !== 'REJECT')
    ])
  )

  const xrayOutboundTypeMap = new Map(customOutbounds.map((o) => [o.name, o.type]))

  const doc = {
    'mixed-port': mixedPort,
    mode: 'rule',
    proxies: customOutbounds,
    'proxy-groups': (groupNames.length > 0 ? groupNames : ['PROXY']).map((name) => ({
      name,
      type: xrayOutboundTypeMap.get(name) || 'select',
      proxies: ['DIRECT']
    })),
    rules: ruleLines
  }

  return {
    found: true,
    primaryService: serviceName || 'xray',
    configPath: configPath || '',
    format: 'xray-json',
    writableAsYaml: false,
    yamlText: serializeClashYaml(doc),
    rawContent,
    proxiesCount: customOutbounds.length,
    rulesCount: ruleLines.length,
    proxyGroupsCount: doc['proxy-groups'].length,
    controllerHost: '',
    controllerPort: 0,
    controllerSecret: '',
    mixedPort,
    mode: 'rule'
  }
}

function parseRemoteProxyConfig({ serviceName = '', configPath = '', rawContent = '' }) {
  const raw = String(rawContent || '')
  const trimmed = raw.trim()
  if (!trimmed) {
    return {
      found: Boolean(serviceName),
      primaryService: serviceName,
      configPath,
      format: 'other',
      writableAsYaml: false,
      yamlText: '',
      rawContent: raw,
      proxiesCount: 0,
      rulesCount: 0,
      proxyGroupsCount: 0,
      controllerHost: '',
      controllerPort: 0,
      controllerSecret: '',
      mixedPort: 0,
      mode: ''
    }
  }

  const json = parseJsonSafe(trimmed)
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    const looksSingBox =
      serviceName === 'sing-box' ||
      Boolean(json.route) ||
      Boolean(json.experimental?.clash_api) ||
      (Array.isArray(json.inbounds) && json.inbounds.some((i) => i && i.listen_port !== undefined)) ||
      (Array.isArray(json.outbounds) && json.outbounds.some((o) => o && (o.server_port !== undefined || o.type === 'direct')))
    if (looksSingBox && !json.routing) {
      return convertSingBoxToResult(serviceName || 'sing-box', configPath, raw, json)
    }

    const looksXray =
      serviceName === 'xray' ||
      serviceName === 'v2ray' ||
      Boolean(json.routing) ||
      /xray|v2ray|x-ui/i.test(configPath || '') ||
      (Array.isArray(json.outbounds) && Array.isArray(json.inbounds))
    if (looksXray) {
      return convertXrayToResult(serviceName || 'xray', configPath, raw, json)
    }
  }

  const isClashService = ['mihomo', 'clash', 'clash-meta'].includes(serviceName) || /\.ya?ml$/i.test(configPath || '')
  if (isClashService || (!trimmed.startsWith('{') && (/^rules:/m.test(raw) || /^proxies:/m.test(raw) || /^external-controller:/m.test(raw)))) {
    try {
      const loaded = yaml.load(raw)
      if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
        const hasClashKeys =
          Array.isArray(loaded.proxies) ||
          Array.isArray(loaded['proxy-groups']) ||
          Array.isArray(loaded.rules) ||
          loaded['external-controller'] !== undefined ||
          loaded['mixed-port'] !== undefined
        if (hasClashKeys && !loaded.listen && !loaded.auth) {
          const parsed = parseClashYaml(raw)
          const ctrl = parseControllerAddr(parsed.general.externalController)
          return {
            found: true,
            primaryService: serviceName || 'mihomo',
            configPath,
            format: 'clash-yaml',
            writableAsYaml: true,
            yamlText: raw,
            rawContent: raw,
            proxiesCount: parsed.proxies.length,
            rulesCount: parsed.parsedRules.length,
            proxyGroupsCount: parsed.proxyGroups.length,
            controllerHost: ctrl.host,
            controllerPort: ctrl.port,
            controllerSecret: parsed.general.secret || '',
            mixedPort: parsed.general.port || 7890,
            mode: parsed.general.mode || 'rule'
          }
        }
      }
    } catch {
      // fall through as generic non-clash config
    }
  }

  return {
    found: true,
    primaryService: serviceName || 'proxy',
    configPath,
    format: 'other',
    writableAsYaml: false,
    yamlText: '',
    rawContent: raw,
    proxiesCount: 0,
    rulesCount: 0,
    proxyGroupsCount: 0,
    controllerHost: '',
    controllerPort: 0,
    controllerSecret: '',
    mixedPort: 0,
    mode: ''
  }
}

module.exports = {
  RULE_PRESETS,
  parseRuleLine,
  formatRuleLine,
  parseClashYaml,
  serializeClashYaml,
  updateRulesInYaml,
  parseShareUri,
  addProxyToYaml,
  parseRemoteProxyConfig,
  fetchSubscription,
  readLocalFile,
  writeLocalFile,
  discoverLocalConfigs
}
