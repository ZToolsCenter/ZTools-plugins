'use strict'

const { createSseParser, safeJsonParse, formatSseData } = require('./sse')
const {
  createCanonicalRequest,
  normalizeUsage,
  mergeUsage,
  hasUsage,
  normalizeFinishReason,
  textPart,
  parseArgumentsObject,
  stringifyArguments,
  parseDataUrl,
} = require('./canonical')

function numOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function decodeContent(content) {
  if (typeof content === 'string') return content === '' ? [] : [textPart(content)]
  if (!Array.isArray(content)) return []
  const parts = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'text' || part.type === 'input_text' || part.type === 'output_text') {
      parts.push(textPart(part.text || ''))
    } else if (part.type === 'image_url') {
      const url =
        typeof part.image_url === 'string'
          ? part.image_url
          : part.image_url && typeof part.image_url.url === 'string'
            ? part.image_url.url
            : ''
      if (!url) continue
      const dataUrl = parseDataUrl(url)
      if (dataUrl) {
        parts.push({
          type: 'image',
          mediaType: dataUrl.mediaType,
          data: dataUrl.data,
          isBase64: dataUrl.isBase64,
          url,
        })
      } else {
        parts.push({ type: 'image', url })
      }
    } else if (part.type === 'image' && part.url) {
      parts.push({ type: 'image', url: String(part.url) })
    }
  }
  return parts
}

function decodeRequest(body) {
  const canonical = createCanonicalRequest()
  const input = body && typeof body === 'object' ? body : {}
  canonical.stream = !!input.stream
  canonical.maxTokens = numOrNull(
    input.max_completion_tokens !== undefined && input.max_completion_tokens !== null
      ? input.max_completion_tokens
      : input.max_tokens
  )
  canonical.temperature = numOrNull(input.temperature)
  canonical.topP = numOrNull(input.top_p)
  if (typeof input.stop === 'string') canonical.stop = [input.stop]
  else if (Array.isArray(input.stop)) canonical.stop = input.stop.map((s) => String(s))

  const rawMessages = Array.isArray(input.messages) ? input.messages : []
  for (const m of rawMessages) {
    if (!m || typeof m !== 'object') continue
    const role = m.role === 'developer' ? 'system' : m.role
    if (role === 'system') {
      canonical.messages.push({ role: 'system', content: decodeContent(m.content) })
    } else if (role === 'user') {
      canonical.messages.push({ role: 'user', content: decodeContent(m.content) })
    } else if (role === 'assistant') {
      const toolCalls = []
      if (Array.isArray(m.tool_calls)) {
        for (let i = 0; i < m.tool_calls.length; i++) {
          const tc = m.tool_calls[i]
          if (!tc) continue
          toolCalls.push({
            id: (tc.id || `call_${i}`).toString(),
            name: (tc.function && tc.function.name) || tc.name || '',
            arguments: stringifyArguments(
              tc.function && tc.function.arguments !== undefined ? tc.function.arguments : tc.arguments
            ),
          })
        }
      } else if (m.function_call && m.function_call.name) {
        toolCalls.push({
          id: 'call_0',
          name: m.function_call.name,
          arguments: stringifyArguments(m.function_call.arguments),
        })
      }
      canonical.messages.push({
        role: 'assistant',
        content: decodeContent(m.content),
        toolCalls,
      })
    } else if (role === 'tool') {
      canonical.messages.push({
        role: 'tool',
        toolCallId: m.tool_call_id || '',
        name: m.name || undefined,
        content: decodeContent(m.content),
      })
    }
  }

  if (Array.isArray(input.tools)) {
    for (const tool of input.tools) {
      if (!tool || typeof tool !== 'object') continue
      if (tool.type === 'function' && tool.function && tool.function.name) {
        canonical.tools.push({
          name: tool.function.name,
          description: tool.function.description || '',
          parameters: tool.function.parameters || { type: 'object', properties: {} },
        })
      }
    }
  }
  if (typeof input.tool_choice === 'string') {
    if (['auto', 'none', 'required'].includes(input.tool_choice)) canonical.toolChoice = input.tool_choice
  } else if (input.tool_choice && typeof input.tool_choice === 'object') {
    const name = input.tool_choice.function?.name || input.tool_choice.name
    if (name) canonical.toolChoice = { name }
  }
  return canonical
}

