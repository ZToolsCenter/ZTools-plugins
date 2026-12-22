const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const http2 = require('node:http2')
const tls = require('node:tls')
const zlib = require('node:zlib')
const { StringDecoder } = require('node:string_decoder')
const { URL } = require('node:url')

function emit(event) {
  try {
    if (typeof window.services.eventHandler === 'function') {
      window.services.eventHandler(event)
    }
  } catch {
    // 渲染进程未就绪或已销毁，忽略
  }
}

function headerGet(headers, name) {
  const lower = name.toLowerCase()
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) return headers[k]
  }
  return undefined
}

function headerSet(headers, name, value) {
  headerDel(headers, name)
  headers[name] = value
}

function headerDel(headers, name) {
  const lower = name.toLowerCase()
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) delete headers[k]
  }
}

function escapeQuoted(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r|\n/g, ' ')
}

function buildMultipart(fields, boundary) {
  const parts = []
  for (const f of fields) {
    let disposition = `Content-Disposition: form-data; name="${escapeQuoted(f.key)}"`
    let extraHeader = ''
    let valueBuf
    if (f.filePath) {
      const filename = f.filename || path.basename(f.filePath)
      disposition += `; filename="${escapeQuoted(filename)}"`
      extraHeader = `\r\nContent-Type: ${f.contentType || 'application/octet-stream'}`
      valueBuf = fs.readFileSync(f.filePath)
    } else {
      valueBuf = Buffer.from(f.value || '', 'utf8')
    }
    parts.push(Buffer.from(`--${boundary}\r\n${disposition}${extraHeader}\r\n\r\n`, 'utf8'))
    parts.push(valueBuf)
    parts.push(Buffer.from('\r\n', 'utf8'))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return Buffer.concat(parts)
}

function prepareBody(payload, headers) {
  const body = payload.body
  if (!body || body.kind === 'none') return null
  if (body.kind === 'text') {
    return Buffer.from(body.text || '', 'utf8')
  }
  if (body.kind === 'file') {
    if (!body.filePath || !fs.existsSync(body.filePath)) {
      throw new Error(`请求体文件不存在：${body.filePath}`)
    }
    return fs.readFileSync(body.filePath)
  }
  if (body.kind === 'multipart') {
    const boundary = '----ZToolsApiToolkit' + Date.now().toString(16) + Math.random().toString(16).slice(2, 8)
    headerSet(headers, 'Content-Type', `multipart/form-data; boundary=${boundary}`)
    return buildMultipart(body.fields || [], boundary)
  }
  throw new Error(`不支持的请求体类型：${body.kind}`)
}

function flattenHeaders(raw) {
  const out = []
  if (!raw) return out
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith(':')) continue
    if (v === undefined) continue
    out.push([k, Array.isArray(v) ? v.join(', ') : String(v)])
  }
  return out
}

function toH2Headers(headers, method, parsed) {
  const out = { ':method': method, ':path': parsed.pathname + parsed.search }
  out[':authority'] = headerGet(headers, 'Host') || parsed.host
  const skip = new Set([
    'host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding',
    'upgrade', 'content-length', 'te', 'trailer'
  ])
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase()
    if (skip.has(lk)) continue
    out[lk] = v
  }
  return out
}

function buildUrlWithProxy(urlStr) {
  const v = urlStr.trim()
  if (!v) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : 'http://' + v
  return new URL(withScheme)
}

function startRequest(payload) {
  const id = payload.id
  if (activeRequests.has(id)) return

  const state = {
    id,
    payload,
    options: payload.options || {},
    headers: { ...(payload.headers || {}) },
    method: (payload.method || 'GET').toUpperCase(),
    cancelled: false,
    failed: false,
    ended: false,
    totalBytes: 0,
    gotHeaders: false,
    timers: [],
    current: null,
    session: null,
    socket: null
  }

  activeRequests.set(id, state)

  let bodyBuf = null
  try {
    bodyBuf = prepareBody(payload, state.headers)
  } catch (err) {
    finishWithError(state, err.message)
    activeRequests.delete(id)
    return
  }

  // 建连 / 等待响应头的超时；0 表示不限
  if (state.options.timeoutMs > 0) {
    state.timers.push(
      setTimeout(() => {
        if (state.gotHeaders || state.failed || state.cancelled) return
        cleanup(state)
        finishWithError(state, `请求超时（${state.options.timeoutMs}ms）`, { timedOut: true })
      }, state.options.timeoutMs)
    )
  }

  sendOnce(state, payload.url, state.method, bodyBuf, 0)
}

function finishWithError(state, message, extra) {
  if (state.failed || state.cancelled || state.ended) return
  state.failed = true
  clearTimers(state)
  emit({ id: state.id, type: 'error', message, code: extra && extra.code, timedOut: !!(extra && extra.timedOut) })
  if (state.session) {
    try { state.session.close() } catch { /* ignore */ }
  }
}

