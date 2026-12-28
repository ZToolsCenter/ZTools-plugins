import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import client from '../src-ztools/preload/client.js'

const { normalize, events, verify, ask } = client
const token = 'sample'
const message = { type: 'message', response_id: 'm', part_index: 0, content: { type: 'text', text: '早安！' } }
const frame = event => 'data: ' + JSON.stringify(event) + '\r\n\r\n'

async function instance(t, handler) {
  const server = http.createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  return normalize({ token, address: 'http://127.0.0.1:' + server.address().port + '/proxy///' })
}

test('normalize address and reject unsafe input', () => {
  assert.equal(normalize({ address: '  https://Bot.example.com/p///', token }).address, 'https://bot.example.com/p')
  for (const address of ['https://a?x', 'https://a#token', 'http://remote.test', 'https://me@bot.test']) {
    assert.throws(() => normalize({ address, token }))
  }
  assert.throws(() => normalize({ address: 'https://a', token: 'a\nb' }))
})

test('parse UTF-8 split after every byte, comments, multiline and final unterminated data', async () => {
  const data = '\uFEFF: ping\r\n\r\nevent: message\r\n' + frame(message) + 'data: {"type":\ndata: "accepted"}'
  const actual = []
  for await (const event of events([...Buffer.from(data)].map(byte => Buffer.from([byte])))) actual.push(event)
  assert.deepEqual(actual, [message, { type: 'accepted' }])
})

test('validate by id even if unavailable, send once and keep distinct parts in order', async t => {
  let count = 0
  const config = await instance(t, async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer sample')
    if (req.method === 'GET') {
      assert.equal(req.url, '/proxy/api/conversation-sources')
      res.end(JSON.stringify({ items: [{}, { id: 'messaging.endpoint', available: false, connection_state: 'connected' }] }))
      return
    }
    count++
    assert.equal(req.url, '/proxy/api/conversation/ask')
    assert.equal(req.headers.accept, 'text/event-stream')
    let body = ''
    for await (const chunk of req) body += chunk
    const data = JSON.parse(body)
    assert.ok(data.request_id)
    assert.equal(data.username, '小林')
    assert.equal('source_fields' in data, false)
    assert.equal(data.text, '你好')
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write([{ type: 'accepted' }, { type: 'run.started' }, { type: 'unknown' },
      message, message, { ...message, part_index: 1 }, { type: 'run.finished', status: 'done' }].map(frame).join(''))
    // The client must stop on run.finished without waiting for EOF.
  })
  const signal = new AbortController().signal
  assert.equal(await verify(config, signal), true)
  const output = []
  await ask({ ...config, username: '小林' }, '你好', signal, event => output.push(event.type))
  assert.deepEqual(output, ['accepted', 'run.started', 'message', 'message'])
  assert.equal(count, 1)
})

test('reject bad credentials, disabled endpoint, HTML and redirects', async t => {
  let status = 401, body = ''
  const config = await instance(t, (_, res) => {
    res.writeHead(status, { Location: '/other' })
    res.end(body)
  })
  const check = () => verify(config, new AbortController().signal)
  await assert.rejects(check, /密钥无效/)
  status = 302
  await assert.rejects(check, /地址/)
  status = 200
  body = '<html>'
  await assert.rejects(check, /地址/)
  body = '{"items":[]}'
  await assert.rejects(check, /开启会话端点/)
})

test('preserve partial replies and never retry after disconnect, failure or cancellation', async t => {
  let calls = 0
  const config = await instance(t, (_, res) => {
    calls++
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(frame(message))
    if (calls === 1) res.end()
    if (calls === 2) res.end(frame({ type: 'run.finished', status: 'failed' }))
  })
  const output = []
  for (const reason of [/未确认/, /执行失败/, /停止接收/]) {
    const abort = new AbortController()
    await assert.rejects(ask(config, 'test', abort.signal, e => {
      output.push(e.text)
      if (calls === 3) abort.abort()
    }), reason)
  }
  assert.equal(calls, 3)
  assert.deepEqual(output, ['早安！', '早安！', '早安！'])
})

