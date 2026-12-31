'use strict'

const http = require('node:http')
const net = require('node:net')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { createGatewayManager } = require('../src-ztools/preload/gateway')

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close(() => resolve(port))
    })
  })
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text.trim()) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function lastUserText(body) {
  if (!body || !Array.isArray(body.messages)) return ''
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const m = body.messages[i]
    if (!m || m.role !== 'user') continue
    if (typeof m.content === 'string') return m.content
    if (Array.isArray(m.content)) {
      return m.content
        .filter((p) => p && p.type === 'text')
        .map((p) => p.text)
        .join('')
    }
  }
  return ''
}

function geminiLastText(body) {
  if (!body || !Array.isArray(body.contents)) return ''
  for (let i = body.contents.length - 1; i >= 0; i--) {
    const c = body.contents[i]
    if (!c || c.role === 'model') continue
    const parts = Array.isArray(c.parts) ? c.parts : []
    const text = parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('')
    if (text) return text
  }
  return ''
}

function failureStatusForModel(model) {
  const m = String(model || '')
  if (m.includes('fail500')) return 500
  if (m.includes('rate429')) return 429
  if (m.includes('auth401')) return 401
  if (m.includes('bad400')) return 400
  if (m.includes('notfound404')) return 404
  return null
}

function createMockUpstream(options = {}) {
  const prefix = options.prefix || 'mock'
  const calls = []
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    let body = {}
    try {
      if (req.method === 'POST') body = await readJson(req)
    } catch {
      body = {}
    }
    const pathname = url.pathname
    const call = {
      method: req.method,
      path: pathname,
      query: url.search,
      headers: req.headers,
      body,
      ts: Date.now(),
    }
    calls.push(call)

    try {
      if (req.method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: prefix + '-model-1', object: 'model' },
              { id: prefix + '-model-2', object: 'model' },
            ],
          })
        )
        return
      }
      if (req.method === 'GET' && pathname === '/v1beta/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            models: [{ name: 'models/' + prefix + '-gemini-1' }, { name: 'models/' + prefix + '-gemini-2' }],
          })
        )
        return
      }
      // OpenAI-compatible chat
      if (req.method === 'POST' && /\/chat\/completions$/.test(pathname)) {
        const model = String(body.model || '')
        const fail = failureStatusForModel(model)
        if (fail) {
          res.writeHead(fail, { 'Content-Type': 'application/json', ...(fail === 429 ? { 'Retry-After': '2' } : {}) })
          res.end(
            JSON.stringify({
              error: { message: `${prefix} upstream error ${fail}`, type: 'api_error', code: 'err_' + fail },
            })
          )
          return
        }
        if (model.includes('slow')) {
          await new Promise((r) => setTimeout(r, 150))
        }
        const text = `${prefix}-openai:${lastUserText(body)}`
        if (body.stream) {
          if (model.includes('empty-stream')) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' })
            res.end()
            return
          }
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
          const send = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n')
          send({
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            created: 123,
            model,
            choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
          })
          const parts = [text.slice(0, 5), text.slice(5)]
          for (const part of parts) {
            if (!part) continue
            send({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              created: 123,
              model,
              choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
            })
          }
          if (body.tools && text.includes('tool')) {
            send({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              created: 123,
              model,
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'call_mock', type: 'function', function: { name: 'lookup', arguments: '{"q":' } },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })
            send({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              created: 123,
              model,
              choices: [
                {
                  index: 0,
                  delta: { tool_calls: [{ index: 0, function: { arguments: '"abc"}' } }] },
                  finish_reason: null,
                },
              ],
            })
            send({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              created: 123,
              model,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            })
          } else {
            send({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              created: 123,
              model,
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            })
          }
          if (!body.stream_options || body.stream_options.include_usage) {
            send({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              created: 123,
              model,
              choices: [],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            })
          }
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        const message = { role: 'assistant', content: text }
        let finish = 'stop'
        if (body.tools && text.includes('tool')) {
          message.content = null
          message.tool_calls = [
            { id: 'call_mock', type: 'function', function: { name: 'lookup', arguments: '{"q":"abc"}' } },
          ]
          finish = 'tool_calls'
        }
        res.end(
          JSON.stringify({
            id: 'chatcmpl-mock',
            object: 'chat.completion',
            created: 123,
            model,
            choices: [{ index: 0, message, finish_reason: finish }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          })
        )
        return
      }

      // Anthropic messages
      if (req.method === 'POST' && pathname === '/v1/messages') {
        const model = String(body.model || '')
        const fail = failureStatusForModel(model)
        if (fail) {
          res.writeHead(fail, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: `${prefix} anthropic error ${fail}` } }))
          return
        }
        const userText = lastUserText(body)
        const text = `${prefix}-anthropic:${userText}`
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          const send = (event, data) => {
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          }
          send('message_start', {
            type: 'message_start',
            message: {
              id: 'msg_mock',
              type: 'message',
              role: 'assistant',
              model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 11, output_tokens: 0, cache_read_input_tokens: 2 },
            },
          })
          if (body.tools && userText.includes('tool')) {
            send('content_block_start', {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'tool_use', id: 'toolu_mock', name: 'lookup', input: {} },
            })
            send('content_block_delta', {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'input_json_delta', partial_json: '{"q":"abc"}' },
            })
            send('content_block_stop', { type: 'content_block_stop', index: 0 })
            send('message_delta', {
              type: 'message_delta',
              delta: { stop_reason: 'tool_use', stop_sequence: null },
              usage: { output_tokens: 7 },
            })
          } else {
            send('content_block_start', {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'text', text: '' },
            })
            send('content_block_delta', {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: text.slice(0, 6) },
            })
            send('content_block_delta', {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: text.slice(6) },
            })
            send('content_block_stop', { type: 'content_block_stop', index: 0 })
            send('message_delta', {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: 7 },
            })
          }
          send('message_stop', { type: 'message_stop' })
          res.end()
          return
        }
        const content = body.tools && userText.includes('tool')
          ? [{ type: 'tool_use', id: 'toolu_mock', name: 'lookup', input: { q: 'abc' } }]
          : [{ type: 'text', text }]
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'msg_mock',
            type: 'message',
            role: 'assistant',
            model,
            content,
            stop_reason: body.tools && userText.includes('tool') ? 'tool_use' : 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 2 },
          })
        )
        return
      }

      // Gemini
      const geminiMatch = /^\/v1beta\/models\/(.+):(generateContent|streamGenerateContent)$/.exec(pathname)
      if (req.method === 'POST' && geminiMatch) {
        let model = geminiMatch[1]
        try {
          model = decodeURIComponent(model)
        } catch {
          // ignore
        }
        const fail = failureStatusForModel(model)
        if (fail) {
          res.writeHead(fail, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { code: fail, message: `${prefix} gemini error ${fail}`, status: 'INTERNAL' } }))
          return
        }
        const userText = geminiLastText(body)
        const text = `${prefix}-gemini:${userText}`
        const streaming = geminiMatch[2] === 'streamGenerateContent'
        const chunkBase = {
          candidates: [
            {
              content: { role: 'model', parts: [{ text }] },
              finishReason: 'STOP',
              index: 0,
            },
          ],
          usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 8, totalTokenCount: 20 },
          modelVersion: model,
        }
        if (streaming) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          res.write(
            'data: ' +
              JSON.stringify({
                candidates: [{ content: { role: 'model', parts: [{ text: text.slice(0, 4) }] }, index: 0 }],
                modelVersion: model,
              }) +
              '\n\n'
          )
          res.write(
            'data: ' +
              JSON.stringify({
                candidates: [
                  { content: { role: 'model', parts: [{ text: text.slice(4) }] }, finishReason: 'STOP', index: 0 },
                ],
                usageMetadata: chunkBase.usageMetadata,
                modelVersion: model,
              }) +
              '\n\n'
          )
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(chunkBase))
        return
      }

      // Embeddings
      if (req.method === 'POST' && /\/embeddings$/.test(pathname)) {
        const model = String(body.model || '')
        const fail = failureStatusForModel(model)
        if (fail) {
          res.writeHead(fail, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'embeddings fail', code: 'err_' + fail } }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            object: 'list',
            data: [{ object: 'embedding', embedding: [0.1, 0.2, 0.3], index: 0 }],
            model,
            usage: { prompt_tokens: 3, total_tokens: 3 },
          })
        )
        return
      }

      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'mock not found: ' + pathname } }))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'mock handler error: ' + err.message } }))
    }
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      resolve({
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        calls,
        close: () => new Promise((r) => server.close(r)),
        server,
      })
    })
  })
}

