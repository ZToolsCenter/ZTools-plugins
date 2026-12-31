'use strict'

const { createSseParser, safeJsonParse } = require('./sse')
const {
  createCanonicalRequest,
  normalizeUsage,
  mergeUsage,
  hasUsage,
  normalizeFinishReason,
  textPart,
  contentToText,
  parseArgumentsObject,
  stringifyArguments,
  parseDataUrl,
  guessMediaType,
  clamp,
} = require('./canonical')

const ALLOWED_SCHEMA_KEYS = new Set([
  'type',
  'description',
  'properties',
  'required',
  'items',
  'enum',
  'nullable',
  'format',
  'minimum',
  'maximum',
  'minItems',
  'maxItems',
  'pattern',
])

function sanitizeSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const out = {}
  for (const [key, value] of Object.entries(schema)) {
    if (!ALLOWED_SCHEMA_KEYS.has(key)) continue
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const props = {}
      for (const [propName, propSchema] of Object.entries(value)) {
        props[propName] = sanitizeSchema(propSchema)
      }
      out.properties = props
    } else if (key === 'items') {
      out.items = sanitizeSchema(value)
    } else if (key === 'type') {
      if (Array.isArray(value)) {
        const nonNull = value.find((t) => t !== 'null')
        out.type = nonNull || 'string'
        if (value.includes('null')) out.nullable = true
      } else {
        out.type = value
      }
    } else {
      out[key] = value
    }
  }
  if (out.type === 'object' && !out.properties) out.properties = {}
  return out
}

function numOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function decodeParts(parts, state) {
  const contentParts = []
  const toolCalls = []
  const toolMessages = []
  for (const part of Array.isArray(parts) ? parts : []) {
    if (!part || typeof part !== 'object') continue
    if (typeof part.text === 'string') {
      if (part.thought === true) continue // thought traces are not replayed as user/assistant text
      if (part.text) contentParts.push(textPart(part.text))
    } else if (part.inlineData || part.inline_data) {
      const inline = part.inlineData || part.inline_data
      if (inline && inline.data != null) {
        contentParts.push({
          type: 'image',
          mediaType: inline.mimeType || inline.mime_type || 'image/png',
          data: inline.data,
          isBase64: true,
        })
      }
    } else if (part.fileData || part.file_data) {
      const file = part.fileData || part.file_data
      if (file && (file.fileUri || file.file_uri)) {
        contentParts.push({
          type: 'image',
          mediaType: file.mimeType || file.mime_type || 'image/jpeg',
          url: file.fileUri || file.file_uri,
        })
      }
    } else if (part.functionCall || part.function_call) {
      const fc = part.functionCall || part.function_call
      const id = `call_${state.toolCounter++}`
      const name = fc.name || ''
      toolCalls.push({ id, name, arguments: stringifyArguments(fc.args) })
      state.toolIdByName.set(name, id)
    } else if (part.functionResponse || part.function_response) {
      const fr = part.functionResponse || part.function_response
      const name = fr.name || ''
      const matchedId = state.toolIdByName.get(name) || `call_${name}`
      toolMessages.push({
        role: 'tool',
        toolCallId: matchedId,
        name,
        content: [textPart(stringifyArguments(fr.response))],
      })
    }
  }
  return { contentParts, toolCalls, toolMessages }
}

