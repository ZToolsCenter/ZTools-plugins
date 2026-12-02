const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { Client, utils: sshUtils } = require('ssh2')
const configStore = require('./config-store.cjs')

const ALLOWED_SERVICE_RE = /^[a-zA-Z0-9._@-]{1,64}$/
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
const MAX_KEY_FILE_BYTES = 64 * 1024
const SESSION_IDLE_MS = 120 * 1000
const PREFERRED_KEY_ORDER = ['id_ed25519', 'id_ecdsa', 'id_rsa', 'id_dsa']
const IGNORED_SSH_FILES = new Set(['config', 'known_hosts', 'known_hosts.old', 'authorized_keys', 'environment', 'rc'])
const activeTunnels = new Map()
const pooledSessions = new Map()
const metricsCache = new Map()

function shellQuote(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`
}

function expandHomePath(rawPath) {
  const input = String(rawPath || '').trim()
  if (!input) return ''
  if (input === '~') return os.homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2))
  }
  return input
}

function validateServiceName(name) {
  const clean = String(name || '').trim()
  if (!ALLOWED_SERVICE_RE.test(clean)) {
    throw new Error(`非法的服务名: ${clean}`)
  }
  return clean
}

function normalizePort(port, fallback = 22) {
  const n = Number(port ?? fallback)
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`无效端口号: ${port}`)
  }
  return n
}

function isEncryptedKeyText(rawText) {
  const text = String(rawText || '')
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(text) || /Proc-Type:\s*4,ENCRYPTED/i.test(text)) {
    return true
  }
  const parsed = sshUtils.parseKey(text)
  if (parsed instanceof Error && /passphrase|encrypted/i.test(parsed.message)) {
    return true
  }
  return false
}

function tryConvertPkcs8Pem(pemText, passphrase) {
  try {
    const keyObj = crypto.createPrivateKey({
      key: pemText,
      format: 'pem',
      ...(passphrase ? { passphrase } : {})
    })
    if (keyObj.asymmetricKeyType === 'rsa') {
      return keyObj.export({ type: 'pkcs1', format: 'pem' })
    }
    if (keyObj.asymmetricKeyType === 'ec') {
      return keyObj.export({ type: 'sec1', format: 'pem' })
    }
    return null
  } catch (err) {
    const msg = err && err.message ? err.message : ''
    if (/passphrase|decrypt|bad password|wrong tag|EVP_DecryptFinal|bad decrypt/i.test(msg)) {
      throw new Error('该私钥已加密，请输入正确的私钥口令 (Passphrase)')
    }
    return null
  }
}

function normalizeAndValidatePrivateKey(rawKey, passphrase = '', sourceLabel = '私钥') {
  let normalized = String(rawKey || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()

  if (!normalized) {
    throw new Error(`${sourceLabel}内容为空`)
  }

  if (!normalized.includes('\n') && normalized.includes('\\n')) {
    normalized = normalized.replace(/\\n/g, '\n').trim()
  }

  if (/^PuTTY-User-Key-File/i.test(normalized)) {
    throw new Error('暂不支持 PuTTY (.ppk) 格式，请先转换为 OpenSSH/PEM 私钥')
  }

  if (
    /^(ssh-rsa|ssh-dss|ssh-ed25519|ecdsa-sha2-|sk-ssh-)/i.test(normalized) ||
    /-----BEGIN (?:PUBLIC KEY|SSH2 PUBLIC KEY)-----/.test(normalized)
  ) {
    throw new Error('检测到公钥内容，请使用对应的私钥文件（不含 .pub 后缀，以 -----BEGIN ... PRIVATE KEY----- 开头）')
  }

  let finalPem = normalized
  let clearPassphrase = false
  const cleanPass = passphrase ? String(passphrase) : undefined

  let parsed = sshUtils.parseKey(finalPem, cleanPass)
  if (
    parsed instanceof Error &&
    /-----BEGIN (?:ENCRYPTED )?PRIVATE KEY-----/.test(finalPem) &&
    /Unsupported key format/i.test(parsed.message)
  ) {
    const converted = tryConvertPkcs8Pem(finalPem, cleanPass)
    if (converted) {
      finalPem = converted
      clearPassphrase = true
      parsed = sshUtils.parseKey(finalPem)
    }
  }

  if (parsed instanceof Error) {
    if (/passphrase|encrypted|decrypt/i.test(parsed.message)) {
      throw new Error('该私钥已加密，请输入正确的私钥口令 (Passphrase)')
    }
    throw new Error(`私钥格式无效 (${sourceLabel}): ${parsed.message}`)
  }

  const keyObj = Array.isArray(parsed) ? parsed[0] : parsed
  if (!keyObj || typeof keyObj.getPrivatePEM !== 'function' || keyObj.getPrivatePEM() === null) {
    throw new Error('私钥内容无效：检测到仅包含公钥，请选择不含 .pub 后缀的私钥文件')
  }

  return {
    privateKey: finalPem,
    clearPassphrase,
    keyType: keyObj.type || 'private-key'
  }
}

function formatKeyTypeLabel(rawType, text) {
  if (/ed25519/i.test(rawType || '') || /ed25519/i.test(text || '')) return 'ED25519'
  if (/ecdsa|ec/i.test(rawType || '') || /EC PRIVATE KEY/.test(text || '')) return 'ECDSA'
  if (/rsa/i.test(rawType || '') || /RSA PRIVATE KEY/.test(text || '')) return 'RSA'
  if (/dsa/i.test(rawType || '')) return 'DSA'
  return 'SSH'
}

function discoverLocalSshKeys(sshDirOverride) {
  const sshDir = sshDirOverride ? expandHomePath(sshDirOverride) : path.join(os.homedir(), '.ssh')
  if (!sshDir || !fs.existsSync(sshDir)) return []

  let entries = []
  try {
    entries = fs.readdirSync(sshDir, { withFileTypes: true })
  } catch {
    return []
  }

  const found = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const name = entry.name
    if (
      name.startsWith('.') ||
      name.endsWith('.pub') ||
      name.endsWith('.sock') ||
      name.endsWith('.log') ||
      IGNORED_SSH_FILES.has(name) ||
      name.startsWith('known_hosts') ||
      name.startsWith('authorized_keys') ||
      name.startsWith('config.')
    ) {
      continue
    }

    const fullPath = path.join(sshDir, name)
    let stat
    try {
      stat = fs.statSync(fullPath)
    } catch {
      continue
    }
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_KEY_FILE_BYTES) continue

    let content = ''
    try {
      content = fs.readFileSync(fullPath, 'utf8')
    } catch {
      continue
    }

    if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(content)) continue

    const encrypted = isEncryptedKeyText(content)
    let keyType = ''
    if (!encrypted) {
      const parsed = sshUtils.parseKey(content)
      if (parsed instanceof Error) {
        if (/-----BEGIN PRIVATE KEY-----/.test(content)) {
          const converted = tryConvertPkcs8Pem(content, undefined)
          if (!converted) continue
          const reparsed = sshUtils.parseKey(converted)
          const obj = Array.isArray(reparsed) ? reparsed[0] : reparsed
          if (!obj || obj.getPrivatePEM() === null) continue
          keyType = obj.type || ''
        } else {
          continue
        }
      } else {
        const obj = Array.isArray(parsed) ? parsed[0] : parsed
        if (!obj || obj.getPrivatePEM() === null) continue
        keyType = obj.type || ''
      }
    }

    const defaultSshDir = path.join(os.homedir(), '.ssh')
    const displayPath = sshDir === defaultSshDir ? `~/.ssh/${name}` : fullPath

    found.push({
      path: fullPath,
      displayPath,
      name,
      keyType: formatKeyTypeLabel(keyType, content),
      encrypted
    })
  }

  found.sort((a, b) => {
    const idxA = PREFERRED_KEY_ORDER.indexOf(a.name)
    const idxB = PREFERRED_KEY_ORDER.indexOf(b.name)
    if (idxA !== -1 && idxB !== -1) return idxA - idxB
    if (idxA !== -1) return -1
    if (idxB !== -1) return 1
    return a.name.localeCompare(b.name)
  })

  return found
}

function parseSshConfigText(configText) {
  const hosts = []
  let current = null

  const flush = () => {
    if (!current || !current.aliases.length) return
    for (const alias of current.aliases) {
      if (!alias || /[*?!]/.test(alias)) continue
      hosts.push({
        alias,
        host: current.hostName || alias,
        port: current.port || 22,
        username: current.user || 'root',
        ...(current.identityFile ? { identityFile: current.identityFile } : {})
      })
    }
  }

  for (const rawLine of String(configText || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = /^([A-Za-z][A-Za-z0-9]*)\s*(?:=|\s+)\s*(.+)$/.exec(trimmed)
    if (!match) continue

    const keyword = match[1].toLowerCase()
    const rawValue = match[2].replace(/\s+#.*$/, '').trim()

    if (keyword === 'host') {
      flush()
      current = {
        aliases: rawValue.split(/\s+/).filter(Boolean),
        hostName: '',
        port: 22,
        user: '',
        identityFile: ''
      }
      continue
    }

    if (!current) continue
    if (keyword === 'hostname') {
      current.hostName = rawValue
    } else if (keyword === 'user') {
      current.user = rawValue
    } else if (keyword === 'port') {
      const p = Number(rawValue)
      if (Number.isInteger(p) && p >= 1 && p <= 65535) current.port = p
    } else if (keyword === 'identityfile' && !current.identityFile) {
      current.identityFile = rawValue.replace(/^["']|["']$/g, '')
    }
  }

  flush()
  return hosts
}

function discoverSshConfigHosts(sshDirOverride) {
  const sshDir = sshDirOverride ? expandHomePath(sshDirOverride) : path.join(os.homedir(), '.ssh')
  const configPath = path.join(sshDir, 'config')
  if (!fs.existsSync(configPath)) return []
  try {
    const text = fs.readFileSync(configPath, 'utf8')
    return parseSshConfigText(text)
  } catch {
    return []
  }
}

function buildConnectConfig(profile) {
  if (!profile || typeof profile !== 'object') {
    throw new Error('缺少 VPS 连接配置')
  }
  const host = String(profile.host || '').trim()
  const username = String(profile.username || 'root').trim()
  if (!host) throw new Error('VPS 地址 (host) 不能为空')
  if (!username) throw new Error('SSH 用户名不能为空')

  const config = {
    host,
    port: normalizePort(profile.port, 22),
    username,
    readyTimeout: Number(profile.timeoutMs) || 15000,
    keepaliveInterval: 10000
  }

  const authType = profile.authType || (profile.privateKey || profile.privateKeyPath ? 'key' : 'password')
  if (authType === 'key') {
    let rawKeyContent = ''
    let sourceLabel = '私钥内容'

    const pasted = String(profile.privateKey || '').trim()
    const pathInput = String(profile.privateKeyPath || '').trim()

    if (pasted) {
      // Handle accidental paste of a file path into the key content textarea
      if (!pasted.includes('\n') && !pasted.includes('-----BEGIN')) {
        const maybePath = expandHomePath(pasted)
        if (fs.existsSync(maybePath) && fs.statSync(maybePath).isFile()) {
          rawKeyContent = fs.readFileSync(maybePath, 'utf8')
          sourceLabel = maybePath
        } else {
          rawKeyContent = pasted
        }
      } else {
        rawKeyContent = pasted
      }
    } else if (pathInput) {
      let keyPath = expandHomePath(pathInput)
      if (keyPath.endsWith('.pub')) {
        const paired = keyPath.slice(0, -4)
        if (fs.existsSync(paired)) {
          keyPath = paired
        } else {
          throw new Error(`选择了公钥文件 (${keyPath})，请改为不含 .pub 后缀的私钥文件`)
        }
      }
      if (!fs.existsSync(keyPath)) {
        throw new Error(`私钥文件不存在: ${keyPath}`)
      }
      rawKeyContent = fs.readFileSync(keyPath, 'utf8')
      sourceLabel = keyPath
    } else {
      const discovered = discoverLocalSshKeys()
      if (discovered.length === 0) {
        throw new Error('未在本地 ~/.ssh 目录检测到可用私钥，请手动选择私钥文件或粘贴私钥内容')
      }
      rawKeyContent = fs.readFileSync(discovered[0].path, 'utf8')
      sourceLabel = discovered[0].displayPath
    }

    const validated = normalizeAndValidatePrivateKey(rawKeyContent, profile.passphrase, sourceLabel)
    config.privateKey = validated.privateKey
    if (profile.passphrase && !validated.clearPassphrase) {
      config.passphrase = String(profile.passphrase)
    }
  } else {
    if (!profile.password && profile.password !== '') {
      throw new Error('请输入 SSH 登录密码')
    }
    config.password = String(profile.password)
  }

  return config
}

function getProfileSessionKey(config) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        config.host,
        config.port,
        config.username,
        config.privateKey || '',
        config.password || '',
        config.passphrase || ''
      ])
    )
    .digest('hex')
    .slice(0, 24)
}

function destroyPooledSession(sessionKey) {
  const entry = pooledSessions.get(sessionKey)
  if (!entry) return
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = null
  }
  pooledSessions.delete(sessionKey)
  try {
    entry.conn?.end?.()
  } catch {
    // ignore
  }
}

function touchPooledSession(sessionKey, entry) {
  if (entry.idleTimer) clearTimeout(entry.idleTimer)
  entry.idleTimer = setTimeout(() => {
    if (pooledSessions.get(sessionKey) === entry) {
      destroyPooledSession(sessionKey)
    }
  }, SESSION_IDLE_MS)
  if (typeof entry.idleTimer.unref === 'function') {
    entry.idleTimer.unref()
  }
}

async function getPooledConnection(profile) {
  const config = buildConnectConfig(profile)
  const sessionKey = getProfileSessionKey(config)
  const existing = pooledSessions.get(sessionKey)

  if (existing) {
    if (existing.ready && existing.conn) {
      touchPooledSession(sessionKey, existing)
      return { conn: existing.conn, sessionKey, config }
    }
    if (existing.connectingPromise) {
      const conn = await existing.connectingPromise
      touchPooledSession(sessionKey, existing)
      return { conn, sessionKey, config }
    }
  }

  const entry = {
    conn: null,
    ready: false,
    idleTimer: null,
    connectingPromise: null
  }
  pooledSessions.set(sessionKey, entry)

  entry.connectingPromise = new Promise((resolve, reject) => {
    const conn = new Client()
    let settled = false

    conn.on('ready', () => {
      if (settled) return
      settled = true
      entry.conn = conn
      entry.ready = true
      entry.connectingPromise = null
      touchPooledSession(sessionKey, entry)
      resolve(conn)
    })

    conn.on('error', (err) => {
      if (!settled) {
        settled = true
        pooledSessions.delete(sessionKey)
        reject(new Error(`SSH 连接失败 (${config.host}:${config.port}): ${err.message}`))
      } else if (pooledSessions.get(sessionKey) === entry) {
        destroyPooledSession(sessionKey)
      }
    })

    conn.on('close', () => {
      if (pooledSessions.get(sessionKey) === entry) {
        destroyPooledSession(sessionKey)
      }
      if (!settled) {
        settled = true
        reject(new Error(`SSH 连接被关闭 (${config.host}:${config.port})`))
      }
    })

    conn.connect(config)
  })

  const conn = await entry.connectingPromise
  return { conn, sessionKey, config }
}

function closeSession(profile) {
  if (!profile || !profile.host) return false
  try {
    const config = buildConnectConfig(profile)
    const sessionKey = getProfileSessionKey(config)
    const existed = pooledSessions.has(sessionKey)
    destroyPooledSession(sessionKey)
    metricsCache.delete(sessionKey)
    return existed
  } catch {
    return false
  }
}

function closeAllSessions() {
  for (const key of Array.from(pooledSessions.keys())) {
    destroyPooledSession(key)
  }
  metricsCache.clear()
}

function withSshConnection(profile, taskFn) {
  const config = buildConnectConfig(profile)
  return new Promise((resolve, reject) => {
    const conn = new Client()
    let settled = false

    const finish = (err, res) => {
      if (settled) return
      settled = true
      try {
        conn.end()
      } catch {
        // ignore cleanup error
      }
      if (err) reject(err)
      else resolve(res)
    }

    conn.on('ready', async () => {
      try {
        const result = await taskFn(conn)
        finish(null, result)
      } catch (err) {
        finish(err)
      }
    })

    conn.on('error', (err) => {
      finish(new Error(`SSH 连接失败 (${config.host}:${config.port}): ${err.message}`))
    })

    conn.connect(config)
  })
}

function runExecOnConn(conn, command, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let stdoutBytes = 0
    let stderrBytes = 0
    let stdoutTruncated = false
    let stderrTruncated = false
    let finished = false
    let activeStream = null

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true
        try {
          activeStream?.close?.()
        } catch {}
        try {
          activeStream?.destroy?.()
        } catch {}
        reject(new Error(`远端命令执行超时 (${Math.round(timeoutMs / 1000)}s)`))
      }
    }, timeoutMs)

    conn.exec(command, (err, stream) => {
      if (err) {
        clearTimeout(timer)
        if (!finished) {
          finished = true
          reject(err)
        }
        return
      }
      if (finished) {
        try {
          stream.close()
        } catch {}
        return
      }
      activeStream = stream

      stream.on('close', (code) => {
        clearTimeout(timer)
        if (!finished) {
          finished = true
          resolve({
            code: typeof code === 'number' ? code : 0,
            stdout,
            stderr
          })
        }
      })

      stream.on('data', (chunk) => {
        if (finished || stdoutTruncated) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
        if (stdoutBytes + buf.length > MAX_OUTPUT_BYTES) {
          const remain = Math.max(0, MAX_OUTPUT_BYTES - stdoutBytes)
          if (remain > 0) stdout += buf.subarray(0, remain).toString('utf8')
          stdout += '\n[输出已截断，超过 2MB 上限]'
          stdoutTruncated = true
          return
        }
        stdoutBytes += buf.length
        stdout += buf.toString('utf8')
      })

      stream.stderr.on('data', (chunk) => {
        if (finished || stderrTruncated) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
        if (stderrBytes + buf.length > MAX_OUTPUT_BYTES) {
          const remain = Math.max(0, MAX_OUTPUT_BYTES - stderrBytes)
          if (remain > 0) stderr += buf.subarray(0, remain).toString('utf8')
          stderr += '\n[错误输出已截断，超过 2MB 上限]'
          stderrTruncated = true
          return
        }
        stderrBytes += buf.length
        stderr += buf.toString('utf8')
      })
    })
  })
}

async function withPooledSsh(profile, taskFn) {
  const { conn, sessionKey } = await getPooledConnection(profile)
  try {
    return await taskFn(conn)
  } catch (err) {
    const msg = err && err.message ? err.message : ''
    if (/Channel open failure|Not connected|ECONNRESET|write after end/i.test(msg)) {
      destroyPooledSession(sessionKey)
      const fresh = await getPooledConnection(profile)
      return taskFn(fresh.conn)
    }
    throw err
  }
}

async function execCommand(profile, command, options = {}) {
  const cmd = String(command || '').trim()
  if (!cmd) throw new Error('执行命令不能为空')
  const timeoutMs = Number(options.timeoutMs) || 30000
  return withPooledSsh(profile, (conn) => runExecOnConn(conn, cmd, timeoutMs))
}

async function testSshConnection(profile) {
  const startedAt = Date.now()
  const res = await execCommand(
    profile,
    'uname -srm && (grep -m1 PRETTY_NAME /etc/os-release 2>/dev/null || echo "Linux")',
    { timeoutMs: 15000 }
  )
  const latencyMs = Date.now() - startedAt
  const lines = res.stdout.trim().split('\n')
  return {
    ok: res.code === 0,
    latencyMs,
    kernel: lines[0] || '',
    os: (lines[1] || '').replace(/^PRETTY_NAME=["']?|["']?$/g, '')
  }
}

function parseCpuTotalsLine(line) {
  const nums = String(line || '').trim().split(/\s+/).slice(1).map(Number)
  const idle = (nums[3] || 0) + (nums[4] || 0)
  const total = nums.reduce((s, v) => s + (v || 0), 0)
  return { total, idle }
}

function parseMetricsOutput(raw, prevSnapshot = null) {
  const sections = {}
  let currentKey = null
  for (const line of String(raw || '').split('\n')) {
    const match = /^__SEC_([A-Z0-9_]+)__$/.exec(line.trim())
    if (match) {
      currentKey = match[1]
      sections[currentKey] = []
    } else if (currentKey) {
      sections[currentKey].push(line)
    }
  }

  const getText = (key) => (sections[key] || []).join('\n').trim()

  // CPU usage from two /proc/stat snapshots or from single snapshot + prevSnapshot
  let cpuUsage = prevSnapshot && typeof prevSnapshot.cpuUsage === 'number' ? prevSnapshot.cpuUsage : 0
  let cpuTotals = null
  const cpuLines = (sections.CPU_STAT || []).map((l) => l.trim()).filter((l) => l.startsWith('cpu '))
  if (cpuLines.length >= 2) {
    const a = parseCpuTotalsLine(cpuLines[0])
    const b = parseCpuTotalsLine(cpuLines[1])
    cpuTotals = b
    const diffTotal = b.total - a.total
    const diffIdle = b.idle - a.idle
    if (diffTotal > 0) {
      cpuUsage = Math.max(0, Math.min(100, Number((((diffTotal - diffIdle) / diffTotal) * 100).toFixed(1))))
    }
  } else if (cpuLines.length === 1) {
    const current = parseCpuTotalsLine(cpuLines[0])
    cpuTotals = current
    if (prevSnapshot?.cpuTotals) {
      const diffTotal = current.total - prevSnapshot.cpuTotals.total
      const diffIdle = current.idle - prevSnapshot.cpuTotals.idle
      if (diffTotal > 0) {
        cpuUsage = Math.max(0, Math.min(100, Number((((diffTotal - diffIdle) / diffTotal) * 100).toFixed(1))))
      }
    }
  }

  // Meminfo
  const memMap = {}
  for (const line of sections.MEM || []) {
    const m = /^([A-Za-z0-9_()]+):\s+(\d+)/.exec(line.trim())
    if (m) memMap[m[1]] = Number(m[2])
  }
  const memTotalMb = Math.round((memMap.MemTotal || 0) / 1024)
  const memAvailMb = Math.round((memMap.MemAvailable ?? memMap.MemFree ?? 0) / 1024)
  const memUsedMb = Math.max(0, memTotalMb - memAvailMb)
  const swapTotalMb = Math.round((memMap.SwapTotal || 0) / 1024)
  const swapFreeMb = Math.round((memMap.SwapFree || 0) / 1024)

  // Disk df -Pm /
  let diskTotalMb = 0
  let diskUsedMb = 0
  let diskAvailMb = 0
  let diskPercent = 0
  const dfLines = (sections.DISK || []).map((l) => l.trim()).filter(Boolean)
  if (dfLines.length >= 2) {
    const parts = dfLines[1].split(/\s+/)
    diskTotalMb = Number(parts[1]) || 0
    diskUsedMb = Number(parts[2]) || 0
    diskAvailMb = Number(parts[3]) || 0
    diskPercent = parseInt(parts[4] || '0', 10) || 0
  }

  // Network RX/TX
  let rxBytes = 0
  let txBytes = 0
  const interfaces = []
  for (const line of sections.NET || []) {
    const m = /^\s*([a-zA-Z0-9._-]+):\s*(.+)$/.exec(line)
    if (!m || m[1] === 'lo') continue
    const nums = m[2].trim().split(/\s+/).map(Number)
    const rx = nums[0] || 0
    const tx = nums[8] || 0
    rxBytes += rx
    txBytes += tx
    interfaces.push({ name: m[1], rxBytes: rx, txBytes: tx })
  }

  let rxSpeedBps = 0
  let txSpeedBps = 0
  if (prevSnapshot && typeof prevSnapshot.rxBytes === 'number' && typeof prevSnapshot.timestamp === 'number') {
    const elapsedSec = Math.max(0.2, (Date.now() - prevSnapshot.timestamp) / 1000)
    const rxDiff = rxBytes - prevSnapshot.rxBytes
    const txDiff = txBytes - prevSnapshot.txBytes
    rxSpeedBps = rxDiff >= 0 ? Math.round(rxDiff / elapsedSec) : 0
    txSpeedBps = txDiff >= 0 ? Math.round(txDiff / elapsedSec) : 0
  }

  // Services (require 3 fields, ignore stray status tokens like "inactive")
  const INVALID_SVC_NAMES = new Set(['inactive', 'active', 'failed', 'activating', 'deactivating', 'unknown'])
  const servicesMap = new Map()
  for (const line of sections.SERVICES || []) {
    const parts = line.trim().split('|')
    if (parts.length < 3) continue
    const name = parts[0].trim()
    const rawStatus = (parts[1] || '').trim()
    const installedFlag = (parts[2] || '').trim()
    if (!name || INVALID_SVC_NAMES.has(name) || servicesMap.has(name)) continue
    const isActive = rawStatus === 'active'
    servicesMap.set(name, {
      name,
      active: isActive,
      status: rawStatus || 'inactive',
      installed: isActive || installedFlag === '1'
    })
  }
  const services = Array.from(servicesMap.values()).sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1
    if (a.installed !== b.installed) return a.installed ? -1 : 1
    return 0
  })

  // Ports
  const ports = (sections.PORTS || [])
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('Netid') && !l.startsWith('Proto'))
    .slice(0, 30)

  const osRaw = getText('OS')
  const osMatch = /PRETTY_NAME=["']?([^"'\n]+)["']?/.exec(osRaw)

  return {
    collectedAt: new Date().toISOString(),
    hostname: getText('HOSTNAME'),
    os: osMatch ? osMatch[1] : osRaw || 'Linux',
    kernel: getText('KERNEL'),
    arch: getText('ARCH'),
    uptimeSeconds: Math.floor(parseFloat(getText('UPTIME').split(/\s+/)[0] || '0')),
    loadAvg: getText('LOAD').split(/\s+/).slice(0, 3).join(' '),
    cpuCores: parseInt(getText('CORES') || '1', 10) || 1,
    cpuModel: getText('CPU_MODEL'),
    cpuUsage,
    cpuTotals,
    memTotalMb,
    memUsedMb,
    memAvailMb,
    swapTotalMb,
    swapUsedMb: Math.max(0, swapTotalMb - swapFreeMb),
    diskTotalMb,
    diskUsedMb,
    diskAvailMb,
    diskPercent,
    rxBytes,
    txBytes,
    rxSpeedBps,
    txSpeedBps,
    interfaces,
    bbr: getText('BBR'),
    publicIp: getText('PUBLIC_IP'),
    services,
    ports
  }
}

function buildMetricsProbeScript(useLight = false) {
  const servicesList = 'sing-box xray v2ray mihomo clash hysteria-server shadowsocks-rust ssserver'
  const serviceProbeSnippet = `
PS_LIST=$(ps -eo args 2>/dev/null)
echo "__SEC_SERVICES__"
for s in ${servicesList}; do
  st=$(systemctl is-active "$s" 2>/dev/null | head -n1)
  [ -z "$st" ] && st="inactive"
  inst=0
  if [ "$st" = "active" ] || command -v "$s" >/dev/null 2>&1 || [ -f "/etc/systemd/system/$s.service" ] || [ -f "/lib/systemd/system/$s.service" ]; then
    inst=1
  fi
  if [ "$st" != "active" ]; then
    if [ "$s" = "xray" ]; then
      if printf '%s\\n' "$PS_LIST" | grep -E "(^|/)(xray|xray-linux[^ ]*)( |$)" | grep -v grep >/dev/null 2>&1; then
        st="active"
        inst=1
      fi
    elif printf '%s\\n' "$PS_LIST" | grep -E "(^|/)$s( |$)" | grep -v grep >/dev/null 2>&1; then
      st="active"
      inst=1
    fi
  fi
  echo "$s|$st|$inst"
done
`

  if (useLight) {
    return `
echo "__SEC_UPTIME__"
cat /proc/uptime 2>/dev/null || echo 0
echo "__SEC_LOAD__"
cat /proc/loadavg 2>/dev/null || uptime
echo "__SEC_CPU_STAT__"
grep '^cpu ' /proc/stat 2>/dev/null
echo "__SEC_MEM__"
cat /proc/meminfo 2>/dev/null
echo "__SEC_DISK__"
df -Pm / 2>/dev/null
echo "__SEC_NET__"
cat /proc/net/dev 2>/dev/null
${serviceProbeSnippet}
`
  }

  return `
echo "__SEC_HOSTNAME__"
hostname 2>/dev/null || echo unknown
echo "__SEC_OS__"
grep -m1 PRETTY_NAME /etc/os-release 2>/dev/null || uname -s
echo "__SEC_KERNEL__"
uname -r
echo "__SEC_ARCH__"
uname -m
echo "__SEC_UPTIME__"
cat /proc/uptime 2>/dev/null || echo 0
echo "__SEC_LOAD__"
cat /proc/loadavg 2>/dev/null || uptime
echo "__SEC_CORES__"
nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null || echo 1
echo "__SEC_CPU_MODEL__"
awk -F: '/model name|Model/{print $2; exit}' /proc/cpuinfo 2>/dev/null | sed 's/^ *//'
echo "__SEC_CPU_STAT__"
grep '^cpu ' /proc/stat 2>/dev/null
sleep 0.25
grep '^cpu ' /proc/stat 2>/dev/null
echo "__SEC_MEM__"
cat /proc/meminfo 2>/dev/null
echo "__SEC_DISK__"
df -Pm / 2>/dev/null
echo "__SEC_NET__"
cat /proc/net/dev 2>/dev/null
echo "__SEC_BBR__"
sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo unknown
echo "__SEC_PUBLIC_IP__"
(curl -4fsSL --max-time 2 https://api.ipify.org 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}')
${serviceProbeSnippet}
echo "__SEC_PORTS__"
ss -tulnp 2>/dev/null | head -n 30 || netstat -tulnp 2>/dev/null | head -n 30
`
}

async function collectSystemMetrics(profile, options = {}) {
  const config = buildConnectConfig(profile)
  const sessionKey = getProfileSessionKey(config)
  const cached = metricsCache.get(sessionKey) || {
    staticInfo: null,
    prevCpuTotals: null,
    prevCpuUsage: 0,
    prevRxBytes: null,
    prevTxBytes: null,
    prevTimestamp: null,
    tickCount: 0
  }

  const useLight =
    Boolean(options.light) &&
    Boolean(cached.staticInfo) &&
    cached.tickCount > 0 &&
    cached.tickCount % 15 !== 0

  const probeScript = buildMetricsProbeScript(useLight)

  const res = await execCommand(profile, `sh -c ${shellQuote(probeScript)}`, {
    timeoutMs: useLight ? 10000 : 20000
  })

  const prevSnapshot =
    cached.prevTimestamp !== null
      ? {
          cpuTotals: cached.prevCpuTotals,
          cpuUsage: cached.prevCpuUsage,
          rxBytes: cached.prevRxBytes,
          txBytes: cached.prevTxBytes,
          timestamp: cached.prevTimestamp
        }
      : null

  const parsed = parseMetricsOutput(res.stdout, prevSnapshot)
  const merged = useLight
    ? {
        ...parsed,
        hostname: cached.staticInfo.hostname,
        os: cached.staticInfo.os,
        kernel: cached.staticInfo.kernel,
        arch: cached.staticInfo.arch,
        cpuCores: cached.staticInfo.cpuCores,
        cpuModel: cached.staticInfo.cpuModel,
        bbr: cached.staticInfo.bbr,
        publicIp: cached.staticInfo.publicIp,
        ports: cached.staticInfo.ports
      }
    : parsed

  if (!useLight) {
    cached.staticInfo = {
      hostname: merged.hostname,
      os: merged.os,
      kernel: merged.kernel,
      arch: merged.arch,
      cpuCores: merged.cpuCores,
      cpuModel: merged.cpuModel,
      bbr: merged.bbr,
      publicIp: merged.publicIp,
      ports: merged.ports
    }
  }

  cached.prevCpuTotals = merged.cpuTotals
  cached.prevCpuUsage = merged.cpuUsage
  cached.prevRxBytes = merged.rxBytes
  cached.prevTxBytes = merged.txBytes
  cached.prevTimestamp = Date.now()
  cached.tickCount += 1
  metricsCache.set(sessionKey, cached)

  return merged
}

function parseDiscoveryOutput(raw) {
  const sections = {}
  let currentKey = null
  for (const line of String(raw || '').split('\n')) {
    const match = /^__DISC_([A-Z0-9_]+)__$/.exec(line.trim())
    if (match) {
      currentKey = match[1]
      sections[currentKey] = []
    } else if (currentKey) {
      sections[currentKey].push(line)
    }
  }

  const getText = (key) => (sections[key] || []).join('\n').trim()
  const services = []
  for (const line of sections.SERVICES || []) {
    const parts = line.trim().split('|')
    if (parts.length < 3) continue
    const [name, activeFlag, installedFlag, configPath] = parts
    if (!name) continue
    services.push({
      name,
      active: activeFlag === '1',
      installed: installedFlag === '1',
      configPath: configPath || ''
    })
  }

  const primaryService = getText('PRIMARY_SERVICE')
  const configPath = getText('CONFIG_PATH')
  const b64 = getText('CONFIG_B64').replace(/\s+/g, '')
  let rawContent = ''
  if (b64) {
    try {
      rawContent = Buffer.from(b64, 'base64').toString('utf8')
    } catch {
      rawContent = ''
    }
  }

  if (!primaryService && !rawContent && !services.some((s) => s.active || s.installed)) {
    return {
      found: false,
      services,
      primaryService: '',
      configPath: '',
      format: 'other',
      writableAsYaml: false,
      yamlText: '',
      rawContent: '',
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

  const parsed = configStore.parseRemoteProxyConfig({
    serviceName: primaryService || services.find((s) => s.active || s.installed)?.name || '',
    configPath,
    rawContent
  })

  return {
    ...parsed,
    found: true,
    services
  }
}

function buildDiscoveryProbeScript() {
  return `
echo "__DISC_PS__"
ps -eo args 2>/dev/null | grep -Ei 'mihomo|clash|sing-box|xray|v2ray|hysteria|shadowsocks|ssserver|ss-server|trojan|tuic|snell|x-ui|3x-ui|s-ui|marzban|naive|gost|realm|v2raya|dae' | grep -v grep | head -n 60
echo "__DISC_SYSTEMD__"
UNITS="mihomo clash clash-meta sing-box xray v2ray hysteria-server hysteria shadowsocks-rust ssserver x-ui 3x-ui s-ui trojan-go tuic snell"
RUNNING_UNITS=$(systemctl list-units --type=service --state=running --no-legend 2>/dev/null | awk '{print $1}' | sed 's/\\.service$//' | grep -Ei 'mihomo|clash|sing-box|xray|v2ray|hysteria|shadowsocks|ssserver|trojan|tuic|snell|x-ui|marzban' || true)
ALL_UNITS=$(printf '%s\n%s\n' $UNITS $RUNNING_UNITS | awk 'NF && !seen[$0]++')
for u in $ALL_UNITS; do
  st=$(systemctl is-active "$u" 2>/dev/null | head -n1)
  [ -z "$st" ] && st="inactive"
  inst=0
  if [ "$st" = "active" ] || command -v "$u" >/dev/null 2>&1 || [ -f "/etc/systemd/system/$u.service" ] || [ -f "/lib/systemd/system/$u.service" ]; then
    inst=1
  fi
  exec_line=""
  if [ "$inst" = "1" ]; then
    exec_line=$(systemctl cat "$u" 2>/dev/null | grep -m1 '^ExecStart=' | sed 's/^ExecStart=//' | tr '\\r\\n' '  ')
  fi
  echo "$u|$st|$inst|$exec_line"
done
echo "__DISC_FILES__"
for d in /etc/mihomo /etc/clash /etc/clash-meta /opt/clash /opt/mihomo /etc/sing-box /usr/local/etc/sing-box /etc/xray /usr/local/etc/xray /etc/v2ray /usr/local/etc/v2ray /usr/local/x-ui/bin /etc/x-ui /var/lib/marzban /etc/hysteria /etc/shadowsocks-rust /etc/shadowsocks /etc/shadowsocks-libev /etc/trojan-go /etc/tuic /etc/snell "$HOME/.config/mihomo" "$HOME/.config/clash" /root/.config/mihomo /root/.config/clash /root/sing-box /root/xray /root/hysteria; do
  if [ -d "$d" ]; then
    find "$d" -maxdepth 2 -type f \\( -name '*.yaml' -o -name '*.yml' -o -name '*.json' -o -name '*.conf' \\) 2>/dev/null
  fi
done | awk 'NF && !seen[$0]++' | head -n 80
`
}

function inferServiceFromText(text) {
  const s = String(text || '').toLowerCase()
  if (/mihomo|clash-meta|clash\.meta/.test(s)) return 'mihomo'
  if (/clash/.test(s)) return 'clash'
  if (/sing-box/.test(s)) return 'sing-box'
  if (/xray|x-ui|3x-ui/.test(s)) return 'xray'
  if (/v2ray/.test(s)) return 'v2ray'
  if (/hysteria/.test(s)) return 'hysteria-server'
  if (/shadowsocks-rust|ssserver|ss-rust/.test(s)) return 'shadowsocks-rust'
  if (/shadowsocks|ss-server/.test(s)) return 'ssserver'
  if (/trojan/.test(s)) return 'trojan'
  if (/tuic/.test(s)) return 'tuic'
  if (/snell/.test(s)) return 'snell'
  if (/marzban/.test(s)) return 'sing-box'
  return ''
}

function getServiceWeight(serviceName) {
  switch (serviceName) {
    case 'mihomo':
    case 'clash':
    case 'clash-meta':
      return 5
    case 'sing-box':
      return 4
    case 'xray':
    case 'v2ray':
      return 3
    case 'hysteria-server':
    case 'shadowsocks-rust':
      return 2
    default:
      return 1
  }
}

function stripOuterQuotes(val) {
  const trimmed = String(val || '').trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function extractConfigPathFromCmdline(cmdline, serviceHint = '') {
  const line = String(cmdline || '').trim()
  if (!line) return { configPath: '', isDir: false }

  const dirMatch = /(?:^|\s)(?:-d|--config-dir|-C|--confdir|-confdir)(?:=|\s+)("[^"]+"|'[^']+'|\S+)/.exec(line)
  const fileMatch = /(?:^|\s)(?:--config|-config|-c|-f)(?:=|\s+)("[^"]+"|'[^']+'|\S+)/.exec(line)

  if (fileMatch) {
    const rawPath = stripOuterQuotes(fileMatch[1])
    if (rawPath && rawPath !== 'stdin' && rawPath !== '-') {
      return { configPath: rawPath, isDir: false }
    }
  }
  if (dirMatch) {
    const rawDir = stripOuterQuotes(dirMatch[1]).replace(/\/+$/, '')
    if (rawDir) {
      if (/(?:^|\s)(?:-C|--confdir|-confdir)/.test(dirMatch[0])) {
        return { configPath: rawDir, isDir: true }
      }
      if (serviceHint === 'mihomo' || serviceHint === 'clash' || /mihomo|clash/.test(line)) {
        return { configPath: `${rawDir}/config.yaml`, isDir: false }
      }
      return { configPath: `${rawDir}/config.json`, isDir: false }
    }
  }
  return { configPath: '', isDir: false }
}

function extractDiscoveryCandidates(probeStdout) {
  const sections = {}
  let currentKey = null
  for (const line of String(probeStdout || '').split('\n')) {
    const match = /^__DISC_([A-Z0-9_]+)__$/.exec(line.trim())
    if (match) {
      currentKey = match[1]
      sections[currentKey] = []
    } else if (currentKey) {
      sections[currentKey].push(line)
    }
  }

  const psLines = (sections.PS || []).map((l) => l.trim()).filter(Boolean)
  const systemdLines = (sections.SYSTEMD || []).map((l) => l.trim()).filter(Boolean)
  const filePaths = (sections.FILES || []).map((l) => l.trim()).filter(Boolean)

  const fileSet = new Set(filePaths)
  const servicesMap = new Map()
  const candidateMap = new Map()

  const addCandidate = (serviceName, configPath, score, active, isDir = false) => {
    if (!configPath) return
    const key = configPath
    const existing = candidateMap.get(key)
    if (!existing || score > existing.score) {
      candidateMap.set(key, {
        serviceName: serviceName || inferServiceFromText(configPath) || 'proxy',
        configPath,
        score,
        active: Boolean(active),
        isDir: Boolean(isDir)
      })
    }
  }

  const upsertService = (name, patch) => {
    if (!name) return
    const prev = servicesMap.get(name) || { name, active: false, installed: false, configPath: '' }
    servicesMap.set(name, {
      name,
      active: prev.active || Boolean(patch.active),
      installed: prev.installed || Boolean(patch.installed) || Boolean(patch.active),
      configPath: prev.configPath || patch.configPath || ''
    })
  }

  for (const line of psLines) {
    const svc = inferServiceFromText(line)
    if (!svc) continue
    const extracted = extractConfigPathFromCmdline(line, svc)
    let resolvedPath = extracted.configPath
    if (!resolvedPath && !extracted.isDir) {
      const matchedFile = filePaths.find((fp) => inferServiceFromText(fp) === svc)
      if (matchedFile) resolvedPath = matchedFile
    }
    upsertService(svc, { active: true, installed: true, configPath: resolvedPath })
    if (resolvedPath) {
      const baseScore = extracted.configPath ? 140 : 100
      addCandidate(svc, resolvedPath, baseScore + getServiceWeight(svc), true, extracted.isDir)
    }
  }

  for (const line of systemdLines) {
    const firstSep = line.indexOf('|')
    const secondSep = line.indexOf('|', firstSep + 1)
    const thirdSep = line.indexOf('|', secondSep + 1)
    if (firstSep === -1 || secondSep === -1) continue
    const unit = line.slice(0, firstSep).trim()
    const state = line.slice(firstSep + 1, secondSep).trim()
    const instFlag = thirdSep === -1 ? line.slice(secondSep + 1).trim() : line.slice(secondSep + 1, thirdSep).trim()
    const execStart = thirdSep === -1 ? '' : line.slice(thirdSep + 1).trim()
    const canonicalSvc = inferServiceFromText(unit) || unit
    const isActive = state === 'active'
    const isInstalled = isActive || instFlag === '1'
    const extracted = extractConfigPathFromCmdline(execStart, canonicalSvc)
    let resolvedPath = extracted.configPath
    if (!resolvedPath && isInstalled) {
      const matchedFile = filePaths.find((fp) => inferServiceFromText(fp) === canonicalSvc)
      if (matchedFile) resolvedPath = matchedFile
    }
    upsertService(canonicalSvc, { active: isActive, installed: isInstalled, configPath: resolvedPath })
    if (resolvedPath) {
      const baseScore = isActive ? (extracted.configPath ? 120 : 100) : isInstalled ? 60 : 30
      addCandidate(canonicalSvc, resolvedPath, baseScore + getServiceWeight(canonicalSvc), isActive, extracted.isDir)
    }
  }

  for (const fp of filePaths) {
    const svc = inferServiceFromText(fp) || 'proxy'
    const svcEntry = servicesMap.get(svc)
    if (svc && (!svcEntry || !svcEntry.configPath)) {
      upsertService(svc, { installed: true, configPath: fp })
    }
    addCandidate(svc, fp, (svcEntry?.active ? 90 : 35) + getServiceWeight(svc), Boolean(svcEntry?.active), false)
  }

  // If a -d config.yaml resolved path does not appear in __DISC_FILES__, prefer existing files when equal
  const candidates = Array.from(candidateMap.values()).sort((a, b) => {
    const aExists = fileSet.has(a.configPath) ? 1 : 0
    const bExists = fileSet.has(b.configPath) ? 1 : 0
    if (b.score !== a.score) return b.score - a.score
    return bExists - aExists
  })

  const services = Array.from(servicesMap.values()).sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1
    if (a.installed !== b.installed) return a.installed ? -1 : 1
    return getServiceWeight(b.name) - getServiceWeight(a.name)
  })

  const primary = candidates[0] || (() => {
    const activeSvc = services.find((s) => s.active || s.installed)
    return activeSvc ? { serviceName: activeSvc.name, configPath: activeSvc.configPath || '', isDir: false, active: activeSvc.active } : null
  })()

  return {
    services,
    candidates: candidates.map(({ serviceName, configPath, active, isDir }) => ({
      serviceName,
      configPath,
      active,
      isDir
    })),
    primary
  }
}

async function readRemoteConfigWithFallback(profile, targetPath, isDir = false) {
  const cleanPath = String(targetPath || '').trim()
  if (!cleanPath) return ''

  if (!isDir) {
    try {
      const content = await readRemoteFile(profile, cleanPath)
      if (content && content.trim()) return content
    } catch {
      // fall through to sudo/shell fallback
    }
  }

  const readScript = `
TARGET=${shellQuote(cleanPath)}
read_file_cmd() {
  if [ -r "$1" ]; then
    head -c 524288 "$1" 2>/dev/null
  elif command -v sudo >/dev/null 2>&1; then
    sudo -n head -c 524288 "$1" 2>/dev/null || true
  fi
}
if [ -d "$TARGET" ]; then
  if [ -f "$TARGET/config.json" ]; then
    read_file_cmd "$TARGET/config.json" | base64 | tr -d '\n'
  elif [ -f "$TARGET/config.yaml" ]; then
    read_file_cmd "$TARGET/config.yaml" | base64 | tr -d '\n'
  else
    first_f=$(find "$TARGET" -maxdepth 1 -type f \\( -name '*.json' -o -name '*.yaml' -o -name '*.yml' \\) 2>/dev/null | sort | head -n1)
    [ -n "$first_f" ] && read_file_cmd "$first_f" | base64 | tr -d '\n'
  fi
elif [ -f "$TARGET" ]; then
  read_file_cmd "$TARGET" | base64 | tr -d '\n'
fi
`
  const res = await execCommand(profile, `sh -c ${shellQuote(readScript)}`, { timeoutMs: 15000 })
  const b64 = String(res.stdout || '').replace(/\s+/g, '')
  if (!b64) return ''
  try {
    return Buffer.from(b64, 'base64').toString('utf8')
  } catch {
    return ''
  }
}

async function discoverRemoteProxy(profile, options = {}) {
  const probeScript = buildDiscoveryProbeScript()
  const probeRes = await execCommand(profile, `sh -c ${shellQuote(probeScript)}`, { timeoutMs: 20000 })
  const extracted = extractDiscoveryCandidates(probeRes.stdout)

  const requestedPath = String(options.configPath || '').trim()
  const chosenCandidate =
    (requestedPath && extracted.candidates.find((c) => c.configPath === requestedPath)) ||
    (requestedPath ? { serviceName: inferServiceFromText(requestedPath) || extracted.primary?.serviceName || 'proxy', configPath: requestedPath, isDir: false } : extracted.primary)

  if (!chosenCandidate && extracted.services.length === 0) {
    return {
      found: false,
      services: [],
      candidates: [],
      primaryService: '',
      configPath: '',
      format: 'other',
      writableAsYaml: false,
      yamlText: '',
      rawContent: '',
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

  const targetPath = chosenCandidate?.configPath || ''
  let rawContent = ''
  if (targetPath) {
    rawContent = await readRemoteConfigWithFallback(profile, targetPath, Boolean(chosenCandidate?.isDir))
  }

  const parsed = configStore.parseRemoteProxyConfig({
    serviceName: chosenCandidate?.serviceName || extracted.services[0]?.name || 'proxy',
    configPath: targetPath,
    rawContent
  })

  return {
    ...parsed,
    found: true,
    services: extracted.services,
    candidates: extracted.candidates
  }
}

async function manageService(profile, serviceName, action) {
  const safeName = validateServiceName(serviceName)
  const allowedActions = ['start', 'stop', 'restart', 'status', 'enable', 'disable', 'logs']
  if (!allowedActions.includes(action)) {
    throw new Error(`不支持的服务操作: ${action}`)
  }

  let cmd
  if (action === 'logs') {
    cmd = `journalctl -u ${shellQuote(safeName)} -n 120 --no-pager 2>&1`
  } else if (action === 'status') {
    cmd = `systemctl status ${shellQuote(safeName)} --no-pager -l 2>&1`
  } else {
    cmd = `if [ "$(id -u)" -eq 0 ]; then systemctl ${action} ${shellQuote(safeName)}; else sudo systemctl ${action} ${shellQuote(safeName)}; fi && systemctl is-active ${shellQuote(safeName)} || true`
  }

  return execCommand(profile, cmd, { timeoutMs: 20000 })
}

async function readRemoteFile(profile, remotePath) {
  const target = String(remotePath || '').trim()
  if (!target) throw new Error('远端文件路径不能为空')

  return withPooledSsh(profile, (conn) => {
    return new Promise((resolve, reject) => {
      conn.sftp((err, sftp) => {
        if (err) return reject(err)
        sftp.readFile(target, 'utf8', (readErr, data) => {
          if (readErr) {
            return reject(new Error(`读取远端文件失败 (${target}): ${readErr.message}`))
          }
          resolve(String(data))
        })
      })
    })
  })
}

async function writeRemoteFile(profile, remotePath, content, options = {}) {
  const target = String(remotePath || '').trim()
  if (!target) throw new Error('远端文件路径不能为空')

  if (options?.backup) {
    const bakPath = `${target}.bak`
    try {
      await execCommand(
        profile,
        `[ -f ${shellQuote(target)} ] && cp -p ${shellQuote(target)} ${shellQuote(bakPath)} || true`,
        { timeoutMs: 8000 }
      )
    } catch {
      // ignore backup failure if file doesn't exist
    }
  }

  return withPooledSsh(profile, (conn) => {
    return new Promise((resolve, reject) => {
      conn.sftp((err, sftp) => {
        if (err) return reject(err)
        sftp.writeFile(target, String(content ?? ''), 'utf8', (writeErr) => {
          if (writeErr) {
            return reject(new Error(`写入远端文件失败 (${target}): ${writeErr.message}`))
          }
          resolve({ ok: true, remotePath: target })
        })
      })
    })
  })
}

function openTunnel(profile, options = {}) {
  const connectConfig = buildConnectConfig(profile)
  const remoteHost = String(options.remoteHost || '127.0.0.1').trim()
  const remotePort = normalizePort(options.remotePort || 9090)
  const requestedLocalPort = options.localPort ? normalizePort(options.localPort) : 0

  return new Promise((resolve, reject) => {
    const conn = new Client()
    let server = null
    let settled = false

    const fail = (err) => {
      if (settled) return
      settled = true
      try {
        server?.close()
      } catch {}
      try {
        conn.end()
      } catch {}
      reject(err)
    }

    conn.on('ready', () => {
      server = net.createServer((sock) => {
        conn.forwardOut(
          sock.remoteAddress || '127.0.0.1',
          sock.remotePort || 0,
          remoteHost,
          remotePort,
          (err, stream) => {
            if (err) {
              sock.destroy()
              return
            }
            sock.pipe(stream).pipe(sock)
            sock.on('error', () => stream.end())
            stream.on('error', () => sock.destroy())
          }
        )
      })

      server.on('error', (err) => {
        fail(new Error(`本地隧道端口监听失败: ${err.message}`))
      })

      server.listen(requestedLocalPort, '127.0.0.1', () => {
        const addr = server.address()
        const localPort = typeof addr === 'object' && addr ? addr.port : requestedLocalPort
        const tunnelId = crypto.randomUUID()
        const info = {
          tunnelId,
          profileId: profile.id || '',
          profileName: profile.name || connectConfig.host,
          host: connectConfig.host,
          localHost: '127.0.0.1',
          localPort,
          remoteHost,
          remotePort,
          createdAt: new Date().toISOString()
        }
        activeTunnels.set(tunnelId, { info, conn, server })
        settled = true
        resolve(info)
      })
    })

    conn.on('close', () => {
      for (const [id, entry] of activeTunnels.entries()) {
        if (entry.conn === conn) {
          try {
            entry.server.close()
          } catch {}
          activeTunnels.delete(id)
        }
      }
    })

    conn.on('error', (err) => {
      fail(new Error(`SSH 隧道建立失败: ${err.message}`))
    })

    conn.connect(connectConfig)
  })
}

function closeTunnel(tunnelId) {
  const entry = activeTunnels.get(tunnelId)
  if (!entry) return false
  try {
    entry.server.close()
  } catch {}
  try {
    entry.conn.end()
  } catch {}
  activeTunnels.delete(tunnelId)
  return true
}

function listTunnels() {
  return Array.from(activeTunnels.values()).map((entry) => entry.info)
}

function closeAllTunnels() {
  for (const id of Array.from(activeTunnels.keys())) {
    closeTunnel(id)
  }
}

module.exports = {
  shellQuote,
  expandHomePath,
  validateServiceName,
  normalizeAndValidatePrivateKey,
  discoverLocalSshKeys,
  parseSshConfigText,
  discoverSshConfigHosts,
  buildConnectConfig,
  buildMetricsProbeScript,
  buildDiscoveryProbeScript,
  extractDiscoveryCandidates,
  execCommand,
  testSshConnection,
  collectSystemMetrics,
  parseMetricsOutput,
  discoverRemoteProxy,
  parseDiscoveryOutput,
  closeSession,
  closeAllSessions,
  manageService,
  readRemoteFile,
  writeRemoteFile,
  openTunnel,
  closeTunnel,
  listTunnels,
  closeAllTunnels
}
