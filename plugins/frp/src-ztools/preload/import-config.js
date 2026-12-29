const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const TOML = require('@iarna/toml')
const { validateTunnel } = require('./frpc.js')

function parseImport(text, existing = []) {
  const doc = TOML.parse(text.replace(/^\uFEFF/, ''))
  const warnings = []
  const unsupported = (value, allowed, prefix) => {
    for (const key of Object.keys(value || {})) if (!allowed.includes(key)) warnings.push(`${prefix}${key}：不支持，未导入`)
  }
  unsupported(doc, ['serverAddr', 'serverPort', 'auth', 'proxies'], '')
  unsupported(doc.auth, ['method', 'token'], 'auth.')
  if (doc.auth?.method && doc.auth.method !== 'token') throw new Error('仅支持 Token 认证，不能导入其他认证方式')
  const server = { serverAddr: doc.serverAddr || '127.0.0.1', serverPort: doc.serverPort ?? 7000, token: doc.auth?.token ?? '' }
  validateTunnel({ ...server, id: 'validate', name: 'validate', type: 'tcp', localIP: '127.0.0.1', localPort: 1, remotePort: 1 })
  if (doc.proxies !== undefined && !Array.isArray(doc.proxies)) throw new Error('proxies 必须是数组')
  const names = new Set(existing.map(t => t.name))
  const tunnels = []
  for (const [index, proxy] of (doc.proxies || []).entries()) {
    if (!proxy || typeof proxy !== 'object') throw new Error(`第 ${index + 1} 个代理格式无效`)
    if (!['tcp', 'udp', 'http', 'https'].includes(proxy.type)) { warnings.push(`代理 ${index + 1}：协议 ${String(proxy.type)} 不支持，已跳过`); continue }
    unsupported(proxy, ['name', 'type', 'localIP', 'localPort', 'remotePort', 'customDomains','subdomain'], `代理 ${index + 1}.`)
    const base = String(proxy.name || `导入隧道 ${index + 1}`).slice(0, 65)
    let name = base, suffix = 2
    while (names.has(name)) name = `${base} (${suffix++})`
    if (name !== proxy.name) warnings.push(`代理 ${index + 1}：名称已设为「${name}」`)
    const tunnel = { ...server, id: randomUUID(), name, type: proxy.type, localIP: proxy.localIP || '127.0.0.1', localPort: proxy.localPort, remotePort: proxy.remotePort ?? 6000, domains: Array.isArray(proxy.customDomains) ? proxy.customDomains.join(',') : '' }
    if (proxy.subdomain) {
      if (tunnel.domains) { warnings.push(`代理 ${index + 1}：同时包含两种域名模式，已跳过`); continue }
      Object.assign(tunnel, {domainMode:'subdomain', subdomain:proxy.subdomain, subdomainHost:''})
    }
    try { validateTunnel(tunnel.domainMode === 'subdomain' ? {...tunnel, subdomainHost:'preview.invalid'} : tunnel); names.add(name); tunnels.push(tunnel) }
    catch (e) { warnings.push(`代理 ${index + 1}：字段无效，已跳过（${e.message}）`) }
  }
  return { server, tunnels, warnings }
}
function readImport(file, existing) {
  if (path.extname(file).toLowerCase() !== '.toml') throw new Error('当前仅支持 frpc TOML 配置')
  if (fs.statSync(file).size > 1024 * 1024) throw new Error('配置文件不能超过 1 MB')
  return { ...parseImport(fs.readFileSync(file, 'utf8'), existing), file }
}
module.exports = { parseImport, readImport }
