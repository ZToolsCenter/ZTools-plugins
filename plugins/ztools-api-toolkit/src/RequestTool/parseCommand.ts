import type { KeyValue, MultipartField } from './types'

export interface ParsedBody {
  kind: 'text' | 'json' | 'urlencoded' | 'multipart' | 'file'
  text?: string
  fields?: KeyValue[]
  multipart?: MultipartField[]
  filePath?: string
}

export interface ParsedRequest {
  method: string
  url: string
  headers: Array<[string, string]>
  body?: ParsedBody
  options: {
    insecure?: boolean
    followRedirects?: boolean
    timeoutMs?: number
    httpVersion?: '1.1' | '2'
    proxy?: string
  }
  warnings: string[]
}

export class ParseError extends Error {}

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\r' || c === '\n'

function decodeAnsiC(body: string): string {
  let out = ''
  let i = 0
  while (i < body.length) {
    const c = body[i]
    if (c !== '\\') {
      out += c
      i++
      continue
    }
    const n = body[i + 1]
    if (n === undefined) {
      out += '\\'
      break
    }
    switch (n) {
      case 'a': out += '\x07'; i += 2; break
      case 'b': out += '\b'; i += 2; break
      case 'e': case 'E': out += '\x1b'; i += 2; break
      case 'f': out += '\f'; i += 2; break
      case 'n': out += '\n'; i += 2; break
      case 'r': out += '\r'; i += 2; break
      case 't': out += '\t'; i += 2; break
      case 'v': out += '\v'; i += 2; break
      case '\\': out += '\\'; i += 2; break
      case "'": out += "'"; i += 2; break
      case '"': out += '"'; i += 2; break
      case '?': out += '?'; i += 2; break
      case 'x': {
        const m = /^[0-9a-fA-F]{1,2}/.exec(body.slice(i + 2))
        if (!m) { out += 'x'; i += 2; break }
        out += String.fromCharCode(parseInt(m[0], 16))
        i += 2 + m[0].length
        break
      }
      case 'u': case 'U': {
        const len = n === 'u' ? 4 : 8
        const m = new RegExp(`^[0-9a-fA-F]{1,${len}}`).exec(body.slice(i + 2))
        if (!m) { out += n; i += 2; break }
        out += String.fromCodePoint(parseInt(m[0], 16))
        i += 2 + m[0].length
        break
      }
      case '0': case '1': case '2': case '3': case '4': case '5': case '6': case '7': {
        const m = /^[0-7]{1,3}/.exec(body.slice(i + 1))!
        out += String.fromCharCode(parseInt(m[0], 8))
        i += 1 + m[0].length
        break
      }
      default:
        out += '\\' + n
        i += 2
    }
  }
  return out
}

