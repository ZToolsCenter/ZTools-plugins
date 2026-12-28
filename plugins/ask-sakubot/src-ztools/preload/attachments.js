const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const labels = { image: '图片', audio: '音频', video: '视频', file: '文件' }
const formats = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4',
  ogg: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
  pdf: 'application/pdf', json: 'application/json', csv: 'text/csv',
  txt: 'text/plain', md: 'text/markdown', log: 'text/plain', xml: 'application/xml',
  yaml: 'application/yaml', yml: 'application/yaml', tsv: 'text/tab-separated-values'
}

function describe(content) {
  if (!Object.hasOwn(labels, content?.type)) return
  const { type } = content
  const url = typeof content.url === 'string' ? content.url.trim() : ''
  const declared = typeof content.mime === 'string' ? content.mime.split(';')[0].trim().toLowerCase() : ''
  let name = typeof content.name === 'string' ? content.name.trim() : ''
  if (!name) {
    try { name = decodeURIComponent(url.split(/[?#]/)[0].split('/').pop()) } catch { /* use fallback */ }
  }
  name = name.split(/[/\\]/).pop().replace(/[<>:"|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/[. ]+$/, '').trim() || labels[type]
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = '_' + name
  const ext = path.extname(name).slice(1).toLowerCase()
  const guessed = Object.hasOwn(formats, ext) ? formats[ext] : ''
  const mime = !declared || declared === 'application/octet-stream' ? guessed : declared
  const media = /^(image|audio|video)\//.exec(mime)
  let kind = type
  if (type === 'file') {
    if (media) kind = media[1]
    else if (mime === 'application/pdf' || ext === 'pdf') kind = 'pdf'
    else if (/^(text\/|application\/(json|xml|yaml))/.test(mime)) kind = 'text'
  }
  if (!ext) {
    const suffix = Object.keys(formats).find(key => formats[key] === mime)
    if (suffix) name += '.' + suffix
  }
  return { kind, label: labels[type], name, mime, url, external: /^https?:\/\//i.test(url) }
}

function resolveSource(profile, url) {
  const prefix = '/api/conversation/files/'
  if (typeof url !== 'string' || /[\x00-\x1f\\]/.test(url)) return
  if (url.startsWith(prefix)) {
    const parts = url.slice(prefix.length).split(/[?#]/)[0].split('/')
    for (const part of parts) {
      let decoded
      try { decoded = decodeURIComponent(part) } catch { return }
      if (!decoded || decoded === '.' || decoded === '..' || /[/\\%\x00-\x1f]/.test(decoded)) return
    }
    return { url: profile.address + url, headers: { Authorization: 'Bearer ' + profile.token } }
  }
  if (!/^https?:\/\//i.test(url)) return
  let external
  try { external = new URL(url) } catch { return }
  if (external.username || external.password) return
  return { url: external.href, headers: {} }
}

class AttachmentError extends Error {}

async function transfer(profile, file, signal, runtime, consume) {
  const source = resolveSource(profile, file.url)
  if (!source) throw new AttachmentError('附件地址无效，请让 SakuBot 重新发送。')
  const controller = new runtime.AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  let timer
  function renew() {
    clearTimeout(timer)
    timer = setTimeout(abort, 45000)
  }
  renew()
  try {
    const response = await runtime.fetch(source.url, {
      headers: source.headers, redirect: source.headers.Authorization ? 'error' : 'follow',
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal
    })
    if ([404, 410].includes(response.status)) throw new AttachmentError('附件不存在或已过期，请重新获取。')
    if (response.status !== 200 || !response.body) throw new AttachmentError('无法获取附件（HTTP ' + response.status + '）。')
    const reader = response.body.getReader()
    async function* chunks() {
      while (true) {
        renew()
        const { done, value } = await reader.read()
        if (done) break
        yield value
      }
    }
    return await consume(chunks(), response.headers)
  } catch (error) {
    if (error instanceof AttachmentError) throw error
    if (signal.aborted) throw new AttachmentError('已取消。')
    if (controller.signal.aborted) throw new AttachmentError('附件加载超时，请重试。')
    if (error.code && ['ENOSPC','EPERM','EACCES','ENOENT','EROFS','EISDIR'].includes(error.code)) {
      throw new AttachmentError('保存失败，请检查目标位置和剩余空间。')
    }
    throw new AttachmentError('附件读取失败，请检查网络或重新获取。')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    abort()
  }
}

async function preview(profile, file, signal, runtime) {
  return transfer(profile, file, signal, runtime, async (chunks, headers) => {
    const limit = (['audio','video'].includes(file.kind) ? 192 : 32) * 1024 * 1024
    const text = file.kind === 'text'
    const tooLarge = new AttachmentError('附件超过预览大小限制，请直接下载。')
    if (!text && Number(headers.get('content-length')) > limit) throw tooLarge
    const parts = []
    let size = 0
    for await (const part of chunks) {
      size += part.byteLength
      if (size > limit) throw tooLarge
      parts.push(part)
      if (text && size > 262144) break
    }
    const received = headers.get('content-type')?.split(';')[0].trim().toLowerCase() || ''
    const type = [received, file.mime].find(m => m.startsWith(file.kind + '/')) || 'application/octet-stream'
    return new runtime.Blob(parts, { type })
  })
}

// Write beside the selected destination so incomplete downloads never replace an existing file.
async function save(profile, file, blob, signal, runtime, progress) {
  const destination = await runtime.ztools.showSaveDialog({
    title: '保存附件', defaultPath: path.join(runtime.ztools.getPath('downloads'), file.name),
    properties: ['showOverwriteConfirmation']
  })
  if (!destination || signal.aborted) return false
  const temp = path.join(path.dirname(destination), '.' + randomUUID() + '.part')
  let handle
  let created = false
  try {
    handle = await fs.open(temp, 'wx', 0o600)
    created = true
    let received = 0
    async function write(chunks, total) {
      for await (const part of chunks) {
        if (signal.aborted) throw new AttachmentError('已取消。')
        await handle.writeFile(part)
        received += part.byteLength
        progress(received, total)
      }
    }
    if (blob) {
      for (let offset = 0; offset < blob.size; offset += 1024 * 1024) {
        const part = await blob.slice(offset, offset + 1024 * 1024).arrayBuffer()
        await write([new Uint8Array(part)], blob.size)
      }
    } else {
      await transfer(profile, file, signal, runtime, (chunks, headers) =>
        write(chunks, Number(headers.get('content-length')) || 0))
    }
    await handle.close()
    handle = undefined
    if (signal.aborted) return false
    await fs.rename(temp, destination)
    created = false
    return true
  } catch (error) {
    if (error instanceof AttachmentError) throw error
    throw new AttachmentError('保存失败，请检查文件权限和剩余空间。')
  } finally {
    await handle?.close().catch(() => {})
    if (created) await fs.unlink(temp).catch(() => {})
  }
}

module.exports = { describe, resolveSource, preview, save }
