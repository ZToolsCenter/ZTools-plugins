const { execFileSync } = require('node:child_process')

const HOST_RE = /^[a-zA-Z0-9._:-]{1,253}$/
const MAC_BYPASS_DOMAINS = ['localhost', '127.0.0.1', '*.local', '192.168.0.0/16', '10.0.0.0/8']

function validateProxyTarget(host = '127.0.0.1', port = 7890) {
  const cleanHost = String(host || '').trim()
  if (!cleanHost || !HOST_RE.test(cleanHost)) {
    throw new Error(`无效代理地址: ${host}`)
  }
  const cleanPort = Number(port)
  if (!Number.isInteger(cleanPort) || cleanPort < 1 || cleanPort > 65535) {
    throw new Error(`无效代理端口: ${port}`)
  }
  return { host: cleanHost, port: cleanPort }
}

function buildProxyEnvSnippet(host = '127.0.0.1', port = 7890, platform = process.platform) {
  const clean = validateProxyTarget(host, port)
  if (platform === 'win32') {
    return `$env:HTTP_PROXY="http://${clean.host}:${clean.port}"; $env:HTTPS_PROXY="http://${clean.host}:${clean.port}"; $env:ALL_PROXY="socks5://${clean.host}:${clean.port}"`
  }
  return `export http_proxy=http://${clean.host}:${clean.port} https_proxy=http://${clean.host}:${clean.port} all_proxy=socks5://${clean.host}:${clean.port}`
}

function parseMacServiceFromHardwarePorts(hwOutput, iface) {
  const targetIface = String(iface || '').trim()
  if (!targetIface) return null
  const blocks = String(hwOutput || '').split(/\r?\n\r?\n/)
  for (const block of blocks) {
    const portMatch = /^Hardware Port:\s*(.+)$/m.exec(block)
    const devMatch = /^Device:\s*(\S+)$/m.exec(block)
    if (portMatch && devMatch && devMatch[1] === targetIface) {
      return portMatch[1].trim()
    }
  }
  return null
}

function parseMacWebProxyOutput(output) {
  const text = String(output || '')
  const enabledMatch = /^Enabled:\s*(Yes|No)/im.exec(text)
  const serverMatch = /^Server:\s*(.*)$/im.exec(text)
  const portMatch = /^Port:\s*(\d+)/im.exec(text)
  return {
    enabled: Boolean(enabledMatch && enabledMatch[1].toLowerCase() === 'yes'),
    host: (serverMatch && serverMatch[1].trim()) || '127.0.0.1',
    port: (portMatch && Number(portMatch[1])) || 7890
  }
}

function parseWindowsProxyServer(rawServer) {
  const text = String(rawServer || '').trim()
  if (!text) return { host: '127.0.0.1', port: 7890 }
  const firstSegment = text.includes(';') ? text.split(';')[0] : text
  const cleaned = firstSegment.replace(/^[a-zA-Z]+=/, '').trim()
  const idx = cleaned.lastIndexOf(':')
  if (idx > 0) {
    const h = cleaned.slice(0, idx).replace(/^\[|\]$/g, '').trim() || '127.0.0.1'
    const p = Number(cleaned.slice(idx + 1))
    return {
      host: h,
      port: Number.isInteger(p) && p > 0 && p <= 65535 ? p : 7890
    }
  }
  return { host: cleaned || '127.0.0.1', port: 7890 }
}

function execCmd(bin, args, timeout = 5000) {
  return execFileSync(bin, args, {
    encoding: 'utf8',
    timeout,
    windowsHide: true
  }).trim()
}

function detectMacPrimaryService() {
  try {
    const routeOut = execCmd('route', ['-n', 'get', 'default'])
    const ifaceMatch = /interface:\s*(\S+)/.exec(routeOut)
    if (ifaceMatch) {
      const hwOut = execCmd('networksetup', ['-listallhardwareports'])
      const svc = parseMacServiceFromHardwarePorts(hwOut, ifaceMatch[1])
      if (svc) return svc
    }
  } catch {
    // fallback below
  }

  const servicesOut = execCmd('networksetup', ['-listallnetworkservices'])
  const services = servicesOut
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('An asterisk') && !l.startsWith('*'))

  const preferred = services.find((s) => /wi-fi|ethernet|lan|thunderbolt/i.test(s))
  const chosen = preferred || services[0]
  if (!chosen) {
    throw new Error('未检测到可用的 macOS 网络服务')
  }
  return chosen
}