test('network probe uses the renderer, never sends credentials or follows redirects', async () => {
  const runtime = {
    AbortController,
    fetch: async (url, options) => {
      assert.equal(url, 'https://bot.example.com/sub/api/conversation-sources')
      assert.equal(options.method, 'GET')
      assert.equal(options.headers.Authorization, undefined)
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'manual')
      return new Response(null, { status: 401 })
    }
  }
  assert.equal(await client.probe('https://bot.example.com/sub/', new AbortController().signal, runtime), 401)
})

test('verification and streaming use the same renderer transport', async () => {
  const calls = []
  const runtime = {
    AbortController,
    fetch: async (url, options) => {
      calls.push(options.method)
      assert.equal(options.headers.Authorization, 'Bearer sample')
      assert.equal(options.redirect, 'manual')
      assert.equal(options.credentials, 'omit')
      if (options.method === 'GET') return Response.json({ items: [{ id: 'messaging.endpoint', available: false }] })
      return new Response(frame(message) + frame({ type: 'run.finished', status: 'done' }), {
        headers: { 'Content-Type': 'text/event-stream' }
      })
    }
  }
  const config = { address: 'https://bot.example.com', runtime, token }
  const signal = new AbortController().signal
  const replies = []
  await verify(config, signal)
  await ask(config, '你好', signal, e => replies.push(e.text))
  assert.deepEqual(replies, ['早安！'])
  assert.deepEqual(calls, ['GET', 'POST'])
})

test('device hints are optional, single-line and sent only on asks', async () => {
  const base = { address: 'https://bot.example.com', token }
  const hint = '通过 Tailscale SSH 连接 work-pc'
  assert.equal(normalize(base).deviceAccessHint, '')
  assert.throws(() => normalize({ ...base, deviceAccessHint: 'a\nb' }), /单行/)
  const requests = []
  const runtime = {
    AbortController,
    fetch: async (url, options) => {
      requests.push(options)
      if (options.method === 'GET') return Response.json({ items: [{ id: 'messaging.endpoint' }] })
      return new Response(frame({ type: 'run.finished', status: 'done' }), {
        headers: { 'Content-Type': 'text/event-stream' }
      })
    }
  }
  const config = { ...normalize({ ...base, deviceAccessHint: '  ' + hint + '  ' }), runtime }
  const signal = new AbortController().signal
  await verify(config, signal)
  await ask(config, '第一问', signal, () => {})
  await ask(config, '第二问', signal, () => {})
  await ask({ ...normalize({ ...base, deviceAccessHint: '  ' }), runtime }, '第三问', signal, () => {})
  assert.ok(!JSON.stringify(requests[0]).includes(hint))
  for (const request of requests.slice(1, 3)) {
    assert.deepEqual(JSON.parse(request.body).source_fields, { '访问此设备的提示': hint })
  }
  assert.equal('source_fields' in JSON.parse(requests[3].body), false)
})

test('Windows automatically saves a verified profile, restores it and forgets it', {
  skip: process.platform !== 'win32'
}, async t => {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const os = require('node:os')
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ask-sakubot-test-'))
  t.mock.method(os, 'homedir', () => home)
  const servicePath = require.resolve('../src-ztools/preload/services.js')
  const vaultPath = require.resolve('../src-ztools/preload/vault.js')
  t.after(async () => {
    delete globalThis.window
    delete require.cache[servicePath]
    delete require.cache[vaultPath]
    await fs.rm(home, { recursive: true, force: true })
  })
  function restart() {
    delete require.cache[servicePath]
    delete require.cache[vaultPath]
    globalThis.window = {
      AbortController,
      fetch: async (_, options) => options.headers.Authorization === 'Bearer test-secret'
        ? Response.json({ items: [{ id: 'messaging.endpoint' }] })
        : new Response(null, { status: 401 })
    }
    require(servicePath)
    return window.services
  }
  const service = restart()
  const address = 'https://bot.example.com'
  const username = '小林'
  assert.equal((await service.init()).address, '')
  const deviceAccessHint = '连接 work-pc'
  await service.connect({ address, username, deviceAccessHint, token: 'test-secret' })
  const saved = await fs.readFile(path.join(home, '.ask-sakubot', 'connection.dpapi'), 'utf8')
  assert.ok(!saved.includes('test-secret'))
  await assert.rejects(service.connect({ address, token: 'bad' }), /密钥无效/)
  const restored = restart()
  assert.deepEqual(await restored.init(), { address, username, deviceAccessHint, canSave: true, warning: undefined })
  await restored.connect({ address, username, token: '', deviceAccessHint: '' })
  assert.equal((await restart().init()).deviceAccessHint, '')
  await restored.forget()
  assert.equal((await restart().init()).address, '')
})

