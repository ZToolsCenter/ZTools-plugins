'use strict'

const maxPageBytes = 256 * 1024
const maxIconBytes = 256 * 1024
const iconMime = /^image\/(?:png|apng|webp|avif|gif|jpeg|svg\+xml|icon|ico|x-ico|x-icon|vnd\.microsoft\.icon|bmp)$/i

function httpUrl(value, base) {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value, base)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch {}
  return null
}

async function readChunks(response, limit, allowPrefix = false) {
  const reader = response.body.getReader()
  const chunks = []
  let remaining = limit
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return chunks
      if (value.length > remaining && !allowPrefix) throw new Error('资源大小超过限制')
      const chunk = value.subarray(0, remaining)
      chunks.push(chunk)
      remaining -= chunk.length
      if (allowPrefix && remaining === 0) return chunks
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function request(url, signal, accept) {
  return fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
    credentials: 'omit', referrerPolicy: 'no-referrer', headers: { Accept: accept },
  })
}

async function discoverIcons(target, signal) {
  const response = await request(target, signal, 'text/html,application/xhtml+xml;q=0.9')
  const page = httpUrl(response.url) ?? target
  const type = response.headers.get('content-type') ?? ''
  if (!response.ok || !response.body || type && !/^(text\/html|application\/xhtml\+xml)\b/i.test(type)) {
    void response.body?.cancel().catch(() => {})
    return { page, icons: [] }
  }

  // Template contents stay inert. Only declared image URLs are used.
  const template = document.createElement('template')
  const chunks = await readChunks(response, maxPageBytes, true)
  template.innerHTML = Buffer.concat(chunks).toString('utf8')
  const base = httpUrl(template.content.querySelector('base[href]')?.getAttribute('href'), page) ?? page
  const icons = []
  for (const link of template.content.querySelectorAll('link[rel][href]')) {
    const rel = link.getAttribute('rel').toLowerCase().split(/\s+/)
    if (!rel.some(value => ['icon', 'apple-touch-icon', 'apple-touch-icon-precomposed'].includes(value))) continue
    const href = link.getAttribute('href').trim()
    const embeddedType = /^data:(image\/[^;,]+)[;,]/i.exec(href)?.[1]
    const url = embeddedType && iconMime.test(embeddedType) && href.length <= maxIconBytes
      ? href : httpUrl(href, base)?.href
    if (url) icons.push(url)
  }
  return { page, icons }
}

async function downloadIcon(url, signal) {
  const response = await request(url, signal, 'image/*')
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
  if (!response.ok || !response.body || type && type !== 'application/octet-stream' && !iconMime.test(type)) {
    void response.body?.cancel().catch(() => {})
    return ''
  }

  const chunks = await readChunks(response, maxIconBytes)
  const objectUrl = URL.createObjectURL(new Blob(chunks, { type }))
  try {
    const image = new Image()
    image.src = objectUrl
    await image.decode()
    const ratio = Math.min(1, 64 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

async function getWebsiteIcon(value) {
  const target = httpUrl(value)
  if (!target) return ''
  const signal = AbortSignal.timeout(6500)
  const { page, icons } = await discoverIcons(target, signal).catch(() => ({ page: target, icons: [] }))
  const candidates = new Set([...new Set(icons)].slice(0, 4))
  candidates.add(new URL('/favicon.ico', page).href)
  for (const url of candidates) {
    if (signal.aborted) break
    const icon = await downloadIcon(url, signal).catch(() => '')
    if (icon) return icon
  }
  return ''
}

module.exports = { getWebsiteIcon }