function encodeContent(parts, { allowString = true } = {}) {
  const list = Array.isArray(parts) ? parts : []
  const hasImage = list.some((p) => p && p.type === 'image')
  if (!hasImage) {
    const text = list
      .filter((p) => p && p.type === 'text')
      .map((p) => p.text || '')
      .join('')
    return allowString ? text : [textPart(text)]
  }
  const out = []
  for (const p of list) {
    if (!p) continue
    if (p.type === 'text') out.push({ type: 'text', text: p.text || '' })
    else if (p.type === 'image') {
      let url = p.url || ''
      if (!url && p.data) {
        url = `data:${p.mediaType || 'image/png'};base64,${p.data}`
      }
      if (url) out.push({ type: 'image_url', image_url: { url } })
    }
  }
  return out
}

function encodeRequest(canonical, model, options = {}) {
  const out = { model }
  const messages = []
  for (const m of canonical.messages || []) {
    if (m.role === 'system') {
      messages.push({ role: 'system', content: encodeContent(m.content) })
    } else if (m.role === 'user') {
      messages.push({ role: 'user', content: encodeContent(m.content) })
    } else if (m.role === 'assistant') {
      const content = encodeContent(m.content)
      const entry = { role: 'assistant', content: content === '' ? null : content }
      if (Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
        entry.tool_calls = m.toolCalls.map((tc, i) => ({
          id: tc.id || `call_${i}`,
          type: 'function',
          function: { name: tc.name || '', arguments: stringifyArguments(tc.arguments) },
        }))
      }
      messages.push(entry)
    } else if (m.role === 'tool') {
      const entry = {
        role: 'tool',
        tool_call_id: m.toolCallId || '',
        content: encodeContent(m.content),
      }
      if (m.name) entry.name = m.name
      messages.push(entry)
    }
  }
  out.messages = messages
  if (canonical.maxTokens != null) out.max_tokens = canonical.maxTokens
  if (canonical.temperature != null) out.temperature = canonical.temperature
  if (canonical.topP != null) out.top_p = canonical.topP
  if (canonical.stop && canonical.stop.length > 0) out.stop = canonical.stop
  if (canonical.stream) {
    out.stream = true
    if (options.includeStreamUsage !== false) out.stream_options = { include_usage: true }
  }
  if (Array.isArray(canonical.tools) && canonical.tools.length > 0) {
    out.tools = canonical.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description || '',
        parameters: t.parameters || { type: 'object', properties: {} },
      },
    }))
  }
  if (canonical.toolChoice) {
    if (typeof canonical.toolChoice === 'string') out.tool_choice = canonical.toolChoice
    else if (canonical.toolChoice.name) {
      out.tool_choice = { type: 'function', function: { name: canonical.toolChoice.name } }
    }
  }
  return out
}

function formatUsage(usage) {
  const u = usage || {}
  const out = {
    prompt_tokens: u.promptTokens || 0,
    completion_tokens: u.completionTokens || 0,
    total_tokens: u.totalTokens || (u.promptTokens || 0) + (u.completionTokens || 0),
  }
  if (u.cacheReadTokens) out.prompt_tokens_details = { cached_tokens: u.cacheReadTokens }
  if (u.reasoningTokens) out.completion_tokens_details = { reasoning_tokens: u.reasoningTokens }
  return out
}

