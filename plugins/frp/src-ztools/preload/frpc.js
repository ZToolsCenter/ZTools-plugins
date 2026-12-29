const fs = require('node:fs')
const path = require('node:path')
const { spawn: nodeSpawn } = require('node:child_process')

const KEY = 'frpc-client-v1'
const active = state => !!state?.child || ['starting', 'running', 'stopping'].includes(state?.status)
const port = value => Number.isInteger(value) && value > 0 && value <= 65535
const host = value => typeof value === 'string' && value.length > 0 && value.length <= 253 && !/[\s/\\"'\x00-\x1f]/.test(value)
const domains = value => String(value || '').split(',').map(v => v.trim()).filter(Boolean)

function validateServer(server) {
  if (server === undefined) return
  validateWebOptions(server || {})
  if (!server || !host(server.serverAddr) || !port(server.serverPort) || typeof server.token !== 'string' || server.token.length > 4096) throw new Error('默认服务器地址、端口或 Token 格式无效')
}
function validateWebOptions(t) {
  for (const p of [t.httpPort, t.httpsPort]) if (p != null && !port(p)) throw new Error('vhost 端口无效')
  if (t.checkPath && (!t.checkPath.startsWith('/') || /[\s\r\n]/.test(t.checkPath))) throw new Error('检测路径须以 / 开头且不含空格')
  if (t.expectedStatus != null && (!Number.isInteger(t.expectedStatus) || t.expectedStatus < 100 || t.expectedStatus > 599)) throw new Error('期望状态码无效')
}
function checkConflicts(list) {
  const keys = new Map()
  for (const t of list) {
    const resources = [`代理名 ${t.name}`, ...(['tcp','udp'].includes(t.type) ? [`${t.type} 端口 ${t.remotePort}`] : (t.domainMode === 'subdomain' ? [`${t.subdomain}.${t.subdomainHost}`] : domains(t.domains)).map(d => `${t.type} 域名 ${d.toLowerCase()}`))]
    for (const r of new Set(resources)) {
      const k = JSON.stringify([t.serverAddr.toLowerCase(), t.serverPort, r]); const other = keys.get(k)
      if (other) throw new Error(`「${other}」与「${t.name}」冲突：${r}`)
      keys.set(k, t.name)
    }
  }
}

function validateTunnel(t) {
  if (!t || !/^[a-zA-Z0-9_-]{1,80}$/.test(t.id)) throw new Error('隧道 ID 无效')
  if (typeof t.name !== 'string' || !t.name.trim() || t.name.length > 80) throw new Error('名称需为 1–80 个字符')
  if (!['tcp', 'udp', 'http', 'https'].includes(t.type)) throw new Error('不支持的协议')
  if (!host(t.serverAddr) || !host(t.localIP)) throw new Error('服务器和本地地址不能包含协议、路径或空格')
  if (!port(t.serverPort) || !port(t.localPort)) throw new Error('端口必须是 1–65535 的整数')
  if (typeof t.token !== 'string' || t.token.length > 4096) throw new Error('Token 格式无效')
  if (['tcp', 'udp'].includes(t.type) && !port(t.remotePort)) throw new Error('远程端口必须是 1–65535 的整数')
  if (['http', 'https'].includes(t.type)) {
    validateWebOptions(t)
    if (t.domainMode === 'subdomain') {
      if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(t.subdomain || '')) throw new Error('请填写有效子域名前缀，例如 example（不含根域名）')
      if (!/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z0-9-]+$/.test(t.subdomainHost || '')) throw new Error('请填写服务端子域名根域，例如 web.alanblxc.ren')
      return t
    }
    const list = domains(t.domains)
    if (!list.length || list.some(d => d.length > 253 || !/^(?:\*\.)?(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z0-9-]+$/.test(d))) throw new Error('请填写有效域名，多个域名用英文逗号分隔')
  }
  return t
}

function toToml(t) {
  validateTunnel(t)
  const q = value => JSON.stringify(value)
  return [
    `serverAddr = ${q(t.serverAddr)}`, `serverPort = ${t.serverPort}`,
    'loginFailExit = false', 'log.to = "console"', 'log.level = "info"', 'log.disablePrintColor = true',
    ...(t.token ? ['auth.method = "token"', `auth.token = ${q(t.token)}`] : []),
    '', '[[proxies]]', `name = ${q(t.name)}`, `type = ${q(t.type)}`,
    `localIP = ${q(t.localIP)}`, `localPort = ${t.localPort}`,
    ...(['tcp', 'udp'].includes(t.type) ? [`remotePort = ${t.remotePort}`] : t.domainMode === 'subdomain' ? [`subdomain = ${q(t.subdomain)}`] : [`customDomains = ${JSON.stringify(domains(t.domains))}`]), ''
  ].join('\n')
}