/** 类 shell 词法分析：引号、转义、续行，并按 shell 风格拼接相邻片段 */
export function tokenize(input: string): string[] {
  const tokens: string[] = []
  let cur = ''
  let has = false
  let i = 0
  const n = input.length
  const push = () => {
    if (has) {
      tokens.push(cur)
      cur = ''
      has = false
    }
  }

  const skipLineContinuation = (pos: number): number => {
    // pos 指向 \ 或 ^；返回跳过后续换行后的位置，若非续行返回 -1
    const c = input[pos]
    if (c === '\\') {
      if (input[pos + 1] === '\n') return pos + 2
      if (input[pos + 1] === '\r' && input[pos + 2] === '\n') return pos + 3
    } else if (c === '^') {
      if (input[pos + 1] === '\n') return pos + 2
      if (input[pos + 1] === '\r' && input[pos + 2] === '\n') return pos + 3
    }
    return -1
  }

  while (i < n) {
    const ch = input[i]
    if (isSpace(ch)) {
      push()
      i++
      continue
    }
    if (ch === '\\' || ch === '^') {
      const next = skipLineContinuation(i)
      if (next >= 0) {
        i = next
        continue
      }
      if (ch === '\\') {
        has = true
        if (i + 1 < n) {
          cur += input[i + 1]
          i += 2
        } else {
          cur += '\\'
          i++
        }
        continue
      }
      // 普通 ^ 当作字面字符
      has = true
      cur += ch
      i++
      continue
    }
    if (ch === "'") {
      has = true
      i++
      const start = i
      while (i < n && input[i] !== "'") i++
      if (i >= n) throw new ParseError('单引号未闭合')
      cur += input.slice(start, i)
      i++
      continue
    }
    if (ch === '"') {
      has = true
      i++
      let closed = false
      while (i < n) {
        const c = input[i]
        if (c === '"') {
          closed = true
          i++
          break
        }
        if (c === '\\' && i + 1 < n) {
          const nx = input[i + 1]
          if (nx === '\n') { i += 2; continue }
          if (nx === '\r' && input[i + 2] === '\n') { i += 3; continue }
          if (nx === '"' || nx === '\\' || nx === '$' || nx === '`') {
            cur += nx
            i += 2
            continue
          }
          cur += c
          i++
          continue
        }
        cur += c
        i++
      }
      if (!closed) throw new ParseError('双引号未闭合')
      continue
    }
    if (ch === '$' && input[i + 1] === "'") {
      has = true
      i += 2
      let closed = false
      let body = ''
      while (i < n) {
        const c = input[i]
        if (c === '\\' && i + 1 < n) {
          body += c + input[i + 1]
          i += 2
          continue
        }
        if (c === "'") {
          closed = true
          i++
          break
        }
        body += c
        i++
      }
      if (!closed) throw new ParseError("$'...' 引号未闭合")
      cur += decodeAnsiC(body)
      continue
    }
    has = true
    cur += ch
    i++
  }
  push()
  return tokens
}

function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function looksLikeFormEncoded(text: string): boolean {
  if (!text || /[\s{}[\]"']/.test(text.trim())) return false
  return /^[^=&]+=[^=&]*($|&)/.test(text)
}

function parseFormEncoded(text: string): KeyValue[] {
  return text
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf('=')
      const rawK = idx >= 0 ? pair.slice(0, idx) : pair
      const rawV = idx >= 0 ? pair.slice(idx + 1) : ''
      let key = rawK
      let value = rawV
      try {
        key = decodeURIComponent(rawK.replace(/\+/g, ' '))
      } catch { /* keep raw */ }
      try {
        value = decodeURIComponent(rawV.replace(/\+/g, ' '))
      } catch { /* keep raw */ }
      return { key, value, enabled: true }
    })
}

