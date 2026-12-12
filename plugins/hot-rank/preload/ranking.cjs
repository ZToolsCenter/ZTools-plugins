const https = require('node:https')
const { sources, parse, permitted } = require('./sources.cjs')

function request(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        'Accept-Encoding': 'identity'
      },
      signal: AbortSignal.timeout(10000)
    }, response => {
      if (response.statusCode !== 200) {
        response.destroy()
        return reject(new Error('来源暂不可用（' + response.statusCode + '）'))
      }
      const chunks = []
      let bytes = 0
      response.on('data', chunk => {
        bytes += chunk.length
        if (bytes > 2500000) response.destroy(new Error('榜单内容过大'))
        else chunks.push(chunk)
      })
      response.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      response.once('error', reject)
    })
    req.once('error', reject)
  })
}

function createRanking(storage, fetchText = request, now = Date.now) {
  const inflight = new Map()
  const memory = new Map()
  const attempts = new Map()
  async function load(id, refresh = false) {
    if (!Object.hasOwn(sources, id)) throw new Error('未知的榜单')
    if (inflight.has(id)) return inflight.get(id)
    const key = 'board-v1-' + id
    let last = memory.get(key)
    try { last ??= storage?.getItem(key) } catch {}
    if (!last?.items?.length || !Array.isArray(last.items) ||
        !last.items.every(x => x?.id === id && permitted(id, x.url))) last = null
    const age = now() - last?.at
    if (last && age >= 0 && age < (refresh ? 5000 : 300000)) return last
    const read = async () => {
      try {
        if (now() - attempts.get(id) < 3000) throw new Error('请稍等几秒再刷新')
        attempts.set(id, now())
        const body = await fetchText(sources[id][1])
        const result = { items: parse(id, body), at: now() }
        memory.set(key, result)
        try { storage?.setItem(key, result) } catch {}
        return result
      } catch (error) {
        const message = /[\u4e00-\u9fff]/u.test(error.message) ? error.message : '网络连接失败，请检查网络后重试'
        if (last) return { ...last, stale: message }
        throw new Error(message)
      }
    }
    const promise = read().finally(() => inflight.delete(id))
    inflight.set(id, promise)
    return promise
  }
  return load
}
module.exports = { createRanking, request }
