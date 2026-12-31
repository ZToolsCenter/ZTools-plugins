'use strict'

const { createSseParser, safeJsonParse, formatSseEvent } = require('./sse')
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
  clamp,
} = require('./canonical')

const ANTHROPIC_VERSION = '2023-06-01'

function numOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function decodeBlocksToParts(blocks) {
  const parts = []
  const toolMessages = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text') {
      parts.push(textPart(block.text || ''))
    } else if (block.type === 'image') {
      const src = block.source || {}
      if (src.type === 'base64') {
        parts.push({
          type: 'image',
          mediaType: src.media_type || 'image/png',
          data: src.data || '',
          isBase64: true,
        })
      } else if (src.type === 'url' && src.url) {
        parts.push({ type: 'image', url: src.url })
      }
    } else if (block.type === 'tool_result') {
      let contentParts = []
      if (typeof block.content === 'string') contentParts = [textPart(block.content)]
      else if (Array.isArray(block.content)) {
        for (const c of block.content) {
          if (c && c.type === 'text') contentParts.push(textPart(c.text || ''))
        }
      }
      toolMessages.push({
        role: 'tool',
        toolCallId: block.tool_use_id || '',
        content: contentParts,
      })
    }
  }
  return { parts, toolMessages }
}

function decodeRequest(body) {
  const canonical = createCanonicalRequest()
  const input = body && typeof body === 'object' ? body : {}
  canonical.stream = !!input.stream
  canonical.maxTokens = numOrNull(input.max_tokens)
  canonical.temperature = numOrNull(input.temperature)
  canonical.topP = numOrNull(input.top_p)
  if (Array.isArray(input.stop_sequences)) {
    canonical.stop = input.stop_sequences.map((s) => String(s))
  }

  if (typeof input.system === 'string') {
    if (input.system) canonical.messages.push({ role: 'system', content: [textPart(input.system)] })
  } else if (Array.isArray(input.system)) {
    const parts = []
    for (const block of input.system) {
      if (block && block.type === 'text' && block.text) parts.push(textPart(block.text))
    }
    if (parts.length > 0) canonical.messages.push({ role: 'system', content: parts })
  }

  const messages = Array.isArray(input.messages) ? input.messages : []
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue
    if (m.role === 'user') {
      if (typeof m.content === 'string') {
        canonical.messages.push({ role: 'user', content: [textPart(m.content)] })
      } else if (Array.isArray(m.content)) {
        const { parts, toolMessages } = decodeBlocksToParts(m.content)
        for (const tm of toolMessages) canonical.messages.push(tm)
        if (parts.length > 0) canonical.messages.push({ role: 'user', content: parts })
      }
    } else if (m.role === 'assistant') {
      const contentParts = []
      const toolCalls = []
      if (typeof m.content === 'string') {
        contentParts.push(textPart(m.content))
      } else if (Array.isArray(m.content)) {
        for (const block of m.content) {
          if (!block || typeof block !== 'object') continue
          if (block.type === 'text') contentParts.push(textPart(block.text || ''))
          else if (block.type === 'image') {
            const src = block.source || {}
            if (src.type === 'base64') {
              contentParts.push({
                type: 'image',
                mediaType: src.media_type || 'image/png',
                data: src.data || '',
                isBase64: true,
              })
            } else if (src.type === 'url' && src.url) {
              contentParts.push({ type: 'image', url: src.url })
            }
          } else if (block.type === 'tool_use') {
            toolCalls.push({
              id: block.id || `call_${toolCalls.length}`,
              name: block.name || '',
              arguments: stringifyArguments(block.input),
            })
          }
        }
      }
      canonical.messages.push({ role: 'assistant', content: contentParts, toolCalls })
    }
  }

  if (Array.isArray(input.tools)) {
    for (const tool of input.tools) {
      if (!tool || typeof tool !== 'object' || !tool.name) continue
      canonical.tools.push({
        name: tool.name,
        description: tool.description || '',
        parameters: tool.input_schema || { type: 'object', properties: {} },
      })
    }
  }
  if (input.tool_choice && typeof input.tool_choice === 'object') {
    const type = input.tool_choice.type
    if (type === 'auto') canonical.toolChoice = 'auto'
    else if (type === 'any') canonical.toolChoice = 'required'
    else if (type === 'none') canonical.toolChoice = 'none'
    else if (type === 'tool' && input.tool_choice.name) canonical.toolChoice = { name: input.tool_choice.name }
  }
  return canonical
}