function decodeRequest(body, options = {}) {
  const canonical = createCanonicalRequest()
  const input = body && typeof body === 'object' ? body : {}
  canonical.stream = !!options.stream || !!input.stream

  if (input.systemInstruction || input.system_instruction) {
    const sys = input.systemInstruction || input.system_instruction
    const parts = []
    if (typeof sys === 'string') parts.push(textPart(sys))
    else if (Array.isArray(sys.parts)) {
      for (const p of sys.parts) {
        if (p && typeof p.text === 'string' && p.text) parts.push(textPart(p.text))
      }
    }
    if (parts.length > 0) canonical.messages.push({ role: 'system', content: parts })
  }

  const state = { toolCounter: 0, toolIdByName: new Map() }
  for (const content of Array.isArray(input.contents) ? input.contents : []) {
    if (!content || typeof content !== 'object') continue
    const role = content.role === 'model' || content.role === 'assistant' ? 'assistant' : 'user'
    const { contentParts, toolCalls, toolMessages } = decodeParts(content.parts, state)
    if (role === 'assistant') {
      if (contentParts.length > 0 || toolCalls.length > 0) {
        canonical.messages.push({ role: 'assistant', content: contentParts, toolCalls })
      }
    } else {
      for (const tm of toolMessages) canonical.messages.push(tm)
      if (contentParts.length > 0) canonical.messages.push({ role: 'user', content: contentParts })
    }
  }

  const gen = input.generationConfig || input.generation_config || {}
  canonical.maxTokens = numOrNull(gen.maxOutputTokens ?? gen.max_output_tokens)
  canonical.temperature = numOrNull(gen.temperature)
  canonical.topP = numOrNull(gen.topP ?? gen.top_p)
  if (Array.isArray(gen.stopSequences)) canonical.stop = gen.stopSequences.map((s) => String(s))

  if (Array.isArray(input.tools)) {
    for (const tool of input.tools) {
      if (!tool || typeof tool !== 'object') continue
      const decls = tool.functionDeclarations || tool.function_declarations
      if (!Array.isArray(decls)) continue
      for (const decl of decls) {
        if (!decl || !decl.name) continue
        canonical.tools.push({
          name: decl.name,
          description: decl.description || '',
          parameters: decl.parameters || decl.parametersJsonSchema || { type: 'object', properties: {} },
        })
      }
    }
  }
  const toolConfig = input.toolConfig || input.tool_config
  const fcc = toolConfig && (toolConfig.functionCallingConfig || toolConfig.function_calling_config)
  if (fcc && typeof fcc === 'object') {
    const mode = String(fcc.mode || '').toUpperCase()
    const allowed = fcc.allowedFunctionNames || fcc.allowed_function_names
    if (mode === 'NONE') canonical.toolChoice = 'none'
    else if (mode === 'ANY') {
      if (Array.isArray(allowed) && allowed.length === 1) canonical.toolChoice = { name: allowed[0] }
      else canonical.toolChoice = 'required'
    } else if (mode === 'AUTO') canonical.toolChoice = 'auto'
  }
  return canonical
}

function buildFunctionResponse(parts) {
  const text = contentToText(parts)
  if (!text) return { result: '' }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    return { result: parsed }
  } catch {
    return { result: text }
  }
}

function encodePart(part, role) {
  if (!part) return null
  if (part.type === 'text') return { text: part.text || '' }
  if (part.type === 'image') {
    if (part.data) {
      return { inlineData: { mimeType: part.mediaType || 'image/png', data: part.data } }
    }
    if (part.url) {
      const parsed = parseDataUrl(part.url)
      if (parsed) return { inlineData: { mimeType: parsed.mediaType, data: parsed.data } }
      return {
        fileData: {
          mimeType: part.mediaType || guessMediaType(part.url),
          fileUri: part.url,
        },
      }
    }
  }
  return null
}

function encodeRequest(canonical, model, options = {}) {
  const out = {}
  const systemText = (canonical.messages || [])
    .filter((m) => m.role === 'system')
    .map((m) => contentToText(m.content))
    .filter(Boolean)
    .join('\n\n')
  if (systemText) out.systemInstruction = { parts: [{ text: systemText }] }

  const contents = []
  const toolNameById = new Map()
  const pushContent = (role, parts) => {
    if (parts.length === 0) return
    const last = contents[contents.length - 1]
    if (last && last.role === role) last.parts.push(...parts)
    else contents.push({ role, parts })
  }

  for (const m of canonical.messages || []) {
    if (!m || m.role === 'system') continue
    if (m.role === 'user') {
      const parts = (m.content || []).map((p) => encodePart(p, 'user')).filter(Boolean)
      pushContent('user', parts)
    } else if (m.role === 'tool') {
      const name = m.name || toolNameById.get(m.toolCallId) || 'tool'
      const parts = [
        {
          functionResponse: {
            name,
            response: buildFunctionResponse(m.content),
          },
        },
      ]
      pushContent('user', parts)
    } else if (m.role === 'assistant') {
      const parts = []
      for (const p of m.content || []) {
        if (p && p.type === 'text' && p.text !== '') parts.push({ text: String(p.text) })
        else if (p && p.type === 'image') {
          const encoded = encodePart(p, 'model')
          if (encoded) parts.push(encoded)
        }
      }
      for (const tc of m.toolCalls || []) {
        const name = tc.name || ''
        if (tc.id) toolNameById.set(tc.id, name)
        parts.push({ functionCall: { name, args: parseArgumentsObject(tc.arguments) } })
      }
      pushContent('model', parts)
    }
  }
  out.contents = contents

  const gen = {}
  if (canonical.maxTokens != null) gen.maxOutputTokens = canonical.maxTokens
  if (canonical.temperature != null) {
    const temp = clamp(canonical.temperature, 0, 2)
    if (temp != null) gen.temperature = temp
  }
  if (canonical.topP != null) {
    const topP = clamp(canonical.topP, 0, 1)
    if (topP != null) gen.topP = topP
  }
  if (canonical.stop && canonical.stop.length > 0) gen.stopSequences = canonical.stop
  if (Object.keys(gen).length > 0) out.generationConfig = gen

  if (Array.isArray(canonical.tools) && canonical.tools.length > 0) {
    out.tools = [
      {
        functionDeclarations: canonical.tools.map((t) => ({
          name: t.name,
          description: t.description || '',
          parameters: sanitizeSchema(t.parameters || { type: 'object', properties: {} }),
        })),
      },
    ]
  }
  if (canonical.toolChoice) {
    let fcc = null
    if (canonical.toolChoice === 'auto') fcc = { mode: 'AUTO' }
    else if (canonical.toolChoice === 'required') fcc = { mode: 'ANY' }
    else if (canonical.toolChoice === 'none') fcc = { mode: 'NONE' }
    else if (canonical.toolChoice.name) {
      fcc = { mode: 'ANY', allowedFunctionNames: [canonical.toolChoice.name] }
    }
    if (fcc) out.toolConfig = { functionCallingConfig: fcc }
  }
  return out
}

