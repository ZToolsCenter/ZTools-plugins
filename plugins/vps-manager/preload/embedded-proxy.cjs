const net = require('node:net')
const { Client } = require('ssh2')
const sshClient = require('./ssh-client.cjs')
const configStore = require('./config-store.cjs')
const systemProxy = require('./system-proxy.cjs')
const httpClient = require('./http-client.cjs')
const { createNativeCoreManager } = require('./native-core.cjs')

const MAX_HEADER_BYTES = 16 * 1024
const HANDSHAKE_TIMEOUT_MS = 10000
const DIAL_TIMEOUT_MS = 12000
const DEFAULT_SSH_SLOW_MS = 450
const MONITOR_INTERVAL_MS = 25000

const CN_DOMAIN_HINTS = [
  'baidu.com',
  'qq.com',
  'weixin.qq.com',
  'wechat.com',
  'taobao.com',
  'tmall.com',
  'jd.com',
  'bilibili.com',
  'hdslb.com',
  'aliyun.com',
  'alicdn.com',
  '163.com',
  '126.com',
  'weibo.com',
  'zhihu.com',
  'douyin.com',
  'bytedance.com',
  'meituan.com',
  'alipay.com',
  'feishu.cn',
  'dingtalk.com',
  'xiaohongshu.com',
  'mi.com',
  'xiaomi.com',
  'huawei.com',
  'ipip.net',
  'cip.cc',
  'ip.cn',
  'ip138.com',
  'douban.com',
  'csdn.net',
  'gitee.com',
  'juejin.cn',
  '1688.com',
  'pinduoduo.com',
  'iqiyi.com',
  'youku.com',
  'kuaishou.com',
  'netease.com',
  'sohu.com',
  'ctrip.com',
  'amap.com',
  'baidubce.com',
  'gtimg.com',
  'bdstatic.com'
]

function normalizeHost(host) {
  return String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
}

function isLoopbackHost(host) {
  const h = normalizeHost(host)
  if (!h) return true
  if (h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1' || h.endsWith('.local')) {
    return true
  }
  return /^127\./.test(h)
}

function isPrivateOrLoopbackHost(host) {
  const h = normalizeHost(host)
  if (isLoopbackHost(h)) return true
  if (
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^fe80:/i.test(h) ||
    /^fc00:/i.test(h) ||
    /^fd[0-9a-f]{2}:/i.test(h)
  ) {
    return true
  }
  return false
}

function ipv4ToInt(ip) {
  const parts = String(ip || '').trim().split('.')
  if (parts.length !== 4) return null
  let num = 0
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    const octet = Number(part)
    if (octet < 0 || octet > 255) return null
    num = ((num << 8) | octet) >>> 0
  }
  return num
}

function matchIpv4Cidr(ip, cidr) {
  const [netStr, prefixStr] = String(cidr || '').split('/')
  const ipNum = ipv4ToInt(ip)
  const netNum = ipv4ToInt(netStr)
  if (ipNum === null || netNum === null) return false
  const prefix = prefixStr === undefined ? 32 : Number(prefixStr)
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false
  if (prefix === 0) return true
  const mask = (~((1 << (32 - prefix)) - 1)) >>> 0
  return (ipNum & mask) === (netNum & mask)
}

function isCnHost(host) {
  const h = normalizeHost(host)
  if (!h) return false
  if (h === 'cn' || h.endsWith('.cn')) return true
  return CN_DOMAIN_HINTS.some((domain) => h === domain || h.endsWith(`.${domain}`))
}

function policyToAction(policy) {
  const raw = String(policy || '').trim()
  const upper = raw.toUpperCase()
  if (!raw || upper === 'DIRECT' || raw.includes('直连')) {
    return 'DIRECT'
  }
  if (upper === 'REJECT' || upper === 'BLOCK' || raw.includes('拦截') || raw.includes('广告')) {
    return 'REJECT'
  }
  return 'PROXY'
}

