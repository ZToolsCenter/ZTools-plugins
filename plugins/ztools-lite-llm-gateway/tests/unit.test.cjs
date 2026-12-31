'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { createStore } = require('../src-ztools/preload/gateway/store')
const { createHealthRegistry, orderTargets } = require('../src-ztools/preload/gateway/routing')
const openai = require('../src-ztools/preload/gateway/protocols/openai')
const anthropic = require('../src-ztools/preload/gateway/protocols/anthropic')
const gemini = require('../src-ztools/preload/gateway/protocols/gemini')
const { createSseParser } = require('../src-ztools/preload/gateway/protocols/sse')
const protocols = require('../src-ztools/preload/gateway/protocols')
const { setupTestEnv } = require('./helpers.cjs')

test('routing strategies order targets like tiygate', () => {
  const settings = {
    failureThreshold: 2,
    recoveryTiersSeconds: [60, 180],
    latencyEwmaAlpha: 0.3,
  }
  const health = createHealthRegistry(() => settings)
  const a = { providerId: 'p1', modelId: 'm1', weight: 1, enabled: true }
  const b = { providerId: 'p2', modelId: 'm2', weight: 5, enabled: true }
  const c = { providerId: 'p3', modelId: 'm3', weight: 3, enabled: true }

  const priority = orderTargets([a, b, c], 'priority', health)
  assert.deepEqual(priority.map((t) => t.providerId), ['p2', 'p3', 'p1'])

  let firstCount = { p1: 0, p2: 0, p3: 0 }
  for (let i = 0; i < 300; i++) {
    const ordered = orderTargets([a, b, c], 'weighted', health)
    firstCount[ordered[0].providerId] += 1
  }
  assert.ok(firstCount.p2 > firstCount.p1, JSON.stringify(firstCount))
  assert.ok(firstCount.p3 > firstCount.p1, JSON.stringify(firstCount))

  health.recordFailure('p2::m2')
  health.recordFailure('p2::m2')
  assert.equal(health.isHealthy('p2::m2'), false)
  const cooldown = orderTargets([a, b, c], 'cooldown', health)
  assert.equal(cooldown[2].providerId, 'p2')

  health.recordLatency('p1::m1', 100)
  health.recordLatency('p1::m1', 50)
  assert.equal(health.ewmaLatency('p1::m1'), 85)
  health.recordLatency('p3::m3', 30)
  const latency = orderTargets([a, b, c], 'latency', health)
  // p2 is unhealthy (last), p3 has 30ms, p1 has 85ms, unobserved was preferred first before samples.
  assert.deepEqual(latency.map((t) => t.providerId), ['p3', 'p1', 'p2'])

  assert.equal(health.getStatus('p2::m2').state, 'circuit_broken')
  health.applyCooling('p1::m1', 5000, 'rate_limited')
  assert.equal(health.getStatus('p1::m1').state, 'cooling')
  assert.equal(health.getStatus('p1::m1').coolingReason, 'rate_limited')
  health.recordSuccess('p1::m1', { latencyMs: 20 })
  assert.equal(health.getStatus('p1::m1').state, 'healthy')
  assert.equal(health.getStatus('p1::m1').consecutiveFailures, 0)
})

