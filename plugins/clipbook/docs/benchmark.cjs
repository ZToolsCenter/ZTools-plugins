// 在生产构建上复测列表开销。只装载本地资源，所有记录和宿主回调均为模拟数据。
// 在 plugins/clipbook 下执行 npm run build，再执行 node docs/benchmark.cjs。
const { chromium } = require('@playwright/test')
const path = require('node:path')
const assert = require('node:assert/strict')

const SEARCH_MS = 80
const CHANGE_MS = 120

async function openClipboard(browser, { pauseClock = false, layout = 'compact', kind = 'text' } = {}) {
  const page = await browser.newPage({ viewport: { width: 800, height: 552 } })
  page.setDefaultTimeout(5000)
  // 只在行为检查的独立页面控制时间，键盘采样使用浏览器原生时钟和动画帧。
  if (pauseClock) {
    const now = Date.now()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 60000)
  }
  const origin = 'https://clipboard.invalid'
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || !/^\/(index\.html|assets\/[\w.-]+\.(css|js))$/.test(url.pathname)) {
      return route.abort()
    }
    return route.fulfill({ path: path.join(__dirname, '../src-ztools/dist', url.pathname) })
  })
  await page.addInitScript(({ layout, kind }) => {
    // 在页面内按 ID 生成原文，避免通过 Playwright 传输整批长代码。宿主类型始终为 text。
    const content = id => {
      if (kind === 'code') {
        const line = `rows${id}.push({ record: ${id}, offset: rows${id}.length, enabled: true })\n`
        return `const rows${id} = []\n${line.repeat(318)}export default rows${id}`
      }
      if (kind === 'link') {
        const query = id % 2 ? 'abcdefghij'.repeat(120) : 'clipboard'
        return `https://docs-${id}.example.org/records/${id}?q=${query}&view=split#row-${id}`
      }
      return id === 999 ? 'abcdef' : `示例文本 ${id}`
    }
    const text = id => ({ id, type: 'text', timestamp: Date.now(), content: content(id), appName: '示例应用' })
    const records = Array.from({ length: 1000 }, (_, id) => text(id))
    const model = window.model = { queries: [], content, prepend: id => records.unshift(text(id)) }
    window.clipbookActionPreferences = { read: () => ({ enter: 'paste', doubleClick: 'paste' }) }
    window.clipbookViewPreferences = { read: () => ({ layout }) }
    window.ztools = {
      getAppVersion: () => '3.0.2',
      db: { promises: { get: async () => ({ favorites: [text(1), text(2), text(3)] }) } },
      setSubInput: cb => { model.search = cb }, subInputFocus() {}, onPluginEnter() {}, onPluginOut() {},
      clipboard: {
        onChange: cb => { model.change = cb },
        async getHistory(page, size, keyword, options) {
          model.queries.push([page, keyword])
          if (options?.type === 'file') {
            const files = Array.from({ length: 500 }, (_, i) => ({ name: `${i}.pdf`, exists: true }))
            return { total: 1, items: [{ id: 'group', type: 'file', timestamp: Date.now(), files }] }
          }
          const matches = keyword ? records.filter(item => item.content.includes(keyword)) : records
          return { items: matches.slice((page - 1) * size, page * size), total: matches.length }
        }
      }
    }
  }, { layout, kind })
  await page.goto(`${origin}/index.html`)
  await page.locator('.clipboard-item.active').waitFor()
  return page
}

// 基线与性能跟踪共用同一分页路径。此函数在浏览器页面内执行。
async function loadRows(size) {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  const list = document.querySelector('.clipboard-list')
  const deadline = performance.now() + 15000
  while (list.querySelectorAll('.clipboard-item').length < size) {
    list.scrollTop = list.scrollHeight
    list.dispatchEvent(new Event('scroll'))
    await frame()
    if (model.queries.length > 50 || performance.now() > deadline) throw new Error('分页超出样本范围或等待超时')
  }
  list.scrollTop = 0
  await frame()
}

async function measureKeyboard(page) {
  const rows = []
  for (const size of [20, 200, 1000]) {
    await page.evaluate(loadRows, size)
    rows.push(await page.evaluate(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      const list = document.querySelector('.clipboard-list')
      const records = list.querySelectorAll('.clipboard-item')
      const durations = []
      for (let i = 0; i < 50; i++) {
        await frame()
        const key = i % 2 ? 'ArrowUp' : 'ArrowDown'
        const event = new KeyboardEvent('keydown', { key, cancelable: true })
        const start = performance.now()
        window.dispatchEvent(event)
        await Promise.resolve() // 等待本轮 Vue DOM 更新，不含布局、绘制或宿主通信。
        const elapsed = performance.now() - start
        if (!records[1 - i % 2].classList.contains('active') || records[i % 2].classList.contains('active')) {
          throw new Error('活动行未按期更新')
        }
        if (i >= 10) durations.push(elapsed)
      }
      durations.sort((a, b) => a - b)
      const percentile = p => durations[Math.ceil(durations.length * p) - 1].toFixed(2)
      return {
        rows: records.length, elements: list.querySelectorAll('*').length,
        p50_ms: percentile(0.5), p95_ms: percentile(0.95)
      }
    }))
    assert.equal(rows.at(-1).rows, size)
  }
  console.log('紧凑列表：方向键分发至 Vue DOM 更新（各预热 10 次、采样 40 次）')
  console.table(rows)
}

