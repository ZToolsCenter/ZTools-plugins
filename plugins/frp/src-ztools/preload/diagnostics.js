const net = require('node:net')
const http = require('node:http')
const https = require('node:https')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

function tcpProbe(host, port, timeout = 4000) {
  return new Promise(resolve => {
    const start = Date.now()
    const socket = net.createConnection({ host, port })
    const timer = setTimeout(() => finish(false, '连接超时'), timeout)
    function finish(ok, detail) { clearTimeout(timer); socket.destroy(); resolve({ ok, detail, ms: Date.now() - start }) }
    socket.once('connect', () => finish(true, 'TCP 端口可达；不代表应用转发已验证'))
    socket.once('error', e => finish(false, e.code || '连接失败'))
  })
}

function webProbe(domain, secure, tunnel) {
  return new Promise(resolve => {
    const start = Date.now()
    const request = (secure ? https : http).request({ hostname: domain, port: secure ? tunnel.httpsPort || 443 : tunnel.httpPort || 80, method: 'GET', path: tunnel.checkPath || '/' }, response => {
      const status = response.statusCode
      resolve({ ok: tunnel.expectedStatus ? status === tunnel.expectedStatus : status >= 200 && status < 400, detail: `入口可达 · 应用返回 HTTP ${status}（期望 ${tunnel.expectedStatus || '2xx/3xx'}）`, ms: Date.now() - start }); response.destroy()
    })
    const timer = setTimeout(() => request.destroy(new Error('请求超时')), 5000)
    request.once('close', () => clearTimeout(timer))
    request.once('error', e => resolve({ ok: false, detail: e.code || e.message, ms: Date.now() - start }))
    request.end()
  })
}

function authProbe(server, executable, spawnProcess = spawn) {
  return new Promise(resolve => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frpc-test-'))
    fs.chmodSync(dir, 0o700)
    const file = path.join(dir, 'test.toml')
    const q = JSON.stringify
    const content = [`serverAddr = ${q(server.serverAddr)}`, `serverPort = ${server.serverPort}`, 'loginFailExit = true', 'log.to = "console"', 'log.disablePrintColor = true', ...(server.token ? ['auth.method = "token"', `auth.token = ${q(server.token)}`] : [])].join('\n')
    let child, timer, settled = false, output = ''
    const start = Date.now()
    const clean = () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {} }
    function finish(ok, detail) {
      if (settled) return
      settled = true; clearTimeout(timer)
      if (child && child.exitCode == null) child.kill('SIGKILL')
      clean()
      resolve({ ok, detail, ms: Date.now() - start })
    }
    try {
      fs.writeFileSync(file, content, { mode: 0o600 })
      child = spawnProcess(executable, ['-c', file], { cwd: path.dirname(executable), shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      timer = setTimeout(() => finish(false, '认证超时，请检查版本、TLS 和服务端配置'), 8000)
      const data = chunk => {
        output = (output + chunk.toString()).slice(-12000)
        if (/login to server success/i.test(output)) finish(true, 'FRPC 登录认证成功（未创建任何隧道）')
        else if (/login to server failed|token.*(?:mismatch|incorrect)|authorization failed/i.test(output)) finish(false, 'FRPC 认证失败，请检查 Token、版本和服务端日志')
      }
      child.stdout.on('data', data); child.stderr.on('data', data)
      child.once('error', e => finish(false, `无法启动 frpc（${e.code || e.message}）：${executable}`))
      child.once('exit', () => { finish(false, 'frpc 在认证成功前退出，请检查客户端与服务端配置'); clean() })
    } catch (e) { finish(false, `无法创建测试配置或启动 frpc：${e.message}`) }
  })
}

function createDiagnostics({ load, bundledExecutable, validateTunnel }) {
  let testing = false
  return {
    async testServer(server, executable) {
      if (testing) throw new Error('服务器测试正在进行，请稍候')
      validateTunnel({ ...server, id: 'test', name: 'test', type: 'tcp', localIP: '127.0.0.1', localPort: 1, remotePort: 1 })
      testing = true
      try {
        const network = await tcpProbe(server.serverAddr, server.serverPort)
        const checks = [{ label: '服务器网络', ...network }]
        if (network.ok) checks.push({ label: 'Token 认证', ...await authProbe(server, executable || (typeof bundledExecutable === 'function' ? bundledExecutable() : bundledExecutable)) })
        return checks
      } finally { testing = false }
    },
    async testTunnel(id) {
      const tunnel = load().tunnels.find(t => t.id === id)
      if (!tunnel) throw new Error('隧道不存在')
      if (tunnel.type === 'udp') return [{ label: 'UDP 检测', ok: null, detail: 'UDP 需要应用层请求和响应，无法通过通用端口探测可靠判断；请使用实际 UDP 客户端验证。' }]
      const local = await tcpProbe(tunnel.localIP, tunnel.localPort)
      const checks = [{ label: '本地服务', ...local }]
      if (tunnel.type === 'tcp') checks.push({ label: '远端 TCP 入口', ...await tcpProbe(tunnel.serverAddr, tunnel.remotePort) })
      else for (const domain of (tunnel.domainMode === 'subdomain' ? `${tunnel.subdomain}.${tunnel.subdomainHost}` : tunnel.domains).split(',').map(s => s.trim()).filter(Boolean)) {
        checks.push(domain.includes('*') ? { label: domain, ok: null, detail: '通配域名需要使用具体子域名检测' } : { label: domain, ...await webProbe(domain, tunnel.type === 'https', tunnel) })
      }
      return checks
    }
  }
}
module.exports = { tcpProbe, authProbe, createDiagnostics }