function compileLocalRoutingRules(yamlText, options = {}) {
  const raw = String(yamlText || '').trim()
  if (!raw) {
    return { rules: [], adapted: false, adaptReason: '' }
  }
  try {
    const parsed = configStore.parseClashYaml(raw)
    const rawRules = (parsed.parsedRules || [])
      .filter((r) => r && r.enabled)
      .map((r) => {
        const type = String(r.type || 'DOMAIN-SUFFIX').toUpperCase()
        const value = String(r.value || '').trim()
        const policy = String(r.policy || 'DIRECT').trim() || 'DIRECT'
        return {
          type,
          value,
          valueLower: value.toLowerCase(),
          policy,
          action: policyToAction(policy),
          raw: `${type}${value ? `,${value}` : ''},${policy}`
        }
      })

    const sourceKind = String(options.sourceKind || '').toLowerCase()
    const sourceFormat = String(options.sourceFormat || '').toLowerCase()

    // Server-side sing-box / Xray JSON rules describe outbound routing on the VPS itself
    // (where `direct` means VPS WAN egress and geoip:cn -> block is anti-abuse).
    // Running them verbatim on the user's laptop would leak all traffic directly via the local/soft-router gateway.
    if (sourceFormat === 'sing-box-json' || sourceFormat === 'xray-json') {
      const preservedRejects = rawRules.filter(
        (r) => ['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD'].includes(r.type) && r.action === 'REJECT'
      )
      const adaptedRules = [
        ...preservedRejects,
        {
          type: 'GEOIP',
          value: 'LAN',
          valueLower: 'lan',
          policy: 'DIRECT',
          action: 'DIRECT',
          raw: 'GEOIP,LAN,DIRECT (客户端适配)'
        },
        {
          type: 'GEOIP',
          value: 'CN',
          valueLower: 'cn',
          policy: 'DIRECT',
          action: 'DIRECT',
          raw: 'GEOIP,CN,DIRECT (客户端适配)'
        },
        {
          type: 'MATCH',
          value: '',
          valueLower: '',
          policy: 'PROXY',
          action: 'PROXY',
          raw: 'MATCH,PROXY (客户端适配)'
        }
      ]
      return {
        rules: adaptedRules,
        adapted: true,
        adaptReason:
          '检测到服务端 sing-box / Xray 配置，已自动适配为「国内/局域网直连，海外走 VPS」客户端分流（避免流量漏回本机/软路由）'
      }
    }

    const filteredRules =
      sourceKind === 'vps'
        ? rawRules.filter((r) => {
            if (r.action !== 'REJECT') return true
            if (r.type === 'GEOIP' && (r.value.toUpperCase() === 'CN' || r.value.toUpperCase() === 'LAN' || r.value.toUpperCase() === 'PRIVATE')) {
              return false
            }
            if (r.type === 'GEOSITE' && (r.valueLower === 'cn' || r.valueLower === 'geolocation-cn')) {
              return false
            }
            return true
          })
        : rawRules

    const hasDirectCatchAll = filteredRules.some(
      (r) => (r.type === 'MATCH' || r.type === 'FINAL') && r.action === 'DIRECT'
    )

    if (hasDirectCatchAll) {
      const hasExplicitCnDirect = filteredRules.some(
        (r) =>
          ((r.type === 'GEOIP' && r.value.toUpperCase() === 'CN') ||
            (r.type === 'GEOSITE' && (r.valueLower === 'cn' || r.valueLower === 'geolocation-cn'))) &&
          r.action === 'DIRECT'
      )

      const rewrittenRules = []
      let insertedCn = false
      for (const r of filteredRules) {
        const isCatchAll = r.type === 'MATCH' || r.type === 'FINAL'
        if (isCatchAll && !hasExplicitCnDirect && !insertedCn) {
          rewrittenRules.push({
            type: 'GEOIP',
            value: 'CN',
            valueLower: 'cn',
            policy: 'DIRECT',
            action: 'DIRECT',
            raw: 'GEOIP,CN,DIRECT (客户端适配)'
          })
          insertedCn = true
        }
        if (isCatchAll && r.action === 'DIRECT') {
          rewrittenRules.push({
            ...r,
            policy: 'PROXY',
            action: 'PROXY',
            raw: 'MATCH,PROXY (已适配本地分流)'
          })
        } else {
          rewrittenRules.push(r)
        }
      }

      return {
        rules: rewrittenRules,
        adapted: true,
        adaptReason:
          sourceKind === 'vps'
            ? '检测到服务器侧默认直连规则 (MATCH,DIRECT)，已自动转为「国内直连、海外走 VPS」避免漏回本机/软路由'
            : '检测到规则末尾为默认直连 (MATCH,DIRECT)，内置引擎已自动转为「国内直连、海外走 VPS」避免海外流量漏回本机/软路由'
      }
    }

    return {
      rules: filteredRules,
      adapted: false,
      adaptReason: ''
    }
  } catch {
    return { rules: [], adapted: false, adaptReason: '' }
  }
}

function compileRulesFromYaml(yamlText, options = {}) {
  return compileLocalRoutingRules(yamlText, options).rules
}

function matchDstPort(port, ruleValue) {
  const portNum = Number(port)
  if (!Number.isInteger(portNum) || portNum <= 0) return false
  for (const token of String(ruleValue || '').split(/[\/,]/)) {
    const clean = token.trim()
    if (!clean) continue
    if (clean.includes('-')) {
      const [startStr, endStr] = clean.split('-')
      const start = Number(startStr)
      const end = Number(endStr)
      if (Number.isInteger(start) && Number.isInteger(end) && portNum >= start && portNum <= end) {
        return true
      }
    } else if (Number(clean) === portNum) {
      return true
    }
  }
  return false
}