function decodeResponse(body) {
  const input = body && typeof body === 'object' ? body : {}
  const choice = Array.isArray(input.choices) ? input.choices[0] : null
  const message = (choice && choice.message) || {}
  const content = []
  if (typeof message.content === 'string') {
    if (message.content) content.push(textPart(message.content))
  } else if (Array.isArray(message.content)) {
    for (const p of message.content) {
      if (p && (p.type === 'text' || p.type === 'output_text') && p.text) content.push(textPart(p.text))
    }
  }
  const rawToolCalls = Array.isArray(message.tool_calls)
    ? message.tool_calls
    : message.function_call
      ? [{ id: 'call_0', function: message.function_call }]
      : []
  for (let i = 0; i < rawToolCalls.length; i++) {
    const tc = rawToolCalls[i]
    if (!tc) continue
    content.push({
      type: 'tool_call',
      id: tc.id || `call_${i}`,
      name: (tc.function && tc.function.name) || tc.name || '',
      arguments: stringifyArguments(
        tc.function && tc.function.arguments !== undefined ? tc.function.arguments : tc.arguments
      ),
    })
  }
  const reasoning =
    (typeof message.reasoning_content === 'string' && message.reasoning_content) ||
    (typeof message.reasoning === 'string' && message.reasoning) ||
    ''
  const finishReason = normalizeFinishReason(choice && choice.finish_reason, content)
  return {
    id: input.id || undefined,
    model: input.model || undefined,
    created: input.created || undefined,
    content,
    finishReason,
    usage: normalizeUsage(input.usage),
    reasoning,
  }
}

function encodeResponse(canonical, meta = {}) {
  const content = Array.isArray(canonical.content) ? canonical.content : []
  const text = content
    .filter((p) => p && p.type === 'text')
    .map((p) => p.text || '')
    .join('')
  const toolCalls = content.filter((p) => p && p.type === 'tool_call')
  const message = { role: 'assistant', content: text === '' && toolCalls.length > 0 ? null : text }
  if (canonical.reasoning) message.reasoning_content = canonical.reasoning
  if (toolCalls.length > 0) {
    message.tool_calls = toolCalls.map((tc, i) => ({
      id: tc.id || `call_${i}`,
      type: 'function',
      function: { name: tc.name || '', arguments: stringifyArguments(tc.arguments) },
    }))
  }
  let finish = canonical.finishReason || 'stop'
  if (toolCalls.length > 0 && finish === 'stop') finish = 'tool_calls'
  const reasonMap = { stop: 'stop', length: 'length', tool_calls: 'tool_calls', content_filter: 'content_filter' }
  const body = {
    id: meta.id || canonical.id || 'chatcmpl-' + Date.now().toString(36),
    object: 'chat.completion',
    created: meta.created || canonical.created || Math.floor(Date.now() / 1000),
    model: meta.model || canonical.model || '',
    choices: [
      {
        index: 0,
        message,
        finish_reason: reasonMap[finish] || 'stop',
      },
    ],
  }
  if (hasUsage(canonical.usage)) body.usage = formatUsage(canonical.usage)
  return body
}

function inspectResponse(body) {
  const decoded = decodeResponse(body)
  return {
    usage: decoded.usage,
    finishReason: decoded.finishReason,
    text: decoded.content
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join(''),
    reasoning: decoded.reasoning,
    toolCallCount: decoded.content.filter((p) => p.type === 'tool_call').length,
  }
}

function inspectEmbeddingsResponse(body) {
  const input = body && typeof body === 'object' ? body : {}
  const usage = input.usage || {}
  const normalized = normalizeUsage({
    promptTokens: usage.prompt_tokens,
    completionTokens: 0,
    totalTokens: usage.total_tokens,
  })
  return { usage: normalized, finishReason: 'stop', text: '', reasoning: '' }
}

function rewriteResponseModel(body, virtualModel) {
  if (!body || typeof body !== 'object' || !virtualModel) return body
  if (body.error) return body
  if (Array.isArray(body.choices) || body.object === 'chat.completion' || body.object === 'chat.completion.chunk') {
    body.model = virtualModel
  }
  return body
}

function rewriteEventModel(obj, virtualModel) {
  if (!obj || typeof obj !== 'object' || !virtualModel) return obj
  if (obj.error) return obj
  if ('model' in obj) obj.model = virtualModel
  return obj
}