function finishWithEnd(state, tail) {
  if (state.failed || state.cancelled || state.ended) return
  if (tail) emit({ id: state.id, type: 'data', text: tail })
  state.ended = true
  clearTimers(state)
  emit({ id: state.id, type: 'end', totalBytes: state.totalBytes })
  if (state.session) {
    try { state.session.close() } catch { /* ignore */ }
  }
}

function clearTimers(state) {
  for (const t of state.timers) clearTimeout(t)
  state.timers.length = 0
  if (state.idleTimer) {
    clearTimeout(state.idleTimer)
    state.idleTimer = null
  }
}

function cleanup(state) {
  clearTimers(state)
  if (state.current) {
    try { state.current.destroy() } catch { /* ignore */ }
  }
  if (state.session) {
    try { state.session.destroy() } catch { /* ignore */ }
  }
  if (state.socket) {
    try { state.socket.destroy() } catch { /* ignore */ }
  }
}

function resetIdleTimer(state) {
  if (state.options.timeoutMs > 0) {
    if (state.idleTimer) clearTimeout(state.idleTimer)
    state.idleTimer = setTimeout(() => {
      if (state.failed || state.ended || state.cancelled) return
      cleanup(state)
      finishWithError(state, `请求超时（${state.options.timeoutMs}ms 无数据）`, { timedOut: true })
    }, state.options.timeoutMs)
  }
}

function sendOnce(state, targetUrl, method, bodyBuf, redirects) {
  if (state.failed || state.cancelled) return
  if (redirects > 10) {
    finishWithError(state, '重定向次数过多（超过 10 次）')
    return
  }

  let parsed
  try {
    parsed = new URL(targetUrl)
  } catch {
    finishWithError(state, `无效的 URL：${targetUrl}`)
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    finishWithError(state, `仅支持 http/https 协议：${parsed.protocol}`)
    return
  }

  const isHttps = parsed.protocol === 'https:'
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80

  const headers = { ...state.headers }
  if (!headerGet(headers, 'Host')) headers['Host'] = parsed.host
  if (bodyBuf && !headerGet(headers, 'Content-Length')) {
    headers['Content-Length'] = String(bodyBuf.length)
  }

  const ctx = { state, parsed, targetUrl, method, bodyBuf, redirects, hostname, port, isHttps, headers }

  let proxyUrl = null
  if (state.options.proxy && String(state.options.proxy).trim()) {
    try {
      proxyUrl = buildUrlWithProxy(String(state.options.proxy))
    } catch {
      finishWithError(state, `无效的代理地址：${state.options.proxy}`)
      return
    }
    if (proxyUrl.protocol !== 'http:') {
      finishWithError(state, `暂只支持 http 代理：${state.options.proxy}`)
      return
    }
  }

  if (!proxyUrl && isHttps && state.options.httpVersion === '2') {
    sendViaH2Probe(ctx)
    return
  }

  if (proxyUrl && isHttps) {
    sendViaConnectProxy(ctx, proxyUrl)
    return
  }

  if (proxyUrl && !isHttps) {
    const proxyHeaders = { ...headers }
    const proxyAuth = proxyUrl.username
      ? 'Basic ' + Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64')
      : null
    if (proxyAuth) proxyHeaders['Proxy-Authorization'] = proxyAuth
    const req = http.request(
      {
        host: proxyUrl.hostname,
        port: proxyUrl.port ? Number(proxyUrl.port) : 80,
        method,
        path: targetUrl,
        headers: proxyHeaders
      },
      (res) => handleResponse(ctx, res, res.statusCode, res.statusMessage || '', res.headers, res.httpVersion || '1.1')
    )
    bindRequest(ctx, req, bodyBuf)
    return
  }

  const transport = isHttps ? https : http
  const reqOptions = {
    host: hostname,
    port,
    method,
    path: parsed.pathname + parsed.search,
    headers
  }
  if (isHttps) {
    reqOptions.servername = hostname
    reqOptions.rejectUnauthorized = !state.options.insecure
  }
  const req = transport.request(reqOptions, (res) =>
    handleResponse(ctx, res, res.statusCode, res.statusMessage || '', res.headers, res.httpVersion || '1.1')
  )
  bindRequest(ctx, req, bodyBuf)
}

function emitRequestInfo(ctx, headersForDisplay, version) {
  const { state, method, targetUrl, bodyBuf, headers: actualHeaders } = ctx
  let bodyText
  let binary = false
  if (bodyBuf && bodyBuf.length > 0) {
    const ct = String(headerGet(actualHeaders, 'Content-Type') || '')
    const textual =
      /json|text|xml|x-www-form-urlencoded|javascript|multipart|graphql|x-ndjson/i.test(ct) ||
      !bodyBuf.includes(0)
    if (textual && bodyBuf.length <= 512 * 1024) bodyText = bodyBuf.toString('utf8')
    else binary = true
  }
  emit({
    id: state.id,
    type: 'request',
    method,
    url: targetUrl,
    httpVersion: version,
    headers: flattenHeaders(headersForDisplay),
    bodyText,
    bodySize: bodyBuf ? bodyBuf.length : 0,
    binary
  })
}

