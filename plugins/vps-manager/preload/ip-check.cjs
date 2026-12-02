const dns = require('node:dns')
const net = require('node:net')
const httpClient = require('./http-client.cjs')
const sshClient = require('./ssh-client.cjs')

const DATACENTER_KEYWORDS = [
  'amazon', 'aws', 'google', 'gcp', 'azure', 'microsoft', 'digitalocean', 'vultr',
  'linode', 'akamai', 'ovh', 'hetzner', 'oracle', 'alibaba', 'aliyun', 'tencent',
  'choopa', 'contabo', 'ionos', 'scaleway', 'cloudflare', 'm247', 'datacamp',
  'cdn77', 'cogent', 'tzulo', 'leaseweb', 'hostinger', 'racknerd',
  'bandwagon', 'it7', 'dmit', 'misaka', 'xtom', 'gcore', 'zenlayer'
]

const RESIDENTIAL_KEYWORDS = [
  'comcast', 'verizon', 'at&t', 'spectrum', 'charter', 'cox', 'ntt', 'kddi',
  'softbank', 'docomo', 'chunghwa', 'hinet', 'sonet', 'telstra', 'singtel',
  'starhub', 'telefonica', 'deutsche telekom', 'orange', 'vodafone', 'british telecom',
  'chinanet', 'chinamobile', 'china unicom', 'broadband', 'fiber', 'cable', 'residential'
]

const SERVICE_PROBES = [
  { id: 'claude', name: 'Claude AI', category: 'ai', url: 'https://claude.ai' },
  { id: 'chatgpt', name: 'ChatGPT', category: 'ai', url: 'https://chatgpt.com' },
  { id: 'gemini', name: 'Google Gemini', category: 'ai', url: 'https://gemini.google.com' },
  { id: 'netflix', name: 'Netflix', category: 'stream', url: 'https://www.netflix.com/title/81280792' },
  { id: 'youtube', name: 'YouTube', category: 'stream', url: 'https://www.youtube.com' },
  { id: 'disney', name: 'Disney+', category: 'stream', url: 'https://www.disneyplus.com' },
  { id: 'tiktok', name: 'TikTok', category: 'stream', url: 'https://www.tiktok.com' },
  { id: 'github', name: 'GitHub', category: 'dev', url: 'https://github.com' },
  { id: 'discord', name: 'Discord', category: 'social', url: 'https://discord.com' },
  { id: 'telegram', name: 'Telegram API', category: 'social', url: 'https://api.telegram.org', apiEndpoint: true }
]

const SPLIT_SITES = [
  { id: 'baidu', name: '百度 Baidu', group: '国内直连', url: 'https://www.baidu.com', direct: true },
  { id: 'bilibili', name: '哔哩哔哩', group: '国内直连', url: 'https://www.bilibili.com', direct: true },
  { id: 'taobao', name: '淘宝 Taobao', group: '国内直连', url: 'https://www.taobao.com', direct: true },
  { id: 'qq', name: '腾讯网 QQ', group: '国内直连', url: 'https://www.qq.com', direct: true },
  { id: 'cloudflare', name: 'Cloudflare', group: '海外常用', url: 'https://www.cloudflare.com' },
  { id: 'google', name: 'Google', group: '海外常用', url: 'https://www.google.com/generate_204' },
  { id: 'openai-api', name: 'OpenAI API', group: 'AI 服务', url: 'https://api.openai.com', apiEndpoint: true },
  { id: 'anthropic-api', name: 'Anthropic API', group: 'AI 服务', url: 'https://api.anthropic.com', apiEndpoint: true },
  { id: 'npmjs', name: 'npm Registry', group: '开发生态', url: 'https://registry.npmjs.org' },
  { id: 'docker', name: 'Docker Hub', group: '开发生态', url: 'https://hub.docker.com' },
  { id: 'spotify', name: 'Spotify', group: '流媒体', url: 'https://open.spotify.com' },
  { id: 'twitch', name: 'Twitch', group: '流媒体', url: 'https://www.twitch.tv' }
]

function parseCloudflareTrace(rawText) {
  const result = {
    ip: '',
    loc: '',
    colo: '',
    warp: '',
    tls: '',
    http: ''
  }
  for (const line of String(rawText || '').split(/\r?\n/)) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim()
    if (key in result) {
      result[key] = val
    }
  }
  return result
}