test('tool activity includes call identity, display label and elapsed time without raw arguments', async t => {
  const config = await instance(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end([
      { type: 'tool.started', call_id: 'a', name: 'calendar', display: { label: '查询日历' }, arguments: 'private' },
      { type: 'tool.failed', call_id: 'a', duration_ms: 214, output: 'private' },
      message, { type: 'run.finished', status: 'done' }
    ].map(frame).join(''))
  })
  const output = []
  await ask(config, 'test', new AbortController().signal, event => output.push(event))
  assert.equal(output[0].label, '查询日历')
  assert.equal(output[1].id, 'a')
  assert.equal(output[1].duration, 214)
  assert.equal(output[2].text, '早安！')
  assert.ok(!JSON.stringify(output).includes('private'))
})

test('each response keeps its persona, with run metadata as fallback', async t => {
  const path = '/api/personas/a/avatar/01'
  const config = await instance(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end([
      { type: 'run.started', persona_id: 'a', persona_name: '小樱', persona_avatar: path },
      message,
      { ...message, response_id: 'second', persona_id: 'b', persona_name: '小澪', persona_avatar: '/api/personas/b/avatar/02' },
      { ...message, response_id: 'third', persona_id: 'c' },
      { type: 'run.finished', status: 'done' }
    ].map(frame).join(''))
  })
  const received = []
  await ask(config, 'test', new AbortController().signal, e => received.push([e.name, e.avatar]))
  assert.deepEqual(received, [
    ['小樱', path], ['小樱', path], ['小澪', '/api/personas/b/avatar/02'], ['SakuBot', '']
  ])
})

test('avatar requests are authenticated, deduplicated and isolated by profile and version', async () => {
  const { loadAvatar } = await import('../src-ztools/preload/avatar.js')
  const profile = { address: 'https://bot.example.com/agent', token }
  const path = '/api/personas/a/avatar/v1'
  const calls = []
  const runtime = {
    AbortController,
    fetch: async (url, options) => {
      calls.push(url)
      assert.equal(options.headers.Authorization, 'Bearer sample')
      assert.equal(options.redirect, 'error')
      assert.equal(options.credentials, 'omit')
      return new Response('abc', { headers: { 'Content-Type': 'image/png' } })
    }
  }
  const read = () => loadAvatar(profile, path, runtime)
  const values = await Promise.all([read(), read()])
  assert.deepEqual(values, ['data:image/png;base64,YWJj', 'data:image/png;base64,YWJj'])
  await read()
  await loadAvatar(profile, path + '2', runtime)
  await loadAvatar({ ...profile, address: 'https://other.example.com' }, path, runtime)
  assert.deepEqual(calls, [profile.address + path, profile.address + path + '2', 'https://other.example.com' + path])
})

test('avatar rejects external, traversal and non-image responses and falls back on failure', async () => {
  const { loadAvatar } = await import('../src-ztools/preload/avatar.js')
  const profile = { address: 'https://bot.example.com', token }
  let calls = 0
  const runtime = { AbortController, fetch: async () => {
    calls++
    if (calls === 1) throw new Error('failed')
    return new Response('<html>', { headers: { 'Content-Type': 'text/html' } })
  } }
  for (const path of ['', 'https://other.test/photo', '//other.test', '/api/personas/%2e%2e/avatar/v1',
    '/api/personas/a/avatar/../b', '/api/personas/a/avatar/v1?other', '/api/personas/a%2Fb/avatar/01']) {
    assert.equal(await loadAvatar(profile, path, runtime), '')
  }
  assert.equal(calls, 0)
  assert.equal(await loadAvatar(profile, '/api/personas/a/avatar/v1', runtime), '')
  assert.equal(await loadAvatar(profile, '/api/personas/a/avatar/v1', runtime), '')
  assert.equal(calls, 2)
})