test('store encrypts provider keys at rest and persists config', () => {
  const env = setupTestEnv()
  try {
    const store = createStore({ dataDir: env.dir, persist: true })
    const provider = store.createProvider({
      name: 'OpenAI Test',
      vendor: 'openai',
      protocol: 'openai',
      apiBase: 'https://api.openai.com/v1',
      apiKey: 'sk-super-secret-key-123456',
      authMode: 'api_key',
      enabled: true,
    })
    assert.equal(provider.hasApiKey, true)
    assert.equal(provider.apiKeyHint, '••••••••3456')
    assert.equal(provider.encryptedApiKey, undefined)
    assert.equal(store.getProviderApiKey(provider.id), 'sk-super-secret-key-123456')

    const raw = fs.readFileSync(path.join(env.dir, 'config.json'), 'utf8')
    assert.ok(!raw.includes('sk-super-secret-key-123456'))
    assert.ok(raw.includes('v1:'))

    const createdKey = store.createApiKey({ name: 'app', quota: { requestsPerDay: 10 }, allowedModels: ['gpt-4o'] })
    assert.ok(createdKey.secret.startsWith('sk-lgw-'))
    assert.equal(createdKey.apiKey.keyPrefix, createdKey.secret.slice(0, 10) + '…')

    const route = store.createRoute({
      virtualModel: 'my-model',
      targets: [{ providerId: provider.id, modelId: 'gpt-4o', weight: 2, enabled: true }],
      routingStrategy: 'latency',
      enabled: true,
    })
    store.close()

    // Reload from disk using the persisted master key
    const store2 = createStore({ dataDir: env.dir, persist: true })
    assert.equal(store2.listProviders()[0].name, 'OpenAI Test')
    assert.equal(store2.getProviderApiKey(provider.id), 'sk-super-secret-key-123456')
    assert.equal(store2.listRoutes()[0].virtualModel, 'my-model')
    assert.equal(store2.listRoutes()[0].id, route.id)
    assert.equal(store2.findApiKeyBySecret(createdKey.secret).name, 'app')
    const exported = store2.exportConfig({ includeSecrets: false })
    assert.equal(exported.providers[0].apiKey, undefined)
    assert.equal(exported.includesSecrets, false)
    const exportedWithSecrets = store2.exportConfig({ includeSecrets: true })
    assert.equal(exportedWithSecrets.providers[0].apiKey, 'sk-super-secret-key-123456')

    // Delete impact and cascade
    const impact = store2.providerDeleteImpact(provider.id)
    assert.equal(impact.routeCount, 1)
    assert.equal(impact.routes[0].willDeleteRoute, true)
    assert.throws(() => store2.deleteProvider(provider.id), /强制删除/)
    const deleted = store2.deleteProvider(provider.id, { force: true })
    assert.equal(deleted.deletedRoutes, 1)
    assert.equal(store2.listRoutes().length, 0)
    store2.close()
  } finally {
    env.cleanup()
  }
})

test('sse parser handles split chunks and CRLF', () => {
  const events = []
  const parser = createSseParser((ev) => events.push(ev))
  const payload = 'event: message_start\r\ndata: {"a":1}\r\n\r\ndata: {"b":\ndata: "中文"}\n\n: comment\n\n'
  // Feed byte by byte to exercise every split boundary.
  const buf = Buffer.from(payload, 'utf8')
  for (const byte of buf) parser.feed(Buffer.from([byte]))
  parser.flush()
  assert.equal(events.length, 2)
  assert.equal(events[0].event, 'message_start')
  assert.deepEqual(JSON.parse(events[0].data), { a: 1 })
  assert.deepEqual(JSON.parse(events[1].data), { b: '中文' })
})

test('openai request -> anthropic request translation', () => {
  const canonical = openai.decodeRequest({
    model: 'virtual',
    stream: true,
    max_tokens: 128,
    temperature: 1.5,
    stop: ['END'],
    messages: [
      { role: 'system', content: 'be helpful' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look at this' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        ],
      },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'result text' },
      { role: 'user', content: 'continue' },
    ],
    tools: [
      {
        type: 'function',
        function: { name: 'lookup', description: 'search', parameters: { type: 'object', properties: { q: { type: 'string' } } } },
      },
    ],
    tool_choice: { type: 'function', function: { name: 'lookup' } },
  })
  const out = anthropic.encodeRequest(canonical, 'claude-test', {})
  assert.equal(out.model, 'claude-test')
  assert.equal(out.system, 'be helpful')
  assert.equal(out.max_tokens, 128)
  assert.equal(out.temperature, 1)
  assert.deepEqual(out.stop_sequences, ['END'])
  assert.equal(out.stream, true)
  assert.equal(out.tools[0].name, 'lookup')
  assert.deepEqual(out.tool_choice, { type: 'tool', name: 'lookup' })
  assert.equal(out.messages.length, 3)
  assert.equal(out.messages[0].role, 'user')
  assert.equal(out.messages[0].content[1].type, 'image')
  assert.equal(out.messages[0].content[1].source.media_type, 'image/png')
  assert.equal(out.messages[1].role, 'assistant')
  assert.equal(out.messages[1].content[0].type, 'tool_use')
  // tool result and trailing user text are merged into one user turn
  assert.equal(out.messages[2].role, 'user')
  assert.equal(out.messages[2].content[0].type, 'tool_result')
  assert.equal(out.messages[2].content[0].tool_use_id, 'call_1')
  assert.equal(out.messages[2].content[1].text, 'continue')
})

