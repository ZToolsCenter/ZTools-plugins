'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  createMockUpstream,
  createTestGateway,
  httpJson,
  httpSse,
} = require('./helpers.cjs')

async function setupEnv() {
  const mockA = await createMockUpstream({ prefix: 'A' })
  const mockB = await createMockUpstream({ prefix: 'B' })
  const gw = await createTestGateway()
  gw.manager.updateSettings({
    defaultStrategy: 'priority',
    requestTimeoutMs: 5000,
    requestDeadlineMs: 15000,
    streamIdleTimeoutMs: 5000,
    failureThreshold: 3,
  })
  const registerProvider = (opts) => {
    const protocol = opts.protocol || 'openai'
    let apiBase = opts.baseUrl || mockA.baseUrl
    if (!opts.rawBase) {
      if (protocol === 'openai') apiBase = apiBase + '/v1'
      else if (protocol === 'gemini') apiBase = apiBase + '/v1beta'
    }
    return gw.manager.createProvider({
      name: opts.name,
      vendor: protocol === 'anthropic' ? 'anthropic' : protocol === 'gemini' ? 'google' : 'openai',
      protocol,
      apiBase,
      apiKey: opts.apiKey || 'sk-test-key',
      authMode: 'api_key',
      enabled: true,
    })
  }
  return {
    mockA,
    mockB,
    gw,
    registerProvider,
    close: async () => {
      await gw.close()
      await mockA.close()
      await mockB.close()
    },
  }
}

test('openai passthrough non-stream + stream records logs and stats', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const provider = env.registerProvider({ name: 'OpenAI A', protocol: 'openai', baseUrl: env.mockA.baseUrl, apiKey: 'sk-a' })
    const route = manager.createRoute({
      virtualModel: 'gpt-virtual',
      targets: [{ providerId: provider.id, modelId: 'up-openai', weight: 1, enabled: true }],
      enabled: true,
    })

    const res = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      headers: {
        'X-Custom-Trace': 'trace-abc',
        Authorization: 'Bearer sk-client-secret',
        'X-Api-Key': 'sk-header-secret',
      },
      body: { model: 'gpt-virtual', messages: [{ role: 'user', content: 'hello' }] },
    })
    assert.equal(res.status, 200, res.text)
    assert.equal(res.json.model, 'gpt-virtual')
    assert.equal(res.json.choices[0].message.content, 'A-openai:hello')
    assert.equal(res.json.usage.total_tokens, 15)
    assert.equal(env.mockA.calls.length, 1)
    assert.equal(env.mockA.calls[0].path, '/v1/chat/completions')
    assert.equal(env.mockA.calls[0].body.model, 'up-openai')
    assert.equal(env.mockA.calls[0].headers.authorization, 'Bearer sk-a')

    const logs = manager.listLogs({})
    assert.equal(logs.total, 1)
    const log = logs.entries[0]
    assert.equal(log.status, 'success')
    assert.equal(log.virtualModel, 'gpt-virtual')
    assert.equal(log.resolvedProvider, provider.id)
    assert.equal(log.resolvedModel, 'up-openai')
    assert.equal(log.promptTokens, 10)
    assert.equal(log.completionTokens, 5)
    assert.equal(log.totalTokens, 15)
    assert.equal(log.attempts.length, 1)
    assert.equal(log.attempts[0].resolved, true)
    assert.equal(log.httpStatus, 200)
    assert.equal(log.requestHeaders['x-custom-trace'], 'trace-abc')
    assert.equal(log.requestHeaders.authorization, 'Bearer ***')
    assert.equal(log.requestHeaders['x-api-key'], '***')
    assert.equal(log.requestHeaders['content-type'], 'application/json')
    assert.ok(log.requestHeaders['user-agent'])
    assert.ok(!JSON.stringify(log.requestHeaders).includes('sk-client-secret'))
    assert.ok(!JSON.stringify(log.requestHeaders).includes('sk-header-secret'))

    const statsModel = manager.queryStats({ groupBy: 'model' })
    assert.equal(statsModel.buckets.length, 1)
    assert.equal(statsModel.buckets[0].bucket, 'gpt-virtual')
    assert.equal(statsModel.buckets[0].count, 1)
    assert.equal(statsModel.buckets[0].total_tokens, 15)
    assert.ok(statsModel.buckets[0].avg_latency_ms > 0)
    const statsProvider = manager.queryStats({ groupBy: 'provider' })
    assert.equal(statsProvider.buckets[0].bucket, provider.id)
    const statsTarget = manager.queryStats({ groupBy: 'target' })
    assert.equal(statsTarget.buckets[0].bucket, `${provider.id}/up-openai`)

    // Streaming passthrough
    const stream = await httpSse(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: {
        model: 'gpt-virtual',
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'user', content: 'stream' }],
      },
    })
    assert.equal(stream.status, 200)
    assert.match(String(stream.headers.get('content-type')), /text\/event-stream/)
    assert.ok(stream.text.includes('"model":"gpt-virtual"'))
    assert.ok(stream.text.includes('"content":"A-ope"'))
    assert.ok(stream.text.includes('"content":"nai:stream"'))
    assert.ok(stream.text.includes('data: [DONE]'))
    assert.ok(stream.text.includes('"total_tokens":15'))
    const streamChunks = stream.events.filter((e) => e.data !== '[DONE]').map((e) => JSON.parse(e.data))
    const streamedText = streamChunks
      .map((c) => (c.choices && c.choices[0] && c.choices[0].delta && c.choices[0].delta.content) || '')
      .join('')
    assert.equal(streamedText, 'A-openai:stream')
    assert.equal(streamChunks[streamChunks.length - 1].usage.total_tokens, 15)

    const logs2 = manager.listLogs({})
    assert.equal(logs2.total, 2)
    assert.equal(logs2.entries[0].stream, true)
    assert.equal(logs2.entries[0].totalTokens, 15)
    assert.equal(logs2.entries[0].status, 'success')
    assert.equal(manager.queryStats({ groupBy: 'model' }).buckets[0].count, 2)

    const models = await httpJson(`${env.gw.baseUrl}/v1/models`, { method: 'GET' })
    assert.equal(models.status, 200)
    assert.equal(models.json.data[0].id, 'gpt-virtual')

    const health = await httpJson(`${env.gw.baseUrl}/health`, { method: 'GET' })
    assert.equal(health.status, 200)
    assert.equal(health.json.status, 'ok')

    // /route id sanity
    assert.equal(route.virtualModel, 'gpt-virtual')
  } finally {
    await env.close()
  }
})

