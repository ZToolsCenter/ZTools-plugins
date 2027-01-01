// 在 plugins/clipbook 下先 npm run build，再 node docs/benchmark-scroll.cjs。
// DOM 计时与 Chrome 时间线分开跑；两轮都用同一套按键、选区和模拟复制断言。
const assert = require('node:assert/strict')
const { chromium } = require('@playwright/test')
const { openClipboard, loadRows } = require('./benchmark.cjs')

async function move({ layout, kind, trace, fromTask }) {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  const list = document.querySelector('.clipboard-list')
  const rows = list.querySelectorAll('.clipboard-item')
  const split = layout === 'split'
  const height = split ? 52 : 44
  const anchor = 500
  const samples = []
  const writes = []
  window.ztools.clipboard.write = (id, paste) => {
    writes.push({ id, paste })
    return true
  }
  window.ztools.clipboard.writeContent = (payload, paste) => {
    writes.push({ payload, paste })
    return true
  }
  if (rows.length !== 1000 || list.classList.contains('split') !== split || rows[0].offsetHeight !== height) {
    throw new Error(`${layout}：记录数、布局或行高不符`)
  }

  // 在计时窗口外对照样本原文，独立核对预览边界，不调用插件的截断函数。
  function checkPreview(index, fail) {
    const preview = document.querySelector('aside.record-preview')
    const content = model.content(index)
    const label = preview.querySelector('h2').textContent
    if (kind === 'code') {
      const block = preview.querySelector('.code-block.paged')
      const first = content.split('\n', 200).join('\n') + '\n'
      if (label !== '代码' || block?.textContent !== first || block.scrollTop || block.scrollLeft ||
          block.classList.contains('wrap') || preview.querySelector('.code-pages [role="status"]')?.textContent !== '第 1 段') {
        fail('代码首段、换行或滚动位置错误')
      }
      return
    }
    if (kind === 'link') {
      const hostname = new URL(content).hostname
      const expand = preview.querySelector('.expand-btn')
      if (label !== '链接' || preview.querySelector('.domain')?.textContent !== hostname ||
          rows[index].querySelector('.meta-category')?.textContent !== hostname ||
          expand?.getAttribute('aria-expanded') !== (content.length > 1000 ? 'false' : undefined)) {
        fail('链接域名或折叠状态错误')
      }
    }
    if (preview.querySelector('.preview-text')?.textContent !== content.slice(0, 1000)) fail('预览与活动行不一致')
  }

  // 按样本 ID 独立计算期望范围；反向选择时，DOM 中第一项的编号最大。
  function check(index, start) {
    const fail = msg => { throw new Error(`${layout} ${kind}，锚点 ${start}，目标 ${index}：${msg}`) }
    const active = list.querySelectorAll('.clipboard-item.active')
    if (active.length !== 1 || active[0] !== rows[index]) fail('活动行错误')
    const rect = active[0].getBoundingClientRect()
    const box = list.getBoundingClientRect()
    if (rect.height !== height || rect.top < box.top || rect.bottom > box.bottom) fail('活动行未完整显示')
    if (split) checkPreview(index, fail)
    const selected = list.querySelectorAll('[aria-selected="true"]')
    if (selected.length !== Math.abs(index - start) + 1) fail('选区长度错误')
    selected.forEach((row, i) => {
      const id = Math.min(index, start) + i
      const order = selected.length > 1 ? String(Math.abs(id - start) + 1) : undefined
      if (row.querySelector('.content-text').dataset.textId !== String(id) ||
          !row.querySelector('.selection-checkbox').checked || row.querySelector('.selection-order')?.textContent !== order) {
        fail(`记录 ${id} 的选区或编号错误`)
      }
    })
  }

  rows[anchor].scrollIntoView({ block: 'center' })
  rows[anchor].click()
  await frame()
  await frame()
  check(anchor, anchor)
  let index = anchor
  let lastKey
  let scrolledAt
  list.addEventListener('scroll', () => { scrolledAt = performance.now() })
  // 每段前 20 键用于预热及换向时穿过视口，后 40 键必须逐键越界且滚动整行。
  for (const [group, direction, shiftKey] of [
    ['↓', 1, false], ['↑', -1, false], ['Shift+↓ 扩选', 1, true],
    ['Shift+↑ 收缩', -1, true], ['Shift+↑ 反向', -1, true]
  ]) {
    for (let i = 0; i < 60; i++) {
      // 仅归因对照另起任务；基准仍从上一帧回调的微任务直接发键。
      if (fromTask) await new Promise(resolve => setTimeout(resolve, 0))
      index += direction
      const sample = i >= 20
      const top = list.scrollTop
      const box = list.getBoundingClientRect()
      const next = rows[index].getBoundingClientRect()
      if (sample && (direction > 0 ? next.bottom <= box.bottom : next.top >= box.top)) {
        throw new Error(`${layout} ${group}：记录 ${index} 未越过视口`)
      }
      const key = direction > 0 ? 'ArrowDown' : 'ArrowUp'
      const event = new KeyboardEvent('keydown', { key, shiftKey, cancelable: true, repeat: key === lastKey })
      lastKey = key
      scrolledAt = undefined
      if (trace && sample) performance.mark('scroll-start')
      const start = performance.now()
      window.dispatchEvent(event)
      await Promise.resolve()
      const dom = performance.now() - start
      if (trace && sample) performance.mark('scroll-dom')
      if (!event.defaultPrevented || !rows[index].classList.contains('active')) throw new Error(`未更新活动行 ${index}`)

      // 排在 useSelection 的零延时滚动回调之后，再等浏览器派发 scroll。
      // 计时结束前不读取几何属性，避免测试自身强制布局。
      await new Promise(resolve => setTimeout(resolve, 0))
      await frame()
      if (trace && sample) performance.mark('scroll-end')
      check(index, shiftKey ? anchor : index)
      if (!sample) continue
      if (scrolledAt === undefined || list.scrollTop - top !== direction * height) {
        throw new Error(`${layout} ${group}：记录 ${index} 未按预期滚动`)
      }
      samples.push({ group, dom, scroll: scrolledAt - start })
    }
    if (shiftKey && index !== anchor) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, cancelable: true }))
      await frame()
      check(index, anchor)
    }
  }
  // 多行代码自身也含换行；整串比较可同时检查顺序、分隔符和预览以外的内容。
  if (writes.length !== 2) throw new Error(`${layout} ${kind}：复制次数错误`)
  for (const [i, step] of [1, -1].entries()) {
    const { payload, paste } = writes[i]
    const expected = Array.from({ length: 61 }, (_, j) => model.content(anchor + step * j)).join('\n')
    if (payload?.type !== 'text' || payload.content !== expected || paste !== false) {
      throw new Error(`${layout} ${kind}：第 ${i + 1} 次 Ctrl+C 的内容、顺序或粘贴标志错误`)
    }
  }
  return { samples, pages: model.queries.map(([page]) => page), viewport: list.clientHeight }
}