function matchRoutingRule(host, port, mode = 'rule', compiledRules = []) {
  const cleanHost = normalizeHost(host)
  const cleanMode = String(mode || 'rule').toLowerCase()

  if (isLoopbackHost(cleanHost)) {
    return { action: 'DIRECT', policy: 'DIRECT', rule: 'BUILTIN:LOOPBACK' }
  }
  if (cleanMode === 'direct') {
    return { action: 'DIRECT', policy: 'DIRECT', rule: 'MODE:DIRECT' }
  }
  if (cleanMode === 'global') {
    return { action: 'PROXY', policy: 'GLOBAL', rule: 'MODE:GLOBAL' }
  }

  if (isPrivateOrLoopbackHost(cleanHost)) {
    return { action: 'DIRECT', policy: 'DIRECT', rule: 'BUILTIN:LAN' }
  }

  for (const rule of compiledRules || []) {
    let matched = false
    switch (rule.type) {
      case 'DOMAIN':
        matched = cleanHost === rule.valueLower
        break
      case 'DOMAIN-SUFFIX':
        matched = cleanHost === rule.valueLower || cleanHost.endsWith(`.${rule.valueLower}`)
        break
      case 'DOMAIN-KEYWORD':
        matched = Boolean(rule.valueLower) && cleanHost.includes(rule.valueLower)
        break
      case 'DST-PORT':
        matched = matchDstPort(port, rule.value)
        break
      case 'IP-CIDR':
        matched = net.isIPv4(cleanHost) && matchIpv4Cidr(cleanHost, rule.value)
        break
      case 'GEOIP': {
        const cc = rule.value.toUpperCase()
        if (cc === 'LAN' || cc === 'PRIVATE') matched = isPrivateOrLoopbackHost(cleanHost)
        else if (cc === 'CN') matched = isCnHost(cleanHost)
        break
      }
      case 'GEOSITE': {
        const gs = rule.valueLower
        if (gs === 'cn' || gs === 'geolocation-cn') matched = isCnHost(cleanHost)
        break
      }
      case 'MATCH':
      case 'FINAL':
        matched = true
        break
      default:
        break
    }

    if (matched) {
      return {
        action: rule.action,
        policy: rule.policy,
        rule: rule.raw
      }
    }
  }

  if (isCnHost(cleanHost)) {
    return { action: 'DIRECT', policy: 'DIRECT', rule: 'FALLBACK:CN' }
  }
  return { action: 'PROXY', policy: 'PROXY', rule: 'FALLBACK:PROXY' }
}

function parseAuthority(rawTarget, defaultPort = 443) {
  const target = String(rawTarget || '').trim()
  if (target.startsWith('[')) {
    const closeIdx = target.indexOf(']')
    if (closeIdx > 1) {
      const host = target.slice(1, closeIdx)
      const rest = target.slice(closeIdx + 1)
      const port = rest.startsWith(':') ? Number(rest.slice(1)) || defaultPort : defaultPort
      return { host, port }
    }
  }
  const lastColon = target.lastIndexOf(':')
  if (lastColon > 0 && target.indexOf(':') === lastColon) {
    const host = target.slice(0, lastColon)
    const port = Number(target.slice(lastColon + 1)) || defaultPort
    return { host, port }
  }
  return { host: target, port: defaultPort }
}

function formatIpv6(buf) {
  const groups = []
  for (let i = 0; i < 16; i += 2) {
    groups.push(buf.readUInt16BE(i).toString(16))
  }
  return groups.join(':')
}

function createSocketReader(socket, firstChunk) {
  let buffer = Buffer.isBuffer(firstChunk) ? firstChunk : Buffer.from(firstChunk)
  let ended = false
  let failureErr = null
  let pendingWaiter = null

  const notifyWaiter = () => {
    if (!pendingWaiter) return
    const { minBytes, resolve, reject, timer } = pendingWaiter
    if (failureErr) {
      pendingWaiter = null
      clearTimeout(timer)
      reject(failureErr)
      return
    }
    if (buffer.length >= minBytes) {
      pendingWaiter = null
      clearTimeout(timer)
      resolve()
      return
    }
    if (ended) {
      pendingWaiter = null
      clearTimeout(timer)
      reject(new Error('客户端提前关闭连接'))
    }
  }

  const onData = (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
    notifyWaiter()
  }
  const onEnd = () => {
    ended = true
    notifyWaiter()
  }
  const onError = (err) => {
    failureErr = err
    notifyWaiter()
  }

  socket.on('data', onData)
  socket.on('end', onEnd)
  socket.on('error', onError)

  return {
    async readExact(n) {
      if (buffer.length < n) {
        if (failureErr) throw failureErr
        if (ended) throw new Error('连接已关闭，读取握手数据不足')
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pendingWaiter = null
            reject(new Error('代理握手超时'))
          }, HANDSHAKE_TIMEOUT_MS)
          pendingWaiter = { minBytes: n, resolve, reject, timer }
        })
      }
      const out = buffer.subarray(0, n)
      buffer = buffer.subarray(n)
      return out
    },
    async readUntilDelimiter(delimiterBuf, maxBytes = MAX_HEADER_BYTES) {
      while (true) {
        const idx = buffer.indexOf(delimiterBuf)
        if (idx >= 0) {
          const head = buffer.subarray(0, idx)
          buffer = buffer.subarray(idx + delimiterBuf.length)
          return head
        }
        if (buffer.length > maxBytes) {
          throw new Error('HTTP 代理请求头过大')
        }
        if (failureErr) throw failureErr
        if (ended) throw new Error('HTTP 请求头不完整')
        const targetLen = buffer.length + 1
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pendingWaiter = null
            reject(new Error('HTTP 请求头接收超时'))
          }, HANDSHAKE_TIMEOUT_MS)
          pendingWaiter = { minBytes: targetLen, resolve, reject, timer }
        })
      }
    },
    detach() {
      if (pendingWaiter) {
        clearTimeout(pendingWaiter.timer)
        pendingWaiter = null
      }
      socket.removeListener('data', onData)
      socket.removeListener('end', onEnd)
      socket.removeListener('error', onError)
      const rest = buffer
      buffer = Buffer.alloc(0)
      return rest
    }
  }
}