function encodeImageBlock(part) {
  if (!part) return null
  if (part.url && !part.data) {
    return { type: 'image', source: { type: 'url', url: part.url } }
  }
  if (part.data) {
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: part.mediaType || 'image/png',
        data: part.data,
      },
    }
  }
  if (part.url) {
    const parsed = parseDataUrl(part.url)
    if (parsed) {
      return {
        type: 'image',
        source: { type: 'base64', media_type: parsed.mediaType, data: parsed.data },
      }
    }
    return { type: 'image', source: { type: 'url', url: part.url } }
  }
  return null
}

function contentToAnthropicBlocks(parts) {
  const blocks = []
  for (const p of Array.isArray(parts) ? parts : []) {
    if (!p) continue
    if (p.type === 'text') {
      if (p.text !== undefined && p.text !== '') blocks.push({ type: 'text', text: String(p.text) })
    } else if (p.type === 'image') {
      const block = encodeImageBlock(p)
      if (block) blocks.push(block)
    }
  }
  if (blocks.length === 0) blocks.push({ type: 'text', text: '' })
  return blocks
}

function toolResultContent(parts) {
  const list = Array.isArray(parts) ? parts : []
  const hasImage = list.some((p) => p && p.type === 'image')
  if (!hasImage) {
    const text = contentToText(list)
    return text === '' ? '(empty)' : text
  }
  return contentToAnthropicBlocks(list)
}

function encodeRequest(canonical, model, options = {}) {
  const out = { model }
  const systemText = (canonical.messages || [])
    .filter((m) => m.role === 'system')
    .map((m) => contentToText(m.content))
    .filter(Boolean)
    .join('\n\n')
  if (systemText) out.system = systemText

  const turns = []
  const pushTurn = (role, blocks) => {
    if (blocks.length === 0) return
    const last = turns[turns.length - 1]
    if (last && last.role === role) last.content.push(...blocks)
    else turns.push({ role, content: blocks })
  }

  for (const m of canonical.messages || []) {
    if (!m || m.role === 'system') continue
    if (m.role === 'user') {
      pushTurn('user', contentToAnthropicBlocks(m.content))
    } else if (m.role === 'tool') {
      const blocks = [
        {
          type: 'tool_result',
          tool_use_id: m.toolCallId || '',
          content: toolResultContent(m.content),
        },
      ]
      pushTurn('user', blocks)
    } else if (m.role === 'assistant') {
      const blocks = []
      for (const p of Array.isArray(m.content) ? m.content : []) {
        if (p && p.type === 'text' && p.text !== '') blocks.push({ type: 'text', text: String(p.text) })
        else if (p && p.type === 'image') {
          const block = encodeImageBlock(p)
          if (block) blocks.push(block)
        }
      }
      for (const tc of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
        blocks.push({
          type: 'tool_use',
          id: tc.id || `call_${blocks.length}`,
          name: tc.name || '',
          input: parseArgumentsObject(tc.arguments),
        })
      }
      pushTurn('assistant', blocks)
    }
  }
  out.messages = turns
  out.max_tokens = canonical.maxTokens != null ? canonical.maxTokens : 4096
  if (canonical.temperature != null) {
    const temp = clamp(canonical.temperature, 0, 1)
    if (temp != null) out.temperature = temp
  }
  if (canonical.topP != null) {
    const topP = clamp(canonical.topP, 0, 1)
    if (topP != null) out.top_p = topP
  }
  if (canonical.stop && canonical.stop.length > 0) out.stop_sequences = canonical.stop
  if (canonical.stream) out.stream = true
  if (Array.isArray(canonical.tools) && canonical.tools.length > 0) {
    out.tools = canonical.tools.map((t) => ({
      name: t.name,
      description: t.description || '',
      input_schema: t.parameters || { type: 'object', properties: {} },
    }))
  }
  if (canonical.toolChoice) {
    if (canonical.toolChoice === 'auto') out.tool_choice = { type: 'auto' }
    else if (canonical.toolChoice === 'required') out.tool_choice = { type: 'any' }
    else if (canonical.toolChoice === 'none') out.tool_choice = { type: 'none' }
    else if (canonical.toolChoice.name) out.tool_choice = { type: 'tool', name: canonical.toolChoice.name }
  }
  return out
}