// 栈定位和计时共用同一套窗口；只保留标记所在渲染器主线程的事件。
function traceWindows(events, count) {
  const marks = name => events.filter(e => e.name === name).sort((a, b) => a.ts - b.ts)
  const starts = marks('scroll-start')
  const dom = marks('scroll-dom')
  const ends = marks('scroll-end')
  for (const list of [starts, dom, ends]) assert.equal(list.length, count, '时间线标记缺失')
  const { pid, tid } = starts[0]
  const thread = events.filter(e => e.pid === pid && e.tid === tid).sort((a, b) => a.ts - b.ts)
  return starts.map(({ ts }, i) => {
    const end = ends[i].ts
    assert.ok(ts < dom[i].ts && dom[i].ts < end && (!i || ends[i - 1].ts < ts), '时间线窗口重叠或乱序')
    const entries = thread.filter(e => e.ts >= ts && e.ts < end)
    const styles = entries.filter(e => e.ph === 'X' && e.name === 'UpdateLayoutTree')
    assert.ok(styles.length, '未捕获样式更新')
    const layouts = entries.filter(e => e.ph === 'X' && e.name === 'Layout')
    return { entries, styles, layouts, domAt: dom[i].ts }
  })
}

// 仅累计事件时长（µs），不把等待定时器或下一帧算作布局。两段分位数分别计算。
function layoutCosts({ layouts, styles, domAt }) {
  const ms = entries => entries.reduce((sum, e) => sum + e.dur, 0) / 1000
  const before = layouts.filter(e => e.ts < domAt)
  const after = layouts.filter(e => e.ts >= domAt)
  return {
    layout: ms(layouts), style: ms(styles), before: ms(before), after: ms(after),
    count: layouts.length, inDom: before.length
  }
}