function ensureScheme(rawUrl: string): string {
  const url = rawUrl.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url
  if (/^[\w.-]+(:\d+)?([/?#]|$)/.test(url)) return 'http://' + url
  throw new ParseError(`无法识别的 URL：${rawUrl}`)
}

function normalizeProxy(val: string): string {
  const v = val.trim()
  if (!v) return ''
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : 'http://' + v
}

function parseSeconds(val: string): number | undefined {
  const num = Number(val)
  if (!Number.isFinite(num) || num < 0) return undefined
  return Math.round(num * 1000)
}

interface HeaderStore {
  headers: Array<[string, string]>
  add(raw: string): void
  set(key: string, value: string): void
  get(key: string): string | undefined
  remove(key: string): void
}

function createHeaderStore(): HeaderStore {
  const headers: Array<[string, string]> = []
  const find = (key: string) => headers.findIndex(([k]) => k.toLowerCase() === key.toLowerCase())
  return {
    headers,
    add(raw: string) {
      if (!raw.trim()) return
      const idx = raw.indexOf(':')
      if (idx < 0) {
        const semi = raw.indexOf(';')
        if (semi >= 0) {
          // curl 的 "Header;" 表示发送空值
          const key = raw.slice(0, semi).trim()
          if (key) this.set(key, '')
          return
        }
        throw new ParseError(`无效的 Header：${raw}`)
      }
      const key = raw.slice(0, idx).trim()
      const value = raw.slice(idx + 1).trimStart()
      if (key) this.set(key, value)
    },
    set(key: string, value: string) {
      const i = find(key)
      if (i >= 0) headers[i] = [key, value]
      else headers.push([key, value])
    },
    get(key: string) {
      const i = find(key)
      return i >= 0 ? headers[i][1] : undefined
    },
    remove(key: string) {
      const i = find(key)
      if (i >= 0) headers.splice(i, 1)
    }
  }
}

interface BodyAccumulator {
  dataParts: string[]
  dataFromFile: string
  multipart: MultipartField[]
  warnings: string[]
}

function createBodyAcc(): BodyAccumulator {
  return { dataParts: [], dataFromFile: '', multipart: [], warnings: [] }
}

function parseMultipartField(raw: string, literal: boolean, warnings: string[]): MultipartField | null {
  const eq = raw.indexOf('=')
  if (eq <= 0) {
    warnings.push(`无法解析的表单字段：${raw}`)
    return null
  }
  const key = raw.slice(0, eq).trim()
  const rest = raw.slice(eq + 1)
  if (!literal && rest.startsWith('@')) {
    const parts = rest.slice(1).split(';')
    const filePath = parts[0].trim()
    const field: MultipartField = {
      key,
      value: '',
      type: 'file',
      filePath,
      enabled: true
    }
    for (const part of parts.slice(1)) {
      const trimmed = part.trim()
      if (/^type=/i.test(trimmed)) field.contentType = trimmed.slice(5).trim()
      else if (/^filename=/i.test(trimmed)) field.filename = trimmed.slice(9).trim().replace(/^"|"$/g, '')
    }
    if (!filePath || filePath === '-') {
      warnings.push(`暂不支持从标准输入读取文件字段：${raw}`)
      return null
    }
    return field
  }
  if (!literal && rest.startsWith('<')) {
    warnings.push(`暂不支持从文件读取表单字段值（name=<file）：${raw}`)
    return null
  }
  return { key, value: rest, type: 'text', filePath: '', enabled: true }
}

function dataUrlEncodePiece(raw: string, warnings: string[]): string | null {
  if (raw.startsWith('@')) {
    warnings.push(`暂不支持 --data-urlencode @文件：${raw}`)
    return null
  }
  const eq = raw.indexOf('=')
  if (eq > 0) {
    const name = raw.slice(0, eq)
    const content = raw.slice(eq + 1)
    return `${encodeURIComponent(name)}=${encodeURIComponent(content)}`
  }
  if (raw.startsWith('=')) {
    return encodeURIComponent(raw.slice(1))
  }
  return encodeURIComponent(raw)
}

function applyBasicAuth(headers: HeaderStore, username: string, password: string) {
  if (!headers.get('Authorization')) {
    headers.set('Authorization', 'Basic ' + base64Utf8(`${username}:${password}`))
  }
}

function finishBody(
  headers: HeaderStore,
  acc: BodyAccumulator,
  result: { method: string; url: string; options: ParsedRequest['options']; warnings: string[]; jsonFlag?: boolean }
): ParsedBody | undefined {
  const { warnings } = result

  if (acc.multipart.length > 0) {
    // multipart 的 Content-Type 由发送层带 boundary 生成
    const ct = headers.get('Content-Type')
    if (ct && !/^multipart\/form-data/i.test(ct)) {
      warnings.push(`已忽略手动的 Content-Type（${ct}），multipart 会自动设置 boundary`)
      headers.remove('Content-Type')
    }
    return { kind: 'multipart', multipart: acc.multipart }
  }

  if (acc.dataFromFile) {
    return { kind: 'file', filePath: acc.dataFromFile }
  }

  if (acc.dataParts.length === 0) return undefined

  const dataString = acc.dataParts.join('&')
  const explicitCT = headers.get('Content-Type')

  if (explicitCT) {
    if (/json/i.test(explicitCT)) return { kind: 'json', text: dataString }
    if (/x-www-form-urlencoded/i.test(explicitCT) && looksLikeFormEncoded(dataString)) {
      return { kind: 'urlencoded', text: dataString, fields: parseFormEncoded(dataString) }
    }
    return { kind: 'text', text: dataString }
  }

  if (result.jsonFlag) {
    headers.set('Content-Type', 'application/json')
    headers.set('Accept', 'application/json')
    return { kind: 'json', text: dataString }
  }

  // curl / wget 对 -d/--post-data 的默认 Content-Type
  headers.set('Content-Type', 'application/x-www-form-urlencoded')
  if (looksLikeFormEncoded(dataString)) {
    return { kind: 'urlencoded', text: dataString, fields: parseFormEncoded(dataString) }
  }
  return { kind: 'text', text: dataString }
}

function stripPromptTokens(tokens: string[]): string[] {
  let i = 0
  while (i < tokens.length) {
    const t = tokens[i]
    if (t === '$' || t === '>' || /^PS[^>]*>$/i.test(t) || t.toLowerCase() === 'sudo') {
      i++
      continue
    }
    break
  }
  return tokens.slice(i)
}

function commandName(token: string): string {
  return token.replace(/^.*[\\/]/, '').toLowerCase()
}

// ---------------- curl ----------------

const curlShortValue = new Set('XHdFubAemxTocEUKwUCDYyzr'.split(''))
const curlShortBool = new Set('sSLkIGvfiONgJq012346#'.split(''))

const curlLongValue = new Set([
  '--request', '--header', '--data', '--data-raw', '--data-binary', '--data-ascii',
  '--data-urlencode', '--form', '--form-string', '--user', '--cookie', '--user-agent',
  '--referer', '--max-time', '--connect-timeout', '--proxy', '--url', '--upload-file',
  '--json', '--output', '--cookie-jar', '--cert', '--key', '--cacert', '--capath',
  '--resolve', '--connect-to', '--retry', '--retry-delay', '--retry-max-time',
  '--limit-rate', '--interface', '--dns-servers', '--unix-socket', '--write-out',
  '--config', '--proxy-user', '--proxy-header', '--max-redirs', '--expect100-timeout',
  '--keepalive-time', '--local-port', '--stderr', '--trace', '--trace-ascii',
  '--output-dir', '--max-filesize', '--oauth2-bearer', '--aws-sigv4', '--netrc-file',
  '--ciphers', '--tls-max', '--cert-type', '--key-type', '--pass', '--pinnedpubkey',
  '--proto', '--proto-redir', '--range', '--request-target', '--variable',
  '--expand-data', '--expand-url', '--url-query', '--write-out', '--etag-save',
  '--etag-compare', '--create-file-mode', '--happy-eyeballs-timeout-ms'
])

function parseCurl(tokens: string[]): ParsedRequest {
  const headers = createHeaderStore()
  const acc = createBodyAcc()
  const warnings: string[] = []
  const positionals: string[] = []
  const options: ParsedRequest['options'] = {}

  let urlFromOpt = ''
  let method = ''
  let explicitMethod = false
  let useGet = false
  let headOnly = false
  let uploadFile = ''
  let jsonFlag = false
  let proxy = ''

  const applyUser = (val: string) => {
    const idx = val.indexOf(':')
    const user = idx >= 0 ? val.slice(0, idx) : val
    const pass = idx >= 0 ? val.slice(idx + 1) : ''
    applyBasicAuth(headers, user, pass)
  }

  const applyCookie = (val: string) => {
    if (!val.includes('=')) {
      warnings.push(`暂不支持读取 cookie 文件（-b ${val}），已忽略`)
      return
    }
    const prev = headers.get('Cookie')
    headers.set('Cookie', prev ? `${prev}; ${val}` : val)
  }

  const applyLong = (name: string, val: string | undefined, attached: boolean) => {
    if (curlLongValue.has(name) && val === undefined) {
      throw new ParseError(`选项 ${name} 缺少参数`)
    }
    switch (name) {
      case '--url': urlFromOpt = val!; break
      case '--request': method = val!.toUpperCase(); explicitMethod = true; break
      case '--header': headers.add(val!); break
      case '--data':
      case '--data-ascii':
        if (val!.startsWith('@')) {
          warnings.push(`暂不支持从文件读取请求体（${name} ${val}），已忽略该数据`)
        } else {
          acc.dataParts.push(val!)
        }
        break
      case '--data-raw':
        acc.dataParts.push(val!)
        break
      case '--data-binary':
        if (val!.startsWith('@')) {
          const p = val!.slice(1)
          if (!p || p === '-') warnings.push('暂不支持从标准输入读取请求体（--data-binary @-）')
          else acc.dataFromFile = p
        } else {
          acc.dataParts.push(val!)
        }
        break
      case '--data-urlencode': {
        const piece = dataUrlEncodePiece(val!, warnings)
        if (piece !== null) acc.dataParts.push(piece)
        break
      }
      case '--form':
      case '--form-string': {
        const field = parseMultipartField(val!, name === '--form-string', warnings)
        if (field) acc.multipart.push(field)
        break
      }
      case '--json':
        acc.dataParts.push(val!)
        jsonFlag = true
        break
      case '--get': useGet = true; break
      case '--head': headOnly = true; break
      case '--user': applyUser(val!); break
      case '--cookie': applyCookie(val!); break
      case '--user-agent': headers.set('User-Agent', val!); break
      case '--referer': headers.set('Referer', val!); break
      case '--insecure': options.insecure = true; break
      case '--location':
      case '--location-trusted': options.followRedirects = true; break
      case '--max-time': {
        const ms = parseSeconds(val!)
        if (ms !== undefined) options.timeoutMs = ms
        break
      }
      case '--connect-timeout': {
        const ms = parseSeconds(val!)
        if (ms !== undefined && options.timeoutMs === undefined) options.timeoutMs = ms
        break
      }
      case '--compressed': {
        if (!headers.get('Accept-Encoding')) headers.set('Accept-Encoding', 'gzip, deflate, br')
        break
      }
      case '--proxy': proxy = val!; break
      case '--upload-file': uploadFile = val!; break
      case '--http1.0':
      case '--http1.1': options.httpVersion = '1.1'; break
      case '--http2':
      case '--http2-prior-knowledge': options.httpVersion = '2'; break
      case '--silent':
      case '--show-error':
      case '--verbose':
      case '--fail':
      case '--fail-with-body':
      case '--include':
      case '--globoff':
      case '--raw':
      case '--path-as-is':
      case '--no-keepalive':
      case '--tcp-nodelay':
      case '--tr-encoding':
      case '--no-buffer':
      case '--no-progress-meter':
      case '--progress-bar':
      case '--remote-name':
      case '--remote-name-all':
      case '--remote-header-name':
      case '--create-dirs':
      case '--anyauth':
      case '--basic':
      case '--digest':
      case '--ntlm':
      case '--negotiate':
      case '--no-alpn':
      case '--no-npn':
      case '--tlsv1':
      case '--tlsv1.2':
      case '--tlsv1.3':
      case '--ssl':
      case '--ssl-reqd':
      case '--junk-session-cookies':
        break
      default:
        if (attached || !val) break
        // 已识别的仅忽略参数在 curlLongValue 中，这里不额外处理
        break
    }
  }

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok === '--') {
      positionals.push(...tokens.slice(i + 1))
      break
    }
    if (tok.length > 1 && tok.startsWith('-') && tok !== '-') {
      if (tok.startsWith('--')) {
        const eq = tok.indexOf('=')
        const name = eq >= 0 ? tok.slice(0, eq) : tok
        let val: string | undefined = eq >= 0 ? tok.slice(eq + 1) : undefined
        const attached = eq >= 0
        if (curlLongValue.has(name) && val === undefined) {
          if (i + 1 >= tokens.length) throw new ParseError(`选项 ${name} 缺少参数`)
          val = tokens[++i]
        }
        applyLong(name, val, attached)
        continue
      }

      // 短选项
      const first = tok[1]
      if (tok.length > 2 && curlShortValue.has(first)) {
        const val = tok.slice(2)
        applyShort('-' + first, val)
        continue
      }
      for (let j = 1; j < tok.length; j++) {
        const ch = tok[j]
        if (curlShortValue.has(ch)) {
          // 组合短选项中若出现带值选项，剩余部分即为其值
          let val = tok.slice(j + 1)
          if (!val) {
            if (i + 1 >= tokens.length) throw new ParseError(`选项 -${ch} 缺少参数`)
            val = tokens[++i]
          }
          applyShort('-' + ch, val)
          break
        }
        if (!curlShortBool.has(ch)) {
          warnings.push(`已忽略未知选项 -${ch}`)
          continue
        }
        applyShort('-' + ch, undefined)
      }
      continue
    }
    positionals.push(tok)
  }

  function applyShort(name: string, val: string | undefined) {
    switch (name) {
      case '-X': method = val!.toUpperCase(); explicitMethod = true; break
      case '-H': headers.add(val!); break
      case '-d':
        if (val!.startsWith('@')) warnings.push(`暂不支持从文件读取请求体（-d ${val}），已忽略该数据`)
        else acc.dataParts.push(val!)
        break
      case '-F': {
        const field = parseMultipartField(val!, false, warnings)
        if (field) acc.multipart.push(field)
        break
      }
      case '-u': applyUser(val!); break
      case '-b': applyCookie(val!); break
      case '-A': headers.set('User-Agent', val!); break
      case '-e': headers.set('Referer', val!); break
      case '-m': {
        const ms = parseSeconds(val!)
        if (ms !== undefined) options.timeoutMs = ms
        break
      }
      case '-x': proxy = val!; break
      case '-T': uploadFile = val!; break
      case '-s': case '-S': case '-v': case '-f': case '-i': case '-O': case '-N': case '-g': case '-J': case '-q': case '-0': case '-1': case '-2': case '-3': case '-4': case '-6': case '-#':
        break
      case '-k': options.insecure = true; break
      case '-L': options.followRedirects = true; break
      case '-I': headOnly = true; break
      case '-G': useGet = true; break
      case '-o': case '-c': case '-E': case '-U': case '-K': case '-w': case '-C': case '-D': case '-Y': case '-y': case '-z': case '-r':
        // 这些选项只带值、无需处理
        break
      default:
        warnings.push(`已忽略未知选项 ${name}`)
    }
  }

  const url = ensureScheme(urlFromOpt || positionals[0] || '')
  if (positionals.length > 1) {
    warnings.push(`存在多个 URL，已使用第一个：${positionals[0]}`)
  }

  if (proxy) options.proxy = normalizeProxy(proxy)

  let body: ParsedBody | undefined
  if (useGet && acc.dataParts.length > 0) {
    // -G 把数据放到查询字符串
    const dataString = acc.dataParts.join('&')
    const sep = url.includes('?') ? '&' : '?'
    const finalUrl = url + sep + dataString
    if (!explicitMethod) method = 'GET'
    body = finishBody(headers, { ...acc, dataParts: [] }, { method, url: finalUrl, options, warnings, jsonFlag })
    return {
      method: method || 'GET',
      url: finalUrl,
      headers: headers.headers,
      body,
      options: cleanOptions(options),
      warnings
    }
  }

  body = finishBody(headers, acc, { method, url, options, warnings, jsonFlag })

  let finalMethod = method
  if (!finalMethod) {
    if (headOnly) finalMethod = 'HEAD'
    else if (uploadFile && !acc.dataParts.length && !acc.dataFromFile && !acc.multipart.length) finalMethod = 'PUT'
    else if (acc.dataParts.length || acc.dataFromFile || acc.multipart.length || jsonFlag) finalMethod = 'POST'
    else finalMethod = 'GET'
  }
  if (uploadFile && !body) {
    body = { kind: 'file', filePath: uploadFile }
  }

  if (jsonFlag) {
    if (!headers.get('Content-Type')) headers.set('Content-Type', 'application/json')
    if (!headers.get('Accept')) headers.set('Accept', 'application/json')
  }

  return {
    method: finalMethod,
    url,
    headers: headers.headers,
    body,
    options: cleanOptions(options),
    warnings
  }
}

function cleanOptions(options: ParsedRequest['options']): ParsedRequest['options'] {
  const out: ParsedRequest['options'] = {}
  if (options.insecure) out.insecure = true
  if (options.followRedirects !== undefined) out.followRedirects = options.followRedirects
  if (options.timeoutMs !== undefined) out.timeoutMs = options.timeoutMs
  if (options.httpVersion) out.httpVersion = options.httpVersion
  if (options.proxy) out.proxy = options.proxy
  return out
}

// ---------------- wget ----------------

const wgetValueShort = new Set('UTOoPQtwe'.split(''))
const wgetLongValue = new Set([
  '--header', '--post-data', '--post-file', '--method', '--body-data', '--body-file',
  '--user', '--password', '--http-user', '--http-password', '--user-agent', '--referer',
  '--timeout', '--connect-timeout', '--tries', '--output-document', '--output-file',
  '--directory-prefix', '--load-cookies', '--save-cookies', '--wait', '--quota',
  '--limit-rate', '--ca-certificate', '--certificate', '--private-key', '--max-redirect',
  '--input-file', '--base', '--bind-address', '--dns-timeout', '--read-timeout',
  '--level', '--accept', '--reject', '--domains', '--exclude-domains', '--include-directories',
  '--exclude-directories', '--execute', '--compression', '--secure-protocol', '--ciphers',
  '--ca-directory', '--crl-file', '--pinnedpubkey', '--local-encoding', '--remote-encoding'
])

function parseWget(tokens: string[]): ParsedRequest {
  const headers = createHeaderStore()
  const acc = createBodyAcc()
  const warnings: string[] = []
  const positionals: string[] = []
  const options: ParsedRequest['options'] = {}

  let method = ''
  let explicitMethod = false
  let postDataSeen = false
  let wgetUser: string | null = null
  let wgetPass = ''
  let proxy = ''

  const applyLong = (name: string, val: string | undefined) => {
    if (wgetLongValue.has(name) && val === undefined) {
      throw new ParseError(`选项 ${name} 缺少参数`)
    }
    switch (name) {
      case '--header': headers.add(val!); break
      case '--post-data': acc.dataParts.push(val!); postDataSeen = true; break
      case '--post-file': acc.dataFromFile = val!; postDataSeen = true; break
      case '--body-data': acc.dataParts.push(val!); break
      case '--body-file': acc.dataFromFile = val!; break
      case '--method': method = val!.toUpperCase(); explicitMethod = true; break
      case '--user': case '--http-user': wgetUser = val!; break
      case '--password': case '--http-password': wgetPass = val!; break
      case '--user-agent': headers.set('User-Agent', val!); break
      case '--referer': headers.set('Referer', val!); break
      case '--timeout': {
        const ms = parseSeconds(val!)
        if (ms !== undefined) options.timeoutMs = ms
        break
      }
      case '--connect-timeout': {
        const ms = parseSeconds(val!)
        if (ms !== undefined && options.timeoutMs === undefined) options.timeoutMs = ms
        break
      }
      case '--no-check-certificate': options.insecure = true; break
      case '--load-cookies':
        warnings.push(`暂不支持读取 cookie 文件（--load-cookies ${val}），已忽略`)
        break
      case '--quiet': case '--server-response': case '--no-verbose': case '--verbose':
      case '--continue': case '--recursive': case '--spider': case '--mirror':
      case '--timestamping': case '--keep-session-cookies': case '--content-disposition':
        break
      default:
        break
    }
  }

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok === '--') {
      positionals.push(...tokens.slice(i + 1))
      break
    }
    if (tok.length > 1 && tok.startsWith('-') && tok !== '-') {
      if (tok.startsWith('--')) {
        const eq = tok.indexOf('=')
        const name = eq >= 0 ? tok.slice(0, eq) : tok
        let val: string | undefined = eq >= 0 ? tok.slice(eq + 1) : undefined
        if (wgetLongValue.has(name) && val === undefined) {
          if (i + 1 >= tokens.length) throw new ParseError(`选项 ${name} 缺少参数`)
          val = tokens[++i]
        }
        applyLong(name, val)
        continue
      }
      const first = tok[1]
      if (tok.length > 2 && wgetValueShort.has(first)) {
        applyWgetShort('-' + first, tok.slice(2))
        continue
      }
      for (let j = 1; j < tok.length; j++) {
        const ch = tok[j]
        if (wgetValueShort.has(ch)) {
          let val = tok.slice(j + 1)
          if (!val) {
            if (i + 1 >= tokens.length) throw new ParseError(`选项 -${ch} 缺少参数`)
            val = tokens[++i]
          }
          applyWgetShort('-' + ch, val)
          break
        }
        applyWgetShort('-' + ch, undefined)
      }
      continue
    }
    positionals.push(tok)
  }

  function applyWgetShort(name: string, val: string | undefined) {
    switch (name) {
      case '-U': headers.set('User-Agent', val!); break
      case '-T': {
        const ms = parseSeconds(val!)
        if (ms !== undefined) options.timeoutMs = ms
        break
      }
      case '-O': case '-o': case '-P': case '-Q': case '-t': case '-w': case '-e':
      case '-q': case '-S': case '-v': case '-c': case '-r': case '-N': case '-nv':
        break
      default:
        break
    }
  }

  if (wgetUser !== null) applyBasicAuth(headers, wgetUser, wgetPass)

  const urlRaw = positionals[0]
  if (!urlRaw) throw new ParseError('未找到请求 URL')
  const url = ensureScheme(urlRaw)
  if (positionals.length > 1) {
    warnings.push(`存在多个 URL，已使用第一个：${urlRaw}`)
  }

  if (method && method !== 'POST') postDataSeen = false

  const body = finishBody(headers, acc, { method, url, options, warnings })
  let finalMethod = method
  if (!finalMethod) {
    if (postDataSeen) finalMethod = 'POST'
    else if (acc.dataFromFile) finalMethod = 'POST'
    else if (acc.dataParts.length) finalMethod = 'POST'
    else finalMethod = 'GET'
  }
  if (proxy) options.proxy = normalizeProxy(proxy)

  return {
    method: finalMethod,
    url,
    headers: headers.headers,
    body,
    options: cleanOptions(options),
    warnings
  }
}

