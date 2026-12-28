const { Buffer } = require('node:buffer')

// Scope both in-flight requests and cached images to one verified profile.
const caches = new WeakMap()
const maxBytes = 4 * 1024 * 1024

async function download(profile, path, runtime) {
  const controller = new runtime.AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await runtime.fetch(profile.address + path, {
      headers: { Authorization: 'Bearer ' + profile.token, Accept: 'image/*' },
      redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
      cache: 'no-store', signal: controller.signal
    })
    const mime = response.headers.get('content-type')?.split(';')[0].trim()
    if (!response.ok || !/^image\/(png|jpeg|webp|gif|avif)$/i.test(mime)) return ''
    if (Number(response.headers.get('content-length')) > maxBytes) return ''
    const reader = response.body.getReader()
    const chunks = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) return ''
      chunks.push(value)
    }
    return size ? 'data:' + mime + ';base64,' + Buffer.concat(chunks).toString('base64') : ''
  } finally {
    clearTimeout(timeout)
    controller.abort()
  }
}

async function loadAvatar(profile, path, runtime) {
  if (typeof path !== 'string') return ''
  const match = /^\/api\/personas\/([^/]+)\/avatar\/([\w-]+)$/.exec(path)
  if (!match || /[?#\\\s]/.test(path)) return ''
  try {
    const id = decodeURIComponent(match[1])
    if (/[/\\%?#\x00-\x1f]/.test(id) || id === '.' || id === '..') return ''
  } catch { return '' }

  let cache = caches.get(profile)
  if (!cache) {
    cache = new Map()
    caches.set(profile, cache)
  }
  if (!cache.has(path)) {
    if (cache.size >= 16) cache.delete(cache.keys().next().value)
    const task = download(profile, path, runtime).catch(() => '')
    cache.set(path, task)
    task.then(image => { if (!image && cache.get(path) === task) cache.delete(path) })
  }
  return cache.get(path)
}

module.exports = { loadAvatar }