function formatUsage(usage) {
  const u = usage || {}
  const out = {
    input_tokens: u.promptTokens || 0,
    output_tokens: u.completionTokens || 0,
  }
  if (u.cacheReadTokens) out.cache_read_input_tokens = u.cacheReadTokens
  if (u.cacheWriteTokens) out.cache_creation_input_tokens = u.cacheWriteTokens
  return out
}

function decodeResponse(body) {
  const input = body && typeof body === 'object' ? body : {}
  const content = []
  let reasoning = ''
  for (const block of Array.isArray(input.content) ? input.content : []) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text') {
      if (block.text) content.push(textPart(block.text))
    } else if (block.type === 'tool_use') {
      content.push({
        type: 'tool_call',
        id: block.id || `call_${content.length}`,
        name: block.name || '',
        arguments: stringifyArguments(block.input),
      })
    } else if (block.type === 'thinking' && block.thinking) {
      reasoning += block.thinking
    }
  }
  return {
    id: input.id || undefined,
    model: input.model || undefined,
    created: undefined,
    content,
    finishReason: normalizeFinishReason(input.stop_reason, content),
    usage: normalizeUsage(input.usage),
    reasoning,
  }
}

function stopReasonFor(finishReason) {
  switch (finishReason) {
    case 'length':
      return 'max_tokens'
    case 'tool_calls':
      return 'tool_use'
    case 'content_filter':
      return 'refusal'
    case 'stop':
    default:
      return 'end_turn'
  }
}

function encodeResponse(canonical, meta = {}) {
  const content = Array.isArray(canonical.content) ? canonical.content : []
  const blocks = []
  for (const p of content) {
    if (!p) continue
    if (p.type === 'text' && p.text) blocks.push({ type: 'text', text: p.text })
    else if (p.type === 'tool_call') {
      blocks.push({
        type: 'tool_use',
        id: p.id || `toolu_${blocks.length}`,
        name: p.name || '',
        input: parseArgumentsObject(p.arguments),
      })
    }
  }
  if (blocks.length === 0) blocks.push({ type: 'text', text: '' })
  return {
    id: meta.id || canonical.id || 'msg_' + Date.now().toString(36),
    type: 'message',
    role: 'assistant',
    model: meta.model || canonical.model || '',
    content: blocks,
    stop_reason: stopReasonFor(canonical.finishReason),
    stop_sequence: null,
    usage: formatUsage(canonical.usage),
  }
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
  if (!body || typeof body !== 'object' || !virtualModel || body.type === 'error') return body
  if ('model' in body || body.type === 'message') body.model = virtualModel
  return body
}

function rewriteEventModel(obj, virtualModel) {
  if (!obj || typeof obj !== 'object' || !virtualModel) return obj
  if (obj.type === 'error') return obj
  if (obj.type === 'message_start' && obj.message && typeof obj.message === 'object') {
    obj.message.model = virtualModel
  }
  return obj
}