function getMacSystemProxy() {
  const service = detectMacPrimaryService()
  const webOut = execCmd('networksetup', ['-getwebproxy', service])
  const parsed = parseMacWebProxyOutput(webOut)
  let secureEnabled = false
  let socksEnabled = false
  try {
    secureEnabled = parseMacWebProxyOutput(execCmd('networksetup', ['-getsecurewebproxy', service])).enabled
  } catch {}
  try {
    socksEnabled = parseMacWebProxyOutput(execCmd('networksetup', ['-getsocksfirewallproxy', service])).enabled
  } catch {}

  return {
    supported: true,
    platform: 'darwin',
    enabled: parsed.enabled || secureEnabled || socksEnabled,
    host: parsed.host || '127.0.0.1',
    port: parsed.port || 7890,
    service
  }
}

function setMacSystemProxy(enabled, host, port) {
  const service = detectMacPrimaryService()
  if (enabled) {
    const portStr = String(port)
    execCmd('networksetup', ['-setwebproxy', service, host, portStr])
    execCmd('networksetup', ['-setsecurewebproxy', service, host, portStr])
    execCmd('networksetup', ['-setsocksfirewallproxy', service, host, portStr])
    execCmd('networksetup', ['-setproxybypassdomains', service, ...MAC_BYPASS_DOMAINS])
  } else {
    execCmd('networksetup', ['-setwebproxystate', service, 'off'])
    execCmd('networksetup', ['-setsecurewebproxystate', service, 'off'])
    execCmd('networksetup', ['-setsocksfirewallproxystate', service, 'off'])
  }
  return getMacSystemProxy()
}

const WIN_REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

