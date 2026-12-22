import { createEmptyForm } from './types'
import type { BodyKind, KeyValue, RequestForm, RequestOptions, RequestStartPayload, PreloadRequestBody } from './types'
import type { ParsedRequest } from './parseCommand'

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

export const BODY_KINDS: Array<{ value: BodyKind; label: string }> = [
  { value: 'none', label: '无' },
  { value: 'json', label: 'JSON' },
  { value: 'text', label: '文本' },
  { value: 'urlencoded', label: '表单' },
  { value: 'multipart', label: 'FormData' },
  { value: 'file', label: '文件' }
]

export const BODY_DEFAULT_CONTENT_TYPE: Record<BodyKind, string | null> = {
  none: null,
  json: 'application/json',
  text: 'text/plain',
  urlencoded: 'application/x-www-form-urlencoded',
  multipart: null,
  file: 'application/octet-stream'
}

export function setBodyKind(form: RequestForm, kind: BodyKind): RequestForm {
  if (form.bodyKind === kind) return form
  const prevDefault = BODY_DEFAULT_CONTENT_TYPE[form.bodyKind]
  const nextDefault = BODY_DEFAULT_CONTENT_TYPE[kind]
  const headers = form.headers.map((h) => ({ ...h }))
  const ctIdx = headers.findIndex((h) => h.key.trim().toLowerCase() === 'content-type')

  if (nextDefault === null) {
    if (ctIdx >= 0 && prevDefault && headers[ctIdx].value.trim() === prevDefault) {
      headers.splice(ctIdx, 1)
    }
  } else if (ctIdx >= 0) {
    const current = headers[ctIdx].value.trim()
    if (prevDefault && current === prevDefault && prevDefault !== nextDefault) {
      headers[ctIdx].value = nextDefault
    }
  } else {
    headers.push({ key: 'Content-Type', value: nextDefault, enabled: true })
  }

  return { ...form, bodyKind: kind, headers }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '))
  } catch {
    return s
  }
}

export function splitUrlQuery(url: string): { base: string; params: KeyValue[] } {
  const hashIdx = url.indexOf('#')
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''
  const noHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const qIdx = noHash.indexOf('?')
  if (qIdx < 0) return { base: url, params: [] }
  const base = noHash.slice(0, qIdx) + hash
  const query = noHash.slice(qIdx + 1)
  const params: KeyValue[] = []
  for (const part of query.split('&')) {
    if (!part) continue
    const eq = part.indexOf('=')
    const rawK = eq >= 0 ? part.slice(0, eq) : part
    const rawV = eq >= 0 ? part.slice(eq + 1) : ''
    params.push({ key: safeDecode(rawK), value: safeDecode(rawV), enabled: true })
  }
  return { base, params }
}

