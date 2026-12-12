const sources = {
  weibo: ['微博', 'https://newsnow.busiyi.world/api/s?id=weibo', 's.weibo.com', '微博热搜 · NewsNow'],
  baidu: ['百度', 'https://top.baidu.com/board?tab=realtime', 'www.baidu.com', '百度实时热点'],
  zhihu: ['知乎', 'https://www.zhihu.com/api/v4/creators/rank/hot?domain=0&period=hour', 'www.zhihu.com', '知乎小时热门问题'],
  bili: ['B 站', 'https://api.bilibili.com/x/web-interface/wbi/search/square?limit=30', 'search.bilibili.com', '哔哩哔哩热搜'],
  douyin: ['抖音', 'https://newsnow.busiyi.world/api/s?id=douyin', 'www.douyin.com', '抖音热榜 · NewsNow'],
  github: ['GitHub', 'https://github.com/trending', 'github.com', 'GitHub Trending · 今日']
}

const boards = Object.entries(sources).map(([id, [name, , , label]]) => ({ id, name, label }))

function permitted(id, raw) {
  if (!Object.hasOwn(sources, id) || typeof raw !== 'string' || raw.length > 4096) return false
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && u.hostname === sources[id][2]
  } catch {
    return false
  }
}

function github(body) {
  const out = []
  for (const [article] of body.matchAll(/<article\b[^>]*\bBox-row\b[^>]*>[\s\S]*?<\/article>/gi)) {
    const name = article.match(/<h2\b[^>]*>[\s\S]*?href="\/([\w.-]+\/[\w.-]+)"/i)?.[1]
    if (!name) continue
    const stars = article.match(/([\d,]+)\s+stars? today/i)?.[1]
    const about = article.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] || ''
    out.push({
      title: name, url: 'https://github.com/' + name, score: stars && '+' + stars + ' ★',
      detail: about.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim()
    })
  }
  return out
}

function rows(id, body) {
  if (id === 'github') return github(body)
  if (id === 'baidu') {
    const data = JSON.parse(body.match(/<!--s-data:([\s\S]*?)-->/)?.[1] || '{}')
    return data.data.cards.flatMap(c => c.content || []).map(row => ({
      title: row.query || row.word, score: row.hotScore,
      url: 'https://www.baidu.com/s?wd=' + encodeURIComponent(row.query || row.word)
    }))
  }
  const data = JSON.parse(body)
  if (id === 'bili') return data.data.trending.list.map(row => ({
    title: row.show_name || row.keyword, score: row.heat_score,
    url: 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(row.keyword || row.show_name)
  }))
  if (id === 'zhihu') return data.data.map(({ question: q }) => ({
    title: q?.title, url: q?.url
  }))
  return data.items
}

function parse(id, body) {
  let items
  try { items = rows(id, body) } catch { throw new Error('榜单格式有变，请稍后刷新') }
  const unique = new Set()
  const output = []
  for (const row of Array.isArray(items) ? items : []) {
    const title = typeof row?.title === 'string' ? row.title.trim().slice(0, 220) : ''
    if (!title || unique.has(title) || !permitted(id, row.url)) continue
    unique.add(title)
    const score = Number(row.score)
    output.push({
      id, title, url: row.url, rank: output.length + 1,
      detail: String(row.detail || '').slice(0, 300),
      score: score >= 10000 ? (score / 10000).toFixed(1) + ' 万' : String(row.score || '').slice(0, 26)
    })
    if (output.length === 50) break
  }
  if (!output.length) throw new Error('暂时没有可用的榜单数据')
  return output
}

module.exports = { sources, boards, permitted, parse }