async function createTestGateway() {
  const gatewayPort = await getFreePort()
  const manager = createGatewayManager({ persist: false })
  // Directly start on an ephemeral port by overriding settings via store update;
  // port 0 is rejected by the UI validator, so pick a known free port.
  manager._internal.store.updateSettings({ port: gatewayPort })
  await manager.start()
  return {
    manager,
    gatewayPort,
    baseUrl: `http://127.0.0.1:${gatewayPort}`,
    close: async () => {
      await manager.stop()
      manager._internal.health.reset()
      manager.close()
    },
  }
}

function setupTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-llm-gateway-test-'))
  return {
    dir,
    cleanup() {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    },
  }
}

async function httpJson(url, options = {}) {
  const res = await fetch(url, {
    method: options.method || 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, options.headers || {}),
    body: options.body === undefined ? undefined : typeof options.body === 'string' ? options.body : JSON.stringify(options.body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, headers: res.headers, text, json }
}

async function httpSse(url, options = {}) {
  const res = await fetch(url, {
    method: options.method || 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json', Accept: 'text/event-stream' }, options.headers || {}),
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await res.text()
  const events = []
  for (const block of text.split(/\n\n/)) {
    const lines = block.split(/\r?\n/)
    let event = 'message'
    const dataLines = []
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    if (dataLines.length) events.push({ event, data: dataLines.join('\n') })
  }
  return { status: res.status, headers: res.headers, text, events }
}

module.exports = {
  getFreePort,
  createMockUpstream,
  createTestGateway,
  setupTestEnv,
  httpJson,
  httpSse,
}
