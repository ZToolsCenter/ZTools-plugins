const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const tls = require('node:tls')

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])

function formatNetworkError(err, rawUrl, timeoutMs = 8000) {
  let origin = String(rawUrl || '')
  let hostname = origin
  try {
    const parsed = new URL(origin)
    origin = parsed.origin
    hostname = parsed.hostname
  } catch {
    // keep raw string
  }

  const code = err && (err.code || err.cause?.code)
  if (code === 'ECONNREFUSED') {
    return `无法连接到 ${origin}（端口未监听或服务未启动）`
  }
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || err?.name === 'AbortError') {
    return `请求超时 (${Math.max(1, Math.round(timeoutMs / 1000))}s): ${origin}`
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `域名解析失败: ${hostname}`
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ERR_STREAM_PREMATURE_CLOSE') {
    return `连接被远端重置: ${origin}`
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return `目标地址不可达: ${origin}`
  }
  if (code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return `TLS 证书校验失败: ${origin} (${code})`
  }
  const message = err instanceof Error ? err.message : String(err || '未知网络错误')
  if (/failed to fetch|fetch failed/i.test(message)) {
    return `无法连接到 ${origin}（请确认目标服务已启动且网络可达）`
  }
  return `${origin}: ${message}`
}

function wrapNetworkError(err, rawUrl, timeoutMs) {
  const wrapped = new Error(formatNetworkError(err, rawUrl, timeoutMs))
  if (err && (err.code || err.cause?.code)) {
    wrapped.code = err.code || err.cause?.code
  }
  return wrapped
}

function openHttpProxyTunnel(proxyUrlObj, targetHost, targetPort, timeoutMs, originalUrl) {
  return new Promise((resolve, reject) => {
    const proxyHeaders = {
      Host: `${targetHost}:${targetPort}`
    }
    if (proxyUrlObj.username || proxyUrlObj.password) {
      const auth = Buffer.from(
        `${decodeURIComponent(proxyUrlObj.username)}:${decodeURIComponent(proxyUrlObj.password)}`
      ).toString('base64')
      proxyHeaders['Proxy-Authorization'] = `Basic ${auth}`
    }

    let settled = false
    let activeTlsSocket = null
    const fail = (err) => {
      if (settled) return
      settled = true
      if (activeTlsSocket && !activeTlsSocket.destroyed) {
        try {
          activeTlsSocket.destroy()
        } catch {}
      }
      reject(err)
    }

    const connectReq = http.request({
      hostname: proxyUrlObj.hostname,
      port: proxyUrlObj.port || 80,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: proxyHeaders,
      agent: false,
      timeout: timeoutMs
    })

    connectReq.setTimeout(timeoutMs, () => {
      const timeoutErr = new Error(`代理连接超时 (${Math.max(1, Math.round(timeoutMs / 1000))}s): ${proxyUrlObj.origin}`)
      timeoutErr.code = 'ETIMEDOUT'
      connectReq.destroy(timeoutErr)
    })

    connectReq.on('response', (res) => {
      res.resume()
      fail(new Error(`HTTP 代理拒绝 CONNECT (${res.statusCode || 0}): ${originalUrl}`))
    })

    connectReq.on('connect', (res, socket, head) => {
      if (settled) {
        socket.destroy()
        return
      }
      if (res.statusCode !== 200) {
        socket.destroy()
        fail(new Error(`HTTP 代理 CONNECT 失败 (${res.statusCode}): ${originalUrl}`))
        return
      }
      if (head && head.length > 0) {
        socket.unshift(head)
      }

      const tlsOptions = { socket }
      if (!net.isIP(targetHost)) {
        tlsOptions.servername = targetHost
      }
      const tlsSocket = tls.connect(tlsOptions)
      activeTlsSocket = tlsSocket

      const onTlsError = (err) => {
        fail(wrapNetworkError(err, originalUrl, timeoutMs))
      }
      const onTlsTimeout = () => {
        const timeoutErr = new Error(`代理 TLS 握手超时 (${Math.max(1, Math.round(timeoutMs / 1000))}s): ${originalUrl}`)
        timeoutErr.code = 'ETIMEDOUT'
        fail(timeoutErr)
      }

      tlsSocket.once('error', onTlsError)
      tlsSocket.setTimeout(timeoutMs, onTlsTimeout)
      tlsSocket.once('secureConnect', () => {
        if (settled) {
          tlsSocket.destroy()
          return
        }
        settled = true
        tlsSocket.removeListener('error', onTlsError)
        tlsSocket.removeListener('timeout', onTlsTimeout)
        tlsSocket.setTimeout(0)
        resolve(tlsSocket)
      })
    })

    connectReq.on('error', (err) => {
      fail(wrapNetworkError(err, proxyUrlObj.href, timeoutMs))
    })

    connectReq.end()
  })
}