function checkTcpReachable(host, port, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port })
    let settled = false

    const cleanup = () => {
      socket.removeAllListeners()
      if (!socket.destroyed) socket.destroy()
    }

    socket.setTimeout(timeoutMs, () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`本地代理 ${host}:${port} 连接超时，请确认代理客户端已启动并检查 HTTP 端口`))
    })

    socket.once('connect', () => {
      if (settled) return
      settled = true
      cleanup()
      resolve(true)
    })

    socket.once('error', () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`本地代理 ${host}:${port} 未监听或无法连接，请确认代理客户端已启动并检查 HTTP 端口`))
    })
  })
}

function evaluateIpRisk(geo = {}, claudeProbe = null) {
  if (!geo || (!geo.ip && !geo.isp && !geo.org && !geo.as)) {
    return {
      score: 0,
      level: 'unknown',
      ipType: '未知',
      isNative: null,
      claudeScore: 0,
      claudeAdvice: '未获取到出口 IP，无法评估纯净度与 Claude 风险',
      reasons: ['未能获取到有效出口 IP，请检查网络或代理连通性']
    }
  }

  let score = 82
  const reasons = []

  const orgText = `${geo.isp || ''} ${geo.org || ''} ${geo.as || ''} ${geo.asname || ''}`.toLowerCase()
  const isDatacenter = Boolean(geo.hosting) || DATACENTER_KEYWORDS.some((kw) => orgText.includes(kw))
  const isMobile = Boolean(geo.mobile)
  const isProxy = Boolean(geo.proxy)
  const looksResidential = !isDatacenter && !isProxy && RESIDENTIAL_KEYWORDS.some((kw) => orgText.includes(kw))

  let ipType = '宽带 / 普通网络'
  if (isProxy) {
    ipType = '代理 / VPN 出口'
  } else if (isMobile) {
    ipType = '移动蜂窝网络'
  } else if (isDatacenter) {
    ipType = '数据中心 / 机房 IP'
  } else if (looksResidential) {
    ipType = '原生住宅宽带'
  }

  if (isDatacenter) {
    score -= 30
    reasons.push('ASN / 组织被识别为云计算或机房托管网络（风控敏感度较高）')
  } else if (looksResidential) {
    score += 10
    reasons.push('运营商属于常规家庭/商业宽带网段，IP 信任度高')
  }

  if (isMobile) {
    score += 6
    reasons.push('移动运营商 IP 段，常规业务风控放行率高')
  }

  if (isProxy) {
    score -= 22
    reasons.push('公共数据库存在代理 / VPN / 中继标签')
  }

  if (geo.riskFieldsAvailable === false) {
    reasons.push('当前归属地数据源缺少机房/代理风控标记，评分仅供参考')
  } else if (!isDatacenter && !isProxy && !geo.org?.includes('Anycast')) {
    reasons.push('未命中高危代理黑名单或典型匿名中继网段')
  }

  let claudeScore = score
  let claudeAdvice = '可正常访问，建议保持固定出口 IP'
  if (claudeProbe) {
    if (claudeProbe.status === 'blocked' || claudeProbe.status === 'fail') {
      claudeScore = Math.max(12, score - 25)
      claudeAdvice = '当前出口触发拦截或不可达，不建议主力登录 Claude 账号'
      reasons.push(`Claude 连通性探测异常 (${claudeProbe.detail || claudeProbe.status})`)
    } else if (claudeProbe.status === 'warn') {
      claudeScore = Math.max(45, score - 6)
      claudeAdvice = '探测触发 Cloudflare 人机验证（非直接封禁），建议在浏览器中实际验证访问'
      reasons.push(`Claude 探测遇到人机验证 (${claudeProbe.detail})`)
    } else if (isDatacenter) {
      claudeScore = Math.max(38, Math.min(72, score + 4))
      claudeAdvice = 'Claude 页面可达，但机房 IP 建议搭配固定节点、开启二次验证并避免高频切换'
    } else {
      claudeScore = Math.min(98, score + 6)
      claudeAdvice = 'Claude 可达且 IP 类型温和，适合长期稳定使用'
    }
  }

  score = Math.max(5, Math.min(99, Math.round(score)))
  claudeScore = Math.max(5, Math.min(99, Math.round(claudeScore)))

  let level = 'good'
  if (score >= 80) level = 'excellent'
  else if (score >= 60) level = 'good'
  else if (score >= 40) level = 'medium'
  else level = 'high-risk'

  const isNative = isDatacenter ? false : looksResidential || isMobile ? true : null

  return {
    score,
    level,
    ipType,
    isNative,
    claudeScore,
    claudeAdvice,
    reasons
  }
}