test('anthropic request -> openai request translation', () => {
  const canonical = anthropic.decodeRequest({
    model: 'virtual',
    max_tokens: 64,
    system: [{ type: 'text', text: 'sys' }],
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'hi' },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } },
        ],
      },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'calc', input: { a: 1 } }] },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: '3' },
          { type: 'text', text: 'thanks' },
        ],
      },
    ],
    tools: [{ name: 'calc', description: 'add', input_schema: { type: 'object', properties: { a: { type: 'number' } } } }],
    tool_choice: { type: 'any' },
  })
  const out = openai.encodeRequest(canonical, 'gpt-test', { includeStreamUsage: true })
  assert.equal(out.model, 'gpt-test')
  assert.equal(out.max_tokens, 64)
  assert.equal(out.messages[0].role, 'system')
  assert.equal(out.messages[0].content, 'sys')
  assert.equal(out.messages[1].role, 'user')
  assert.equal(out.messages[1].content[1].image_url.url, 'data:image/jpeg;base64,BBBB')
  assert.equal(out.messages[2].role, 'assistant')
  assert.equal(out.messages[2].tool_calls[0].function.name, 'calc')
  assert.equal(out.messages[3].role, 'tool')
  assert.equal(out.messages[3].tool_call_id, 'toolu_1')
  assert.equal(out.messages[3].content, '3')
  assert.equal(out.messages[4].role, 'user')
  assert.equal(out.messages[4].content, 'thanks')
  assert.deepEqual(out.tool_choice, 'required')
})

test('anthropic response and stream translate to openai format', () => {
  const decoded = anthropic.decodeResponse({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude',
    content: [
      { type: 'thinking', thinking: 'hmm' },
      { type: 'text', text: 'hello' },
      { type: 'tool_use', id: 't1', name: 'lookup', input: { q: 'a' } },
    ],
    stop_reason: 'tool_use',
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 },
  })
  const oa = openai.encodeResponse(decoded, { model: 'virtual-model' })
  assert.equal(oa.choices[0].message.content, 'hello')
  assert.equal(oa.choices[0].message.reasoning_content, 'hmm')
  assert.equal(oa.choices[0].message.tool_calls[0].function.arguments, '{"q":"a"}')
  assert.equal(oa.choices[0].finish_reason, 'tool_calls')
  assert.equal(oa.model, 'virtual-model')
  assert.equal(oa.usage.prompt_tokens, 10)
  assert.equal(oa.usage.prompt_tokens_details.cached_tokens, 3)

  const events = []
  const decoder = anthropic.createStreamDecoder((ev) => events.push(ev))
  const sse =
    'event: message_start\ndata: ' +
    JSON.stringify({ type: 'message_start', message: { id: 'm', usage: { input_tokens: 9, output_tokens: 0 } } }) +
    '\n\n' +
    'event: content_block_start\ndata: ' +
    JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
    '\n\n' +
    'event: content_block_delta\ndata: ' +
    JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi ' } }) +
    '\n\n' +
    'event: content_block_delta\ndata: ' +
    JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'there' } }) +
    '\n\n' +
    'event: message_delta\ndata: ' +
    JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } }) +
    '\n\n' +
    'event: message_stop\ndata: ' + JSON.stringify({ type: 'message_stop' }) + '\n\n'
  decoder.feed(sse)
  decoder.flush()
  assert.ok(events.some((e) => e.type === 'text-delta' && e.text === 'Hi '))
  assert.ok(events.some((e) => e.type === 'finish' && e.reason === 'stop'))
  const encoder = openai.createStreamEncoder({ model: 'virtual', includeUsage: true })
  let out = ''
  for (const ev of events) out += encoder.push(ev)
  out += encoder.end()
  assert.ok(out.includes('chat.completion.chunk'))
  assert.ok(out.includes('"content":"Hi "'))
  assert.ok(out.includes('data: [DONE]'))
  assert.ok(out.includes('"prompt_tokens":9'))
  assert.ok(out.includes('"completion_tokens":4'))
})