test('failover priority, 429 cooldown, 400 no-failover, breaker fail-open', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const pa = env.registerProvider({ name: 'Provider A', baseUrl: env.mockA.baseUrl, apiKey: 'sk-a' })
    const pb = env.registerProvider({ name: 'Provider B', baseUrl: env.mockB.baseUrl, apiKey: 'sk-b' })

    manager.createRoute({
      virtualModel: 'failover-500',
      targets: [
        { providerId: pa.id, modelId: 'fail500', weight: 10, enabled: true },
        { providerId: pb.id, modelId: 'good-b', weight: 1, enabled: true },
      ],
      enabled: true,
    })
    const failedOver = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'failover-500', messages: [{ role: 'user', content: 'hi' }] },
    })
    assert.equal(failedOver.status, 200, failedOver.text)
    assert.equal(failedOver.json.choices[0].message.content, 'B-openai:hi')
    const log = manager.listLogs({}).entries[0]
    assert.equal(log.resolvedProvider, pb.id)
    assert.equal(log.attempts.length, 2)
    assert.equal(log.attempts[0].providerId, pa.id)
    assert.equal(log.attempts[0].errorClass, 'transient')
    assert.equal(log.attempts[0].httpStatus, 500)
    assert.equal(log.attempts[1].providerId, pb.id)
    assert.equal(log.attempts[1].ok, true)
    assert.equal(log.attempts[1].resolved, true)
    const stats = manager.queryStats({ groupBy: 'model' })
    assert.equal(stats.buckets[0].failover_count, 1)
    assert.equal(stats.buckets[0].error_count, 0)
    assert.equal(stats.buckets[0].success_count, 1)
    const healthAfter = manager.getHealth()
    const aTarget = healthAfter.find((h) => h.providerId === pa.id && h.modelId === 'fail500')
    assert.equal(aTarget.consecutiveFailures, 1)
    assert.equal(aTarget.providerName, 'Provider A')
    assert.equal(aTarget.route, 'failover-500')

    // 429 applies cooldown and next request skips the cooled target
    manager.createRoute({
      virtualModel: 'failover-429',
      targets: [
        { providerId: pa.id, modelId: 'rate429', weight: 10, enabled: true },
        { providerId: pb.id, modelId: 'good-b', weight: 1, enabled: true },
      ],
      enabled: true,
    })
    const r1 = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'failover-429', messages: [{ role: 'user', content: 'r1' }] },
    })
    assert.equal(r1.status, 200)
    const cooled = manager.getHealth().find((h) => h.providerId === pa.id && h.modelId === 'rate429')
    assert.equal(cooled.state, 'cooling')
    assert.equal(cooled.coolingReason, 'rate_limited')
    assert.ok(cooled.remainingSeconds > 0)
    const callsB_Before = env.mockB.calls.length
    const r2 = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'failover-429', messages: [{ role: 'user', content: 'r2' }] },
    })
    assert.equal(r2.status, 200)
    assert.equal(env.mockB.calls.length, callsB_Before + 1)
    const log429 = manager.listLogs({ model: 'failover-429' }).entries[0]
    assert.equal(log429.attempts.length, 1)
    assert.equal(log429.attempts[0].providerId, pb.id)

    // 400 fails immediately without trying the next target
    manager.createRoute({
      virtualModel: 'bad-request',
      targets: [
        { providerId: pa.id, modelId: 'bad400', weight: 10, enabled: true },
        { providerId: pb.id, modelId: 'good-b', weight: 1, enabled: true },
      ],
      enabled: true,
    })
    const callsB = env.mockB.calls.length
    const bad = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'bad-request', messages: [{ role: 'user', content: 'bad' }] },
    })
    assert.equal(bad.status, 400)
    assert.equal(bad.json.error.type, 'invalid_request_error')
    assert.equal(env.mockB.calls.length, callsB)
    const badLog = manager.listLogs({ model: 'bad-request' }).entries[0]
    assert.equal(badLog.errorClass, 'bad_request')
    assert.equal(badLog.status, 'error')
    assert.equal(badLog.attempts.length, 1)
    assert.equal(manager.queryStats({ groupBy: 'model' }).buckets.find((b) => b.bucket === 'bad-request').error_count, 1)

    // Circuit breaker opens after threshold; fail-open still attempts the only target
    manager.createRoute({
      virtualModel: 'broken-only',
      targets: [{ providerId: pa.id, modelId: 'fail500', weight: 1, enabled: true }],
      enabled: true,
    })
    for (let i = 0; i < 4; i++) {
      const r = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
        body: { model: 'broken-only', messages: [{ role: 'user', content: 'x' + i }] },
      })
      assert.equal(r.status, 502)
      assert.equal(r.json.error.type, 'api_error')
    }
    const broken = manager.getHealth().find((h) => h.providerId === pa.id && h.modelId === 'fail500')
    assert.equal(broken.state, 'circuit_broken')
    const brokenLog = manager.listLogs({ model: 'broken-only' }).entries[0]
    assert.equal(brokenLog.attempts.length, 1)
    assert.equal(brokenLog.errorClass, 'transient')
  } finally {
    await env.close()
  }
})