export function buildFinalUrl(rawUrl: string, params: KeyValue[]): string {
  let url = rawUrl.trim()
  if (!url) throw new Error('请输入请求 URL')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    if (/^[\w.-]+(:\d+)?([/?#]|$)/.test(url)) url = 'http://' + url
    else throw new Error(`无法识别的 URL：${rawUrl}`)
  }
  const hashIdx = url.indexOf('#')
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''
  let base = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const qs = params
    .filter((p) => p.enabled && p.key.trim() !== '')
    .map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`)
    .join('&')
  if (qs) base += (base.includes('?') ? '&' : '?') + qs
  return base + hash
}

function prettyJsonIfPossible(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

export function formFromParsed(parsed: ParsedRequest): RequestForm {
  const form = createEmptyForm()
  form.method = parsed.method || 'GET'

  const { base, params } = splitUrlQuery(parsed.url)
  form.url = base
  form.params = params
  form.headers = parsed.headers.map(([key, value]) => ({ key, value, enabled: true }))

  const body = parsed.body
  if (body) {
    switch (body.kind) {
      case 'json':
        form.bodyKind = 'json'
        form.bodyText = prettyJsonIfPossible(body.text ?? '')
        break
      case 'text':
        form.bodyKind = 'text'
        form.bodyText = body.text ?? ''
        break
      case 'urlencoded':
        form.bodyKind = 'urlencoded'
        form.bodyFields = (body.fields ?? []).map((f) => ({ ...f }))
        form.bodyText = body.text ?? ''
        break
      case 'multipart':
        form.bodyKind = 'multipart'
        form.multipartFields = (body.multipart ?? []).map((f) => ({ ...f }))
        break
      case 'file':
        form.bodyKind = 'file'
        form.bodyFilePath = body.filePath ?? ''
        break
    }
  }

  const options: RequestOptions = { ...form.options }
  if (parsed.options.insecure !== undefined) options.insecure = parsed.options.insecure
  if (parsed.options.followRedirects !== undefined) options.followRedirects = parsed.options.followRedirects
  if (parsed.options.timeoutMs !== undefined) options.timeoutMs = parsed.options.timeoutMs
  if (parsed.options.httpVersion) options.httpVersion = parsed.options.httpVersion
  if (parsed.options.proxy) options.proxy = parsed.options.proxy
  form.options = options

  return form
}

function serializeFormFields(fields: KeyValue[]): string {
  return fields
    .filter((f) => f.enabled && f.key.trim() !== '')
    .map((f) => `${encodeURIComponent(f.key)}=${encodeURIComponent(f.value)}`)
    .join('&')
}

export interface BuiltRequest {
  payload: Omit<RequestStartPayload, 'id'>
  normalizedForm: RequestForm
}

export function buildRequestPayload(form: RequestForm): BuiltRequest {
  const { base, params: urlParams } = splitUrlQuery(form.url)
  const mergedParams = [...urlParams, ...form.params]
  const finalUrl = buildFinalUrl(base, mergedParams)

  // Headers：启用的非空 key，后面的同名项覆盖前面的（忽略大小写）
  const headerMap = new Map<string, [string, string]>()
  for (const h of form.headers) {
    const key = h.key.trim()
    if (!h.enabled || !key) continue
    headerMap.set(key.toLowerCase(), [key, h.value.trim()])
  }
  const hasHeader = (name: string) => headerMap.has(name.toLowerCase())

  const ensureDefaultContentType = (ct: string | null) => {
    if (ct && !hasHeader('Content-Type')) {
      headerMap.set('content-type', ['Content-Type', ct])
    }
  }

  let body: PreloadRequestBody | undefined
  switch (form.bodyKind) {
    case 'none':
      break
    case 'json':
      ensureDefaultContentType(BODY_DEFAULT_CONTENT_TYPE.json)
      body = { kind: 'text', text: form.bodyText }
      break
    case 'text':
      ensureDefaultContentType(BODY_DEFAULT_CONTENT_TYPE.text)
      body = { kind: 'text', text: form.bodyText }
      break
    case 'urlencoded':
      ensureDefaultContentType(BODY_DEFAULT_CONTENT_TYPE.urlencoded)
      body = { kind: 'text', text: serializeFormFields(form.bodyFields) }
      break
    case 'multipart':
      body = {
        kind: 'multipart',
        fields: form.multipartFields
          .filter((f) => f.enabled && f.key.trim() !== '')
          .map((f) =>
            f.type === 'file'
              ? {
                  key: f.key.trim(),
                  filePath: f.filePath.trim(),
                  filename: f.filename || undefined,
                  contentType: f.contentType || undefined
                }
              : { key: f.key.trim(), value: f.value }
          )
      }
      break
    case 'file':
      body = { kind: 'file', filePath: form.bodyFilePath.trim() }
      break
  }

  const headers: Record<string, string> = {}
  for (const [, [k, v]] of headerMap) headers[k] = v

  const normalizedForm: RequestForm = {
    ...form,
    url: base,
    params: mergedParams
  }

  return {
    payload: {
      url: finalUrl,
      method: form.method,
      headers,
      body,
      options: { ...form.options, proxy: form.options.proxy.trim() }
    },
    normalizedForm
  }
}