function notifyWindowsInternetSettingsChanged() {
  try {
    const script =
      'Add-Type -Namespace WinINet -Name Native -MemberDefinition \'[DllImport("wininet.dll", SetLastError=true)] public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);\'; [WinINet.Native]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null; [WinINet.Native]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null'
    execCmd('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], 4000)
  } catch {
    // non-fatal if PowerShell policy blocks inline Add-Type
  }
}

function getWindowsSystemProxy() {
  const out = execCmd('reg', ['query', WIN_REG_KEY])
  const enableMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i.exec(out)
  const serverMatch = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(out)
  const enabled = Boolean(enableMatch && parseInt(enableMatch[1], 16) === 1)
  const parsed = serverMatch ? parseWindowsProxyServer(serverMatch[1]) : { host: '127.0.0.1', port: 7890 }
  return {
    supported: true,
    platform: 'win32',
    enabled,
    host: parsed.host,
    port: parsed.port,
    service: 'Windows Internet Settings'
  }
}

function setWindowsSystemProxy(enabled, host, port) {
  if (enabled) {
    execCmd('reg', ['add', WIN_REG_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f'])
    execCmd('reg', ['add', WIN_REG_KEY, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', `${host}:${port}`, '/f'])
    execCmd('reg', [
      'add',
      WIN_REG_KEY,
      '/v',
      'ProxyOverride',
      '/t',
      'REG_SZ',
      '/d',
      'localhost;127.*;10.*;192.168.*;<local>',
      '/f'
    ])
  } else {
    execCmd('reg', ['add', WIN_REG_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f'])
  }
  notifyWindowsInternetSettingsChanged()
  return getWindowsSystemProxy()
}

function findKdeTools() {
  for (const ver of ['6', '5']) {
    try {
      execCmd(`kreadconfig${ver}`, ['--help'], 1500)
      return { read: `kreadconfig${ver}`, write: `kwriteconfig${ver}` }
    } catch {
      // try next KDE version
    }
  }
  return null
}

function getLinuxSystemProxy() {
  try {
    const modeRaw = execCmd('gsettings', ['get', 'org.gnome.system.proxy', 'mode']).replace(/'/g, '')
    let host = '127.0.0.1'
    let port = 7890
    try {
      host = execCmd('gsettings', ['get', 'org.gnome.system.proxy.http', 'host']).replace(/'/g, '') || host
      const p = Number(execCmd('gsettings', ['get', 'org.gnome.system.proxy.http', 'port']))
      if (Number.isInteger(p) && p > 0) port = p
    } catch {}
    return {
      supported: true,
      platform: 'linux',
      enabled: modeRaw === 'manual',
      host,
      port,
      service: 'GNOME Proxy'
    }
  } catch {
    // fallback to KDE
  }

  const kde = findKdeTools()
  if (kde) {
    let proxyType = '0'
    let host = '127.0.0.1'
    let port = 7890
    try {
      proxyType = execCmd(kde.read, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', 'ProxyType'])
      const rawHttp = execCmd(kde.read, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', 'httpProxy'])
      const match = /https?:\/\/([^:\s]+):(\d+)/i.exec(rawHttp)
      if (match) {
        host = match[1]
        port = Number(match[2]) || port
      }
    } catch {}
    return {
      supported: true,
      platform: 'linux',
      enabled: proxyType === '1',
      host,
      port,
      service: 'KDE Plasma Proxy'
    }
  }

  return {
    supported: false,
    platform: 'linux',
    enabled: false,
    host: '127.0.0.1',
    port: 7890,
    service: 'Linux (环境变量模式)',
    fallbackEnv: buildProxyEnvSnippet('127.0.0.1', 7890, 'linux'),
    error: '当前 Linux 桌面未检测到 GNOME/KDE 代理接口，可使用终端环境变量命令或应用内代理端口'
  }
}

function setLinuxSystemProxy(enabled, host, port) {
  try {
    execCmd('gsettings', ['get', 'org.gnome.system.proxy', 'mode'])
    if (enabled) {
      const portStr = String(port)
      execCmd('gsettings', ['set', 'org.gnome.system.proxy.http', 'host', host])
      execCmd('gsettings', ['set', 'org.gnome.system.proxy.http', 'port', portStr])
      execCmd('gsettings', ['set', 'org.gnome.system.proxy.https', 'host', host])
      execCmd('gsettings', ['set', 'org.gnome.system.proxy.https', 'port', portStr])
      execCmd('gsettings', ['set', 'org.gnome.system.proxy.socks', 'host', host])
      execCmd('gsettings', ['set', 'org.gnome.system.proxy.socks', 'port', portStr])
      execCmd('gsettings', ['set', 'org.gnome.system.proxy', 'mode', 'manual'])
    } else {
      execCmd('gsettings', ['set', 'org.gnome.system.proxy', 'mode', 'none'])
    }
    return getLinuxSystemProxy()
  } catch {
    // fallback to KDE
  }

  const kde = findKdeTools()
  if (kde) {
    if (enabled) {
      execCmd(kde.write, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', 'ProxyType', '1'])
      execCmd(kde.write, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', 'httpProxy', `http://${host}:${port}`])
      execCmd(kde.write, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', 'httpsProxy', `http://${host}:${port}`])
      execCmd(kde.write, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', 'socksProxy', `socks://${host}:${port}`])
      execCmd(kde.write, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', 'NoProxyFor', 'localhost,127.0.0.1,10.0.0.0/8,192.168.0.0/16'])
    } else {
      execCmd(kde.write, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', 'ProxyType', '0'])
    }
    try {
      execCmd('dbus-send', ['--type=signal', '/KIO/Scheduler', 'org.kde.KIO.Scheduler.reparseSlaveConfiguration', 'string:'])
    } catch {}
    return getLinuxSystemProxy()
  }

  throw new Error(`未检测到 GNOME/KDE 系统代理接口；请直接在终端执行: ${buildProxyEnvSnippet(host, port, 'linux')}`)
}

function getSystemProxy() {
  try {
    if (process.platform === 'darwin') return getMacSystemProxy()
    if (process.platform === 'win32') return getWindowsSystemProxy()
    if (process.platform === 'linux') return getLinuxSystemProxy()
    return {
      supported: false,
      platform: process.platform,
      enabled: false,
      host: '127.0.0.1',
      port: 7890,
      fallbackEnv: buildProxyEnvSnippet('127.0.0.1', 7890, process.platform),
      error: `暂不支持当前系统: ${process.platform}`
    }
  } catch (err) {
    return {
      supported: false,
      platform: process.platform,
      enabled: false,
      host: '127.0.0.1',
      port: 7890,
      fallbackEnv: buildProxyEnvSnippet('127.0.0.1', 7890, process.platform),
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

function setSystemProxy(options = {}) {
  const enabled = Boolean(options.enabled)
  const { host, port } = validateProxyTarget(options.host || '127.0.0.1', options.port || 7890)
  if (process.platform === 'darwin') return setMacSystemProxy(enabled, host, port)
  if (process.platform === 'win32') return setWindowsSystemProxy(enabled, host, port)
  if (process.platform === 'linux') return setLinuxSystemProxy(enabled, host, port)
  throw new Error(`暂不支持自动切换系统代理的平台: ${process.platform}`)
}

module.exports = {
  validateProxyTarget,
  buildProxyEnvSnippet,
  parseMacServiceFromHardwarePorts,
  parseMacWebProxyOutput,
  parseWindowsProxyServer,
  getSystemProxy,
  setSystemProxy
}