test('streaming failover on 500 and on empty upstream stream', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const pa = env.registerProvider({ name: 'Provider A', baseUrl: env.mockA.baseUrl, apiKey: 'sk-a' })
    const pb = env.registerProvider({ name: 'Provider B', baseUrl: env.mockB.baseUrl, apiKey: 'sk-b' })
    manager.createRoute({
      virtualModel: 'stream-failover',
      targets: [
        { providerId: pa.id, modelId: 'fail500', weight: 5, enabled: true },
        { providerId: pb.id, modelId: 'good-b', weight: 1, enabled: true },
      ],
      enabled: true,
    })
    const s1 = await httpSse(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'stream-failover', stream: true, messages: [{ role: 'user', content: 'sf' }] },
    })
    assert.equal(s1.status, 200)
    assert.ok(s1.text.includes('"content":"B-ope'))
    assert.ok(s1.text.includes('data: [DONE]'))
    const log1 = manager.listLogs({ model: 'stream-failover' }).entries[0]
    assert.equal(log1.attempts.length, 2)
    assert.equal(log1.status, 'success')

    manager.createRoute({
      virtualModel: 'stream-empty',
      targets: [
        { providerId: pa.id, modelId: 'empty-stream', weight: 5, enabled: true },
        { providerId: pb.id, modelId: 'good-b', weight: 1, enabled: true },
      ],
      enabled: true,
    })
    const s2 = await httpSse(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'stream-empty', stream: true, messages: [{ role: 'user', content: 'se' }] },
    })
    assert.equal(s2.status, 200)
    assert.ok(s2.text.includes('"content":"B-ope'))
    const log2 = manager.listLogs({ model: 'stream-empty' }).entries[0]
    assert.equal(log2.attempts.length, 2)
    assert.equal(log2.attempts[0].errorClass, 'transient')
    assert.equal(log2.status, 'success')
  } finally {
    await env.close()
  }
})

test('openai <-> anthropic cross-protocol non-stream, stream and tools', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const pa = env.registerProvider({ name: 'OpenAI A', protocol: 'openai', baseUrl: env.mockA.baseUrl, apiKey: 'sk-a' })
    const anth = env.registerProvider({ name: 'Anthropic A', protocol: 'anthropic', baseUrl: env.mockA.baseUrl, apiKey: 'sk-anth' })
    manager.createRoute({
      virtualModel: 'claude-virtual',
      targets: [{ providerId: anth.id, modelId: 'claude-up', weight: 1, enabled: true }],
      enabled: true,
    })
    manager.createRoute({
      virtualModel: 'gpt-via-anth',
      targets: [{ providerId: pa.id, modelId: 'up-openai', weight: 1, enabled: true }],
      enabled: true,
    })

    const res = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: {
        model: 'claude-virtual',
        max_tokens: 50,
        temperature: 1.2,
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'hello' },
        ],
      },
    })
    assert.equal(res.status, 200, res.text)
    assert.equal(res.json.model, 'claude-virtual')
    assert.equal(res.json.choices[0].message.content, 'A-anthropic:hello')
    assert.equal(res.json.choices[0].finish_reason, 'stop')
    assert.equal(res.json.usage.prompt_tokens, 11)
    assert.equal(res.json.usage.completion_tokens, 7)
    const anthCall = env.mockA.calls.find((c) => c.path === '/v1/messages')
    assert.ok(anthCall)
    assert.equal(anthCall.body.model, 'claude-up')
    assert.equal(anthCall.body.system, 'sys')
    assert.equal(anthCall.body.max_tokens, 50)
    assert.equal(anthCall.body.temperature, 1)
    assert.equal(anthCall.headers['x-api-key'], 'sk-anth')
    assert.equal(anthCall.headers['anthropic-version'], '2023-06-01')
    assert.equal(anthCall.body.messages[0].role, 'user')
    assert.equal(anthCall.body.messages[0].content[0].text, 'hello')

    // OpenAI stream ingress -> Anthropic upstream stream
    const stream = await httpSse(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: {
        model: 'claude-virtual',
        max_tokens: 50,
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'user', content: 'stream' }],
      },
    })
    assert.equal(stream.status, 200)
    assert.match(String(stream.headers.get('content-type')), /text\/event-stream/)
    const chunks = stream.events.filter((e) => e.data !== '[DONE]').map((e) => JSON.parse(e.data))
    const text = chunks
      .map((c) => (c.choices && c.choices[0] && c.choices[0].delta && c.choices[0].delta.content) || '')
      .join('')
    assert.equal(text, 'A-anthropic:stream')
    assert.ok(chunks.every((c) => c.model === 'claude-virtual'))
    const lastChunk = chunks[chunks.length - 1]
    assert.equal(lastChunk.usage.prompt_tokens, 11)
    assert.equal(lastChunk.usage.completion_tokens, 7)
    assert.equal(lastChunk.usage.prompt_tokens_details.cached_tokens, 2)
    assert.ok(stream.text.includes('data: [DONE]'))

    // Tool call non-stream translation
    const toolRes = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: {
        model: 'claude-virtual',
        messages: [{ role: 'user', content: 'use tool' }],
        tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }],
      },
    })
    assert.equal(toolRes.status, 200, toolRes.text)
    assert.equal(toolRes.json.choices[0].finish_reason, 'tool_calls')
    assert.equal(toolRes.json.choices[0].message.tool_calls[0].function.name, 'lookup')
    assert.equal(toolRes.json.choices[0].message.tool_calls[0].function.arguments, '{"q":"abc"}')

    // Tool call stream translation
    const toolStream = await httpSse(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: {
        model: 'claude-virtual',
        stream: true,
        messages: [{ role: 'user', content: 'use tool' }],
        tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }],
      },
    })
    assert.equal(toolStream.status, 200)
    const tchunks = toolStream.events.filter((e) => e.data !== '[DONE]').map((e) => JSON.parse(e.data))
    const toolDelta = tchunks.find((c) => c.choices[0] && c.choices[0].delta && c.choices[0].delta.tool_calls)
    assert.ok(toolDelta)
    assert.equal(toolDelta.choices[0].delta.tool_calls[0].function.name, 'lookup')
    const args = tchunks
      .flatMap((c) => (c.choices[0] && c.choices[0].delta && c.choices[0].delta.tool_calls) || [])
      .map((tc) => (tc.function && tc.function.arguments) || '')
      .join('')
    assert.equal(args, '{"q":"abc"}')
    assert.ok(tchunks.some((c) => c.choices[0] && c.choices[0].finish_reason === 'tool_calls'))

    // Anthropic ingress -> OpenAI upstream non-stream
    const anthRes = await httpJson(`${env.gw.baseUrl}/v1/messages`, {
      body: {
        model: 'gpt-via-anth',
        max_tokens: 32,
        messages: [{ role: 'user', content: 'hi' }],
      },
    })
    assert.equal(anthRes.status, 200, anthRes.text)
    assert.equal(anthRes.json.type, 'message')
    assert.equal(anthRes.json.role, 'assistant')
    assert.equal(anthRes.json.model, 'gpt-via-anth')
    assert.equal(anthRes.json.content[0].text, 'A-openai:hi')
    assert.equal(anthRes.json.stop_reason, 'end_turn')
    assert.equal(anthRes.json.usage.input_tokens, 10)
    assert.equal(anthRes.json.usage.output_tokens, 5)

    // Anthropic ingress -> OpenAI upstream stream
    const anthStream = await httpSse(`${env.gw.baseUrl}/v1/messages`, {
      body: {
        model: 'gpt-via-anth',
        max_tokens: 32,
        stream: true,
        messages: [{ role: 'user', content: 'stream' }],
      },
    })
    assert.equal(anthStream.status, 200)
    const anthEvents = anthStream.events.map((e) => JSON.parse(e.data))
    assert.ok(anthEvents.some((e) => e.type === 'message_start'))
    const deltaText = anthEvents
      .filter((e) => e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta')
      .map((e) => e.delta.text)
      .join('')
    assert.equal(deltaText, 'A-openai:stream')
    const msgDelta = anthEvents.find((e) => e.type === 'message_delta')
    assert.equal(msgDelta.delta.stop_reason, 'end_turn')
    assert.equal(msgDelta.usage.output_tokens, 5)
    assert.equal(msgDelta.usage.input_tokens, 10)
    assert.ok(anthEvents.some((e) => e.type === 'message_stop'))
  } finally {
    await env.close()
  }
})