test('openai stream decoder -> anthropic stream encoder', () => {
  const events = []
  const decoder = openai.createStreamDecoder((ev) => events.push(ev))
  const chunks = [
    { id: 'c', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] },
    { id: 'c', model: 'm', choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }] },
    {
      id: 'c',
      model: 'm',
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, id: 'call_9', type: 'function', function: { name: 'lookup', arguments: '{"a":' } }] },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'c',
      model: 'm',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] }, finish_reason: null }],
    },
    { id: 'c', model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    { id: 'c', model: 'm', choices: [], usage: { prompt_tokens: 6, completion_tokens: 3, total_tokens: 9 } },
  ]
  for (const c of chunks) decoder.feed('data: ' + JSON.stringify(c) + '\n\n')
  decoder.feed('data: [DONE]\n\n')
  decoder.flush()

  const encoder = anthropic.createStreamEncoder({ model: 'virtual' })
  let out = ''
  for (const ev of events) out += encoder.push(ev)
  out += encoder.end()
  assert.ok(out.includes('event: message_start'))
  assert.ok(out.includes('"type":"text_delta","text":"Hello"'))
  assert.ok(out.includes('"type":"tool_use"'))
  assert.ok(out.includes('"partial_json":"{\\"a\\":"'))
  assert.ok(out.includes('"stop_reason":"tool_use"'))
  assert.ok(out.includes('"output_tokens":3'))
  assert.ok(out.includes('event: message_stop'))
})

test('gemini request/response/stream translation', () => {
  const canonical = openai.decodeRequest({
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hello' },
    ],
  })
  const gReq = gemini.encodeRequest(canonical, 'gemini-pro')
  assert.equal(gReq.systemInstruction.parts[0].text, 'sys')
  assert.equal(gReq.contents[0].role, 'user')
  assert.equal(gReq.contents[0].parts[0].text, 'hello')

  const decoded = gemini.decodeResponse({
    candidates: [
      {
        content: { role: 'model', parts: [{ text: 'hi' }, { functionCall: { name: 'lookup', args: { q: 'x' } } }] },
        finishReason: 'STOP',
        index: 0,
      },
    ],
    usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
    modelVersion: 'gemini-pro',
  })
  assert.equal(decoded.finishReason, 'tool_calls')
  assert.equal(decoded.content[1].name, 'lookup')
  assert.equal(decoded.usage.promptTokens, 4)

  const oa = openai.encodeResponse(decoded, { model: 'virtual' })
  assert.equal(oa.choices[0].message.content, 'hi')
  assert.equal(oa.choices[0].finish_reason, 'tool_calls')

  // Gemini SSE upstream -> OpenAI stream
  const events = []
  const decoder = gemini.createStreamDecoder((ev) => events.push(ev))
  decoder.feed(
    'data: ' +
      JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'A' }] }, index: 0 }],
      }) +
      '\n\n'
  )
  decoder.feed(
    'data: ' +
      JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'B' }] }, finishReason: 'STOP', index: 0 }],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
      }) +
      '\n\n'
  )
  decoder.flush()
  const enc = openai.createStreamEncoder({ model: 'virtual', includeUsage: true })
  let out = ''
  for (const ev of events) out += enc.push(ev)
  out += enc.end()
  assert.ok(out.includes('"content":"A"'))
  assert.ok(out.includes('"content":"B"'))
  assert.ok(out.includes('"finish_reason":"stop"'))
  assert.ok(out.includes('"total_tokens":5'))

  // OpenAI SSE upstream -> Gemini stream (SSE)
  const oaEvents = []
  const oaDecoder = openai.createStreamDecoder((ev) => oaEvents.push(ev))
  oaDecoder.feed(
    'data: ' +
      JSON.stringify({
        choices: [{ index: 0, delta: { content: 'Gem' }, finish_reason: null }],
      }) +
      '\n\n'
  )
  oaDecoder.feed('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n')
  oaDecoder.feed('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }) + '\n\n')
  oaDecoder.feed('data: [DONE]\n\n')
  oaDecoder.flush()
  const gEnc = gemini.createStreamEncoder({ model: 'virtual' })
  let gOut = ''
  for (const ev of oaEvents) gOut += gEnc.push(ev)
  gOut += gEnc.end()
  assert.ok(gOut.includes('"text":"Gem"'))
  assert.ok(gOut.includes('"finishReason":"STOP"'))
  assert.ok(gOut.includes('"totalTokenCount":3'))
})