async function requestOnce(urlObj, options, timeoutMs, maxBytes) {
  let proxyUrlObj = null
  if (options.proxyUrl) {
    try {
      proxyUrlObj = new URL(String(options.proxyUrl).trim())
    } catch {
      throw new Error(`无效代理地址: ${options.proxyUrl}`)
    }
  }

  const targetPort = Number(urlObj.port) || (urlObj.protocol === 'https:' ? 443 : 80)
  let tunneledSocket = null
  if (proxyUrlObj && urlObj.protocol === 'https:') {
    tunneledSocket = await openHttpProxyTunnel(proxyUrlObj, urlObj.hostname, targetPort, timeoutMs, urlObj.href)
  }

  const truncateAtMaxBytes = Boolean(options.truncateAtMaxBytes)
  let tunnelAgent = null
  if (tunneledSocket) {
    tunnelAgent = new https.Agent({ keepAlive: false })
    tunnelAgent.createConnection = () => tunneledSocket
  }

  return new Promise((resolve, reject) => {
    const useHttpDirectViaProxy = Boolean(proxyUrlObj && urlObj.protocol === 'http:')
    const client = useHttpDirectViaProxy ? http : urlObj.protocol === 'https:' ? https : http
    const headers = { ...(options.headers || {}) }
    if (tunnelAgent && !headers.Connection && !headers.connection) {
      headers.Connection = 'close'
    }
    if (useHttpDirectViaProxy) {
      headers.Host = urlObj.host
      if (proxyUrlObj.username || proxyUrlObj.password) {
        const auth = Buffer.from(
          `${decodeURIComponent(proxyUrlObj.username)}:${decodeURIComponent(proxyUrlObj.password)}`
        ).toString('base64')
        headers['Proxy-Authorization'] = `Basic ${auth}`
      }
    }

    let bodyBuf = null
    if (options.body !== undefined && options.body !== null) {
      bodyBuf = Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), 'utf8')
      if (!headers['Content-Length'] && !headers['content-length']) {
        headers['Content-Length'] = String(bodyBuf.length)
      }
    }

    let settled = false
    const cleanupTunnel = () => {
      if (tunnelAgent) {
        try {
          tunnelAgent.destroy()
        } catch {}
      }
      if (tunneledSocket && !tunneledSocket.destroyed) {
        try {
          tunneledSocket.destroy()
        } catch {}
      }
    }
    const finishErr = (err) => {
      if (settled) return
      settled = true
      cleanupTunnel()
      reject(err)
    }

    const reqOptions = useHttpDirectViaProxy
      ? {
          protocol: 'http:',
          hostname: proxyUrlObj.hostname,
          port: proxyUrlObj.port || 80,
          path: urlObj.href,
          method: options.method || 'GET',
          headers,
          agent: false,
          timeout: timeoutMs
        }
      : {
          protocol: urlObj.protocol,
          hostname: urlObj.hostname,
          port: targetPort,
          path: `${urlObj.pathname}${urlObj.search}`,
          method: options.method || 'GET',
          headers,
          timeout: timeoutMs,
          ...(tunnelAgent ? { agent: tunnelAgent } : {})
        }

    const req = client.request(
      reqOptions,
      (res) => {
        const chunks = []
        let totalBytes = 0

        res.on('data', (chunk) => {
          if (settled) return
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          if (totalBytes + buf.length > maxBytes) {
            if (truncateAtMaxBytes) {
              const remain = Math.max(0, maxBytes - totalBytes)
              if (remain > 0) chunks.push(buf.subarray(0, remain))
              settled = true
              req.destroy()
              cleanupTunnel()
              const bufOut = Buffer.concat(chunks)
              resolve({
                status: res.statusCode || 0,
                statusText: res.statusMessage || '',
                headers: res.headers || {},
                bodyBuffer: bufOut,
                bodyText: bufOut.toString('utf8')
              })
              return
            }
            req.destroy()
            finishErr(new Error(`响应体过大，超过 ${Math.max(1, Math.round(maxBytes / 1024 / 1024))}MB 限制`))
            return
          }
          totalBytes += buf.length
          chunks.push(buf)
        })

        res.on('end', () => {
          if (settled) return
          settled = true
          cleanupTunnel()
          const bufOut = Buffer.concat(chunks)
          resolve({
            status: res.statusCode || 0,
            statusText: res.statusMessage || '',
            headers: res.headers || {},
            bodyBuffer: bufOut,
            bodyText: bufOut.toString('utf8')
          })
        })

        res.on('error', (err) => {
          finishErr(wrapNetworkError(err, urlObj.href, timeoutMs))
        })
      }
    )

    req.setTimeout(timeoutMs, () => {
      const timeoutErr = new Error(`请求超时 (${Math.max(1, Math.round(timeoutMs / 1000))}s): ${urlObj.origin}`)
      timeoutErr.code = 'ETIMEDOUT'
      req.destroy(timeoutErr)
    })

    req.on('error', (err) => {
      finishErr(wrapNetworkError(err, urlObj.href, timeoutMs))
    })

    if (bodyBuf) {
      req.write(bodyBuf)
    }
    req.end()
  })
}