test('gemini ingress and cross-protocol forwarding', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const pa = env.registerProvider({ name: 'OpenAI A', protocol: 'openai', baseUrl: env.mockA.baseUrl, apiKey: 'sk-a' })
    const gem = env.registerProvider({ name: 'Gemini A', protocol: 'gemini', baseUrl: env.mockA.baseUrl, apiKey: 'sk-gem' })
    manager.createRoute({
      virtualModel: 'gemini-virtual',
      targets: [{ providerId: gem.id, modelId: 'gemini-up', weight: 1, enabled: true }],
      enabled: true,
    })
    manager.createRoute({
      virtualModel: 'gpt-to-gemini',
      targets: [{ providerId: gem.id, modelId: 'gemini-up', weight: 1, enabled: true }],
      enabled: true,
    })
    manager.createRoute({
      virtualModel: 'gemini-to-gpt',
      targets: [{ providerId: pa.id, modelId: 'up-openai', weight: 1, enabled: true }],
      enabled: true,
    })

    // Gemini ingress -> Gemini upstream (passthrough)
    const gRes = await httpJson(
      `${env.gw.baseUrl}/v1beta/models/gemini-virtual:generateContent`,
      { body: { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] } }
    )
    assert.equal(gRes.status, 200, gRes.text)
    assert.equal(gRes.json.modelVersion, 'gemini-virtual')
    assert.equal(gRes.json.candidates[0].content.parts[0].text, 'A-gemini:hello')
    assert.equal(gRes.json.usageMetadata.totalTokenCount, 20)
    const gemCall = env.mockA.calls.find((c) => c.path.includes(':generateContent'))
    assert.ok(gemCall)
    assert.equal(gemCall.headers['x-goog-api-key'], 'sk-gem')
    assert.match(gemCall.path, /\/v1beta\/models\/gemini-up:generateContent$/)

    // Gemini SSE stream
    const gStream = await httpSse(
      `${env.gw.baseUrl}/v1beta/models/gemini-virtual:streamGenerateContent?alt=sse`,
      { body: { contents: [{ role: 'user', parts: [{ text: 'stream' }] }] } }
    )
    assert.equal(gStream.status, 200)
    assert.match(String(gStream.headers.get('content-type')), /text\/event-stream/)
    const gChunks = gStream.events.map((e) => JSON.parse(e.data))
    const gText = gChunks
      .flatMap((c) => (c.candidates[0].content.parts || []).map((p) => p.text || ''))
      .join('')
    assert.equal(gText, 'A-gemini:stream')
    assert.ok(gChunks.every((c) => c.modelVersion === 'gemini-virtual'))
    assert.equal(gChunks[gChunks.length - 1].usageMetadata.totalTokenCount, 20)

    // Gemini streaming JSON array (without alt=sse)
    const gArray = await httpJson(
      `${env.gw.baseUrl}/v1beta/models/gemini-virtual:streamGenerateContent`,
      { body: { contents: [{ role: 'user', parts: [{ text: 'array' }] }] } }
    )
    assert.equal(gArray.status, 200, gArray.text)
    assert.match(String(gArray.headers.get('content-type')), /application\/json/)
    assert.ok(Array.isArray(gArray.json))
    const gArrayText = gArray.json
      .flatMap((c) => ((c.candidates && c.candidates[0] && c.candidates[0].content && c.candidates[0].content.parts) || []).map((p) => p.text || ''))
      .join('')
    assert.equal(gArrayText, 'A-gemini:array')

    // OpenAI ingress -> Gemini upstream non-stream + stream
    const oaRes = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'gpt-to-gemini', max_tokens: 33, messages: [{ role: 'user', content: 'hello' }] },
    })
    assert.equal(oaRes.status, 200, oaRes.text)
    assert.equal(oaRes.json.choices[0].message.content, 'A-gemini:hello')
    assert.equal(oaRes.json.model, 'gpt-to-gemini')
    assert.equal(oaRes.json.usage.total_tokens, 20)
    const toGemCall = env.mockA.calls.filter((c) => c.path.includes('gemini-up:generateContent')).pop()
    assert.ok(toGemCall)
    assert.equal(toGemCall.body.contents[0].parts[0].text, 'hello')
    assert.equal(toGemCall.body.generationConfig.maxOutputTokens, 33)

    const oaStream = await httpSse(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: {
        model: 'gpt-to-gemini',
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'user', content: 'stream' }],
      },
    })
    const oaChunks = oaStream.events.filter((e) => e.data !== '[DONE]').map((e) => JSON.parse(e.data))
    const oaText = oaChunks
      .map((c) => (c.choices && c.choices[0] && c.choices[0].delta && c.choices[0].delta.content) || '')
      .join('')
    assert.equal(oaText, 'A-gemini:stream')
    assert.ok(oaChunks.some((c) => c.usage && c.usage.total_tokens === 20))
    assert.ok(oaStream.text.includes('data: [DONE]'))

    // Gemini ingress -> OpenAI upstream
    const gToGpt = await httpJson(
      `${env.gw.baseUrl}/v1beta/models/gemini-to-gpt:generateContent`,
      { body: { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] } }
    )
    assert.equal(gToGpt.status, 200, gToGpt.text)
    assert.equal(gToGpt.json.candidates[0].content.parts[0].text, 'A-openai:hello')
    assert.equal(gToGpt.json.modelVersion, 'gemini-to-gpt')
    assert.equal(gToGpt.json.usageMetadata.promptTokenCount, 10)
    assert.equal(gToGpt.json.usageMetadata.candidatesTokenCount, 5)
    const toOpenAiCall = env.mockA.calls.filter((c) => c.path === '/v1/chat/completions').pop()
    assert.ok(toOpenAiCall)
    assert.equal(toOpenAiCall.body.model, 'up-openai')
    assert.equal(toOpenAiCall.body.messages[0].content, 'hello')
  } finally {
    await env.close()
  }
})