async function checkEvents(page) {
  const list = page.getByRole('listbox')
  const rows = list.getByRole('option')
  const first = rows.first().locator('.content-text')
  const takeQueries = () => page.evaluate(() => model.queries.splice(0))
  const search = text => page.evaluate(text => model.search({ text }), text)
  const selection = () => list.evaluate(el => {
    const id = row => Number(row.querySelector('.content-text').dataset.textId)
    return {
      selected: Array.from(el.querySelectorAll('[aria-selected="true"]'), id),
      order: Array.from(el.querySelectorAll('.selection-order'), span => Number(span.textContent)),
      active: id(el.querySelector('.clipboard-item.active')),
      scrollTop: el.scrollTop
    }
  })

  // 逐次推进时间，检查末次事件前的旧定时器已取消，到期后再观察一个完整窗口。
  async function burst(label, count, emit, delay, expected) {
    for (let i = 0; i < count; i++) {
      if (i) await page.clock.runFor(20)
      await emit(i)
    }
    await page.clock.runFor(delay - 1)
    assert.deepEqual(await takeQueries(), [], `${label}：提前查询`)
    await page.clock.runFor(1)
    const queries = await takeQueries()
    assert.deepEqual(queries, expected, `${label}：查询次数、页码或关键词不符`)
    await page.clock.runFor(delay)
    assert.deepEqual(await takeQueries(), [], `${label}：重复查询`)
    const keyword = queries[0]?.[1]
    console.log(`${label}（${delay} ms）：${count} 次事件，${queries.length} 次查询${keyword ? `，关键词 ${keyword}` : ''}`)
  }

  assert.deepEqual(await takeQueries(), [[1, undefined]], '首屏查询')
  const terms = ['a', 'ab', 'abc', 'abcd', 'abcde', 'abcdef']
  await burst('连续搜索', terms.length, i => search(terms[i]), SEARCH_MS, [[1, terms.at(-1)]])
  assert.equal(await rows.count(), 1)
  assert.equal(await first.textContent(), terms.at(-1))

  // 搜索中不会自动刷新。单独核对清空时立即发出的查询，避免混入通知统计。
  await search('')
  assert.deepEqual(await takeQueries(), [[1, undefined]], '清空搜索')
  assert.equal(await rows.count(), 20)
  const idle = { selected: [0], order: [], active: 0, scrollTop: 0 }
  assert.deepEqual(await selection(), idle)
  const notify = () => page.evaluate(() => model.change())
  await page.evaluate(() => model.prepend(-1))
  await burst('顶部空闲通知', 5, notify, CHANGE_MS, [[1, undefined]])
  assert.equal(await first.textContent(), '示例文本 -1')
  assert.deepEqual(await selection(), idle)

  await list.evaluate(el => { el.scrollTop = 120 })
  await rows.nth(7).click()
  await rows.nth(6).click({ modifiers: ['Shift'] })
  const rowHeight = await rows.first().evaluate(el => el.getBoundingClientRect().height)
  const before = await selection()
  assert.deepEqual(before, { selected: [5, 6], order: [2, 1], active: 5, scrollTop: 120 })
  await page.evaluate(() => model.prepend(-2))
  await burst('多选滚动通知', 5, notify, CHANGE_MS, [])
  const after = await selection()
  assert.deepEqual(after, before, '通知后选区、顺序、活动行或滚动位置改变')
  const refresh = page.getByRole('button', { name: '有新记录，点击刷新' })
  assert.ok(await refresh.isVisible(), '未提示手动刷新')
  console.log({ before, after })
  await refresh.click()
  assert.deepEqual(await takeQueries(), [[1, undefined]], '手动刷新')
  assert.equal(await first.textContent(), '示例文本 -2')
  const refreshed = await selection()
  assert.deepEqual(refreshed, { ...before, scrollTop: before.scrollTop + rowHeight }, '插入一行后未保留原位置')
  console.log({ refreshed })
}

async function checkPreviewAndFavorites(page) {
  await page.getByRole('button', { name: '文件', exact: true }).click()
  await page.getByRole('button', { name: '预览', exact: true }).click()
  const preview = page.getByRole('dialog', { name: '记录预览' })
  const files = preview.locator('.file-item')
  const collapsed = await files.count()
  assert.equal(collapsed, 5, '折叠文件行数')
  await preview.getByRole('button', { name: '展开全部 500 项' }).click()
  const expanded = await files.count()
  assert.equal(expanded, 500, '展开文件行数')
  await preview.getByRole('button', { name: '关闭预览' }).click()
  await page.getByRole('button', { name: /^收藏/ }).click()
  assert.equal(await page.getByRole('option').count(), 3)
  await page.evaluate(() => model.search({ text: '无此关键词' }))
  await page.clock.runFor(SEARCH_MS)
  console.log({ files: { collapsed, expanded }, unmatchedFavorites: await page.getByRole('option').count() })
}

async function main() {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' })
  try {
    console.log(`Node ${process.version}, Chromium ${browser.version()}`)
    const keyboard = await openClipboard(browser)
    await measureKeyboard(keyboard)
    assert.deepEqual(await keyboard.pageErrors(), [])
    await keyboard.close()
    const events = await openClipboard(browser, { pauseClock: true })
    await checkEvents(events)
    await checkPreviewAndFavorites(events)
    assert.deepEqual(await events.pageErrors(), [])
  } finally {
    await browser.close()
  }
}

module.exports = { openClipboard, loadRows }
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1 })