test('protocol URLs and gemini path parsing', () => {
  assert.equal(
    protocols.buildUpstreamUrl({ protocol: 'openai', apiBase: 'https://api.openai.com/v1' }, 'chat', 'm', false),
    'https://api.openai.com/v1/chat/completions'
  )
  assert.equal(
    protocols.buildUpstreamUrl({ protocol: 'anthropic', apiBase: 'https://api.anthropic.com' }, 'chat', 'm', false),
    'https://api.anthropic.com/v1/messages'
  )
  assert.equal(
    protocols.buildUpstreamUrl({ protocol: 'anthropic', apiBase: 'https://proxy.example/v1' }, 'chat', 'm', false),
    'https://proxy.example/v1/messages'
  )
  assert.equal(
    protocols.buildUpstreamUrl({ protocol: 'gemini', apiBase: 'https://generativelanguage.googleapis.com/v1beta' }, 'chat', 'gemini-2.5', true),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5:streamGenerateContent?alt=sse'
  )
  const parsed = protocols.parseGeminiPath('/v1beta/models/anthropic%2Fclaude-opus:streamGenerateContent')
  assert.equal(parsed.model, 'anthropic/claude-opus')
  assert.equal(parsed.stream, true)
  assert.equal(protocols.parseGeminiPath('/v1beta/models/foo:generateContent').method, 'generateContent')
  assert.equal(protocols.parseGeminiPath('/v1/models'), null)
})

test('request preview truncates per field while preserving JSON structure', () => {
  const { buildRequestPreview } = require('../src-ztools/preload/gateway/server')
  const huge = 'x'.repeat(10000)
  const imageData = 'data:image/png;base64,' + 'A'.repeat(20000)
  const body = {
    model: 'gpt-4o',
    stream: false,
    temperature: 0.7,
    messages: [
      { role: 'system', content: huge },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'hello' },
          { type: 'image_url', image_url: { url: imageData } },
        ],
      },
    ],
    tools: [
      {
        type: 'function',
        function: { name: 'lookup', parameters: { type: 'object', properties: { q: { type: 'string' } } } },
      },
    ],
    api_key: 'sk-secret-value',
  }
  const preview = buildRequestPreview(body, 1200)
  assert.ok(preview.length <= 1200, `preview length ${preview.length}`)
  const parsed = JSON.parse(preview)
  assert.equal(parsed.model, 'gpt-4o')
  assert.equal(parsed.stream, false)
  assert.equal(parsed.temperature, 0.7)
  assert.equal(parsed.api_key, '***')
  assert.equal(parsed.messages.length, 2)
  assert.equal(parsed.messages[0].role, 'system')
  assert.ok(parsed.messages[0].content.startsWith('xxxx'))
  assert.ok(parsed.messages[0].content.includes('truncated'))
  assert.ok(parsed.messages[1].content[0].text === 'hello')
  assert.ok(parsed.messages[1].content[1].image_url.url.includes('truncated'))
  assert.equal(parsed.tools[0].function.name, 'lookup')
  assert.equal(parsed.tools[0].function.parameters.properties.q.type, 'string')
  assert.ok(!preview.includes('sk-secret-value'))
  assert.ok(!preview.includes(huge))
  assert.ok(!preview.includes(imageData))
})

test('request preview stays valid JSON for oversized arrays and objects', () => {
  const { buildRequestPreview } = require('../src-ztools/preload/gateway/server')
  const body = {
    model: 'gpt-4o',
    input: Array.from({ length: 200 }, (_, i) => `item-${i}-` + 'z'.repeat(100)),
    ...Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`field${i}`, 'y'.repeat(80)])),
  }
  const preview = buildRequestPreview(body, 300)
  assert.ok(preview.length <= 300, `preview length ${preview.length}`)
  const parsed = JSON.parse(preview)
  assert.ok(parsed && typeof parsed === 'object')
  const preview1200 = buildRequestPreview(body, 1200)
  assert.ok(preview1200.length <= 1200)
  const parsed1200 = JSON.parse(preview1200)
  assert.equal(parsed1200.model, 'gpt-4o')
  assert.ok(Array.isArray(parsed1200.input))
  assert.ok(parsed1200.input.length <= 33)
  assert.ok(parsed1200.input[parsed1200.input.length - 1].includes('more items'))
  assert.ok(parsed1200['…'] && parsed1200['…'].includes('more fields'))
})