test('embeddings passthrough skips incompatible protocol targets', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const gem = env.registerProvider({ name: 'Gemini A', protocol: 'gemini', baseUrl: env.mockA.baseUrl, apiKey: 'sk-gem' })
    const pa = env.registerProvider({ name: 'OpenAI A', protocol: 'openai', baseUrl: env.mockA.baseUrl, apiKey: 'sk-a' })
    manager.createRoute({
      virtualModel: 'emb-virtual',
      targets: [
        { providerId: gem.id, modelId: 'gemini-embed', weight: 10, enabled: true },
        { providerId: pa.id, modelId: 'text-embedding-up', weight: 1, enabled: true },
      ],
      enabled: true,
    })
    const res = await httpJson(`${env.gw.baseUrl}/v1/embeddings`, {
      body: { model: 'emb-virtual', input: 'hello' },
    })
    assert.equal(res.status, 200, res.text)
    assert.equal(res.json.model, 'emb-virtual')
    assert.deepEqual(res.json.data[0].embedding, [0.1, 0.2, 0.3])
    const embedCall = env.mockA.calls.find((c) => c.path === '/v1/embeddings')
    assert.ok(embedCall)
    assert.equal(embedCall.body.model, 'text-embedding-up')
    const log = manager.listLogs({ model: 'emb-virtual' }).entries[0]
    assert.equal(log.attempts.length, 2)
    assert.equal(log.attempts[0].errorClass, 'capability_mismatch')
    assert.equal(log.attempts[1].ok, true)
    assert.equal(log.promptTokens, 3)
    assert.equal(log.totalTokens, 3)
    const targetStats = manager.queryStats({ groupBy: 'target' }).buckets
    const gemTarget = targetStats.find((b) => b.bucket === `${gem.id}/gemini-embed`)
    assert.equal(gemTarget.error_count, 0)
    assert.equal(gemTarget.count, 1)
  } finally {
    await env.close()
  }
})

