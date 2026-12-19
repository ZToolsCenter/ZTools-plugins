'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const https = require('node:https')

// 与速贴备忘共用文件名和目录版本。只请求四个 npm 单文件，避免解压整套中文字重。
const maple = '@fontsource/maple-mono@5.3.0/files'
const pu = '@fontpkg/alibaba-puhuiti-3-0@0.0.0'
const fonts = [
  [maple, 'maple-mono-latin-400-normal.woff2', '400', 74088, '0f900ecac7020d4251bd5b7c963570d998f3dc1cd195e468f7c9d9902e5556a1'],
  [maple, 'maple-mono-latin-600-normal.woff2', '600', 76368, '3997c6ff4221822bdde7f290b46c5600b01dde436ba90b3969543aa3612ad4cd'],
  [pu, 'AlibabaPuHuiTi-3-55-Regular.ttf', '400', 8532824, 'be33bc8d45ced30fa5c542f6f056565baf85003d4e079522110d76016f8a04e2'],
  [pu, 'AlibabaPuHuiTi-3-75-SemiBold.ttf', '600', 8375164, '463818f16d73e8bca7c4a1478db0304bd0aaaaeb6c689476744d4713aa0bd7dc']
]

/** 宿主版本不同，缺失的路径忽略，绝不回退到工作目录。 */
function hostRoot(host, name) {
  try {
    const value = host.getPath(name)
    return typeof value === 'string' && path.isAbsolute(value) ? value : ''
  } catch { return '' }
}

/** 核对固定版本摘要，拒绝截断文件和错误页。 */
function valid(bytes, spec) {
  return bytes.length === spec[3] && createHash('sha256').update(bytes).digest('hex') === spec[4]
}

/** 缓存未命中或损坏时返回空，允许尝试旧目录与下载源。 */
async function readFont(file, spec) {
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size !== spec[3]) return null
    const bytes = await fs.readFile(file)
    return valid(bytes, spec) ? bytes : null
  } catch { return null }
}

/** 以已知文件大小限制响应，超时或摘要不符时让调用方切换 npm 镜像。 */
function download(base, spec) {
  return new Promise((resolve, reject) => {
    const url = `${base}/${spec[0]}/${spec[1]}`
    const request = https.get(url, { signal: AbortSignal.timeout(25000) }, (response) => {
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error(`HTTP ${response.statusCode}`))
        return
      }
      let length = 0
      const chunks = []
      response.on('error', reject)
      response.on('data', chunk => {
        length += chunk.length
        if (length > spec[3]) response.destroy(new Error('字体文件超出预期大小'))
        else chunks.push(chunk)
      })
      response.on('end', () => {
        const bytes = Buffer.concat(chunks)
        if (valid(bytes, spec)) resolve(bytes)
        else reject(new Error('字体文件校验失败'))
      })
    })
    request.on('error', reject)
  })
}

/** 在获得共享锁后复查缓存。旧版文件优先硬链接，跨卷时复制，保留旧路径可用。 */
async function ensureOne(dir, legacy, spec) {
  const file = path.join(dir, spec[1])
  let bytes = await readFont(file, spec)
  if (bytes) return bytes
  const temp = `${file}.${randomUUID()}.part`
  try {
    for (const root of legacy) {
      const old = path.join(root, 'snap-memo-fonts', spec[1])
      bytes = await readFont(old, spec)
      if (!bytes) continue
      try { await fs.link(old, temp) } catch { await fs.writeFile(temp, bytes, { flag: 'wx' }) }
      await fs.rename(temp, file)
      return bytes
    }
    for (const base of ['https://cdn.jsdelivr.net/npm', 'https://unpkg.com']) {
      try { bytes = await download(base, spec); break } catch { /* 尝试下一源 */ }
    }
    if (!bytes) return null
    await fs.writeFile(temp, bytes, { flag: 'wx' })
    await fs.rename(temp, file)
    return bytes
  } finally { await fs.unlink(temp).catch(() => {}) }
}

/** 一批字体共用一个跨进程锁，另一插件只读已完成文件。崩溃遗留锁超过五分钟才回收。 */
async function loadUiFonts(host) {
  const roots = [...new Set(['userData', 'pluginData'].map(name => hostRoot(host, name)).filter(Boolean))]
  if (!roots.length) return []
  const dir = path.join(roots[0], 'ztools-shared', 'fonts', 'v1')
  const lock = path.join(dir, 'download.lock')
  await fs.mkdir(dir, { recursive: true })
  const until = Date.now() + 60000
  let owner
  while (!owner && Date.now() < until) {
    try { owner = await fs.open(lock, 'wx') } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const stat = await fs.stat(lock).catch(() => null)
      if (stat && Date.now() - stat.mtimeMs > 300000) await fs.unlink(lock).catch(() => {})
      else await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  try {
    const results = await Promise.allSettled(fonts.map(async spec => {
      const bytes = owner ? await ensureOne(dir, roots, spec) : await readFont(path.join(dir, spec[1]), spec)
      if (!bytes) return null
      const data = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      return { family: spec[0] === maple ? 'Maple Mono' : 'Alibaba PuHuiTi 3.0', weight: spec[2], data }
    }))
    return results.flatMap(item => item.status === 'fulfilled' && item.value ? [item.value] : [])
  } finally {
    if (owner) {
      await owner.close()
      await fs.unlink(lock).catch(() => {})
    }
  }
}

module.exports = { loadUiFonts }