test('request headers are retained for logs with secrets masked', () => {
  const { sanitizeRequestHeaders } = require('../src-ztools/preload/gateway/server')
  const sanitized = sanitizeRequestHeaders({
    'content-type': 'application/json',
    authorization: 'Bearer sk-super-secret',
    'x-api-key': 'sk-header-secret',
    'x-goog-api-key': 'gemini-secret',
    cookie: 'session=abc',
    'anthropic-version': '2023-06-01',
    'x-custom': 'long-' + 'a'.repeat(800),
    'user-agent': 'curl/8.5.0',
  })
  assert.equal(sanitized['content-type'], 'application/json')
  assert.equal(sanitized.authorization, 'Bearer ***')
  assert.equal(sanitized['x-api-key'], '***')
  assert.equal(sanitized['x-goog-api-key'], '***')
  assert.equal(sanitized.cookie, '***')
  assert.equal(sanitized['anthropic-version'], '2023-06-01')
  assert.ok(sanitized['x-custom'].includes('truncated'))
  assert.ok(sanitized['x-custom'].length < 600)
  assert.ok(!JSON.stringify(sanitized).includes('sk-super-secret'))
  assert.ok(!JSON.stringify(sanitized).includes('sk-header-secret'))
  assert.ok(!JSON.stringify(sanitized).includes('gemini-secret'))
  assert.ok(!JSON.stringify(sanitized).includes('session=abc'))
})

test('session id heuristic extraction handles common agent headers', () => {
  const { extractSessionId } = require('../src-ztools/preload/gateway/session')
  assert.equal(extractSessionId({ 'x-claude-code-session-id': 'sess-claude' }), 'sess-claude')
  assert.equal(extractSessionId({ 'CommandCode-Session-Id': 'sess-cc' }), 'sess-cc')
  assert.equal(extractSessionId({ 'X-Custom-Agent-Session-Id': 'sess-generic' }), 'sess-generic')
  assert.equal(extractSessionId({ 'x-foo-session_id': 'sess-underscore' }), 'sess-underscore')
  assert.equal(extractSessionId({ 'x-conversation-id': 'conv-1' }), 'conv-1')
  assert.equal(extractSessionId({ 'x-session-id': '  "sess-quoted"  ' }), 'sess-quoted')
  assert.equal(extractSessionId({ 'x-session-id': ['first-id', 'second-id'] }), 'first-id')
  assert.equal(
    extractSessionId({ 'x-claude-code-session-id': '', 'CommandCode-Session-Id': 'sess-fallback' }),
    'sess-fallback'
  )
  assert.equal(
    extractSessionId({ 'x-claude-code-session-id': 'has space', 'x-other-session-id': 'good-id' }),
    'good-id'
  )
  // Explicit priority beats generic heuristic.
  assert.equal(
    extractSessionId({ 'x-foo-session-id': 'generic', 'x-claude-code-session-id': 'claude-prio' }),
    'claude-prio'
  )
  assert.equal(extractSessionId({ authorization: 'Bearer sk-secret' }), null)
  assert.equal(extractSessionId({}), null)
})

test('session id headers are injected into configured upstream headers', () => {
  const { buildHeaders, applySessionIdHeaders } = require('../src-ztools/preload/gateway/forwarder')
  const provider = {
    protocol: 'openai',
    authMode: 'api_key',
    headers: { 'commandcode-session-id': 'static-old', 'X-Keep': 'yes' },
    sessionIdHeaders: ['CommandCode-Session-Id', 'x-claude-code-session-id'],
  }
  const headers = applySessionIdHeaders(buildHeaders(provider, 'sk-up', {}, false), provider, 'sess-123')
  assert.equal(headers['CommandCode-Session-Id'], 'sess-123')
  assert.equal(headers['x-claude-code-session-id'], 'sess-123')
  assert.equal(headers['commandcode-session-id'], undefined)
  assert.equal(Object.keys(headers).filter((k) => k.toLowerCase() === 'commandcode-session-id').length, 1)
  assert.equal(headers['X-Keep'], 'yes')

  // Without a detected session id, static custom headers are left untouched.
  const without = applySessionIdHeaders(buildHeaders(provider, 'sk-up', {}, false), provider, null)
  assert.equal(without['commandcode-session-id'], 'static-old')
  assert.equal(without['x-claude-code-session-id'], undefined)

  const forbiddenProvider = {
    protocol: 'openai',
    authMode: 'api_key',
    headers: {},
    sessionIdHeaders: ['Host', 'X-Agent-Session-Id'],
  }
  const forbiddenHeaders = applySessionIdHeaders(
    buildHeaders(forbiddenProvider, 'k', {}, false),
    forbiddenProvider,
    's1'
  )
  assert.equal(forbiddenHeaders.Host, undefined)
  assert.equal(forbiddenHeaders.host, undefined)
  assert.equal(forbiddenHeaders['X-Agent-Session-Id'], 's1')
})