async function fetchJsonSafe(url, options = {}) {
  const res = await httpClient.request(url, {
    timeoutMs: options.timeoutMs || 5000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      ...(options.headers || {})
    },
    proxyUrl: options.proxyUrl
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  return JSON.parse(res.text)
}

async function lookupGeoIp(ip, proxyUrl = '') {
  const target = String(ip || '').trim()
  if (!net.isIP(target)) return null

  const ipApiUrl = `http://ip-api.com/json/${encodeURIComponent(target)}?fields=status,message,country,countryCode,regionName,city,isp,org,as,asname,mobile,proxy,hosting,query&lang=zh-CN`
  const proxyAttempts = proxyUrl ? [proxyUrl, ''] : ['']

  for (const attemptProxy of proxyAttempts) {
    try {
      const data = await fetchJsonSafe(ipApiUrl, { timeoutMs: 4500, proxyUrl: attemptProxy })
      if (data && data.status === 'success') {
        return {
          ip: data.query || target,
          country: data.country || '',
          countryCode: data.countryCode || '',
          region: data.regionName || '',
          city: data.city || '',
          isp: data.isp || '',
          org: data.org || '',
          as: data.as || '',
          asname: data.asname || '',
          mobile: Boolean(data.mobile),
          proxy: Boolean(data.proxy),
          hosting: Boolean(data.hosting),
          riskFieldsAvailable: true
        }
      }
    } catch {
      // try next attempt or fallback
    }
  }

  try {
    const fallback = await fetchJsonSafe(`https://ipwho.is/${encodeURIComponent(target)}`, {
      timeoutMs: 4500,
      proxyUrl
    })
    if (fallback && fallback.success !== false) {
      return {
        ip: fallback.ip || target,
        country: fallback.country || '',
        countryCode: fallback.country_code || '',
        region: fallback.region || '',
        city: fallback.city || '',
        isp: fallback.connection?.isp || '',
        org: fallback.connection?.org || '',
        as: fallback.connection?.asn ? `AS${fallback.connection.asn}` : '',
        asname: fallback.connection?.domain || '',
        mobile: false,
        proxy: false,
        hosting: false,
        riskFieldsAvailable: false
      }
    }
  } catch {
    // ignore fallback failure
  }

  return {
    ip: target,
    country: '',
    countryCode: '',
    region: '',
    city: '',
    isp: '',
    org: '',
    as: '',
    asname: '',
    mobile: false,
    proxy: false,
    hosting: false,
    riskFieldsAvailable: false
  }
}

function classifyProbeResult(item, { status = 0, headers = {}, text = '', latencyMs = 0, url = '' } = {}) {
  const cfMitigated = String(headers['cf-mitigated'] || '').toLowerCase()
  const isCfChallenge =
    (status === 403 || status === 503) &&
    (cfMitigated.includes('challenge') || /just a moment|challenge-platform|cf-browser-verification/i.test(text))

  if (item.id === 'netflix') {
    if (status === 200) {
      return { ...item, status: 'ok', badgeText: '全解锁', httpCode: status, latencyMs, detail: '全解锁 (非自制剧可用)' }
    }
    if (status === 404) {
      return { ...item, status: 'warn', badgeText: '仅自制剧', httpCode: status, latencyMs, detail: '仅自制剧 (Originals)' }
    }
    if (status === 403) {
      return { ...item, status: 'blocked', badgeText: '受限', httpCode: status, latencyMs, detail: '受限 / 拒绝访问' }
    }
    if (status === 301 || status === 302) {
      return { ...item, status: 'warn', badgeText: '重定向', httpCode: status, latencyMs, detail: `HTTP ${status} · 未完成地区跳转` }
    }
  }

  if (item.id === 'gemini') {
    if (/\/faq\b/i.test(url) || /isn'?t supported|not available in your country|region.*not.*supported/i.test(text)) {
      return { ...item, status: 'blocked', badgeText: '地区受限', httpCode: status, latencyMs, detail: 'Gemini 当前地区不支持' }
    }
  }

  if (item.id === 'claude' || item.id === 'chatgpt') {
    if (/app-unavailable|unsupported_country|not available in your (region|country)/i.test(text)) {
      return { ...item, status: 'blocked', badgeText: '地区受限', httpCode: status, latencyMs, detail: '当前出口地区不支持' }
    }
    if (isCfChallenge) {
      return { ...item, status: 'warn', badgeText: '需验证', httpCode: status, latencyMs, detail: `HTTP ${status} · Cloudflare 人机验证` }
    }
  }

  if (item.apiEndpoint) {
    if (isCfChallenge) {
      return { ...item, status: 'warn', badgeText: '需验证', httpCode: status, latencyMs, detail: `HTTP ${status} · Cloudflare 人机验证` }
    }
    if ((status >= 200 && status < 400) || status === 401 || status === 404 || status === 405) {
      return { ...item, status: 'ok', badgeText: '可达', httpCode: status, latencyMs, detail: `HTTP ${status} · API 节点可达` }
    }
  }

  if (isCfChallenge) {
    return { ...item, status: 'warn', badgeText: '需验证', httpCode: status, latencyMs, detail: `HTTP ${status} · Cloudflare 人机验证` }
  }
  if (status >= 200 && status < 400) {
    return { ...item, status: 'ok', badgeText: '可用', httpCode: status, latencyMs, detail: `HTTP ${status} · 可用` }
  }
  if (status === 403 || status === 429) {
    return { ...item, status: 'blocked', badgeText: '拦截', httpCode: status, latencyMs, detail: `HTTP ${status} · 风控/拦截` }
  }
  if (status === 0) {
    return { ...item, status: 'fail', badgeText: '失败', httpCode: 0, latencyMs, detail: '不可达/超时' }
  }
  return { ...item, status: 'warn', badgeText: `HTTP ${status}`, httpCode: status, latencyMs, detail: `HTTP ${status}` }
}

async function probeTarget(item, proxyUrl = '') {
  const started = Date.now()
  try {
    const res = await httpClient.request(item.url, {
      method: 'GET',
      timeoutMs: 5000,
      maxBytes: 64 * 1024,
      truncateAtMaxBytes: true,
      maxRedirects: 3,
      proxyUrl,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/json;q=0.9,*/*;q=0.8'
      }
    })
    const latencyMs = Date.now() - started
    return classifyProbeResult(item, {
      status: res.status,
      headers: res.headers,
      text: res.text,
      latencyMs,
      url: res.url
    })
  } catch (err) {
    const latencyMs = Date.now() - started
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ...item,
      status: 'fail',
      badgeText: /超时/.test(msg) ? '超时' : '失败',
      httpCode: 0,
      latencyMs,
      detail: /超时/.test(msg) ? '请求超时' : '不可达'
    }
  }
}

async function runDnsLeakCheck() {
  const systemServers = dns.getServers()
  const testDomains = ['openai.com', 'claude.ai', 'github.com', 'baidu.com']
  const records = await Promise.all(
    testDomains.map(async (domain) => {
      try {
        const looked = await dns.promises.lookup(domain, { all: true, family: 4 })
        const ips = Array.from(new Set(looked.map((entry) => entry.address).filter(Boolean))).slice(0, 3)
        if (ips.length > 0) {
          return { domain, ips, ok: true }
        }
      } catch {
        // fallback to resolve4
      }
      try {
        const ips = await dns.promises.resolve4(domain)
        return { domain, ips: ips.slice(0, 3), ok: true }
      } catch (err) {
        return { domain, ips: [], ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
  )

  const hasFakeIp = records.some((r) => r.ips.some((ip) => /^198\.1[89]\./.test(ip)))
  const usesLocalDns = systemServers.some(
    (s) => s === '127.0.0.1' || s === '198.18.0.2' || s.startsWith('192.168.') || s.startsWith('10.')
  )

  let verdict = '常规 DNS 解析'
  if (hasFakeIp) {
    verdict = '已接管 Fake-IP (198.18.x.x)，无海外 DNS 泄露风险'
  } else if (systemServers.some((s) => ['1.1.1.1', '8.8.8.8', '9.9.9.9'].includes(s))) {
    verdict = '使用公共海外 DNS（常规 UDP 53，非 DoH/DoT 加密）'
  } else if (usesLocalDns) {
    verdict = '使用本地/网关 DNS，建议在代理客户端开启 DNS 接管或 Fake-IP'
  }

  return {
    servers: systemServers,
    hasFakeIp,
    verdict,
    records
  }
}

async function mapWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : []
  const limit = Math.max(1, Number(concurrency) || 5)
  const results = new Array(list.length)
  let nextIdx = 0

  async function runWorker() {
    while (nextIdx < list.length) {
      const idx = nextIdx++
      results[idx] = await worker(list[idx], idx)
    }
  }

  const workers = Array.from({ length: Math.min(limit, list.length) }, () => runWorker())
  await Promise.all(workers)
  return results
}

async function probeExitIp(proxyUrl = '') {
  const [traceRes, v4Res, v6Res] = await Promise.allSettled([
    httpClient.request('https://www.cloudflare.com/cdn-cgi/trace', { timeoutMs: 7000, proxyUrl }),
    fetchJsonSafe('https://api.ipify.org?format=json', { timeoutMs: 7000, proxyUrl }),
    fetchJsonSafe('https://api64.ipify.org?format=json', { timeoutMs: 5000, proxyUrl })
  ])

  const trace =
    traceRes.status === 'fulfilled' && traceRes.value.ok
      ? parseCloudflareTrace(traceRes.value.text)
      : { ip: '', loc: '', colo: '', warp: '', tls: '', http: '' }

  const v4Ip = v4Res.status === 'fulfilled' ? String(v4Res.value?.ip || '') : ''
  const v6Candidate = v6Res.status === 'fulfilled' ? String(v6Res.value?.ip || '') : ''
  const ipv6 = net.isIPv6(v6Candidate) ? v6Candidate : net.isIPv6(trace.ip) ? trace.ip : ''
  const ipv4 = net.isIPv4(v4Ip) ? v4Ip : net.isIPv4(trace.ip) ? trace.ip : ''

  return {
    primaryIp: ipv4 || trace.ip || ipv6 || '',
    ipv4,
    ipv6,
    trace
  }
}

async function probeDomesticDirectIp(proxyUrl = '') {
  try {
    const res = await fetchJsonSafe('https://myip.ipip.net/json', { timeoutMs: 3500, proxyUrl })
    if (res?.data?.ip) {
      return {
        ip: res.data.ip,
        location: Array.isArray(res.data.location) ? res.data.location.filter(Boolean).join(' ') : ''
      }
    }
  } catch {
    // ignore
  }
  try {
    const res = await fetchJsonSafe('http://ip-api.com/json/?fields=status,country,regionName,city,isp,query&lang=zh-CN', {
      timeoutMs: 3500,
      proxyUrl
    })
    if (res?.status === 'success') {
      return {
        ip: res.query || '',
        location: [res.country, res.regionName, res.city, res.isp].filter(Boolean).join(' ')
      }
    }
  } catch {
    // ignore
  }
  return null
}

function buildVpsProbeScript() {
  const probeCommands = SERVICE_PROBES.map(
    (item) => `(
  out=$(curl -sS -L --max-redirs 3 -m 5 -D "$TMPD/${item.id}.hdr" -o /dev/null -w "%{http_code}|%{time_total}|%{url_effective}" -A "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36" "${item.url}" 2>/dev/null || echo "000|0|")
  cf=0
  if grep -qi '^cf-mitigated:[[:space:]]*challenge' "$TMPD/${item.id}.hdr" 2>/dev/null; then cf=1; fi
  printf '%s|%s|%s\\n' "${item.id}" "$out" "$cf" > "$TMPD/p_${item.id}"
) &`
  ).join('\n')

  return `TMPD=$(mktemp -d 2>/dev/null || echo "/tmp/vps_ipchk_$$")
mkdir -p "$TMPD"
trap 'rm -rf "$TMPD"' EXIT

(curl -4fsSL --max-time 4 https://api.ipify.org 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}') > "$TMPD/v4" &
(curl -6fsSL --max-time 3 https://api64.ipify.org 2>/dev/null || true) > "$TMPD/v6" &
(curl -fsSL --max-time 4 https://www.cloudflare.com/cdn-cgi/trace 2>/dev/null || true) > "$TMPD/trace" &
${probeCommands}
wait

echo "__IP_V4__"
cat "$TMPD/v4" 2>/dev/null || true
echo ""
echo "__IP_V6__"
cat "$TMPD/v6" 2>/dev/null || true
echo ""
echo "__IP_CF_TRACE__"
cat "$TMPD/trace" 2>/dev/null || true
echo ""
echo "__IP_PROBES__"
cat "$TMPD"/p_* 2>/dev/null || true
`
}

async function runVpsRemoteCheck(vpsProfile) {
  const script = buildVpsProbeScript()
  const execRes = await sshClient.execCommand(vpsProfile, `sh -c ${sshClient.shellQuote(script)}`, {
    timeoutMs: 25000
  })

  const sections = {}
  let key = null
  for (const line of String(execRes.stdout || '').split('\n')) {
    const m = /^__([A-Z0-9_]+)__$/.exec(line.trim())
    if (m) {
      key = m[1]
      sections[key] = []
    } else if (key) {
      sections[key].push(line)
    }
  }

  const ipv4Raw = (sections.IP_V4 || []).join('').trim()
  const ipv6Raw = (sections.IP_V6 || []).join('').trim()
  const trace = parseCloudflareTrace((sections.IP_CF_TRACE || []).join('\n'))
  let ipv4 = net.isIPv4(ipv4Raw) ? ipv4Raw : net.isIPv4(trace.ip) ? trace.ip : ''
  let ipv6 = net.isIPv6(ipv6Raw) ? ipv6Raw : net.isIPv6(trace.ip) ? trace.ip : ''

  let primaryIp = ipv4 || trace.ip || ipv6 || ''
  if (!primaryIp && vpsProfile.host) {
    if (net.isIP(vpsProfile.host)) {
      primaryIp = vpsProfile.host
    } else {
      try {
        const looked = await dns.promises.lookup(vpsProfile.host, { family: 4 })
        primaryIp = looked.address || ''
      } catch {
        try {
          const lookedAny = await dns.promises.lookup(vpsProfile.host)
          primaryIp = lookedAny.address || ''
        } catch {
          primaryIp = ''
        }
      }
    }
    if (net.isIPv4(primaryIp) && !ipv4) ipv4 = primaryIp
    if (net.isIPv6(primaryIp) && !ipv6) ipv6 = primaryIp
  }

  const probeMap = {}
  for (const line of sections.IP_PROBES || []) {
    const parts = line.trim().split('|')
    const id = parts[0]
    if (!id) continue
    const code = Number(parts[1]) || 0
    const latencyMs = Math.round((parseFloat(parts[2] || '0') || 0) * 1000)
    const cfChallenge = parts[parts.length - 1] === '1'
    const effectiveUrl = parts.slice(3, -1).join('|')
    probeMap[id] = { code, latencyMs, cfChallenge, effectiveUrl }
  }

  const services = SERVICE_PROBES.map((item) => {
    const p = probeMap[item.id] || { code: 0, latencyMs: 0, cfChallenge: false, effectiveUrl: '' }
    return classifyProbeResult(item, {
      status: p.code,
      headers: p.cfChallenge ? { 'cf-mitigated': 'challenge' } : {},
      text: '',
      latencyMs: p.latencyMs,
      url: p.effectiveUrl
    })
  })

  const geo = primaryIp ? await lookupGeoIp(primaryIp) : null
  const risk = evaluateIpRisk(geo || {}, services.find((s) => s.id === 'claude'))

  return {
    checkedAt: new Date().toISOString(),
    mode: 'vps',
    exit: {
      primaryIp,
      ipv4,
      ipv6,
      trace,
      geo
    },
    domestic: null,
    risk,
    services,
    splitTests: [],
    dnsLeak: null
  }
}

function buildDomesticSummary(mode, domesticDirect, domesticViaProxy, exitPrimaryIp) {
  if (!domesticDirect && !domesticViaProxy) return null
  const directIp = domesticDirect?.ip || ''
  const viaProxyIp = mode === 'proxy' ? domesticViaProxy?.ip || '' : ''

  let splitStatus = 'unknown'
  if (mode === 'proxy' && viaProxyIp) {
    if (directIp && viaProxyIp === directIp && viaProxyIp !== exitPrimaryIp) {
      splitStatus = 'direct-ok'
    } else if (exitPrimaryIp && viaProxyIp === exitPrimaryIp && viaProxyIp !== directIp) {
      splitStatus = 'proxied'
    } else if (directIp && exitPrimaryIp && directIp === exitPrimaryIp) {
      splitStatus = 'same-exit'
    }
  } else if (directIp && exitPrimaryIp) {
    splitStatus = directIp !== exitPrimaryIp ? 'direct-ok' : 'same-exit'
  }

  return {
    ip: directIp || viaProxyIp,
    location: domesticDirect?.location || domesticViaProxy?.location || '',
    viaProxyIp: viaProxyIp || undefined,
    splitStatus
  }
}

async function runFullIpCheck(options = {}) {
  const mode = options.mode || 'direct'
  if (mode === 'vps' && options.vpsProfile) {
    return runVpsRemoteCheck(options.vpsProfile)
  }

  if (mode === 'custom-ip') {
    const targetIp = String(options.customIp || '').trim()
    if (!net.isIP(targetIp)) {
      throw new Error('请输入合法的 IPv4 或 IPv6 地址')
    }
    const geo = await lookupGeoIp(targetIp)
    const risk = evaluateIpRisk(geo || {}, null)
    return {
      checkedAt: new Date().toISOString(),
      mode,
      exit: {
        primaryIp: targetIp,
        ipv4: net.isIPv4(targetIp) ? targetIp : '',
        ipv6: net.isIPv6(targetIp) ? targetIp : '',
        trace: { ip: targetIp, loc: geo?.countryCode || '', colo: '', warp: '', tls: '', http: '' },
        geo
      },
      domestic: null,
      risk,
      services: [],
      splitTests: [],
      dnsLeak: null
    }
  }

  let proxyUrl = ''
  if (mode === 'proxy') {
    proxyUrl = String(options.proxyUrl || '').trim()
    let parsedProxy
    try {
      parsedProxy = new URL(proxyUrl)
    } catch {
      throw new Error('请输入有效的本地 HTTP 代理地址')
    }
    if (parsedProxy.protocol !== 'http:' && parsedProxy.protocol !== 'https:') {
      throw new Error(`仅支持 HTTP/HTTPS 代理端口检测，当前为 ${parsedProxy.protocol}`)
    }
    const portNum = Number(parsedProxy.port) || (parsedProxy.protocol === 'https:' ? 443 : 80)
    await checkTcpReachable(parsedProxy.hostname, portNum, 2000)
  }

  const [exitProbe, domesticDirect, domesticViaProxy, dnsLeak] = await Promise.all([
    probeExitIp(proxyUrl),
    probeDomesticDirectIp(''),
    mode === 'proxy' ? probeDomesticDirectIp(proxyUrl) : Promise.resolve(null),
    runDnsLeakCheck()
  ])

  const [geo, services, splitTests] = await Promise.all([
    exitProbe.primaryIp ? lookupGeoIp(exitProbe.primaryIp, proxyUrl) : Promise.resolve(null),
    mapWithConcurrency(SERVICE_PROBES, 5, (item) => probeTarget(item, proxyUrl)),
    mapWithConcurrency(SPLIT_SITES, 5, (item) => probeTarget(item, proxyUrl))
  ])

  const risk = evaluateIpRisk(geo || {}, exitProbe.primaryIp ? services.find((s) => s.id === 'claude') : null)
  const domestic = buildDomesticSummary(mode, domesticDirect, domesticViaProxy, exitProbe.primaryIp)

  return {
    checkedAt: new Date().toISOString(),
    mode,
    proxyUrl,
    exit: {
      ...exitProbe,
      geo
    },
    domestic,
    risk,
    services,
    splitTests,
    dnsLeak
  }
}

module.exports = {
  parseCloudflareTrace,
  evaluateIpRisk,
  classifyProbeResult,
  buildVpsProbeScript,
  lookupGeoIp,
  runFullIpCheck
}
