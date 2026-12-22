export interface KeyValue {
  key: string
  value: string
  enabled: boolean
}

export type MultipartValueType = 'text' | 'file'

export interface MultipartField {
  key: string
  value: string
  type: MultipartValueType
  filePath: string
  filename?: string
  contentType?: string
  enabled: boolean
}

export type BodyKind = 'none' | 'json' | 'text' | 'urlencoded' | 'multipart' | 'file'

export interface RequestOptions {
  followRedirects: boolean
  insecure: boolean
  /** 0 表示不限 */
  timeoutMs: number
  httpVersion: '1.1' | '2'
  proxy: string
}

export interface RequestForm {
  method: string
  url: string
  params: KeyValue[]
  headers: KeyValue[]
  bodyKind: BodyKind
  bodyText: string
  bodyFields: KeyValue[]
  multipartFields: MultipartField[]
  bodyFilePath: string
  options: RequestOptions
}

export interface HistoryEntry {
  id: string
  at: number
  method: string
  url: string
  status?: number
  durationMs?: number
  form: RequestForm
}

export interface PreloadMultipartFieldPayload {
  key: string
  value?: string
  filePath?: string
  filename?: string
  contentType?: string
}

export type PreloadRequestBody =
  | { kind: 'text'; text: string }
  | { kind: 'multipart'; fields: PreloadMultipartFieldPayload[] }
  | { kind: 'file'; filePath: string }

export interface RequestStartPayload {
  id: string
  url: string
  method: string
  headers: Record<string, string>
  body?: PreloadRequestBody
  options: RequestOptions
}

export interface RequestInfo {
  method: string
  url: string
  httpVersion?: string
  headers: Array<[string, string]>
  bodyText?: string
  bodySize?: number
  binary?: boolean
}

export type RequestEvent =
  | {
      id: string
      type: 'request'
      method: string
      url: string
      httpVersion?: string
      headers: Array<[string, string]>
      bodyText?: string
      bodySize?: number
      binary?: boolean
    }
  | {
      id: string
      type: 'headers'
      status: number
      statusText: string
      headers: Array<[string, string]>
      finalUrl: string
      httpVersion?: string
    }
  | { id: string; type: 'data'; text: string }
  | { id: string; type: 'end'; totalBytes: number }
  | { id: string; type: 'error'; message: string; code?: string; timedOut?: boolean }

export function createEmptyForm(): RequestForm {
  return {
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    bodyKind: 'none',
    bodyText: '',
    bodyFields: [],
    multipartFields: [],
    bodyFilePath: '',
    options: {
      followRedirects: true,
      insecure: false,
      timeoutMs: 30000,
      httpVersion: '1.1',
      proxy: ''
    }
  }
}

export function cloneForm(form: RequestForm): RequestForm {
  return JSON.parse(JSON.stringify(form))
}