export function isCommandInput(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed) return false
  try {
    const tokens = stripPromptTokens(tokenize(trimmed))
    if (tokens.length === 0) return false
    const cmd = commandName(tokens[0])
    return cmd === 'curl' || cmd === 'curl.exe' || cmd === 'wget' || cmd === 'wget.exe'
  } catch {
    return false
  }
}

export function isBareUrl(input: string): boolean {
  return /^https?:\/\/\S+$/i.test(input.trim())
}

export function parseCommand(input: string): ParsedRequest {
  const trimmed = input.trim()
  if (!trimmed) throw new ParseError('请输入 curl / wget 命令或 URL')

  let tokens = tokenize(trimmed)
  tokens = stripPromptTokens(tokens)
  if (tokens.length === 0) throw new ParseError('请输入 curl / wget 命令或 URL')

  const cmd = commandName(tokens[0])
  if (cmd === 'curl' || cmd === 'curl.exe') return parseCurl(tokens)
  if (cmd === 'wget' || cmd === 'wget.exe') return parseWget(tokens)

  if (/^https?:\/\//i.test(tokens[0])) {
    return {
      method: 'GET',
      url: tokens[0],
      headers: [],
      options: {},
      warnings: []
    }
  }

  throw new ParseError(`暂只支持 curl / wget 命令，当前命令为：${tokens[0]}`)
}