function createFrpcService({ storage, configDir, bundledExecutable = '', spawn = nodeSpawn }) {
  const states = new Map()
  const configPath = id => path.join(configDir, `${id}.toml`)
  const clean = id => { try { fs.unlinkSync(configPath(id)) } catch (_) { /* File may already be gone. */ } }
  function load() {
    const saved = storage.getItem(KEY)
    if (saved == null) return { executable: '', tunnels: [] }
    if (saved.version !== 1 || typeof saved.executable !== 'string' || !Array.isArray(saved.tunnels)) throw new Error('已保存配置格式不受支持，请检查插件数据库')
    saved.tunnels.forEach(validateTunnel)
    validateServer(saved.defaultServer)
    return structuredClone({ executable: saved.executable, tunnels: saved.tunnels, ...(saved.startupIds?.length ? { startupIds: saved.startupIds } : {}), ...(saved.defaultServer ? { defaultServer: saved.defaultServer } : {}) })
  }
  function save(config) {
    if (!config || typeof config.executable !== 'string' || !Array.isArray(config.tunnels)) throw new Error('配置格式无效')
    config.tunnels.forEach(validateTunnel)
    validateServer(config.defaultServer)
    if (new Set(config.tunnels.map(t => t.id)).size !== config.tunnels.length) throw new Error('隧道 ID 重复')
    checkConflicts(config.tunnels)
    const before = load()
    for (const [id, state] of states) {
      if (!active(state)) continue
      if (before.executable !== config.executable || JSON.stringify(before.tunnels.find(t => t.id === id)) !== JSON.stringify(config.tunnels.find(t => t.id === id))) throw new Error('请先停止运行中的隧道再修改配置')
    }
    // Vue reactive objects are proxies, which structuredClone cannot serialize.
    const startupIds = config.tunnels.filter(t => config.startupIds?.includes(t.id)).map(t => t.id)
    storage.setItem(KEY, JSON.parse(JSON.stringify({ version: 1, executable: config.executable.trim(), tunnels: config.tunnels, defaultServer: config.defaultServer, startupIds })))
  }
  function snapshot() {
    return Object.fromEntries([...states].map(([id, s]) => [id, { status: s.status, alive: !!s.child, error: s.error, logs: [...s.logs] }]))
  }
  async function start(id) {
    if (active(states.get(id))) return
    const config = load()
    const tunnel = config.tunnels.find(t => t.id === id)
    if (!tunnel) throw new Error('隧道不存在')
    validateTunnel(tunnel)
    checkConflicts([tunnel, ...config.tunnels.filter(t => t.id !== id && active(states.get(t.id)))])
    const s = { status: 'starting', error: '', logs: [], child: null, done: null }
    states.set(id, s)
    const redact = text => {
      let result = text.replace(/\x1b\[[0-9;]*m/g, '')
      // Redact every configured secret, including escaped/multiline variants.
      for (const t of config.tunnels) if (t.token) {
        for (const secret of [t.token, JSON.stringify(t.token).slice(1, -1), ...t.token.split(/[\r\n]+/).filter(Boolean)]) result = result.split(secret).join('[REDACTED]')
      }
      return result.replace(/((?:auth\.)?token\s*[=:]\s*)\S+/gi, '$1[REDACTED]')
    }
    function record(line) {
      line = redact(line).slice(0, 4000)
      if (!line) return
      s.logs.push(`${new Date().toLocaleTimeString()}  ${line}`)
      if (s.logs.length > 300) s.logs.splice(0, s.logs.length - 300)
      if (s.status !== 'stopping') {
        if (/start proxy success/i.test(line)) { s.status = 'running'; s.error = '' }
        else if (/start (?:proxy )?error|login to server failed|connect to server error|reconnect to server|connection.*(?:closed|lost)/i.test(line)) { s.status = 'error'; s.error = line }
      }
    }
    try {
      const executable = config.executable || (typeof bundledExecutable === 'function' ? bundledExecutable() : bundledExecutable)
      if (!path.isAbsolute(executable) || !fs.statSync(executable).isFile()) throw new Error('内置 frpc 不可用，请在设置中选择有效的 frpc 可执行文件绝对路径')
      fs.mkdirSync(configDir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(configPath(id), toToml(tunnel), { mode: 0o600 })
      const child = spawn(executable, ['-c', configPath(id)], { cwd: path.dirname(executable), shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      s.child = child
      let resolveDone
      s.done = new Promise(resolve => { resolveDone = resolve })
      const buffers = new Map()
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding?.('utf8')
        buffers.set(stream, '')
        stream.on('data', data => {
          const lines = (buffers.get(stream) + data.toString()).split(/\r?\n/)
          let tail = lines.pop()
          // Never publish an incomplete token. Bound pathological unterminated output.
          if (tail.length > 16000) tail = '[过长日志行已省略]'
          buffers.set(stream, tail)
          lines.forEach(record)
        })
      }
      let finished = false
      function finish(error, code) {
        if (finished) return
        finished = true
        for (const tail of buffers.values()) if (tail) record(tail)
        const stopping = s.status === 'stopping'
        s.child = null
        if (stopping) { s.status = 'stopped'; s.error = '' }
        else { s.status = 'error'; s.error = redact(error?.message || s.error || `frpc 已退出（${code ?? '未知原因'}）`); record(s.error) }
        clean(id)
        resolveDone()
      }
      child.once('error', error => finish(error))
      child.once('exit', code => finish(null, code))
    } catch (error) {
      s.status = 'error'; s.error = redact(`frpc 启动失败：${error.message}`); record(s.error); clean(id)
      throw new Error(s.error)
    }
  }
  async function stop(id) {
    const s = states.get(id)
    if (!s?.child) { if (s) { s.status = 'stopped'; s.error = '' }; return }
    if (s.status === 'stopping') return s.done
    s.status = 'stopping'
    s.child.kill('SIGTERM')
    const timer = setTimeout(() => s.child?.kill('SIGKILL'), 3000)
    const timeout = setTimeout(() => { if (s.child) { s.status = 'error'; s.error = '无法停止 frpc，请在系统任务管理器检查' } }, 6000)
    try {
      await Promise.race([s.done, new Promise((_, reject) => setTimeoutReject(reject))])
    } finally { clearTimeout(timer); clearTimeout(timeout) }
    function setTimeoutReject(reject) {
      const t = setTimeout(() => reject(new Error('停止 frpc 超时，请检查系统进程')), 6500)
      s.done.then(() => clearTimeout(t))
    }
  }
  async function dispose() { await Promise.allSettled([...states.keys()].map(stop)) }
  return { load, save, start, stop, snapshot, dispose }
}

module.exports = { validateTunnel, toToml, createFrpcService }