function createStreamDecoder(onEvent) {
  let doneEmitted = false
  let toolStarted = new Map()
  let finishEmitted = false
  let pendingFinishReason = null

  function handleData(data) {
    if (data === '[DONE]') {
      // OpenAI-compatible providers emit the final usage chunk after the
      // finish_reason chunk. Delay the canonical finish event to [DONE] so
      // downstream protocol encoders (Anthropic/Gemini) see usage first.
      if (!finishEmitted) {
        finishEmitted = true
        onEvent({ type: 'finish', reason: pendingFinishReason || 'stop' })
      }
      if (!doneEmitted) {
        doneEmitted = true
        onEvent({ type: 'done' })
      }
      return
    }
    const obj = safeJsonParse(data)
    if (!obj) return
    if (obj.error) {
      const err = obj.error
      onEvent({
        type: 'error',
        message: err.message || (typeof err === 'string' ? err : JSON.stringify(err)),
        code: err.code || err.type,
        status: err.status,
      })
      return
    }
    if (obj.usage) onEvent({ type: 'usage', usage: normalizeUsage(obj.usage) })
    const choices = Array.isArray(obj.choices) ? obj.choices : []
    const choice = choices.find((c) => !c.index || c.index === 0) || choices[0]
    if (!choice) return
    const delta = choice.delta || {}
    if (Array.isArray(delta.content)) {
      for (const part of delta.content) {
        if (part && part.type === 'text' && part.text) onEvent({ type: 'text-delta', text: part.text })
      }
    } else if (typeof delta.content === 'string' && delta.content) {
      onEvent({ type: 'text-delta', text: delta.content })
    }
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      onEvent({ type: 'reasoning-delta', text: delta.reasoning_content })
    } else if (typeof delta.reasoning === 'string' && delta.reasoning) {
      onEvent({ type: 'reasoning-delta', text: delta.reasoning })
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        if (!tc) continue
        const idx = tc.index != null ? tc.index : 0
        const fn = tc.function || {}
        if (!toolStarted.has(idx)) {
          const started = { id: tc.id || `call_${idx}`, name: fn.name || '' }
          toolStarted.set(idx, started)
          onEvent({ type: 'tool-call-start', index: idx, id: started.id, name: started.name })
        }
        if (typeof fn.arguments === 'string' && fn.arguments) {
          onEvent({ type: 'tool-call-delta', index: idx, argumentsDelta: fn.arguments })
        }
      }
    }
    if (choice.finish_reason) {
      pendingFinishReason = normalizeFinishReason(choice.finish_reason)
    }
  }

  const parser = createSseParser((event) => handleData(event.data))
  return {
    feed(chunk) {
      parser.feed(chunk)
    },
    flush() {
      parser.flush()
      if (!finishEmitted) {
        finishEmitted = true
        onEvent({ type: 'finish', reason: pendingFinishReason || 'stop' })
      }
      if (!doneEmitted) {
        doneEmitted = true
        onEvent({ type: 'done' })
      }
    },
  }
}