test('provider session id header config is validated and stored', () => {
  const { createStore } = require('../src-ztools/preload/gateway/store')
  const store = createStore({ persist: false })
  const provider = store.createProvider({
    name: 'Session Test',
    vendor: 'openai',
    protocol: 'openai',
    apiBase: 'https://api.example.com/v1',
    authMode: 'none',
    headers: {},
    sessionIdHeaders: ['CommandCode-Session-Id', 'x-claude-code-session-id', 'commandcode-session-id'],
    enabled: true,
  })
  assert.deepEqual(provider.sessionIdHeaders, ['CommandCode-Session-Id', 'x-claude-code-session-id'])
  // Partial update without sessionIdHeaders keeps the existing list.
  const updated = store.updateProvider(provider.id, {
    name: 'Session Test 2',
    vendor: 'openai',
    protocol: 'openai',
    apiBase: 'https://api.example.com/v1',
    authMode: 'none',
    headers: {},
    enabled: true,
  })
  assert.deepEqual(updated.sessionIdHeaders, ['CommandCode-Session-Id', 'x-claude-code-session-id'])
  assert.throws(
    () =>
      store.createProvider({
        name: 'Bad Header',
        vendor: 'openai',
        protocol: 'openai',
        apiBase: 'https://api.example.com/v1',
        authMode: 'none',
        headers: {},
        sessionIdHeaders: ['bad header name'],
        enabled: true,
      }),
    /Session ID 请求头名称不合法/
  )
  store.close()
})

test('request logs are sorted newest-first by request time even when requests finish out of order', () => {
  const { createStore } = require('../src-ztools/preload/gateway/store')
  const { createStatsService } = require('../src-ztools/preload/gateway/stats')
  const store = createStore({ persist: false })
  const stats = createStatsService(store)
  const now = Date.now()
  const iso = (agoMs) => new Date(now - agoMs).toISOString()
  const makeLog = (requestId, agoMs) => ({
    requestId,
    ts: iso(agoMs),
    virtualModel: 'm',
    ingressProtocol: 'openai',
    status: 'success',
    attempts: [],
  })
  // Completion order differs from request start time.
  stats.addLog(makeLog('mid', 60_000))
  stats.addLog(makeLog('old', 120_000))
  stats.addLog(makeLog('new', 1_000))
  stats.addLog(makeLog('late-finish', 90_000))
  const all = stats.queryLogs({})
  assert.deepEqual(
    all.entries.map((e) => e.requestId),
    ['new', 'mid', 'late-finish', 'old']
  )
  const page = stats.queryLogs({ limit: 2, offset: 1 })
  assert.deepEqual(
    page.entries.map((e) => e.requestId),
    ['mid', 'late-finish']
  )
  store.close()
})

test('dev mode uses alternate default port without overwriting persisted production default', () => {
  const { createGatewayManager } = require('../src-ztools/preload/gateway')
  const { createStore } = require('../src-ztools/preload/gateway/store')
  const store = createStore({ persist: false })
  const manager = createGatewayManager({ store, devMode: true, devDefaultPort: 8788 })
  assert.equal(store.getSettings().port, 8787)
  assert.equal(manager.getSettings().port, 8788)
  assert.equal(manager.getDefaults().settings.port, 8788)
  assert.equal(manager.getStatus().port, 8788)
  assert.equal(manager.getStatus().baseUrl, 'http://127.0.0.1:8788/v1')

  // Saving settings from the dev UI (form carries the effective port 8788)
  // must not rewrite the stored production default.
  assert.equal(manager.updateSettings({ port: 8788 }).port, 8788)
  assert.equal(store.getSettings().port, 8787)
  // Explicitly selecting the production default in dev stays on the dev port.
  assert.equal(manager.updateSettings({ port: 8787 }).port, 8788)
  assert.equal(store.getSettings().port, 8787)

  // A custom port chosen in dev is still respected and persisted.
  assert.equal(manager.updateSettings({ port: 9999 }).port, 9999)
  assert.equal(store.getSettings().port, 9999)
  assert.equal(manager.getStatus().baseUrl, 'http://127.0.0.1:9999/v1')

  const prodStore = createStore({ persist: false })
  const prod = createGatewayManager({ store: prodStore })
  assert.equal(prod.getSettings().port, 8787)
  assert.equal(prod.getStatus().baseUrl, 'http://127.0.0.1:8787/v1')
  prod.close()
  manager.close()
})