test('api key auth, model access, quota and disabled state', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const pa = env.registerProvider({ name: 'OpenAI A', baseUrl: env.mockA.baseUrl, apiKey: 'sk-a' })
    manager.createRoute({
      virtualModel: 'gpt-virtual',
      targets: [{ providerId: pa.id, modelId: 'up-openai', weight: 1, enabled: true }],
      enabled: true,
    })
    manager.createRoute({
      virtualModel: 'other-model',
      targets: [{ providerId: pa.id, modelId: 'up-openai', weight: 1, enabled: true }],
      enabled: true,
    })
    const key1 = manager.createApiKey({
      name: 'limited',
      allowedModels: ['gpt-virtual'],
      quota: { requestsPerDay: 1 },
    })
    assert.ok(key1.secret.startsWith('sk-lgw-'))
    const key2 = manager.createApiKey({ name: 'unrestricted', allowedModels: null })
    manager.updateSettings({ requireApiKey: true })

    const noKey = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'gpt-virtual', messages: [{ role: 'user', content: 'no key' }] },
    })
    assert.equal(noKey.status, 401)
    assert.equal(noKey.json.error.type, 'authentication_error')
    assert.equal(manager.listLogs({}).entries[0].errorClass, 'auth_missing')
    assert.equal(manager.getOverview({}).totals.count, 0)

    const wrongKey = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      headers: { Authorization: 'Bearer sk-wrong-key' },
      body: { model: 'gpt-virtual', messages: [{ role: 'user', content: 'wrong' }] },
    })
    assert.equal(wrongKey.status, 401)
    assert.equal(manager.listLogs({}).entries[0].errorClass, 'auth_invalid')

    const ok = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      headers: { Authorization: `Bearer ${key1.secret}` },
      body: { model: 'gpt-virtual', messages: [{ role: 'user', content: 'ok' }] },
    })
    assert.equal(ok.status, 200, ok.text)
    const log = manager.listLogs({}).entries[0]
    assert.equal(log.apiKeyId, key1.apiKey.id)
    assert.equal(log.apiKeyName, 'limited')

    const quotaHit = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      headers: { Authorization: `Bearer ${key1.secret}` },
      body: { model: 'gpt-virtual', messages: [{ role: 'user', content: 'again' }] },
    })
    assert.equal(quotaHit.status, 429)
    assert.equal(quotaHit.json.error.type, 'rate_limit_error')
    assert.equal(manager.listLogs({}).entries[0].errorClass, 'quota_exceeded')

    const denied = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      headers: { Authorization: `Bearer ${key1.secret}` },
      body: { model: 'other-model', messages: [{ role: 'user', content: 'denied' }] },
    })
    assert.equal(denied.status, 403)
    assert.equal(denied.json.error.type, 'permission_error')
    assert.equal(manager.listLogs({}).entries[0].errorClass, 'model_access_denied')

    // x-api-key and Gemini query key extraction work
    const viaHeader = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      headers: { 'x-api-key': key2.secret },
      body: { model: 'other-model', messages: [{ role: 'user', content: 'header' }] },
    })
    assert.equal(viaHeader.status, 200, viaHeader.text)

    // Models listing filters by allowed models and requires auth
    const modelsNoKey = await httpJson(`${env.gw.baseUrl}/v1/models`, { method: 'GET' })
    assert.equal(modelsNoKey.status, 401)
    const modelsKey1 = await httpJson(`${env.gw.baseUrl}/v1/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key1.secret}` },
    })
    assert.equal(modelsKey1.status, 200)
    assert.deepEqual(modelsKey1.json.data.map((m) => m.id), ['gpt-virtual'])
    const modelsKey2 = await httpJson(`${env.gw.baseUrl}/v1/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key2.secret}` },
    })
    assert.equal(modelsKey2.json.data.length, 2)

    // Disabled key rejected
    manager.updateApiKey(key2.apiKey.id, { status: 'disabled' })
    const disabled = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      headers: { Authorization: `Bearer ${key2.secret}` },
      body: { model: 'gpt-virtual', messages: [{ role: 'user', content: 'disabled' }] },
    })
    assert.equal(disabled.status, 403)
    assert.equal(disabled.json.error.type, 'permission_error')
    assert.equal(manager.listLogs({}).entries[0].errorClass, 'auth_disabled')

    const keys = manager.listApiKeys()
    const key1Public = keys.find((k) => k.id === key1.apiKey.id)
    assert.equal(key1Public.usage.requestsPerDay, 1)
    assert.ok(key1Public.usage.requestsPerMinute >= 1)
  } finally {
    await env.close()
  }
})