async function requestCore(rawUrl, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : 10 * 1024 * 1024
  const maxRedirects = Number.isInteger(options.maxRedirects) ? options.maxRedirects : 5
  const proxyUrl = options.proxyUrl ? String(options.proxyUrl).trim() : ''

  let currentUrl = new URL(String(rawUrl || '').trim())
  if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
    throw new Error(`仅支持 http:// 或 https:// 协议: ${currentUrl.protocol}`)
  }

  let method = String(options.method || 'GET').toUpperCase()
  let body = options.body
  const baseHeaders = { ...(options.headers || {}) }

  const truncateAtMaxBytes = Boolean(options.truncateAtMaxBytes)

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await requestOnce(
      currentUrl,
      { method, headers: baseHeaders, body, proxyUrl, truncateAtMaxBytes },
      timeoutMs,
      maxBytes
    )
    const location = res.headers.location
    if (REDIRECT_STATUS_CODES.has(res.status) && location && hop < maxRedirects) {
      currentUrl = new URL(Array.isArray(location) ? location[0] : location, currentUrl)
      if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
        throw new Error(`重定向协议不受支持: ${currentUrl.protocol}`)
      }
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        method = 'GET'
        body = undefined
        delete baseHeaders['Content-Type']
        delete baseHeaders['content-type']
        delete baseHeaders['Content-Length']
        delete baseHeaders['content-length']
      }
      continue
    }
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
      buffer: res.bodyBuffer,
      text: res.bodyText,
      url: currentUrl.href
    }
  }

  throw new Error(`重定向次数过多 (>${maxRedirects})`)
}

async function request(rawUrl, options = {}) {
  const res = await requestCore(rawUrl, options)
  return {
    ok: res.ok,
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
    text: res.text,
    url: res.url
  }
}

async function requestBuffer(rawUrl, options = {}) {
  const res = await requestCore(rawUrl, options)
  return {
    ok: res.ok,
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
    buffer: res.buffer,
    url: res.url
  }
}

module.exports = {
  request,
  requestBuffer,
  formatNetworkError
}
