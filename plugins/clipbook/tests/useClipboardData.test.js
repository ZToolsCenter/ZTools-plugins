import test from 'node:test'
import assert from 'node:assert/strict'
import { nextTick, ref } from 'vue'
import { useClipboardData } from '../src/composables/useClipboardData.js'
import { useSelection } from '../src/composables/useSelection.js'
import { buildClipboardPayload } from '../src/utils/clipboardPayload.js'
import { getTextCategory } from '../src/utils/classifyText.js'
import { TAB_DEFINITIONS } from '../src/constants/index.js'

function setup(t, getHistory, needsMore) {
  const previous = globalThis.window
  globalThis.window = { ztools: { clipboard: { getHistory } } }
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  const tab = ref('text')
  const keyword = ref('')
  const favorites = ref([])
  return { tab, keyword, favorites, ...useClipboardData(tab, keyword, favorites, needsMore) }
}

test('图像保留实际来源、缓存路径、摘要和分辨率，缺少路径时不生成无效 URL', async t => {
  const image = { id: 1, type: 'image', imagePath: '/cache/image.png', resolution: '800 * 600',
    appName: '画图', bundleId: 'paint.exe', preview: '[图片] 12KB' }
  const history = setup(t, () => ({ items: [image, { id: 2, type: 'image', bundleId: 'camera' }], total: 2 }))
  history.tab.value = 'image'
  await history.reload()
  const [record, missing] = history.filteredData.value
  assert.equal(record.appName, '画图')
  assert.equal(record.size, image.resolution)
  assert.equal(record.preview, image.preview)
  assert.equal(record.imagePath, image.imagePath)
  assert.equal(record.content, 'file:///cache/image.png')
  assert.equal(missing.appName, 'camera')
  assert.equal(missing.content, '')
})

test('passes type and keyword before paging and stops at the filtered total', async t => {
  const history = setup(t, async (page, size, keyword, options) => {
    assert.deepEqual([page, size, keyword, options], [1, 20, 'older', { type: 'text' }])
    return { items: [{ type: 'text', content: 'older text' }], total: 1 }
  })
  history.keyword.value = 'older'
  await history.reload()
  assert.equal(history.filteredData.value[0].content, 'older text')
  assert.equal(history.hasMore.value, false)
})

test('skips nonmatching legacy pages and keeps the original page cursor', async t => {
  const calls = []
  const history = setup(t, async page => {
    calls.push(page)
    if (page === 3) return { items: [{ type: 'text', content: 'three days ago' }], total: 41 }
    return { items: Array(20).fill({ type: page === 1 ? 'image' : 'file' }), total: 41 }
  })
  await history.reload()
  await history.loadMore()
  assert.deepEqual(calls, [1, 2, 3])
  assert.equal(history.filteredData.value[0].content, 'three days ago')
  assert.equal(history.hasMore.value, false)
})

test('ignores stale append and search results after switching tabs', async t => {
  const pending = []
  const history = setup(t, () => new Promise(resolve => pending.push(resolve)))
  const initial = history.reload()
  pending.shift()({ items: Array(20).fill({ type: 'text' }), total: 40 })
  await initial
  const append = history.loadMore()
  history.keyword.value = 'test'
  const search = history.reload()
  history.tab.value = 'image'
  const image = history.reload()
  pending.shift()({ items: [{ type: 'text' }], total: 40 })
  await append
  assert.equal(history.loading.value, true)
  pending.pop()({ items: [{ type: 'image', id: 'picture' }], total: 1 })
  await image
  pending.shift()({ items: [{ type: 'text' }], total: 1 })
  await search
  assert.deepEqual(history.filteredData.value.map(item => item.id), ['picture'])
  assert.equal(history.hasMore.value, false)
})

const text = (id, content = '普通文本') => ({ id, type: 'text', content })
const pageOfText = page => Array.from({ length: 20 }, (_, i) => text((page - 1) * 20 + i + 1))
const ids = history => history.filteredData.value.map(item => item.id)

