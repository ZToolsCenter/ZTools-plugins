// 在 plugins/clipbook 执行 npm run build 后单独运行。跟踪和精确计数各跑一轮，不输出基线分位数。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { SourceMap } = require('node:module')
const { chromium } = require('@playwright/test')
const { openClipboard, loadRows } = require('./benchmark.cjs')

const TRACE_KEYS = 120
const COUNT_KEYS = 40

// 使用生产包的隐藏源码映射还原压缩函数名。映射仅在内存中生成，页面始终加载 dist。
async function loadSymbols() {
  const { build } = await import('vite')
  const { output } = await build({ logLevel: 'error', build: { write: false, sourcemap: 'hidden' } })
  const { code, fileName, map } = output.find(chunk => chunk.isEntry)
  assert.ok(code === fs.readFileSync(`src-ztools/dist/${fileName}`, 'utf8'), '生产包与源码映射不匹配，请重新构建')
  const positions = new SourceMap(map)
  const sources = new Map(map.sources.map((file, i) => [file, map.sourcesContent[i].split('\n')]))
  function location(line, column) {
    const { originalSource, originalLine } = positions.findEntry(line, column)
    const text = sources.get(originalSource)?.[originalLine]?.trim() || ''
    return { originalSource, originalLine, text }
  }
  function symbol(line, column) {
    const { originalSource, text } = location(line, column)
    if (originalSource?.endsWith('/ClipboardList.vue') && text.startsWith('v-for=')) return 'ClipboardList v-for'
    if (originalSource?.endsWith('/reactivity.esm-bundler.js') && text.startsWith('has(key)')) return 'Set.has'
    return text.match(/^(?:function|const) (\w+)/)?.[1]
  }
  return {
    fileName, location,
    frame: f => f.url.endsWith(fileName) && symbol(f.lineNumber, f.columnNumber),
    offset(start) {
      const lines = code.slice(0, start).split('\n')
      return symbol(lines.length - 1, lines.at(-1).length)
    }
  }
}

async function move({ count, mode }) {
  const list = document.querySelector('.clipboard-list')
  const rows = list.querySelectorAll('.clipboard-item')
  if (rows.length !== 1000) throw new Error('未加载 1,000 行')
  const queries = model.queries.length
  const changes = {}
  const observer = new MutationObserver(() => {})
  if (mode === 'count') observer.observe(list, { subtree: true, attributes: true, childList: true })
  for (let i = 0; i < count; i++) {
    await new Promise(resolve => requestAnimationFrame(resolve))
    const key = i % 2 ? 'ArrowUp' : 'ArrowDown'
    const event = new KeyboardEvent('keydown', { key, cancelable: true })
    if (mode === 'trace') performance.mark('key-start')
    window.dispatchEvent(event)
    if (mode === 'trace') performance.mark('key-return')
    await Promise.resolve()
    if (mode === 'trace') performance.mark('key-end')
    if (!rows[1 - i % 2].classList.contains('active') || rows[i % 2].classList.contains('active')) {
      throw new Error('活动行未按期更新')
    }
    if (mode === 'count') {
      // Vue 在前一微任务中更新 DOM，此时观察器的回调尚未执行。
      const records = observer.takeRecords()
      const changed = new Set(records.map(r => r.target.closest('.clipboard-item')))
      const signature = `${changed.size} 行：${records.map(r => r.attributeName || r.type).sort().join(', ')}`
      changes[signature] = (changes[signature] || 0) + 1
    }
  }
  observer.disconnect()
  if (model.queries.length !== queries) throw new Error('按键期间发生了额外查询')
  return changes
}