test('testRoute, model discovery, logs filtering, stats overview, export/import', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const pa = env.registerProvider({ name: 'OpenAI A', baseUrl: env.mockA.baseUrl, apiKey: 'sk-a' })
    manager.createRoute({
      virtualModel: 'gpt-virtual',
      targets: [{ providerId: pa.id, modelId: 'up-openai', weight: 1, enabled: true }],
      enabled: true,
    })

    const discovered = await manager.fetchProviderModels(pa.id)
    assert.deepEqual(discovered.models, ['A-model-1', 'A-model-2'])
    assert.equal(manager.listProviders()[0].models.length, 2)

    const testResult = await manager.testRoute({ virtualModel: 'gpt-virtual', prompt: 'ping' })
    assert.equal(testResult.ok, true)
    assert.equal(testResult.content, 'A-openai:ping')
    assert.equal(testResult.providerId, pa.id)
    assert.equal(manager.listLogs({}).total, 0)
    assert.equal(manager.getOverview({}).totals.count, 0)

    const badTest = await manager.testRoute({ virtualModel: 'missing-model' })
    assert.equal(badTest.ok, false)
    assert.equal(badTest.errorClass, 'route_not_found')

    // Real requests to generate logs/stats across days
    await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'gpt-virtual', messages: [{ role: 'user', content: 'one' }] },
    })
    await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'missing-model', messages: [{ role: 'user', content: 'two' }] },
    })
    const all = manager.listLogs({})
    assert.equal(all.total, 2)
    const filtered = manager.listLogs({ model: 'gpt-virtual', status: 'success', q: 'openai' })
    assert.equal(filtered.total, 1)
    assert.equal(filtered.entries[0].virtualModel, 'gpt-virtual')
    const detail = manager.getLog(all.entries[0].requestId)
    assert.ok(detail)
    assert.equal(detail.requestId, all.entries[0].requestId)
    assert.deepEqual(manager.getLogFilterOptions().models.sort(), ['gpt-virtual', 'missing-model'])

    const overview = manager.getOverview({})
    assert.equal(overview.totals.count, 2)
    assert.equal(overview.totals.error_count, 1)
    assert.equal(overview.totals.success_count, 1)
    assert.equal(overview.totals.total_tokens, 15)
    assert.equal(overview.series.length, 1)
    assert.equal(overview.series[0].count, 2)

    // Export/import roundtrip
    const exported = manager.exportConfig({ includeSecrets: true })
    const parsed = JSON.parse(exported)
    assert.equal(parsed.providers[0].apiKey, 'sk-a')
    const imported = manager.importConfig(exported, { mode: 'replace' })
    assert.equal(imported.providers, 1)
    assert.equal(imported.routes, 1)
    assert.equal(manager.listProviders()[0].apiKeyHint, '••••')
    assert.equal(manager.listProviders()[0].hasApiKey, true)
    // Secrets are restored after importing an export generated with includeSecrets
    const afterImport = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'gpt-virtual', messages: [{ role: 'user', content: 'after import' }] },
    })
    assert.equal(afterImport.status, 200, afterImport.text)

    const exportedNoSecrets = manager.exportConfig({ includeSecrets: false })
    const importedNoSecrets = manager.importConfig(exportedNoSecrets, { mode: 'replace' })
    assert.equal(importedNoSecrets.providers, 1)
    assert.equal(manager.listProviders()[0].hasApiKey, false)

    manager.clearLogs()
    assert.equal(manager.listLogs({}).total, 0)
    manager.resetStats()
    assert.equal(manager.getOverview({}).totals.count, 0)
    manager.clearData()
    assert.equal(manager.listLogs({}).total, 0)
    assert.equal(manager.getHealth().length, 0)
  } finally {
    await env.close()
  }
})

test('anthropic native passthrough stream + disabled route returns 404', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const anth = env.registerProvider({ name: 'Anthropic A', protocol: 'anthropic', baseUrl: env.mockA.baseUrl, apiKey: 'sk-anth' })
    manager.createRoute({
      virtualModel: 'claude-native',
      targets: [{ providerId: anth.id, modelId: 'claude-up', weight: 1, enabled: true }],
      enabled: true,
    })
    manager.createRoute({
      virtualModel: 'disabled-model',
      targets: [{ providerId: anth.id, modelId: 'claude-up', weight: 1, enabled: true }],
      enabled: false,
    })
    const res = await httpJson(`${env.gw.baseUrl}/v1/messages`, {
      headers: { 'anthropic-version': '2023-06-01', 'x-api-key': 'sk-client-ignored' },
      body: { model: 'claude-native', max_tokens: 64, messages: [{ role: 'user', content: 'hello' }] },
    })
    assert.equal(res.status, 200, res.text)
    assert.equal(res.json.type, 'message')
    assert.equal(res.json.model, 'claude-native')
    assert.equal(res.json.content[0].text, 'A-anthropic:hello')
    assert.equal(res.json.stop_reason, 'end_turn')
    assert.equal(res.json.usage.input_tokens, 11)
    assert.equal(res.json.usage.output_tokens, 7)
    const call = env.mockA.calls.filter((c) => c.path === '/v1/messages').pop()
    assert.equal(call.body.model, 'claude-up')
    assert.equal(call.headers['x-api-key'], 'sk-anth')
    assert.equal(call.headers['anthropic-version'], '2023-06-01')

    const stream = await httpSse(`${env.gw.baseUrl}/v1/messages`, {
      headers: { 'anthropic-version': '2023-06-01' },
      body: { model: 'claude-native', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'stream' }] },
    })
    assert.equal(stream.status, 200)
    assert.match(String(stream.headers.get('content-type')), /text\/event-stream/)
    const dataObjs = stream.events.map((e) => JSON.parse(e.data))
    const start = dataObjs.find((o) => o.type === 'message_start')
    assert.equal(start.message.model, 'claude-native')
    const deltaText = dataObjs
      .filter((o) => o.type === 'content_block_delta' && o.delta && o.delta.type === 'text_delta')
      .map((o) => o.delta.text)
      .join('')
    assert.equal(deltaText, 'A-anthropic:stream')
    assert.ok(dataObjs.some((o) => o.type === 'message_stop'))
    const log = manager.listLogs({ model: 'claude-native' }).entries[0]
    assert.equal(log.stream, true)
    assert.equal(log.status, 'success')
    assert.equal(log.promptTokens, 11)
    assert.equal(log.completionTokens, 7)
    assert.equal(log.egressProtocol, 'anthropic')

    const disabled = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'disabled-model', messages: [{ role: 'user', content: 'hi' }] },
    })
    assert.equal(disabled.status, 404)
    assert.equal(disabled.json.error.type, 'invalid_request_error')
    const disabledLog = manager.listLogs({ model: 'disabled-model' }).entries[0]
    assert.equal(disabledLog.errorClass, 'route_not_found')
    assert.equal(disabledLog.status, 'error')
    const models = await httpJson(`${env.gw.baseUrl}/v1/models`, { method: 'GET' })
    assert.deepEqual(models.json.data.map((m) => m.id), ['claude-native'])
  } finally {
    await env.close()
  }
})