function formatUsage(usage) {
  const u = usage || {}
  return {
    promptTokenCount: u.promptTokens || 0,
    candidatesTokenCount: u.completionTokens || 0,
    totalTokenCount: u.totalTokens || (u.promptTokens || 0) + (u.completionTokens || 0),
    ...(u.cacheReadTokens ? { cachedContentTokenCount: u.cacheReadTokens } : {}),
    ...(u.reasoningTokens ? { thoughtsTokenCount: u.reasoningTokens } : {}),
  }
}

function mapFinishReason(raw, hasToolCalls) {
  const value = String(raw || '').toUpperCase()
  let mapped
  if (value === 'MAX_TOKENS') mapped = 'length'
  else if (
    ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY'].includes(value)
  ) {
    mapped = 'content_filter'
  } else mapped = 'stop'
  if (hasToolCalls && mapped === 'stop') mapped = 'tool_calls'
  return mapped
}

function reverseFinishReason(finishReason) {
  switch (finishReason) {
    case 'length':
      return 'MAX_TOKENS'
    case 'content_filter':
      return 'SAFETY'
    case 'tool_calls':
    case 'stop':
    default:
      return 'STOP'
  }
}

function decodeResponse(body) {
  const input = body && typeof body === 'object' ? body : {}
  const candidate = Array.isArray(input.candidates) ? input.candidates[0] : null
  const content = []
  let reasoning = ''
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : []
  let toolIndex = 0
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue
    if (typeof part.text === 'string') {
      if (part.thought === true) reasoning += part.text
      else if (part.text) content.push(textPart(part.text))
    } else if (part.functionCall || part.function_call) {
      const fc = part.functionCall || part.function_call
      content.push({
        type: 'tool_call',
        id: `call_${toolIndex++}`,
        name: fc.name || '',
        arguments: stringifyArguments(fc.args),
      })
    }
  }
  const hasToolCalls = content.some((p) => p.type === 'tool_call')
  let finishReason = mapFinishReason(candidate && candidate.finishReason, hasToolCalls)
  if (!candidate && input.promptFeedback && input.promptFeedback.blockReason) {
    finishReason = 'content_filter'
  }
  return {
    id: input.responseId || undefined,
    model: input.modelVersion || undefined,
    created: undefined,
    content,
    finishReason,
    usage: normalizeUsage(input.usageMetadata || input.usage_metadata || {}),
    reasoning,
  }
}