async function collect(browser, layout, { kind = 'text', trace = false, stacks = false, prepare, fromTask } = {}) {
  const page = await openClipboard(browser, { layout, kind })
  await page.evaluate(loadRows, 1000)
  if (prepare) await page.evaluate(prepare)
  const events = []
  let cdp
  if (trace) {
    cdp = await page.context().newCDPSession(page)
    cdp.on('Tracing.dataCollected', e => events.push(...e.value))
    const categories = ['-*', 'blink.user_timing', 'devtools.timeline']
    if (stacks) categories.push('blink', 'disabled-by-default-devtools.timeline.stack',
      'disabled-by-default-devtools.timeline.invalidationTracking')
    await cdp.send('Tracing.start', { categories: categories.join(',') })
  }
  const { samples, pages, viewport } = await page.evaluate(move, { layout, kind, trace, fromTask })
  if (trace) {
    const complete = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve))
    await cdp.send('Tracing.end')
    await complete
  }
  assert.deepEqual(await page.pageErrors(), [])
  await page.close()
  assert.deepEqual(pages, Array.from({ length: 50 }, (_, i) => i + 1), '分页重复或遗漏')
  assert.equal(samples.length, 200)
  console.log(`${layout} ${kind}，列表高 ${viewport}px，300 键可见性与选区${layout === 'split' ? '、预览' : ''}、50 页查询、正反向复制通过`)
  const windows = trace && traceWindows(events, samples.length)
  const groups = Map.groupBy(samples.map((s, i) => trace ? { group: s.group, ...windows[i] } : s), s => s.group)
  for (const rows of groups.values()) assert.equal(rows.length, 40)
  return groups
}

async function measure(browser, layout, kind, trace) {
  const groups = await collect(browser, layout, { kind, trace })
  return Array.from(groups, ([group, samples]) => {
    const rows = trace ? samples.map(layoutCosts) : samples
    if (trace && layout === 'split' && group.startsWith('Shift+')) {
      rows.forEach((row, i) => assert.equal(row.count, 1, `分栏 ${kind} ${group} 第 ${i + 1} 个样本应只布局一次`))
    }
    const pct = (name, p) => rows.map(row => row[name]).sort((a, b) => a - b)[Math.ceil(p * rows.length) - 1].toFixed(3)
    const sum = name => rows.reduce((total, row) => total + row[name], 0)
    return trace ? {
      layout, kind, group, layout50: pct('layout', 0.5), layout95: pct('layout', 0.95),
      before95: pct('before', 0.95), after95: pct('after', 0.95), style95: pct('style', 0.95),
      layouts: sum('count'), inDom: sum('inDom'), totalMs: sum('layout').toFixed(3)
    } : {
      layout, kind, group, dom50: pct('dom', 0.5), dom95: pct('dom', 0.95), scroll95: pct('scroll', 0.95)
    }
  })
}

async function main() {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' })
  try {
    console.log(`Node ${process.version}, Chromium ${browser.version()}，800 × 552，短文本、长代码、链接各 1,000 条`)
    for (const trace of [false, true]) {
      console.log(trace ? '时间线：每键布局与样式耗时（ms），before/after 按 DOM 更新标记分段；每 40 键布局次数、其中 DOM 更新内次数及布局总耗时' : '按键至 DOM 更新和 scroll 事件（ms）')
      const results = await measure(browser, 'compact', 'text', trace)
      for (const kind of ['text', 'code', 'link']) results.push(...await measure(browser, 'split', kind, trace))
      console.table(results)
    }
  } finally {
    await browser.close()
  }
}

module.exports = { collect }
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1 })