function summarize(events, profile, coverage, symbols) {
  const marks = name => events.filter(e => e.name === name).map(e => e.ts).sort((a, b) => a - b)
  const starts = marks('key-start')
  const returns = marks('key-return')
  const ends = marks('key-end')
  for (const times of [starts, returns, ends]) assert.equal(times.length, TRACE_KEYS)
  assert.ok(starts.every((t, i) => t <= returns[i] && returns[i] <= ends[i] && (!i || ends[i - 1] < t)), '按键标记顺序异常')
  const totalMs = (from, to) => from.reduce((sum, time, i) => sum + to[i] - time, 0) / 1000
  const inKey = time => starts.some((start, i) => start <= time && time < ends[i])
  console.log(`${TRACE_KEYS} 次跟踪合计（ms）`, { 同步分发: totalMs(starts, returns), 返回至DOM更新: totalMs(returns, ends) })
  console.log('窗口内事件数', Object.fromEntries(['TimerFire', 'UpdateLayoutTree', 'Layout', 'Paint'].map(name =>
    [name, marks(name).filter(inKey).length])))

  // CDP 的 trace 时间戳与 CPU 采样时间共用单调时钟（微秒）。同一栈内同名函数只计一次。
  const nodes = new Map(profile.nodes.map(n => [n.id, n]))
  const stacks = new Map()
  function visit(id, parent) {
    const node = nodes.get(id)
    const stack = new Set(parent).add(symbols.frame(node.callFrame))
    stacks.set(id, stack)
    for (const child of node.children || []) visit(child, stack)
  }
  visit(profile.nodes[0].id)
  let time = profile.startTime
  const samples = []
  profile.samples.forEach((id, i) => {
    time += profile.timeDeltas[i]
    const stack = stacks.get(id)
    if (inKey(time) && stack.has('flushJobs')) samples.push(stack)
  })
  assert.ok(samples.length, '未定位到窗口内的 Vue 更新，请核对源码映射和时钟')
  const listSamples = samples.filter(stack => stack.has('renderList') || stack.has('patchKeyedChildren')).length
  console.log(`renderList 或 patchKeyedChildren 占 flushJobs 样本 ${listSamples}/${samples.length}（${(100 * listSamples / samples.length).toFixed(1)}%）`)

  assert.ok(coverage, '未找到生产入口的覆盖数据')
  const calls = new Map()
  for (const { ranges } of coverage.functions) {
    const { startOffset, count } = ranges[0]
    const name = symbols.offset(startOffset)
    calls.set(name, (calls.get(name) || 0) + count)
  }
  console.log(`Vue 更新栈采样（含子调用，各行有重叠）；调用次数另测 ${COUNT_KEYS} 次按键`)
  console.table(['flushJobs', 'renderList', 'ClipboardList v-for', 'getItemKey', 'Set.has', 'patchKeyedChildren',
    'patchEvent', 'cleanupDeps', 'selectedItems', 'activeIndex'].map(name => ({
    name, samples: samples.filter(stack => stack.has(name)).length, calls: calls.get(name)
  })))
}

async function main() {
  const symbols = await loadSymbols()
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' })
  try {
    console.log(`Node ${process.version}, Chromium ${browser.version()}, ${symbols.fileName}`)
    const page = await openClipboard(browser)
    await page.evaluate(loadRows, 1000)
    await page.evaluate(move, { count: 10 })
    const cdp = await page.context().newCDPSession(page)
    const events = []
    cdp.on('Tracing.dataCollected', e => events.push(...e.value))
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 100 })
    await cdp.send('Tracing.start', { categories: '-*,blink.user_timing,devtools.timeline' })
    await cdp.send('Profiler.start')
    await page.evaluate(move, { count: TRACE_KEYS, mode: 'trace' })
    const { profile } = await cdp.send('Profiler.stop')
    const complete = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve))
    await cdp.send('Tracing.end')
    await complete

    // 精确覆盖会改变 V8 的优化行为，等采样和时间线都停止后再统计调用次数。
    await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
    const changes = await page.evaluate(move, { count: COUNT_KEYS, mode: 'count' })
    const { result } = await cdp.send('Profiler.takePreciseCoverage')
    await cdp.send('Profiler.stopPreciseCoverage')
    assert.deepEqual(await page.pageErrors(), [])
    summarize(events, profile, result.find(s => s.url.endsWith(symbols.fileName)), symbols)
    console.log('列表 DOM 变动及出现次数', changes)
  } finally {
    await browser.close()
  }
}

module.exports = { loadSymbols }
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1 })