function createStreamDecoder(onEvent) {
  let finishEmitted = false
  let doneEmitted = false
  let started = false

  function handleData(data) {
    const obj = safeJsonParse(data)
    if (!obj) return
    const type = obj.type
    if (type === 'message_start') {
      started = true
      if (obj.message && obj.message.usage) {
        onEvent({ type: 'usage', usage: normalizeUsage(obj.message.usage) })
      }
    } else if (type === 'content_block_start') {
      const block = obj.content_block || {}
      if (block.type === 'tool_use') {
        onEvent({
          type: 'tool-call-start',
          index: obj.index != null ? obj.index : 0,
          id: block.id || `call_${obj.index || 0}`,
          name: block.name || '',
        })
      }
    } else if (type === 'content_block_delta') {
      const delta = obj.delta || {}
      const index = obj.index != null ? obj.index : 0
      if (delta.type === 'text_delta') {
        if (delta.text) onEvent({ type: 'text-delta', text: delta.text })
      } else if (delta.type === 'input_json_delta') {
        if (delta.partial_json) onEvent({ type: 'tool-call-delta', index, argumentsDelta: delta.partial_json })
      } else if (delta.type === 'thinking_delta') {
        if (delta.thinking) onEvent({ type: 'reasoning-delta', text: delta.thinking })
      }
    } else if (type === 'message_delta') {
      if (obj.usage) onEvent({ type: 'usage', usage: normalizeUsage(obj.usage) })
      const stop = obj.delta && obj.delta.stop_reason
      if (stop && !finishEmitted) {
        finishEmitted = true
        onEvent({ type: 'finish', reason: normalizeFinishReason(stop) })
      }
    } else if (type === 'message_stop') {
      if (!doneEmitted) {
        doneEmitted = true
        onEvent({ type: 'done' })
      }
    } else if (type === 'error') {
      const err = obj.error || {}
      onEvent({ type: 'error', message: err.message || JSON.stringify(err), code: err.type || err.code })
    }
  }

  const parser = createSseParser((event) => {
    // Anthropic streams carry both `event:` and JSON `type`; data is source of truth.
    handleData(event.data)
  })
  return {
    feed(chunk) {
      parser.feed(chunk)
    },
    flush() {
      parser.flush()
      if (!finishEmitted) {
        finishEmitted = true
        onEvent({ type: 'finish', reason: 'stop' })
      }
      if (!doneEmitted) {
        doneEmitted = true
        onEvent({ type: 'done' })
      }
    },
    getStarted: () => started,
  }
}

