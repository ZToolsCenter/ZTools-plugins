const { randomUUID } = require('node:crypto')
const { TextDecoder } = require('node:util')
const { describe } = require('./attachments')

const uncertain = '结果未确认。任务可能仍在执行，请先查看网页历史，避免重复发送。'
const badAddress = '请检查 SakuBot 地址、端口和路径前缀。'
class ClientError extends Error {}

function normalize({ address, token, username = '', deviceAccessHint = '' }) {
  let url
  try { url = new URL(address.trim()) } catch { throw new ClientError(badAddress) }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      /[?#]/.test(url.href)) throw new ClientError(badAddress)
  if (url.protocol === 'http:' && !['localhost', '[::1]', '127.0.0.1'].includes(url.hostname)) {
    throw new ClientError('远程实例请使用 HTTPS，以保护管理令牌。')
  }
  if (!/^[!-~]*$/.test(token.trim()) || /[\r\n]/.test(token)) {
    throw new ClientError('请填写原始访问密钥，不要包含 Bearer 前缀、空格或换行。')
  }
  if (/[\r\n]/.test(username)) throw new ClientError('用户名必须是单行文本。')
  const hint = deviceAccessHint.trim()
  if (/[\r\n]/.test(hint)) throw new ClientError('设备访问提示必须是单行文本。')
  return { address: url.href.replace(/\/+$/, ''), token: token.trim(), username: username.trim(), deviceAccessHint: hint }
}

// In Electron use the renderer's Chromium network stack, including its TLS groups.
// Tests use Node's Fetch API with a loopback HTTP fixture.
async function request(config, signal, payload, consume, probe = false) {
  const api = payload ? '/api/conversation/ask' : '/api/conversation-sources'
  const runtime = config.runtime || globalThis
  const headers = { Accept: payload ? 'text/event-stream' : 'application/json' }
  if (!probe) headers.Authorization = 'Bearer ' + config.token
  if (payload) headers['Content-Type'] = 'application/json'
  const controller = new runtime.AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  let timer, timedOut = false
  function deadline(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => { timedOut = true; abort() }, ms)
  }
  deadline(payload ? 30000 : 12000)
  try {
    const response = await runtime.fetch(config.address + api, {
      method: payload ? 'POST' : 'GET',
      headers,
      signal: controller.signal,
      body: payload ? JSON.stringify(payload) : undefined,
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    })
    const status = response.status
    if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
      throw new ClientError('实例返回重定向，已停止请求。请直接填写最终地址。')
    }
    if (probe) return status
    if (status === 401) throw new ClientError('访问密钥无效，请在连接设置中更新。')
    if (status === 403) throw new ClientError('请求被拒绝，请检查密钥权限与实例设置。')
    if (status === 404) throw new ClientError(badAddress + ' 请重新验证连接。')
    if (status !== 200) throw new ClientError('请求失败（HTTP ' + status + '）。' + (payload ? uncertain : ''))
    if (payload && !/^text\/event-stream\b/i.test(response.headers.get('content-type') || '')) {
      throw new ClientError('实例未返回事件流。' + uncertain)
    }
    if (!response.body) throw new ClientError(payload ? uncertain : badAddress)
    // Reset the idle timeout on every network chunk, including SSE keepalives.
    async function* chunks() {
      const reader = response.body.getReader()
      try {
        while (true) {
          if (payload) deadline(60000)
          const { done, value } = await reader.read()
          if (done) return
          yield value
        }
      } finally {
        reader.releaseLock()
      }
    }
    return await consume(chunks())
  } catch (err) {
    if (err instanceof ClientError) throw err
    const message = signal.aborted ? '已停止接收。' : timedOut ? '连接超时。' :
      '网络连接失败，请检查实例地址、代理和 TLS 证书。'
    throw new ClientError(message + (payload ? uncertain : ''))
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    abort()
  }
}

function probe(address, signal, runtime) {
  const config = normalize({ address, token: '' })
  return request({ address: config.address, runtime }, signal, null, null, true)
}