test('第一页同步抛错或异步拒绝后，重试沿用分类和关键词，重复点击只发一次，不记录原始错误', async t => {
  const logs = ['error', 'warn', 'log', 'info', 'debug'].map(name => t.mock.method(console, name, () => {}))
  const calls = []
  const history = setup(t, (...args) => {
    calls.push(args)
    if (calls.length === 1) throw new Error('正文及私密关键词')
    if (calls.length === 2) return Promise.reject({ content: '正文', query: args[2] })
    return { items: [text(1, 'const x = 1')], total: 1 }
  })
  history.tab.value = 'code'
  history.keyword.value = '私密关键词'
  await history.reload()
  assert.equal(history.pauseReason.value, 'error')
  assert.equal(history.loading.value, false)
  await history.loadMore()
  assert.equal(calls.length, 1)
  await history.continueSearch()
  assert.equal(history.pauseReason.value, 'error')
  assert.deepEqual(ids(history), [])
  const retry = history.continueSearch()
  assert.equal(history.loading.value, true)
  await Promise.all([retry, history.continueSearch(), history.loadMore()])
  assert.deepEqual(calls, Array(3).fill([1, 20, '私密关键词', { type: 'text' }]))
  assert.deepEqual(ids(history), [1])
  assert.equal(history.pauseReason.value, '')
  for (const log of logs) assert.equal(log.mock.callCount(), 0)
})

test('失败标记、异常页结构或损坏的条目不作为空匹配，也不提交半页数据', async t => {
  const empty = { items: [], total: 0 }
  const invalid = [null, false, undefined, {}, { items: [] }, { items: '正文', total: 0 },
    { ...empty, success: false }, { ...empty, ok: false }, { ...empty, success: true, error: '私密关键词' },
    { ...empty, total: 10 }, { ...empty, total: -1 }, { ...empty, total: NaN }, { ...empty, total: '0' },
    { items: [text(1)], total: 0 }, { items: [text(1), {}], total: 2 }, { items: [null], total: 1 }]
  let result
  const history = setup(t, () => result)
  for (result of invalid) {
    await history.reload()
    assert.equal(history.pauseReason.value, 'error')
    assert.equal(history.unconfirmedEmpty.value, false)
    assert.deepEqual(ids(history), [])
  }
})

test('宿主未确认的空首页允许重读，明确成功的空页和筛选后零命中正常结束', async t => {
  const pages = []
  const history = setup(t, page => {
    pages.push(page)
    if (pages.length === 1) return { items: [], total: 0, page, pageSize: 20 }
    if (pages.length === 2) return { success: true, items: [], total: 0 }
    return { items: [text(1)], total: 1 }
  })
  history.tab.value = 'link'
  await history.reload()
  assert.equal(history.unconfirmedEmpty.value, true)
  assert.equal(history.hasMore.value, false)
  assert.equal(history.pauseReason.value, '')
  await Promise.all([history.continueSearch(), history.continueSearch()])
  assert.equal(history.unconfirmedEmpty.value, false)
  assert.equal(history.pauseReason.value, '')
  await history.reload()
  assert.deepEqual(pages, [1, 1, 1])
  assert.deepEqual(ids(history), [])
  assert.equal(history.unconfirmedEmpty.value, false)
  assert.equal(history.pauseReason.value, '')
})

test('翻页收到空页或失败对象保留旧记录和原页码，刷新失败也不覆盖旧列表', async t => {
  const calls = []
  const history = setup(t, page => {
    calls.push(page)
    if (calls.length === 1) return { items: pageOfText(1), total: 21 }
    if (calls.length === 2) return { items: [], total: 0, page, pageSize: 20 }
    if (calls.length === 5) return { items: [text(21)], total: 21 }
    return { success: false, items: [text(22)], total: 22, error: '私密正文' }
  })
  await history.reload()
  const before = history.filteredData.value
  const first = before[0]
  await history.loadMore()
  assert.equal(history.pauseReason.value, 'error')
  assert.equal(history.unconfirmedEmpty.value, false)
  await history.loadMore()
  await history.continueSearch()
  assert.equal(history.pauseReason.value, 'error')
  await assert.rejects(history.refreshHistory(() => true, 'manual', () => []), /^Error: 历史记录读取失败$/)
  assert.equal(history.filteredData.value, before)
  assert.equal(before.length, 20)
  await history.continueSearch()
  assert.deepEqual(calls, [1, 2, 2, 1, 2])
  assert.equal(history.filteredData.value[0], first)
  assert.deepEqual(ids(history), Array.from({ length: 21 }, (_, i) => i + 1))
  assert.equal(history.pauseReason.value, '')
  assert.equal(history.hasMore.value, false)
})