function bindRequest(ctx, req, bodyBuf) {
  const { state } = ctx
  state.current = req
  emitRequestInfo(ctx, ctx.headers, '1.1')
  req.on('error', (err) => {
    if (state.cancelled) return
    finishWithError(state, `请求失败：${err.message}`, { code: err.code })
  })
  if (bodyBuf) req.write(bodyBuf)
  req.end()
}

function sendViaH2Probe(ctx) {
  const { state, hostname, port, headers, method, parsed, bodyBuf } = ctx
  const probe = tls.connect({
    host: hostname,
    port,
    servername: hostname,
    rejectUnauthorized: !state.options.insecure,
    ALPNProtocols: ['h2', 'http/1.1']
  })
  state.socket = probe
  state.current = probe
  probe.once('error', (err) => {
    if (state.cancelled) return
    finishWithError(state, `TLS 连接失败：${err.message}`, { code: err.code })
  })
  probe.once('secureConnect', () => {
    if (state.failed || state.cancelled) return
    if (probe.alpnProtocol === 'h2') {
      sendHttp2Session(ctx, probe)
    } else {
      const req = https.request(
        {
          host: hostname,
          port,
          method,
          path: parsed.pathname + parsed.search,
          headers,
          servername: hostname,
          createConnection: () => probe
        },
        (res) => handleResponse(ctx, res, res.statusCode, res.statusMessage || '', res.headers, res.httpVersion || '1.1')
      )
      bindRequest(ctx, req, bodyBuf)
    }
  })
}

function sendHttp2Session(ctx, socket) {
  const { state, parsed, method, headers, bodyBuf } = ctx
  const session = http2.connect(parsed.origin, { createConnection: () => socket })
  state.session = session
  state.current = null
  session.on('error', (err) => {
    if (state.cancelled) return
    finishWithError(state, `HTTP/2 连接失败：${err.message}`, { code: err.code })
  })
  const stream = session.request(toH2Headers(headers, method, parsed))
  state.current = stream
  emitRequestInfo(ctx, ctx.headers, '2')
  stream.on('error', (err) => {
    if (state.cancelled) return
    finishWithError(state, `请求失败：${err.message}`, { code: err.code })
  })
  stream.on('response', (h2Headers) => {
    const status = Number(h2Headers[':status'])
    handleResponse(ctx, stream, status, '', h2Headers, '2')
  })
  if (bodyBuf) stream.write(bodyBuf)
  stream.end()
}

function sendViaConnectProxy(ctx, proxyUrl) {
  const { state, hostname, port, parsed, method, headers, bodyBuf } = ctx
  const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : 80
  const connectHeaders = { Host: `${hostname}:${port}` }
  if (proxyUrl.username) {
    connectHeaders['Proxy-Authorization'] =
      'Basic ' +
      Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64')
  }
  const connectReq = http.request({
    host: proxyUrl.hostname,
    port: proxyPort,
    method: 'CONNECT',
    path: `${hostname}:${port}`,
    headers: connectHeaders
  })
  state.current = connectReq
  connectReq.on('connect', (res, socket) => {
    if (state.cancelled) {
      socket.destroy()
      return
    }
    if (res.statusCode !== 200) {
      socket.destroy()
      finishWithError(state, `代理 CONNECT 失败：${res.statusCode} ${res.statusMessage || ''}`)
      return
    }
    state.socket = socket
    socket.on('error', (err) => {
      if (state.cancelled) return
      finishWithError(state, `代理连接失败：${err.message}`, { code: err.code })
    })
    const tlsSocket = tls.connect({
      socket,
      servername: hostname,
      rejectUnauthorized: !state.options.insecure,
      ALPNProtocols: state.options.httpVersion === '2' ? ['h2', 'http/1.1'] : ['http/1.1']
    })
    state.socket = tlsSocket
    tlsSocket.once('error', (err) => {
      if (state.cancelled) return
      finishWithError(state, `TLS 连接失败：${err.message}`, { code: err.code })
    })
    tlsSocket.once('secureConnect', () => {
      if (state.failed || state.cancelled) return
      if (state.options.httpVersion === '2' && tlsSocket.alpnProtocol === 'h2') {
        sendHttp2Session(ctx, tlsSocket)
        return
      }
      const req = https.request(
        {
          host: hostname,
          port,
          method,
          path: parsed.pathname + parsed.search,
          headers,
          servername: hostname,
          createConnection: () => tlsSocket
        },
        (res) => handleResponse(ctx, res, res.statusCode, res.statusMessage || '', res.headers, res.httpVersion || '1.1')
      )
      bindRequest(ctx, req, bodyBuf)
    })
  })
  connectReq.on('error', (err) => {
    if (state.cancelled) return
    finishWithError(state, `代理连接失败：${err.message}`, { code: err.code })
  })
  connectReq.end()
}

