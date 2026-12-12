const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createRanking } = require('../preload/ranking.cjs')
const { parse, permitted, boards } = require('../preload/sources.cjs')

const topic = { title: '<b>热点</b>', url: 'https://s.weibo.com/weibo?q=1' }
const weibo = JSON.stringify({ items: [topic, topic, { ...topic, title: '无效', url: 'javascript:alert(1)' }] })
const examples = {
  weibo,
  douyin: JSON.stringify({ items: [{ title: 'A', url: 'https://www.douyin.com/hot/123' }] }),
  github: '<article class="Box-row"><h2><a href="/x/repo">repo</a></h2><p>A &amp; B</p>1,289 stars today</article>',
  zhihu: JSON.stringify({ data: [{ question: { title: '为什么', url: 'https://www.zhihu.com/question/123' } }] }),
  baidu: '<!--s-data:{"data":{"cards":[{"content":[{"query":"热 & 搜","hotScore":20000}]}]}}-->',
  bili: '{"data":{"trending":{"list":[{"keyword":"热榜","heat_score":31000}]}}}'
}

for (const { id } of boards) {
  test(id + ' 解析榜单并拒绝空响应', () => {
    const result = parse(id, examples[id])
    assert.equal(result.length, 1)
    assert.equal(result[0].rank, 1)
    assert.equal(permitted(id, result[0].url), true)
    assert.throws(() => parse(id, '{}'))
  })
}

test('转义搜索词，保留仓库详情和真实热度', () => {
  assert.equal(new URL(parse('baidu', examples.baidu)[0].url).searchParams.get('wd'), '热 & 搜')
  assert.equal(parse('github', examples.github)[0].detail, 'A & B')
  assert.equal(parse('bili', examples.bili)[0].score, '3.1 万')
  assert.equal(parse('weibo', weibo)[0].title, topic.title)
})

test('拒绝伪装来源和未知请求', async () => {
  for (const url of ['file:///tmp/x', 'https://github.com.evil.com/', 'https://github.com@evil.com/', 'http://github.com/']) {
    assert.equal(permitted('github', url), false)
  }
  await assert.rejects(createRanking(null)('__proto__'), /未知/)
})

test('合并并发，五分钟内复用，刷新失败保留原始时间和离线提示', async () => {
  let time = 1000000
  let calls = 0
  const load = createRanking(null, async () => {
    if (++calls > 1) throw new Error('network')
    return weibo
  }, () => time)
  const [first, second] = await Promise.all([load('weibo'), load('weibo')])
  assert.deepEqual(first, second)
  time += 6500
  assert.deepEqual(await load('weibo'), first)
  assert.equal(calls, 1)
  const stale = await load('weibo', true)
  assert.match(stale.stale, /网络连接失败/)
  assert.equal(stale.at, first.at)
  time += 300000
  assert.ok((await load('weibo')).stale)
  assert.equal(calls, 3)
})

test('无缓存的失败不会生成模拟条目，失效链接无法从离线存储恢复', async () => {
  const load = createRanking({ getItem: () => ({ at: Date.now(), items: [{...topic, id:'weibo', url:'file:///x'}] }) }, async () => '')
  await assert.rejects(load('weibo'), /格式有变/)
})

test('桥接层只打开所属站点且收藏能读回', () => {
  const db = new Map()
  const opened = []
  global.window = { ztools: { dbStorage: { getItem: k => db.get(k), setItem: (k,v) => db.set(k,v) }, shellOpenExternal: url => opened.push(url) } }
  require('../preload/services.cjs')
  const api = window.hotRank
  const item = parse('weibo', weibo)[0]
  api.save([item])
  assert.deepEqual(api.saved(), [item])
  assert.throws(() => api.open({ ...item, url: 'https://github.com' }))
  api.open(item)
  assert.deepEqual(opened, [topic.url])
  delete global.window
})