test('原位刷新只提交完整快照，跨页保护选区和视口末行，后续从新的原始页继续', async t => {
  const calls = []
  let rows = Array.from({ length: 100 }, (_, i) => text(i))
  const history = setup(t, (page, size, keyword, options) => {
    calls.push([page, size, keyword, options.type])
    return { items: rows.slice((page - 1) * size, page * size), total: rows.length }
  })
  history.keyword.value = '普通'
  await history.reload()
  await history.loadMore()
  const before = history.filteredData.value
  rows = [...Array.from({ length: 21 }, (_, i) => text(i + 100)), ...rows]
  const protectedIds = () => [0, 19, 39]
  assert.equal(await history.refreshHistory(() => true, 'auto', protectedIds), false)
  assert.equal(history.filteredData.value, before)
  assert.equal(calls.length, 3)
  const refresh = history.refreshHistory(() => true, 'manual', protectedIds)
  await Promise.resolve()
  assert.equal(history.filteredData.value, before)
  assert.equal(await refresh, true)
  assert.equal(ids(history)[60], 39)
  await history.loadMore()
  assert.deepEqual(calls.slice(3), [1, 2, 3, 4, 5].map(page => [page, 20, '普通', 'text']))
})

test('通知使迟到补页失效，读取失败或操作状态改变时保留原页和记录', async t => {
  let finish
  let fail = false
  const history = setup(t, page => {
    if (fail) throw new Error('读取失败')
    if (page === 2) return new Promise(resolve => { finish = resolve })
    return { items: pageOfText(1), total: 60 }
  })
  await history.reload()
  const before = history.filteredData.value
  const append = history.loadMore()
  history.stopAppending()
  finish({ items: pageOfText(2), total: 60 })
  await append
  assert.equal(before.length, 20)
  assert.equal(history.loadingMore.value, false)
  fail = true
  await assert.rejects(history.refreshHistory(() => true, 'manual', () => []), /读取失败/)
  fail = false
  assert.equal(await history.refreshHistory(() => false, 'auto', () => []), false)
  assert.equal(history.filteredData.value, before)
  assert.equal(history.hasMore.value, true)
})

test('连续输入只在最后一次变化 80 毫秒后查询，旧选区与过期补页立即失效', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  let finishAppend
  const history = setup(t, (page, size, keyword) => {
    calls.push([page, keyword])
    if (page === 2) return new Promise(resolve => { finishAppend = resolve })
    return { items: [text(keyword || '旧记录')], total: keyword ? 1 : 40 }
  })
  await history.reload()
  const writes = []
  const selection = useSelection(history.filteredData, ref(TAB_DEFINITIONS), history.tab,
    rows => writes.push(rows.map(row => row.id)))
  const enter = () => selection.handleKeydown({ key: 'Enter', preventDefault() {} })
  const append = history.loadMore()
  const list = ref({ scrollTop: 120 })
  for (const keyword of ['a', 'ab', 'abc', 'abcd', 'abcde', 'abcdef']) {
    history.keyword.value = keyword
    history.scheduleSearch(list)
    enter()
    t.mock.timers.tick(60)
  }
  assert.equal(list.value.scrollTop, 0)
  assert.equal(selection.selectedCount.value, 0)
  assert.equal(history.loadingMore.value, false)
  finishAppend({ items: [text('过期')], total: 60 })
  await append
  await history.loadMore()
  await history.continueSearch()
  t.mock.timers.tick(19)
  assert.deepEqual(ids(history), [])
  assert.equal(history.loading.value, true)
  assert.equal(history.isSearchScheduled(), true)
  assert.deepEqual(calls, [[1, undefined], [2, undefined]])
  t.mock.timers.tick(1)
  assert.equal(history.isSearchScheduled(), false)
  enter()
  await Promise.resolve()
  await nextTick()
  assert.deepEqual(calls.at(-1), [1, 'abcdef'])
  assert.equal(calls.length, 3)
  assert.deepEqual(ids(history), ['abcdef'])
  assert.equal(history.loading.value, false)
  assert.deepEqual(writes, [])
  enter()
  assert.deepEqual(writes, [['abcdef']])
})

