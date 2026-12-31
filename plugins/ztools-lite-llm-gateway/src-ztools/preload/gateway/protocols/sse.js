'use strict'

const { StringDecoder } = require('node:string_decoder')

/**
 * Incremental Server-Sent Events parser that tolerates arbitrary TCP chunk
 * boundaries (including CRLF split across chunks and multi-byte UTF-8).
 */
function createSseParser(onEvent) {
  const decoder = new StringDecoder('utf8')
  let buffer = ''
  let eventType = ''
  let dataLines = []
  let rawLines = []

  function dispatch() {
    if (dataLines.length === 0 && !eventType && rawLines.length === 0) return
    const payload = { event: eventType || 'message', data: dataLines.join('\n'), raw: rawLines.join('\n') }
    const hasData = dataLines.length > 0 || eventType
    eventType = ''
    dataLines = []
    rawLines = []
    if (hasData && typeof onEvent === 'function') onEvent(payload)
  }

  function processLine(line) {
    if (line === '') {
      dispatch()
      return
    }
    rawLines.push(line)
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    let value = colon < 0 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') dataLines.push(value)
    else if (field === 'event') eventType = value
    // id / retry are intentionally ignored.
  }

  function feed(chunk) {
    if (chunk == null) return
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk)
    // Scan complete lines; hold a trailing lone CR until the next chunk.
    let start = 0
    for (let i = 0; i < buffer.length; i++) {
      const ch = buffer[i]
      if (ch === '\n') {
        processLine(buffer.slice(start, i))
        start = i + 1
      } else if (ch === '\r') {
        if (i === buffer.length - 1) break // wait to see if \n follows
        processLine(buffer.slice(start, i))
        if (buffer[i + 1] === '\n') i++
        start = i + 1
      }
    }
    buffer = buffer.slice(start)
  }

  function flush() {
    buffer += decoder.end()
    if (buffer.length > 0) {
      processLine(buffer)
      buffer = ''
    }
    dispatch()
  }

  return { feed, flush }
}

function safeJsonParse(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

function formatSseData(payload) {
  const json = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return 'data: ' + json + '\n\n'
}

function formatSseEvent(event, payload) {
  const json = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return 'event: ' + event + '\ndata: ' + json + '\n\n'
}

module.exports = {
  createSseParser,
  safeJsonParse,
  formatSseData,
  formatSseEvent,
}