function handleResponse(ctx, stream, statusCode, statusMessage, rawHeaders, httpVersion) {
  const { state, parsed, method, bodyBuf, redirects, targetUrl } = ctx
  if (state.failed || state.cancelled) {
    try { stream.destroy() } catch { /* ignore */ }
    return
  }

  const flatHeaders = flattenHeaders(rawHeaders)
  const location = headerGet(rawHeaders, 'location')
  const isRedirect = statusCode === 301 || statusCode === 302 || statusCode === 303 || statusCode === 307 || statusCode === 308

  if (isRedirect && location && state.options.followRedirects !== false && redirects < 10) {
    try { stream.resume() } catch { /* ignore */ }
    if (stream.close) { try { stream.close() } catch { /* ignore */ } }
    try { stream.destroy() } catch { /* ignore */ }
    let nextUrl
    try {
      nextUrl = new URL(location, targetUrl).href
    } catch {
      finishWithError(state, `无效的重定向地址：${location}`)
      return
    }
    let nextMethod = method
    let nextBody = bodyBuf
    if (statusCode === 303 || ((statusCode === 301 || statusCode === 302) && method === 'POST')) {
      nextMethod = 'GET'
      nextBody = null
    } else if (statusCode !== 307 && statusCode !== 308) {
      nextBody = bodyBuf
    }
    sendOnce(state, nextUrl, nextMethod, nextBody, redirects + 1)
    return
  }

  // 收到响应头，首字节超时结束，切换为空闲超时
  clearTimers(state)
  state.gotHeaders = true
  emit({
    id: state.id,
    type: 'headers',
    status: statusCode,
    statusText: statusMessage,
    headers: flatHeaders,
    finalUrl: targetUrl,
    httpVersion: httpVersion || '1.1'
  })

  const encoding = String(headerGet(rawHeaders, 'content-encoding') || '').toLowerCase()
  let decoder = null
  if (encoding.includes('gzip')) decoder = zlib.createGunzip()
  else if (encoding.includes('deflate')) decoder = zlib.createInflate()
  else if (encoding.includes('br')) decoder = zlib.createBrotliDecompress()

  const stringDecoder = new StringDecoder('utf8')

  const onData = (chunk) => {
    if (state.failed || state.cancelled || state.ended) return
    resetIdleTimer(state)
    state.totalBytes += chunk.length
    const text = typeof chunk === 'string' ? chunk : stringDecoder.write(chunk)
    if (text) emit({ id: state.id, type: 'data', text })
  }

  const onEnd = () => {
    if (state.failed || state.cancelled || state.ended) return
    finishWithEnd(state, stringDecoder.end())
  }

  const onError = (err) => {
    if (state.cancelled) return
    finishWithError(state, `响应读取失败：${err.message}`, { code: err && err.code })
  }

  resetIdleTimer(state)

  if (decoder) {
    decoder.on('data', onData)
    decoder.on('end', onEnd)
    decoder.on('error', onError)
    stream.on('error', onError)
    stream.pipe(decoder)
  } else {
    stream.on('data', onData)
    stream.on('end', onEnd)
    stream.on('error', onError)
  }
}

function cancelRequest(id) {
  const state = activeRequests.get(id)
  if (!state) return
  state.cancelled = true
  cleanup(state)
  activeRequests.delete(id)
}

const activeRequests = new Map()

// 通过 window 对象向渲染进程注入 nodejs 能力
window.services = {
  // 读文件
  readFile(file) {
    return fs.readFileSync(file, { encoding: 'utf-8' })
  },
  // 文本写入到下载目录
  writeTextFile(text) {
    const filePath = path.join(window.ztools.getPath('downloads'), Date.now().toString() + '.txt')
    fs.writeFileSync(filePath, text, { encoding: 'utf-8' })
    return filePath
  },
  // 图片写入到下载目录
  writeImageFile(base64Url) {
    const matchs = /^data:image\/([a-z]{1,20});base64,/i.exec(base64Url)
    if (!matchs) return
    const filePath = path.join(
      window.ztools.getPath('downloads'),
      Date.now().toString() + '.' + matchs[1]
    )
    fs.writeFileSync(filePath, base64Url.substring(matchs[0].length), { encoding: 'base64' })
    return filePath
  },
  // 发起请求（结果通过 eventHandler 事件回调流式返回）
  startRequest,
  cancelRequest
}