test('新输入等待期间忽略旧请求的失败，取消查询后迟到的结果也不生效', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = []
  const history = setup(t, () => new Promise((resolve, reject) => pending.push({ resolve, reject })))
  const initial = history.reload()
  history.keyword.value = '新词'
  history.scheduleSearch()
  pending[0].reject(new Error('过期'))
  await initial
  assert.equal(history.pauseReason.value, '')
  assert.equal(history.loading.value, true)
  t.mock.timers.tick(80)
  history.cancelQuery()
  pending[1].resolve({ items: [text('离开后返回')], total: 21 })
  await nextTick()
  assert.deepEqual(ids(history), [])
  assert.equal(history.loading.value, false)
  assert.equal(history.hasMore.value, false)
  assert.equal(pending.length, 2)
})

test('清空、切换分类立即从第一页查询，离开时取消待发搜索', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const history = setup(t, (page, size, keyword, options) => {
    calls.push([page, keyword, options.type])
    return { items: [], total: 0 }
  })
  history.keyword.value = '清空前'
  history.scheduleSearch()
  history.keyword.value = ''
  await history.reload()
  history.keyword.value = '图片'
  history.scheduleSearch()
  history.tab.value = 'image'
  await history.reload()
  history.keyword.value = '离开前'
  history.scheduleSearch()
  history.cancelQuery()
  t.mock.timers.tick(500)
  assert.deepEqual(calls, [[1, undefined, 'text'], [1, '图片', 'image']])
  assert.equal(history.isSearchScheduled(), false)
  assert.equal(history.loading.value, false)
})

test('代码搜索给宿主传 text 和关键词，跳过旧宿主混合页，在第 41 条命中', async t => {
  const calls = []
  const history = setup(t, async (...args) => {
    calls.push(args)
    const [page] = args
    if (page === 3) return { items: [text(41, 'def visible(items):')], total: 41 }
    const items = pageOfText(page)
    items[0] = { type: 'file', content: 'const visible = true' }
    items[1] = { type: 'text', preview: 'const visible = true' }
    items[2] = text(3, 'https://example.org/visible')
    return { items, total: 41 }
  })
  history.tab.value = 'code'
  history.keyword.value = 'visible'
  await history.reload()
  assert.deepEqual(calls, [1, 2, 3].map(page => [page, 20, 'visible', { type: 'text' }]))
  assert.deepEqual(ids(history), [41])
  assert.equal(history.hasMore.value, false)
  assert.equal(history.pauseReason.value, '')
})

test('链接查找三页无命中暂停，滚动不会绕过限制，手动继续下一批并保留稀疏命中', async t => {
  const calls = []
  const history = setup(t, async (page, size, keyword, options) => {
    calls.push([page, options])
    const items = pageOfText(page)
    if (page >= 4) items[0].content = `https://example.org/${page}`
    return { type: 'text', total: 121, items: page === 7 ? items.slice(0, 1) : items }
  })
  history.tab.value = 'link'
  await history.reload()
  assert.equal(history.hasMore.value, true)
  assert.equal(history.pauseReason.value, 'limit')
  assert.deepEqual(ids(history), [])
  await history.loadMore()
  assert.equal(calls.length, 3)
  await Promise.all([history.continueSearch(), history.continueSearch(), history.loadMore()])
  assert.deepEqual(ids(history), [61, 81, 101])
  assert.equal(history.pauseReason.value, 'limit')
  await history.loadMore()
  assert.equal(calls.length, 6)
  await history.continueSearch()
  assert.deepEqual(ids(history), [61, 81, 101, 121])
  assert.deepEqual(calls, [1, 2, 3, 4, 5, 6, 7].map(page => [page, { type: 'text' }]))
  assert.equal(history.hasMore.value, false)
  assert.equal(history.pauseReason.value, '')
})

test('命中填满视口就停止补页，下一次滚动从下一原始页开始', async t => {
  const calls = []
  const history = setup(t, async page => {
    calls.push(page)
    const items = pageOfText(page)
    items[0].content = 'SELECT id FROM notes'
    return { items, total: 100 }
  }, count => count < 2)
  history.tab.value = 'code'
  await history.reload()
  assert.deepEqual(calls, [1, 2])
  assert.equal(history.pauseReason.value, '')
  await history.loadMore()
  assert.deepEqual(ids(history), [1, 21, 41])
  assert.deepEqual(calls, [1, 2, 3])
})