function createStreamEncoder(options = {}) {
  const id = options.id || 'chatcmpl-' + Date.now().toString(36)
  const model = options.model || ''
  const created = options.created || Math.floor(Date.now() / 1000)
  const includeUsage = !!options.includeUsage
  const onWrite = typeof options.onWrite === 'function' ? options.onWrite : null
  let roleSent = false
  let finishSent = false
  let usage = null
  let usageSent = false
  let toolMap = new Map()
  let nextToolIndex = 0
  let errored = false

  function emit(text) {
    if (!text) return ''
    if (onWrite) onWrite(text)
    return text
  }

  function chunk(delta, finishReason) {
    return formatSseData({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason == null ? null : finishReason }],
    })
  }

  function ensureRole() {
    if (roleSent) return ''
    roleSent = true
    return emit(chunk({ role: 'assistant', content: '' }, null))
  }

  function emitUsageChunk() {
    if (!includeUsage || !usage || usageSent) return ''
    usageSent = true
    return emit(
      formatSseData({
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [],
        usage: formatUsage(usage),
      })
    )
  }

  function push(event) {
    if (!event || errored) return ''
    if (event.type === 'text-delta') {
      let out = ensureRole()
      out += emit(chunk({ content: event.text || '' }, null))
      return out
    }
    if (event.type === 'reasoning-delta') {
      let out = ensureRole()
      out += emit(chunk({ reasoning_content: event.text || '' }, null))
      return out
    }
    if (event.type === 'tool-call-start') {
      let out = ensureRole()
      const oaIdx = nextToolIndex++
      toolMap.set(event.index != null ? event.index : 0, oaIdx)
      out += emit(
        chunk(
          {
            tool_calls: [
              {
                index: oaIdx,
                id: event.id || `call_${oaIdx}`,
                type: 'function',
                function: { name: event.name || '', arguments: '' },
              },
            ],
          },
          null
        )
      )
      return out
    }
    if (event.type === 'tool-call-delta') {
      const canonicalIdx = event.index != null ? event.index : 0
      if (!toolMap.has(canonicalIdx)) {
        const oaIdx = nextToolIndex++
        toolMap.set(canonicalIdx, oaIdx)
        let out = ensureRole()
        out += emit(
          chunk(
            { tool_calls: [{ index: oaIdx, id: `call_${oaIdx}`, type: 'function', function: { name: '', arguments: '' } }] },
            null
          )
        )
        out += emit(chunk({ tool_calls: [{ index: oaIdx, function: { arguments: event.argumentsDelta || '' } }] }, null))
        return out
      }
      const oaIdx = toolMap.get(canonicalIdx)
      let out = ensureRole()
      out += emit(chunk({ tool_calls: [{ index: oaIdx, function: { arguments: event.argumentsDelta || '' } }] }, null))
      return out
    }
    if (event.type === 'usage') {
      usage = mergeUsage(usage, event.usage)
      if (finishSent) return emitUsageChunk()
      return ''
    }
    if (event.type === 'finish') {
      if (finishSent) return ''
      finishSent = true
      let out = ensureRole()
      out += emit(chunk({}, event.reason || 'stop'))
      out += emitUsageChunk()
      return out
    }
    if (event.type === 'error') {
      errored = true
      const out = emit(
        formatSseData({
          error: { message: event.message || 'upstream stream error', type: 'server_error', code: event.code || null },
        })
      )
      return out
    }
    return ''
  }

  function end() {
    let out = ''
    if (includeUsage && !usageSent && usage && !errored) out += emitUsageChunk()
    out += emit('data: [DONE]\n\n')
    return out
  }

  return { push, end, getFinished: () => finishSent, getUsage: () => usage, isErrored: () => errored }
}

function createStreamObserver() {
  let usage = null
  let finishReason = null
  let text = ''
  let reasoning = ''
  let toolArgs = ''
  let errorMessage = null
  let done = false

  const parser = createSseParser((event) => {
    const data = event.data
    if (data === '[DONE]') {
      done = true
      return
    }
    const obj = safeJsonParse(data)
    if (!obj) return
    if (obj.error) {
      errorMessage = obj.error.message || JSON.stringify(obj.error)
      return
    }
    if (obj.usage) usage = mergeUsage(usage, normalizeUsage(obj.usage))
    const choices = Array.isArray(obj.choices) ? obj.choices : []
    const choice = choices.find((c) => !c.index || c.index === 0) || choices[0]
    if (!choice) return
    const delta = choice.delta || {}
    if (typeof delta.content === 'string') text += delta.content
    else if (Array.isArray(delta.content)) {
      for (const p of delta.content) {
        if (p && p.type === 'text' && p.text) text += p.text
      }
    }
    if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content
    else if (typeof delta.reasoning === 'string') reasoning += delta.reasoning
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        if (tc && tc.function && typeof tc.function.arguments === 'string') toolArgs += tc.function.arguments
      }
    }
    if (choice.finish_reason) {
      finishReason = normalizeFinishReason(choice.finish_reason)
    }
  })

  return {
    feed(chunk) {
      parser.feed(chunk)
    },
    flush() {
      parser.flush()
    },
    getResult() {
      return { usage, finishReason, text, reasoning, toolArgs, errorMessage, done }
    },
  }
}

module.exports = {
  decodeRequest,
  encodeRequest,
  decodeResponse,
  encodeResponse,
  inspectResponse,
  inspectEmbeddingsResponse,
  rewriteResponseModel,
  rewriteEventModel,
  createStreamDecoder,
  createStreamEncoder,
  createStreamObserver,
  formatUsage,
  decodeContent,
  encodeContent,
}