async function verify(config, signal) {
  return request(config, signal, null, async response => {
    let body = ''
    const decoder = new TextDecoder()
    for await (const chunk of response) {
      body += decoder.decode(chunk, { stream: true })
      if (body.length > 2_000_000) throw new ClientError(badAddress)
    }
    body += decoder.decode()
    let data
    try { data = JSON.parse(body) } catch { throw new ClientError(badAddress) }
    if (!Array.isArray(data?.items)) throw new ClientError(badAddress)
    const endpoint = data.items.find(item => item?.id === 'messaging.endpoint')
    if (!endpoint) throw new ClientError('请在实例的「运行设置 → 唤醒与主对话 → 主对话」中开启会话端点并保存。')
    return endpoint.connection_state === 'connected'
  })
}

async function* events(stream) {
  const decoder = new TextDecoder('utf8', { fatal: true })
  let buffer = '', lines = []
  function* parse(final) {
    // Retain a trailing CR until we know whether the next chunk starts with LF.
    const parts = buffer.split(/\r\n|\r(?!\n|$)|\n/)
    buffer = parts.pop()
    if (final) parts.push(buffer.replace(/\r$/, ''), '')
    for (const line of parts) {
      if (line === '' && lines.length) {
        const data = lines.join('\n')
        lines = []
        let event
        try { event = JSON.parse(data) } catch { continue }
        if (event?.type) yield event
      } else if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''))
    }
  }
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true })
    yield* parse(false)
  }
  buffer += decoder.decode()
  yield* parse(true)
}

async function ask(config, text, signal, emit) {
  if (!text.trim() || [...text].length > 200000) throw new ClientError('请输入 1 至 200000 个字符。')
  const payload = { text, request_id: randomUUID(), source: 'ZTools · 问问 SakuBot' }
  if (config.username) payload.username = config.username
  if (config.deviceAccessHint) payload.source_fields = { '访问此设备的提示': config.deviceAccessHint }
  return request(config, signal, payload, async response => {
    const seen = new Set()
    let runPersona
    for await (const e of events(response)) {
      switch (e.type) {
        case 'accepted':
          emit({ type: e.type })
          break
        case 'run.started':
          runPersona = e
          emit({ type: e.type, name: e.persona_name || 'SakuBot', avatar: e.persona_avatar || '' })
          break
        case 'tool.started': case 'tool.completed': case 'tool.failed':
          emit({ type: e.type, id: e.call_id, label: e.display?.label || e.name, duration: e.duration_ms })
          break
        case 'message': {
          const c = e.content
          const attachment = describe(c)
          const value = c?.type === 'text' ? c.text : attachment ? '【' + attachment.label + '】' + attachment.name : ''
          if (!value || typeof value !== 'string') break
          if (e.response_id && Number.isInteger(e.part_index)) {
            const key = JSON.stringify([e.response_id, e.part_index])
            if (seen.has(key)) break
            seen.add(key)
          }
          const samePersona = (!e.persona_id || e.persona_id === runPersona?.persona_id) &&
            (!e.persona_name || e.persona_name === runPersona?.persona_name)
          const fallback = samePersona ? runPersona : undefined
          emit({
            type: 'message', text: value, attachment,
            name: e.persona_name || fallback?.persona_name || 'SakuBot',
            avatar: e.persona_avatar ?? fallback?.persona_avatar ?? ''
          })
          break
        }
        case 'run.finished':
          if (e.status === 'done') return
          if (e.status === 'failed') throw new ClientError('本次执行失败。')
          if (e.status === 'interrupted') throw new ClientError('本次执行已中断。')
          throw new ClientError(uncertain)
        case 'disconnected': throw new ClientError('连接已断开。' + uncertain)
        case 'error':
          if (e.code === 'busy') throw new ClientError('实例正忙，请稍后再试。')
          if (e.code === 'invalid_request') throw new ClientError('实例拒绝了请求格式。')
          throw new ClientError('实例返回错误。' + uncertain)
      }
    }
    throw new ClientError(uncertain)
  })
}

module.exports = { normalize, verify, ask, events, probe }
