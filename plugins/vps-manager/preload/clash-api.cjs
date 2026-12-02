const httpClient = require('./http-client.cjs')

function normalizeBaseUrl(rawUrl) {
  const input = String(rawUrl || '').trim().replace(/\/+$/, '')
  if (!input) {
    throw new Error('Clash/Mihomo Controller 地址不能为空')
  }
  const withScheme = /^https?:\/\//i.test(input) ? input : `http://${input}`
  const parsed = new URL(withScheme)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议的 Controller 地址')
  }
  return parsed.origin
}

async function requestJson(endpoint, method, apiPath, body, timeoutMs = 8000) {
  const baseUrl = normalizeBaseUrl(endpoint?.baseUrl)
  const secret = String(endpoint?.secret || '').trim()
  const headers = {
    Accept: 'application/json'
  }
  if (secret) {
    headers.Authorization = `Bearer ${secret}`
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  let res
  try {
    res = await httpClient.request(`${baseUrl}${apiPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      timeoutMs
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('端口未监听')) {
      throw new Error(`无法连接到代理控制器 (${baseUrl})：端口未监听，请启动本机 Clash/Mihomo 或通过「服务器 → SSH 隧道」转发远端控制器`)
    }
    throw new Error(msg)
  }

  if (res.status === 204) {
    return { ok: true }
  }

  const text = res.text || ''
  let parsed = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text
    }
  }

  if (!res.ok) {
    const detail = (parsed && typeof parsed === 'object' && parsed.message) || text || res.statusText
    throw new Error(`Controller API (${res.status}): ${detail}`)
  }

  return parsed
}

async function getOverview(endpoint) {
  const [version, configs, proxies] = await Promise.all([
    requestJson(endpoint, 'GET', '/version').catch(() => ({ version: 'unknown' })),
    requestJson(endpoint, 'GET', '/configs'),
    requestJson(endpoint, 'GET', '/proxies')
  ])
  return {
    version,
    configs,
    proxies: proxies?.proxies || {}
  }
}

async function patchConfigs(endpoint, patch) {
  return requestJson(endpoint, 'PATCH', '/configs', patch)
}

async function reloadConfig(endpoint, configPath = '') {
  const payload = configPath ? { path: String(configPath) } : { path: '' }
  return requestJson(endpoint, 'PUT', '/configs?force=true', payload, 15000)
}

async function selectProxy(endpoint, groupName, proxyName) {
  const g = encodeURIComponent(String(groupName || ''))
  return requestJson(endpoint, 'PUT', `/proxies/${g}`, { name: String(proxyName || '') })
}

async function testProxyDelay(endpoint, proxyName, testUrl = 'https://www.gstatic.com/generate_204', timeout = 5000) {
  const name = encodeURIComponent(String(proxyName || ''))
  const urlParam = encodeURIComponent(testUrl)
  return requestJson(
    endpoint,
    'GET',
    `/proxies/${name}/delay?timeout=${Number(timeout) || 5000}&url=${urlParam}`,
    undefined,
    (Number(timeout) || 5000) + 2000
  )
}

async function testGroupDelay(endpoint, proxyNames, testUrl = 'https://www.gstatic.com/generate_204', timeout = 5000) {
  const list = Array.isArray(proxyNames) ? proxyNames : []
  const results = {}
  const concurrency = 5
  let index = 0

  async function worker() {
    while (index < list.length) {
      const current = list[index++]
      try {
        const res = await testProxyDelay(endpoint, current, testUrl, timeout)
        results[current] = { delay: res.delay ?? null, ok: true }
      } catch (err) {
        results[current] = { delay: null, ok: false, error: err.message }
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, list.length) }, () => worker())
  await Promise.all(workers)
  return results
}

async function getRules(endpoint) {
  const data = await requestJson(endpoint, 'GET', '/rules')
  return data?.rules || []
}

async function getConnections(endpoint) {
  return requestJson(endpoint, 'GET', '/connections')
}

async function closeConnection(endpoint, connectionId) {
  return requestJson(endpoint, 'DELETE', `/connections/${encodeURIComponent(String(connectionId || ''))}`)
}

async function closeAllConnections(endpoint) {
  return requestJson(endpoint, 'DELETE', '/connections')
}

async function probeLocalControllers(ports = [9090, 9097, 53000, 9091]) {
  const found = []
  await Promise.all(
    ports.map(async (port) => {
      const baseUrl = `http://127.0.0.1:${port}`
      try {
        const res = await httpClient.request(`${baseUrl}/version`, { timeoutMs: 900 })
        if (res.status === 200 || res.status === 401) {
          let version = 'unknown'
          if (res.status === 200 && res.text) {
            try {
              const json = JSON.parse(res.text)
              version = json.version || 'detected'
            } catch {
              version = 'detected'
            }
          }
          found.push({
            baseUrl,
            port,
            requiresSecret: res.status === 401,
            version
          })
        }
      } catch {
        // not listening
      }
    })
  )
  return found.sort((a, b) => a.port - b.port)
}

module.exports = {
  normalizeBaseUrl,
  getOverview,
  patchConfigs,
  reloadConfig,
  selectProxy,
  testProxyDelay,
  testGroupDelay,
  getRules,
  getConnections,
  closeConnection,
  closeAllConnections,
  probeLocalControllers
}