test('inbound session id is extracted from agent headers and injected into provider headers', async () => {
  const env = await setupEnv()
  try {
    const { manager } = env.gw
    const provider = manager.createProvider({
      name: 'Session Provider',
      vendor: 'openai',
      protocol: 'openai',
      apiBase: env.mockA.baseUrl + '/v1',
      apiKey: 'sk-session-up',
      authMode: 'api_key',
      headers: { 'commandcode-session-id': 'static-old', 'X-Keep': 'yes' },
      sessionIdHeaders: ['CommandCode-Session-Id', 'x-claude-code-session-id'],
      enabled: true,
    })
    manager.createRoute({
      virtualModel: 'session-model',
      targets: [{ providerId: provider.id, modelId: 'up-openai', weight: 1, enabled: true }],
      enabled: true,
    })

    const explicit = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      headers: { 'X-Claude-Code-Session-Id': 'sess-abc-123' },
      body: { model: 'session-model', messages: [{ role: 'user', content: 'explicit' }] },
    })
    assert.equal(explicit.status, 200, explicit.text)
    let call = env.mockA.calls.filter((c) => c.path === '/v1/chat/completions').pop()
    assert.equal(call.headers['commandcode-session-id'], 'sess-abc-123')
    assert.equal(call.headers['x-claude-code-session-id'], 'sess-abc-123')
    assert.equal(call.headers['x-keep'], 'yes')
    let log = manager.listLogs({ model: 'session-model' }).entries[0]
    assert.equal(log.sessionId, 'sess-abc-123')
    assert.equal(log.requestHeaders['x-claude-code-session-id'], 'sess-abc-123')

    // Generic heuristic header from an unknown agent.
    const generic = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      headers: { 'X-My-Custom-Agent-Session_Id': 'sess-generic-456' },
      body: { model: 'session-model', messages: [{ role: 'user', content: 'generic' }] },
    })
    assert.equal(generic.status, 200, generic.text)
    call = env.mockA.calls.filter((c) => c.path === '/v1/chat/completions').pop()
    assert.equal(call.headers['commandcode-session-id'], 'sess-generic-456')
    assert.equal(call.headers['x-claude-code-session-id'], 'sess-generic-456')
    log = manager.listLogs({ model: 'session-model' }).entries[0]
    assert.equal(log.sessionId, 'sess-generic-456')

    // No session header: static custom header stays as configured, no session header injected.
    const none = await httpJson(`${env.gw.baseUrl}/v1/chat/completions`, {
      body: { model: 'session-model', messages: [{ role: 'user', content: 'none' }] },
    })
    assert.equal(none.status, 200, none.text)
    call = env.mockA.calls.filter((c) => c.path === '/v1/chat/completions').pop()
    assert.equal(call.headers['commandcode-session-id'], 'static-old')
    assert.equal(call.headers['x-claude-code-session-id'], undefined)
    log = manager.listLogs({ model: 'session-model' }).entries[0]
    assert.equal(log.sessionId, null)
  } finally {
    await env.close()
  }
})

test('cancelled streaming request is logged as cancelled without headers-sent gateway errors', async () => {
  const http = require('node:http')
  const env = await setupEnv()
  const slowServer = http.createServer((req, res) => {
    if (req.url && req.url.endsWith('/chat/completions')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-slow',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'up-slow',
            choices: [{ index: 0, delta: { role: 'assistant', content: 'first chunk' }, finish_reason: null }],
          }) +
          '\n\n'
      )
      const timer = setInterval(() => {
        if (!res.writableEnded) res.write(': keep-alive\n\n')
      }, 100)
      res.on('close', () => clearInterval(timer))
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  let originalConsoleError
  const consoleErrors = []
  try {
    await new Promise((resolve) => slowServer.listen(0, '127.0.0.1', resolve))
    const slowPort = slowServer.address().port
    const { manager } = env.gw
    const provider = env.registerProvider({
      name: 'Slow Stream',
      baseUrl: `http://127.0.0.1:${slowPort}`,
      apiKey: 'sk-slow',
    })
    manager.createRoute({
      virtualModel: 'slow-stream',
      targets: [{ providerId: provider.id, modelId: 'up-slow', weight: 1, enabled: true }],
      enabled: true,
    })

    originalConsoleError = console.error
    console.error = (...args) => {
      consoleErrors.push(args.map((a) => (a && a.message) || String(a)).join(' '))
    }

    const controller = new AbortController()
    const res = await fetch(`${env.gw.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ model: 'slow-stream', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      signal: controller.signal,
    })
    assert.equal(res.status, 200)
    const reader = res.body.getReader()
    const first = await reader.read()
    assert.ok(first.value && first.value.length > 0)
    controller.abort()
    await new Promise((r) => setTimeout(r, 400))

    const logs = manager.listLogs({ model: 'slow-stream' })
    assert.equal(logs.total, 1, JSON.stringify(logs.entries.map((e) => [e.status, e.errorClass, e.errorMessage])))
    assert.equal(logs.entries[0].status, 'cancelled')
    assert.equal(logs.entries[0].errorClass, 'client_cancelled')
    assert.ok(!logs.entries.some((e) => e.errorMessage && e.errorMessage.includes('Cannot write headers')))
    assert.ok(!consoleErrors.some((m) => m.includes('Cannot write headers')))
  } finally {
    if (originalConsoleError) console.error = originalConsoleError
    await env.close()
    await new Promise((resolve) => slowServer.close(resolve))
  }
})