function encodeResponse(canonical, meta = {}) {
  const content = Array.isArray(canonical.content) ? canonical.content : []
  const parts = []
  if (canonical.reasoning) parts.push({ text: canonical.reasoning, thought: true })
  for (const p of content) {
    if (!p) continue
    if (p.type === 'text' && p.text) parts.push({ text: p.text })
    else if (p.type === 'tool_call') {
      parts.push({
        functionCall: {
          name: p.name || '',
          args: parseArgumentsObject(p.arguments),
        },
      })
    }
  }
  if (parts.length === 0) parts.push({ text: '' })
  const out = {
    candidates: [
      {
        content: { role: 'model', parts },
        finishReason: reverseFinishReason(canonical.finishReason),
        index: 0,
      },
    ],
    modelVersion: meta.model || canonical.model || '',
  }
  if (hasUsage(canonical.usage)) out.usageMetadata = formatUsage(canonical.usage)
  return out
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

function rewriteResponseModel(body, virtualModel) {
  if (!body || typeof body !== 'object' || !virtualModel || body.error) return body
  if (body.candidates || body.usageMetadata || 'modelVersion' in body) {
    body.modelVersion = virtualModel
  }
  return body
}

function rewriteEventModel(obj, virtualModel) {
  if (!obj || typeof obj !== 'object' || !virtualModel || obj.error) return obj
  if (obj.candidates || obj.usageMetadata || 'modelVersion' in obj) {
    obj.modelVersion = virtualModel
  }
  return obj
}

function decodeChunkToEvents(obj, state) {
  if (!obj || typeof obj !== 'object') return
  if (obj.error) {
    state.onEvent({
      type: 'error',
      message: obj.error.message || JSON.stringify(obj.error),
      code: obj.error.status || obj.error.code,
      status: obj.error.code,
    })
    return
  }
  if (obj.usageMetadata || obj.usage_metadata) {
    state.onEvent({ type: 'usage', usage: normalizeUsage(obj.usageMetadata || obj.usage_metadata) })
  }
  const candidates = Array.isArray(obj.candidates) ? obj.candidates : []
  const candidate = candidates[0]
  if (!candidate) return
  const parts = candidate.content && Array.isArray(candidate.content.parts) ? candidate.content.parts : []
  let hasToolCallInChunk = false
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue
    if (typeof part.text === 'string') {
      if (part.thought === true) {
        if (part.text) state.onEvent({ type: 'reasoning-delta', text: part.text })
      } else if (part.text) {
        state.onEvent({ type: 'text-delta', text: part.text })
      }
    } else if (part.functionCall || part.function_call) {
      hasToolCallInChunk = true
      const fc = part.functionCall || part.function_call
      const index = state.nextToolIndex++
      state.onEvent({
        type: 'tool-call-start',
        index,
        id: `call_${index}`,
        name: fc.name || '',
      })
      const args = stringifyArguments(fc.args)
      if (args && args !== '{}') {
        state.onEvent({ type: 'tool-call-delta', index, argumentsDelta: args })
      }
    }
  }
  if (candidate.finishReason && !state.finishEmitted) {
    state.finishEmitted = true
    const reason = mapFinishReason(candidate.finishReason, hasToolCallInChunk || state.sawToolCall)
    state.onEvent({ type: 'finish', reason })
  }
  if (hasToolCallInChunk) state.sawToolCall = true
}

function createStreamDecoder(onEvent) {
  const state = {
    onEvent,
    nextToolIndex: 0,
    finishEmitted: false,
    doneEmitted: false,
    sawToolCall: false,
  }
  const parser = createSseParser((event) => {
    const obj = safeJsonParse(event.data)
    if (!obj) return
    decodeChunkToEvents(obj, state)
  })
  return {
    feed(chunk) {
      parser.feed(chunk)
    },
    flush() {
      parser.flush()
      if (!state.finishEmitted) {
        state.finishEmitted = true
        onEvent({ type: 'finish', reason: state.sawToolCall ? 'tool_calls' : 'stop' })
      }
      if (!state.doneEmitted) {
        state.doneEmitted = true
        onEvent({ type: 'done' })
      }
    },
  }
}