test('查询出错不丢已命中记录，阻止自动重试，手动从失败页继续', async t => {
  const calls = []
  const history = setup(t, async page => {
    calls.push(page)
    if (calls.length === 2) throw new Error('暂时不可用')
    return { items: [text(page, 'npm run test')], total: 21 }
  })
  history.tab.value = 'code'
  await history.reload()
  assert.deepEqual(ids(history), [1])
  assert.equal(history.pauseReason.value, 'error')
  await history.loadMore()
  assert.deepEqual(calls, [1, 2])
  await history.continueSearch()
  assert.deepEqual(calls, [1, 2, 2])
  assert.deepEqual(ids(history), [1, 2])
  assert.equal(history.pauseReason.value, '')
  assert.equal(history.hasMore.value, false)
})

test('继续查找时更换关键词和分类，过期的成功、失败响应均不再追加或触发补页', async t => {
  const pending = []
  const history = setup(t, async (page, size, keyword) => {
    if (!keyword && page <= 3) return { items: pageOfText(page), total: 100 }
    return new Promise((resolve, reject) => pending.push({ page, keyword, resolve, reject }))
  })
  history.tab.value = 'code'
  await history.reload()
  const more = history.continueSearch()
  history.keyword.value = 'old'
  const old = history.reload()
  history.keyword.value = 'new'
  const current = history.reload()
  history.tab.value = 'link'
  const link = history.reload()
  assert.deepEqual(pending.map(p => [p.page, p.keyword]), [[4, undefined], [1, 'old'], [1, 'new'], [1, 'new']])
  pending[0].reject(new Error('过期请求'))
  pending[2].resolve({ items: pageOfText(1), total: 100 })
  await Promise.all([more, current])
  assert.equal(history.loading.value, true)
  pending[3].resolve({ items: [text(5, 'https://example.org/new')], total: 1 })
  await link
  pending[1].resolve({ items: [text(6, 'const old = 1')], total: 1 })
  await old
  assert.deepEqual(ids(history), [5])
  assert.equal(history.pauseReason.value, '')
  assert.equal(history.hasMore.value, false)
  assert.equal(pending.length, 4)
})

test('全部和文本不重复、不排除代码与链接；多选及收藏按原文写回，不改变缩进、围栏和换行', async t => {
  const link = ' \tHTTPS://Example.ORG/docs?q=%20#api\r\n'
  const code = '\r\n```js\r\n\tconst message = "' + '长'.repeat(3000) + '"\r\n```\r\n  '
  const items = [text(1), text(2, link), text(3, code), { id: 4, type: 'file' }]
  const calls = []
  const history = setup(t, async (page, size, keyword, options) => {
    calls.push(options)
    return { items, total: 4 }
  })
  history.tab.value = 'all'
  await history.reload()
  assert.deepEqual(ids(history), [1, 2, 3, 4])
  const writes = []
  const selection = useSelection(history.filteredData, ref(TAB_DEFINITIONS), history.tab,
    (rows, paste) => writes.push([buildClipboardPayload(rows), paste]))
  selection.toggleItem(2)
  selection.toggleItem(1)
  await selection.copySelected()
  assert.deepEqual(writes, [[{ type: 'text', content: `普通文本\n${code}\n${link}` }, false]])

  history.tab.value = 'text'
  await history.reload()
  assert.deepEqual(ids(history), [1, 2, 3])
  assert.deepEqual(history.filteredData.value.map(row => getTextCategory(row).kind), ['text', 'link', 'code'])
  history.favorites.value = history.filteredData.value.slice().reverse().map(row => ({ ...row, remark: 'npm run build' }))
  history.tab.value = 'favorite'
  await history.reload()
  assert.deepEqual(calls, [undefined, { type: 'text' }])
  assert.deepEqual(ids(history), [3, 2, 1])
  assert.deepEqual(history.filteredData.value.map(row => getTextCategory(row).kind), ['code', 'link', 'text'])
  assert.deepEqual(buildClipboardPayload([history.filteredData.value[0]]), { type: 'text', content: code })
})

test('仅有摘要时禁止合并写回，原文为空字符串时不使用摘要替代', async t => {
  const history = setup(t, async () => ({ items: [
    { type: 'text', preview: 'https://example.com' },
    { type: 'text', content: '', preview: 'npm run build' }
  ], total: 2 }))
  await history.reload()
  const [summary, empty] = history.filteredData.value
  assert.equal(summary.preview, 'https://example.com')
  assert.equal(getTextCategory(summary).kind, 'text')
  assert.equal(buildClipboardPayload([empty, summary]), null)
  assert.deepEqual(buildClipboardPayload([empty]), { type: 'text', content: '' })
})