function createEmbeddedProxyController(deps = {}) {
  const sysProxyApi = deps.systemProxy || systemProxy
  const buildConfigFn = deps.buildConnectConfig || sshClient.buildConnectConfig
  const ClientCtor = deps.Client || Client
  const nativeCore = deps.nativeCore || createNativeCoreManager()
  const sshSlowThresholdMs = Number(deps.sshSlowThresholdMs) > 0 ? Number(deps.sshSlowThresholdMs) : DEFAULT_SSH_SLOW_MS
  const customProbeFn = typeof deps.probeTransport === 'function' ? deps.probeTransport : null

  let server = null
  let boundPort = 0
  let running = false
  let mode = 'rule'
  let profile = null
  let compiledRules = []
  let ruleAdapted = false
  let ruleAdaptReason = ''
  let customUpstreamDialer = null
  let sshConn = null
  let sshConnectingPromise = null
  let managedSystemProxy = false
  let systemProxyWarning = ''
  let lastError = ''
  let startedAt = ''
  let uploadTotal = 0
  let downloadTotal = 0
  let nextConnId = 1

  let transportPolicy = 'auto'
  let activeTransport = 'ssh'
  let nativeProxyNode = null
  let sshLatencyMs = null
  let nativeLatencyMs = null
  let switchReason = ''
  let sshFailStreak = 0
  let nativeFailStreak = 0
  let switchPromise = null
  let monitorTimer = null

  const activeConnections = new Map()

  function getStatus() {
    const coreStatus = nativeCore.getStatus()
    const currentPort = running ? boundPort : 0
    return {
      running,
      mode,
      port: currentPort,
      host: '127.0.0.1',
      profileId: profile?.id || '',
      profileName: profile?.name || '',
      profileHost: profile?.host || '',
      rulesCount: compiledRules.length,
      ruleAdapted,
      ruleAdaptReason,
      activeConnections: activeConnections.size,
      uploadTotal,
      downloadTotal,
      managedSystemProxy,
      systemProxyWarning,
      lastError,
      startedAt,
      transportPolicy,
      activeTransport,
      nativeCoreState: coreStatus.state,
      nativeNodeName: String(nativeProxyNode?.name || coreStatus.activeNodeName || ''),
      nativeProtocol: String(nativeProxyNode?.type || coreStatus.activeProtocol || ''),
      sshLatencyMs,
      nativeLatencyMs,
      switchReason,
      fallbackEnv: sysProxyApi.buildProxyEnvSnippet
        ? sysProxyApi.buildProxyEnvSnippet('127.0.0.1', currentPort || 7890, process.platform)
        : ''
    }
  }

  function getConnections() {
    return Array.from(activeConnections.values()).map((c) => ({
      id: c.id,
      host: c.host,
      port: c.port,
      protocol: c.protocol,
      action: c.action,
      policy: c.policy,
      rule: c.rule,
      upload: c.upload,
      download: c.download,
      startedAt: c.startedAt
    }))
  }

  function closeConnection(id) {
    const entry = activeConnections.get(String(id || ''))
    if (!entry) return false
    try {
      entry.clientSocket.destroy()
    } catch {}
    try {
      entry.upstreamSocket?.destroy()
    } catch {}
    activeConnections.delete(entry.id)
    return true
  }

  function closeAllConnections() {
    let closed = 0
    for (const id of Array.from(activeConnections.keys())) {
      if (closeConnection(id)) closed++
    }
    return closed
  }

  async function ensureSshReady() {
    if (customUpstreamDialer) return null
    if (!profile) throw new Error('未选择代理目标 VPS 服务器')
    if (sshConn && sshConn._vpsMgrReady) {
      return sshConn
    }
    if (sshConnectingPromise) {
      return sshConnectingPromise
    }

    const connectConfig = buildConfigFn(profile)
    sshConnectingPromise = new Promise((resolve, reject) => {
      const conn = new ClientCtor()
      let settled = false

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        sshConnectingPromise = null
        try {
          conn.end()
        } catch {}
        reject(new Error(`SSH 内置代理连接超时 (${connectConfig.host}:${connectConfig.port})`))
      }, 15000)

      conn.on('ready', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        conn._vpsMgrReady = true
        sshConn = conn
        sshConnectingPromise = null
        resolve(conn)
      })

      conn.on('error', (err) => {
        conn._vpsMgrReady = false
        lastError = err.message
        if (!settled) {
          settled = true
          clearTimeout(timer)
          sshConnectingPromise = null
          reject(new Error(`SSH 内置代理连接失败 (${connectConfig.host}:${connectConfig.port}): ${err.message}`))
        } else if (sshConn === conn) {
          sshConn = null
        }
      })

      conn.on('close', () => {
        conn._vpsMgrReady = false
        if (sshConn === conn) sshConn = null
        if (!settled) {
          settled = true
          clearTimeout(timer)
          sshConnectingPromise = null
          reject(new Error(`SSH 内置代理连接已关闭 (${connectConfig.host}:${connectConfig.port})`))
        }
      })

      conn.connect({
        ...connectConfig,
        keepaliveInterval: 15000,
        keepaliveCountMax: 3
      })
    })

    return sshConnectingPromise
  }

  async function dialViaSsh(dstHost, dstPort) {
    if (customUpstreamDialer) {
      return customUpstreamDialer(dstHost, dstPort)
    }

    const conn = await ensureSshReady()
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(`SSH 转发超时 (${dstHost}:${dstPort})`))
      }, DIAL_TIMEOUT_MS)

      conn.forwardOut('127.0.0.1', 0, dstHost, dstPort, (err, stream) => {
        if (settled) {
          if (stream) {
            try {
              stream.destroy()
            } catch {}
          }
          return
        }
        settled = true
        clearTimeout(timer)
        if (err) {
          reject(err)
          return
        }
        resolve(stream)
      })
    })
  }

  async function switchToNative(reason = '') {
    if (!nativeProxyNode) {
      throw new Error('当前 VPS 尚未绑定原生高速节点（VLESS / Hysteria2 / SS），请先一键部署或粘贴分享链接')
    }
    if (switchPromise) return switchPromise

    switchPromise = (async () => {
      try {
        const proxyUrlForDownload = running && boundPort > 0 ? `http://127.0.0.1:${boundPort}` : ''
        await nativeCore.start({
          proxyObj: nativeProxyNode,
          proxyUrlForDownload
        })
        activeTransport = 'native'
        nativeFailStreak = 0
        switchReason = reason || '已切换至原生高速协议'
        return getStatus()
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        lastError = msg
        switchReason = `原生高速通道启用失败 (${msg})，保持 SSH 通道`
        activeTransport = 'ssh'
        throw err
      } finally {
        switchPromise = null
      }
    })()

    return switchPromise
  }

  async function dialUpstream(action, dstHost, dstPort) {
    if (action === 'DIRECT') {
      return new Promise((resolve, reject) => {
        const sock = net.createConnection({ host: dstHost, port: dstPort })
        let settled = false
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          sock.destroy()
          reject(new Error(`直连超时 (${dstHost}:${dstPort})`))
        }, DIAL_TIMEOUT_MS)

        sock.once('connect', () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(sock)
        })
        sock.once('error', (err) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          reject(err)
        })
      })
    }

    if (activeTransport === 'native' && nativeCore.getStatus().running) {
      try {
        const stream = await nativeCore.dialViaHttpConnect(dstHost, dstPort, DIAL_TIMEOUT_MS)
        nativeFailStreak = 0
        return stream
      } catch (err) {
        nativeFailStreak += 1
        if (nativeFailStreak >= 2 && (profile?.host || customUpstreamDialer)) {
          activeTransport = 'ssh'
          switchReason = '原生高速通道异常，已无感切回 SSH 通道'
        }
        if (profile?.host || customUpstreamDialer) {
          return dialViaSsh(dstHost, dstPort)
        }
        throw err
      }
    }

    try {
      const stream = await dialViaSsh(dstHost, dstPort)
      sshFailStreak = 0
      return stream
    } catch (err) {
      sshFailStreak += 1
      if (transportPolicy === 'auto' && sshFailStreak >= 2 && nativeProxyNode && !switchPromise) {
        void switchToNative('SSH 通道连续受阻，已自动切换原生高速协议').catch(() => {})
      }
      throw err
    }
  }

  function bridgeSockets(meta, clientSocket, upstreamSocket, leftover) {
    const id = String(nextConnId++)
    const entry = {
      id,
      host: meta.host,
      port: meta.port,
      protocol: meta.protocol,
      action: meta.action,
      policy: meta.policy,
      rule: meta.rule,
      upload: 0,
      download: 0,
      startedAt: new Date().toISOString(),
      clientSocket,
      upstreamSocket
    }
    activeConnections.set(id, entry)

    let closed = false
    const cleanup = () => {
      if (closed) return
      closed = true
      activeConnections.delete(id)
      if (!clientSocket.destroyed) {
        try {
          clientSocket.destroy()
        } catch {}
      }
      if (!upstreamSocket.destroyed) {
        try {
          upstreamSocket.destroy()
        } catch {}
      }
    }

    clientSocket.on('data', (chunk) => {
      uploadTotal += chunk.length
      entry.upload += chunk.length
      if (!upstreamSocket.destroyed) {
        upstreamSocket.write(chunk)
      }
    })
    upstreamSocket.on('data', (chunk) => {
      downloadTotal += chunk.length
      entry.download += chunk.length
      if (!clientSocket.destroyed) {
        clientSocket.write(chunk)
      }
    })

    clientSocket.on('end', () => {
      try {
        upstreamSocket.end()
      } catch {}
    })
    upstreamSocket.on('end', () => {
      try {
        clientSocket.end()
      } catch {}
    })

    clientSocket.on('error', cleanup)
    upstreamSocket.on('error', cleanup)
    clientSocket.on('close', cleanup)
    upstreamSocket.on('close', cleanup)

    if (leftover && leftover.length > 0 && !upstreamSocket.destroyed) {
      uploadTotal += leftover.length
      entry.upload += leftover.length
      upstreamSocket.write(leftover)
    }
  }

  async function handleSocks5Client(clientSocket, firstChunk) {
    const reader = createSocketReader(clientSocket, firstChunk)
    try {
      const greetingHead = await reader.readExact(2)
      const nmethods = greetingHead[1]
      if (nmethods > 0) await reader.readExact(nmethods)
      clientSocket.write(Buffer.from([0x05, 0x00]))

      const reqHead = await reader.readExact(4)
      const ver = reqHead[0]
      const cmd = reqHead[1]
      const atyp = reqHead[3]
      if (ver !== 0x05 || cmd !== 0x01) {
        reader.detach()
        clientSocket.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        return
      }

      let dstHost = ''
      if (atyp === 0x01) {
        const addr = await reader.readExact(4)
        dstHost = `${addr[0]}.${addr[1]}.${addr[2]}.${addr[3]}`
      } else if (atyp === 0x03) {
        const lenBuf = await reader.readExact(1)
        const hostBuf = await reader.readExact(lenBuf[0])
        dstHost = hostBuf.toString('utf8')
      } else if (atyp === 0x04) {
        const addr6 = await reader.readExact(16)
        dstHost = formatIpv6(addr6)
      } else {
        reader.detach()
        clientSocket.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        return
      }

      const portBuf = await reader.readExact(2)
      const dstPort = portBuf.readUInt16BE(0)
      const leftover = reader.detach()

      const match = matchRoutingRule(dstHost, dstPort, mode, compiledRules)
      if (match.action === 'REJECT') {
        clientSocket.end(Buffer.from([0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        return
      }

      const upstream = await dialUpstream(match.action, dstHost, dstPort)
      if (clientSocket.destroyed) {
        upstream.destroy()
        return
      }

      clientSocket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
      bridgeSockets(
        {
          host: dstHost,
          port: dstPort,
          protocol: 'SOCKS5',
          ...match
        },
        clientSocket,
        upstream,
        leftover
      )
    } catch {
      reader.detach()
      if (!clientSocket.destroyed) {
        try {
          clientSocket.end(Buffer.from([0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        } catch {}
        clientSocket.destroy()
      }
    }
  }

  async function handleHttpClient(clientSocket, firstChunk) {
    const reader = createSocketReader(clientSocket, firstChunk)
    try {
      const headBuf = await reader.readUntilDelimiter(Buffer.from('\r\n\r\n'))
      const leftover = reader.detach()
      const headText = headBuf.toString('utf8')
      const lines = headText.split('\r\n')
      const reqLine = lines[0] || ''
      const matchReq = /^([A-Z]+)\s+(\S+)\s+(HTTP\/\d\.\d)$/i.exec(reqLine.trim())
      if (!matchReq) {
        clientSocket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
        return
      }

      const method = matchReq[1].toUpperCase()
      const target = matchReq[2]
      const httpVer = matchReq[3]

      if (method === 'CONNECT') {
        const { host, port } = parseAuthority(target, 443)
        const match = matchRoutingRule(host, port, mode, compiledRules)
        if (match.action === 'REJECT') {
          clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
          return
        }
        const upstream = await dialUpstream(match.action, host, port)
        if (clientSocket.destroyed) {
          upstream.destroy()
          return
        }
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        bridgeSockets(
          {
            host,
            port,
            protocol: 'HTTPS',
            ...match
          },
          clientSocket,
          upstream,
          leftover
        )
        return
      }

      // Plain HTTP proxy request
      let hostHeader = ''
      const filteredHeaders = []
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i]
        if (!line) continue
        const colonIdx = line.indexOf(':')
        if (colonIdx <= 0) continue
        const key = line.slice(0, colonIdx).trim()
        const lowerKey = key.toLowerCase()
        if (lowerKey === 'host') hostHeader = line.slice(colonIdx + 1).trim()
        if (lowerKey === 'proxy-connection' || lowerKey === 'connection') continue
        filteredHeaders.push(`${key}: ${line.slice(colonIdx + 1).trim()}`)
      }

      const parsedUrl = /^https?:\/\//i.test(target)
        ? new URL(target)
        : new URL(`http://${hostHeader || 'localhost'}${target.startsWith('/') ? target : `/${target}`}`)

      const dstHost = parsedUrl.hostname
      const dstPort = Number(parsedUrl.port) || (parsedUrl.protocol === 'https:' ? 443 : 80)
      const match = matchRoutingRule(dstHost, dstPort, mode, compiledRules)
      if (match.action === 'REJECT') {
        clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return
      }

      const upstream = await dialUpstream(match.action, dstHost, dstPort)
      if (clientSocket.destroyed) {
        upstream.destroy()
        return
      }

      const originPath = `${parsedUrl.pathname}${parsedUrl.search}`
      if (!hostHeader) {
        filteredHeaders.unshift(`Host: ${parsedUrl.host}`)
      }
      filteredHeaders.push('Connection: close')
      const rewrittenHead = `${method} ${originPath} ${httpVer}\r\n${filteredHeaders.join('\r\n')}\r\n\r\n`
      const combinedInitial = Buffer.concat([Buffer.from(rewrittenHead, 'utf8'), leftover])

      bridgeSockets(
        {
          host: dstHost,
          port: dstPort,
          protocol: 'HTTP',
          ...match
        },
        clientSocket,
        upstream,
        combinedInitial
      )
    } catch (err) {
      reader.detach()
      lastError = err instanceof Error ? err.message : String(err)
      if (!clientSocket.destroyed) {
        try {
          clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
        } catch {}
        clientSocket.destroy()
      }
    }
  }

  function handleIncomingSocket(clientSocket) {
    clientSocket.on('error', () => {
      // suppress uncaught client reset errors
    })
    clientSocket.once('data', (firstChunk) => {
      if (!running || !firstChunk || firstChunk.length === 0) {
        clientSocket.destroy()
        return
      }
      if (firstChunk[0] === 0x05) {
        void handleSocks5Client(clientSocket, firstChunk)
      } else {
        void handleHttpClient(clientSocket, firstChunk)
      }
    })
  }

  function restoreSystemProxyBestEffort() {
    if (!managedSystemProxy) return
    managedSystemProxy = false
    try {
      sysProxyApi.setSystemProxy({ enabled: false })
    } catch {
      // ignore cleanup failures on shutdown
    }
  }

  async function probeLatencyFor(targetTransport) {
    if (customProbeFn) {
      return customProbeFn({
        transport: targetTransport,
        port: boundPort,
        nativePort: nativeCore.getStatus().port,
        profile
      })
    }
    const targetPort = targetTransport === 'native' ? nativeCore.getStatus().port : boundPort
    if (!targetPort) throw new Error('探测端口未就绪')
    const started = Date.now()
    const res = await httpClient.request('https://www.cloudflare.com/cdn-cgi/trace', {
      timeoutMs: 4000,
      proxyUrl: `http://127.0.0.1:${targetPort}`
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return Math.max(1, Date.now() - started)
  }

  async function evaluateAndOptimizeTransport() {
    if (!running || mode === 'direct') return getStatus()

    if (activeTransport === 'ssh') {
      try {
        const ms = await probeLatencyFor('ssh')
        sshLatencyMs = ms
        sshFailStreak = 0
        if (transportPolicy === 'auto' && nativeProxyNode && ms > sshSlowThresholdMs) {
          await switchToNative(`检测到 SSH 延迟较高 (${ms}ms > ${sshSlowThresholdMs}ms)，已自动无感切换至原生高速协议`)
          try {
            nativeLatencyMs = await probeLatencyFor('native')
          } catch {}
        }
      } catch (err) {
        sshFailStreak += 1
        if (transportPolicy === 'auto' && nativeProxyNode) {
          await switchToNative(`SSH 通道受限 (${err instanceof Error ? err.message : '不可用'})，已自动无感切换至原生高速协议`)
        }
      }
      return getStatus()
    }

    try {
      const ms = await probeLatencyFor('native')
      nativeLatencyMs = ms
      nativeFailStreak = 0
    } catch {
      nativeFailStreak += 1
      if (nativeFailStreak >= 2 && (profile?.host || customUpstreamDialer)) {
        activeTransport = 'ssh'
        switchReason = '原生高速通道连续探测失败，已自动无感切回 SSH 通道'
      }
    }
    return getStatus()
  }

  function clearMonitorTimer() {
    if (monitorTimer) {
      clearInterval(monitorTimer)
      monitorTimer = null
    }
  }

  function stopSync() {
    clearMonitorTimer()
    running = false
    boundPort = 0
    startedAt = ''
    activeTransport = 'ssh'
    ruleAdapted = false
    ruleAdaptReason = ''
    switchPromise = null
    restoreSystemProxyBestEffort()
    closeAllConnections()
    nativeCore.stopSync()
    if (server) {
      try {
        server.close()
      } catch {}
      server = null
    }
    if (sshConn) {
      try {
        sshConn._vpsMgrReady = false
        sshConn.end()
      } catch {}
      sshConn = null
    }
    sshConnectingPromise = null
    customUpstreamDialer = null
    return getStatus()
  }

  async function stop() {
    clearMonitorTimer()
    running = false
    boundPort = 0
    startedAt = ''
    activeTransport = 'ssh'
    ruleAdapted = false
    ruleAdaptReason = ''
    switchPromise = null
    restoreSystemProxyBestEffort()
    closeAllConnections()
    await nativeCore.stop()

    const closingServer = server
    server = null
    if (closingServer) {
      await new Promise((resolve) => {
        try {
          closingServer.close(() => resolve())
        } catch {
          resolve()
        }
      })
    }

    if (sshConn) {
      try {
        sshConn._vpsMgrReady = false
        sshConn.end()
      } catch {}
      sshConn = null
    }
    sshConnectingPromise = null
    customUpstreamDialer = null
    return getStatus()
  }

  async function start(options = {}) {
    await stop()

    profile = options.profile || null
    mode = ['direct', 'rule', 'global'].includes(options.mode) ? options.mode : 'rule'
    transportPolicy = ['auto', 'native', 'ssh'].includes(options.transportPolicy) ? options.transportPolicy : 'auto'
    nativeProxyNode = options.nativeProxyNode || profile?.nativeProxyNode || null
    const compiledRes = compileLocalRoutingRules(options.yamlText || '', {
      sourceKind: options.sourceKind,
      sourceFormat: options.sourceFormat
    })
    compiledRules = compiledRes.rules
    ruleAdapted = compiledRes.adapted
    ruleAdaptReason = compiledRes.adaptReason
    customUpstreamDialer = typeof options.upstreamDialer === 'function' ? options.upstreamDialer : null
    systemProxyWarning = ''
    lastError = ''
    switchReason = ''
    sshLatencyMs = null
    nativeLatencyMs = null
    sshFailStreak = 0
    nativeFailStreak = 0
    uploadTotal = 0
    downloadTotal = 0
    activeTransport = 'ssh'

    const wantImmediateNative = transportPolicy === 'native' && nativeProxyNode
    if (!customUpstreamDialer) {
      if (!profile || !profile.host) {
        if (!wantImmediateNative) {
          throw new Error('请先添加并选择一台 VPS 服务器作为代理出口')
        }
      } else {
        await ensureSshReady()
      }
    }

    const listenPort = Number.isInteger(Number(options.port)) && Number(options.port) > 0 ? Number(options.port) : 0
    const srv = net.createServer(handleIncomingSocket)

    try {
      await new Promise((resolve, reject) => {
        srv.once('error', reject)
        srv.listen(listenPort, '127.0.0.1', () => {
          srv.removeListener('error', reject)
          resolve()
        })
      })
    } catch (err) {
      await stop()
      throw new Error(`内置本地代理启动失败: ${err instanceof Error ? err.message : String(err)}`)
    }

    server = srv
    boundPort = srv.address().port
    running = true
    startedAt = new Date().toISOString()

    if (options.enableSystemProxy !== false) {
      try {
        sysProxyApi.setSystemProxy({
          enabled: true,
          host: '127.0.0.1',
          port: boundPort
        })
        managedSystemProxy = true
      } catch (err) {
        managedSystemProxy = false
        systemProxyWarning = err instanceof Error ? err.message : String(err)
      }
    }

    if (wantImmediateNative) {
      const cached = nativeCore.findLocalBinary ? nativeCore.findLocalBinary() : nativeCore.getStatus().binaryCached
      if (cached) {
        try {
          await switchToNative('已启用原生高速协议通道')
        } catch {
          // stay on SSH fallback cleanly
        }
      } else {
        switchReason = '已先通过 SSH 启动上网，正在后台拉取原生高速内核并无感升级…'
        void switchToNative('原生高速内核就绪，已自动无感切换').catch(() => {})
      }
    }

    if (!deps.disableMonitorTimer) {
      monitorTimer = setInterval(() => {
        if (running && transportPolicy === 'auto' && nativeProxyNode) {
          void evaluateAndOptimizeTransport().catch(() => {})
        }
      }, MONITOR_INTERVAL_MS)
      if (typeof monitorTimer.unref === 'function') monitorTimer.unref()
    }

    return getStatus()
  }

  function setMode(nextMode) {
    if (!['direct', 'rule', 'global'].includes(nextMode)) {
      throw new Error(`不支持的运行模式: ${nextMode}`)
    }
    mode = nextMode
    return getStatus()
  }

  async function setTransportPolicy(nextPolicy) {
    if (!['auto', 'native', 'ssh'].includes(nextPolicy)) {
      throw new Error(`不支持的通道策略: ${nextPolicy}`)
    }
    transportPolicy = nextPolicy
    if (!running) {
      return getStatus()
    }
    if (nextPolicy === 'ssh') {
      activeTransport = 'ssh'
      switchReason = '已手动切换为纯 SSH 通道'
      await nativeCore.stop()
      return getStatus()
    }
    if (nextPolicy === 'native') {
      await switchToNative('已切换至原生高速协议通道')
      return getStatus()
    }
    switchReason = '已开启智能通道切换（SSH 慢速时自动无感升级至原生协议）'
    return evaluateAndOptimizeTransport()
  }

  function setNativeNode(proxyObj) {
    nativeProxyNode = proxyObj && typeof proxyObj === 'object' ? proxyObj : null
    if (running && nativeProxyNode && transportPolicy === 'native') {
      void switchToNative('已更新原生高速节点并切换').catch(() => {})
    }
    return getStatus()
  }

  function updateRules(yamlText, options = {}) {
    const compiledRes = compileLocalRoutingRules(yamlText || '', {
      sourceKind: options.sourceKind,
      sourceFormat: options.sourceFormat
    })
    compiledRules = compiledRes.rules
    ruleAdapted = compiledRes.adapted
    ruleAdaptReason = compiledRes.adaptReason
    return getStatus()
  }

  return {
    start,
    stop,
    stopSync,
    setMode,
    setTransportPolicy,
    setNativeNode,
    triggerSmartSwitch: evaluateAndOptimizeTransport,
    updateRules,
    getStatus,
    getConnections,
    closeConnection,
    closeAllConnections
  }
}

const defaultController = createEmbeddedProxyController()

module.exports = {
  CN_DOMAIN_HINTS,
  isLoopbackHost,
  isPrivateOrLoopbackHost,
  matchIpv4Cidr,
  compileLocalRoutingRules,
  compileRulesFromYaml,
  matchRoutingRule,
  createEmbeddedProxyController,
  defaultController
}