function createStreamEncoder(options = {}) {
  const model = options.model || ''
  const jsonArray = !!options.jsonArray
  const onWrite = typeof options.onWrite === 'function' ? options.onWrite : null
  let started = false
  let firstChunkInArray = true
  let usage = null
  let finishReason = null
  let finishSent = false
  let errored = false
  const toolCalls = new Map()
  const toolOrder = []
  let pendingReasoning = ''

  function serializeChunk(chunk) {
    if (jsonArray) {
      const text = (firstChunkInArray ? '' : ',\n') + JSON.stringify(chunk)
      firstChunkInArray = false
      return text
    }
    return 'data: ' + JSON.stringify(chunk) + '\n\n'
  }

  function emit(text) {
    if (!text) return ''
    if (onWrite) onWrite(text)
    return text
  }

  function ensureStart() {
    if (started) return ''
    started = true
    if (jsonArray) {
      return emit('[\n')
    }
    return ''
  }

  function baseChunk(parts, extra = {}) {
    return {
      candidates: [
        {
          content: { role: 'model', parts },
          index: 0,
          ...(extra.finishReason ? { finishReason: extra.finishReason } : {}),
        },
      ],
      ...(model ? { modelVersion: model } : {}),
      ...(extra.usageMetadata ? { usageMetadata: extra.usageMetadata } : {}),
    }
  }

  function push(event) {
    if (!event || errored) return ''
    if (event.type === 'usage') {
      usage = mergeUsage(usage, event.usage)
      return ''
    }
    if (event.type === 'text-delta') {
      let out = ensureStart()
      out += emit(serializeChunk(baseChunk([{ text: event.text || '' }])))
      return out
    }
    if (event.type === 'reasoning-delta') {
      pendingReasoning += event.text || ''
      return ''
    }
    if (event.type === 'tool-call-start') {
      let out = ensureStart()
      const idx = event.index != null ? event.index : 0
      if (!toolCalls.has(idx)) {
        toolCalls.set(idx, { id: event.id || `call_${idx}`, name: event.name || '', args: '' })
        toolOrder.push(idx)
      }
      return out
    }
    if (event.type === 'tool-call-delta') {
      let out = ensureStart()
      const idx = event.index != null ? event.index : 0
      if (!toolCalls.has(idx)) {
        toolCalls.set(idx, { id: `call_${idx}`, name: '', args: '' })
        toolOrder.push(idx)
      }
      toolCalls.get(idx).args += event.argumentsDelta || ''
      return out
    }
    if (event.type === 'finish') {
      if (finishSent) return ''
      finishSent = true
      finishReason = event.reason || 'stop'
      let out = ensureStart()
      const parts = []
      if (pendingReasoning) {
        parts.push({ text: pendingReasoning, thought: true })
        pendingReasoning = ''
      }
      let sawTool = false
      for (const idx of toolOrder) {
        const tc = toolCalls.get(idx)
        sawTool = true
        parts.push({
          functionCall: {
            name: tc.name || '',
            args: parseArgumentsObject(tc.args),
          },
        })
      }
      if (parts.length > 0) {
        out += emit(serializeChunk(baseChunk(parts)))
      }
      const finish = finishReason === 'stop' && sawTool ? 'STOP' : reverseFinishReason(finishReason)
      const extra = { finishReason: finish }
      if (usage && hasUsage(usage)) extra.usageMetadata = formatUsage(usage)
      out += emit(serializeChunk(baseChunk(parts.length > 0 ? [] : [], extra)))
      return out
    }
    if (event.type === 'error') {
      errored = true
      const payload = { error: { code: 500, message: event.message || 'upstream stream error', status: 'INTERNAL' } }
      return emit(serializeChunk(payload))
    }
    return ''
  }

  function end() {
    let out = ''
    if (jsonArray) {
      out += emit('\n]')
    }
    return out
  }

  return { push, end, getUsage: () => usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, isErrored: () => errored }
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
    const obj = safeJsonParse(event.data)
    if (!obj) return
    if (obj.error) {
      errorMessage = obj.error.message || JSON.stringify(obj.error)
      return
    }
    if (obj.usageMetadata || obj.usage_metadata) {
      usage = mergeUsage(usage, normalizeUsage(obj.usageMetadata || obj.usage_metadata))
    }
    const candidate = Array.isArray(obj.candidates) ? obj.candidates[0] : null
    if (!candidate) return
    if (candidate.content && Array.isArray(candidate.content.parts)) {
      let sawTool = false
      for (const part of candidate.content.parts) {
        if (!part) continue
        if (typeof part.text === 'string') {
          if (part.thought === true) reasoning += part.text
          else text += part.text
        } else if (part.functionCall || part.function_call) {
          sawTool = true
          const fc = part.functionCall || part.function_call
          toolArgs += stringifyArguments(fc.args)
        }
      }
      if (candidate.finishReason) {
        finishReason = mapFinishReason(candidate.finishReason, sawTool)
      }
    } else if (candidate.finishReason) {
      finishReason = mapFinishReason(candidate.finishReason, false)
    }
  })

  return {
    feed(chunk) {
      parser.feed(chunk)
    },
    flush() {
      parser.flush()
      done = true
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
  rewriteResponseModel,
  rewriteEventModel,
  createStreamDecoder,
  createStreamEncoder,
  createStreamObserver,
  formatUsage,
  sanitizeSchema,
}