function createStreamEncoder(options = {}) {
  const id = options.id || 'msg_' + Date.now().toString(36)
  const model = options.model || ''
  const onWrite = typeof options.onWrite === 'function' ? options.onWrite : null
  let startSent = false
  let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  let nextBlockIndex = 0
  let textBlock = null
  let thinkingBlock = null
  const toolBlocks = new Map()
  const openBlocks = new Set()
  let finishSent = false
  let errored = false

  function emit(text) {
    if (!text) return ''
    if (onWrite) onWrite(text)
    return text
  }

  function ensureStart() {
    if (startSent) return ''
    startSent = true
    return emit(
      formatSseEvent('message_start', {
        type: 'message_start',
        message: {
          id,
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: usage.promptTokens || 0,
            output_tokens: 0,
            cache_read_input_tokens: usage.cacheReadTokens || 0,
            cache_creation_input_tokens: usage.cacheWriteTokens || 0,
          },
        },
      })
    )
  }

  function openBlock(type, contentBlock) {
    const index = nextBlockIndex++
    openBlocks.add(index)
    return {
      index,
      start: formatSseEvent('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: contentBlock,
      }),
    }
  }

  function closeAllBlocks() {
    let out = ''
    const indices = Array.from(openBlocks).sort((a, b) => a - b)
    for (const index of indices) {
      out += emit(formatSseEvent('content_block_stop', { type: 'content_block_stop', index }))
    }
    openBlocks.clear()
    textBlock = null
    thinkingBlock = null
    toolBlocks.clear()
    return out
  }

  function push(event) {
    if (!event || errored) return ''
    if (event.type === 'usage') {
      usage = mergeUsage(usage, event.usage)
      return ''
    }
    if (event.type === 'text-delta') {
      let out = ensureStart()
      if (!textBlock) {
        const opened = openBlock('text', { type: 'text', text: '' })
        out += emit(opened.start)
        textBlock = opened
      }
      out += emit(
        formatSseEvent('content_block_delta', {
          type: 'content_block_delta',
          index: textBlock.index,
          delta: { type: 'text_delta', text: event.text || '' },
        })
      )
      return out
    }
    if (event.type === 'reasoning-delta') {
      let out = ensureStart()
      if (!thinkingBlock) {
        const opened = openBlock('thinking', { type: 'thinking', thinking: '' })
        out += emit(opened.start)
        thinkingBlock = opened
      }
      out += emit(
        formatSseEvent('content_block_delta', {
          type: 'content_block_delta',
          index: thinkingBlock.index,
          delta: { type: 'thinking_delta', thinking: event.text || '' },
        })
      )
      return out
    }
    if (event.type === 'tool-call-start') {
      let out = ensureStart()
      const canonicalIdx = event.index != null ? event.index : 0
      if (!toolBlocks.has(canonicalIdx)) {
        const opened = openBlock('tool_use', {
          type: 'tool_use',
          id: event.id || `toolu_${nextBlockIndex}`,
          name: event.name || '',
          input: {},
        })
        out += emit(opened.start)
        toolBlocks.set(canonicalIdx, opened)
      }
      return out
    }
    if (event.type === 'tool-call-delta') {
      let out = ensureStart()
      const canonicalIdx = event.index != null ? event.index : 0
      if (!toolBlocks.has(canonicalIdx)) {
        const opened = openBlock('tool_use', {
          type: 'tool_use',
          id: `toolu_${nextBlockIndex}`,
          name: '',
          input: {},
        })
        out += emit(opened.start)
        toolBlocks.set(canonicalIdx, opened)
      }
      const block = toolBlocks.get(canonicalIdx)
      out += emit(
        formatSseEvent('content_block_delta', {
          type: 'content_block_delta',
          index: block.index,
          delta: { type: 'input_json_delta', partial_json: event.argumentsDelta || '' },
        })
      )
      return out
    }
    if (event.type === 'finish') {
      if (finishSent) return ''
      finishSent = true
      let out = ensureStart()
      out += closeAllBlocks()
      const deltaUsage = {
        output_tokens: usage.completionTokens || 0,
      }
      if (usage.promptTokens) deltaUsage.input_tokens = usage.promptTokens
      if (usage.cacheReadTokens) deltaUsage.cache_read_input_tokens = usage.cacheReadTokens
      if (usage.cacheWriteTokens) deltaUsage.cache_creation_input_tokens = usage.cacheWriteTokens
      out += emit(
        formatSseEvent('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: stopReasonFor(event.reason), stop_sequence: null },
          usage: deltaUsage,
        })
      )
      return out
    }
    if (event.type === 'error') {
      errored = true
      return emit(
        formatSseEvent('error', {
          type: 'error',
          error: { type: 'api_error', message: event.message || 'upstream stream error' },
        })
      )
    }
    return ''
  }

  function end() {
    if (errored) return ''
    return emit(formatSseEvent('message_stop', { type: 'message_stop' }))
  }

  return { push, end, getUsage: () => usage, isErrored: () => errored }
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
    const type = obj.type
    if (type === 'message_start' && obj.message && obj.message.usage) {
      usage = mergeUsage(usage, normalizeUsage(obj.message.usage))
    } else if (type === 'content_block_delta') {
      const delta = obj.delta || {}
      if (delta.type === 'text_delta' && delta.text) text += delta.text
      else if (delta.type === 'thinking_delta' && delta.thinking) reasoning += delta.thinking
      else if (delta.type === 'input_json_delta' && delta.partial_json) toolArgs += delta.partial_json
    } else if (type === 'message_delta') {
      if (obj.usage) usage = mergeUsage(usage, normalizeUsage(obj.usage))
      if (obj.delta && obj.delta.stop_reason) finishReason = normalizeFinishReason(obj.delta.stop_reason)
    } else if (type === 'message_stop') {
      done = true
    } else if (type === 'error') {
      errorMessage = (obj.error && obj.error.message) || JSON.stringify(obj.error || obj)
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
  ANTHROPIC_VERSION,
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
  stopReasonFor,
}
