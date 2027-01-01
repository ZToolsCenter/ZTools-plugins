// 在 plugins/clipbook 先 npm run build，再 node docs/profile-scroll.cjs。
// 开启调用栈和布局失效跟踪后只做归因，耗时另用 benchmark-scroll.cjs 测量。
const assert = require('node:assert/strict')
const { chromium } = require('@playwright/test')
const { collect } = require('./benchmark-scroll.cjs')
const { loadSymbols } = require('./profile-keyboard.cjs')

// 仅在第三个短文本页面替换预览容器实例的方法，保留列表滚动和全部选区断言。
function skipPreviewReset() {
  const body = document.querySelector('aside .preview-body')
  body.scrollTo = (x, y) => {
    if (x !== 0 || y !== 0) throw new Error('预览滚动参数不符')
    performance.mark('skipped-preview-reset')
  }
}

function stackReporter(symbols) {
  const stacks = new Map()
  function frames(trace) {
    // 时间线行列从 1 开始；SourceMap 和 CPU Profiler 从 0 开始。
    return trace.filter(f => f.url.endsWith(symbols.fileName)).map(f => {
      const { originalSource, originalLine, text } = symbols.location(f.lineNumber - 1, f.columnNumber - 1)
      assert.ok(originalSource, '无法映射生产入口调用栈')
      return `${originalSource.split('/').at(-1)}:${originalLine + 1}  ${text}`
    })
  }
  return (event, entries) => {
    const contains = e => e.ts <= event.ts && e.ts + e.dur >= event.ts + event.dur
    const stack = frames(event.args.beginData.stackTrace || [])
    // 帧更新的 Layout 没有 JS 栈，按包含它的 Blink 时间段识别，不能仅凭时间靠近归给定时器。
    const blink = entries.filter(e => contains(e) && (e.name === 'WebFrameWidgetImpl::UpdateLifecycle' ||
      e.name.startsWith('LocalFrameView::') || e.name === 'Blink.ForcedStyleAndLayout.UpdateTime'))
    if (!stack.length && !blink.length) return '未定位'
    const native = blink.map(e => e.name).reverse()
    if (blink.some(e => e.name === 'WebFrameWidgetImpl::UpdateLifecycle')) {
      const fire = entries.find(e => e.name === 'TimerFire')
      if (fire && event.ts + event.dur <= fire.ts) native.push('本键首次 TimerFire 前')
    }
    // 只有事件确实在 TimerFire 内时，才拼接对应的异步注册栈。
    const timer = entries.find(e => e.name === 'TimerFire' && contains(e))
    if (timer) {
      const install = entries.find(e => e.name === 'TimerInstall' && e.args.data.frame === timer.args.data.frame &&
        e.args.data.timerId === timer.args.data.timerId)
      assert.ok(install, '未找到对应的定时器注册栈')
      stack.push('← TimerFire / TimerInstall', ...frames(install.args.data.stackTrace))
    }
    const key = [...native, ...stack].join('\n  ')
    if (!stacks.has(key)) {
      const id = `#${stacks.size + 1}`
      stacks.set(key, id)
      console.log(`${id} 触发点 → 调用方（Blink 时间段、生产入口栈）\n  ${key}`)
    }
    return stacks.get(key)
  }
}

function summarize(scenario, groups, report, skip) {
  return Array.from(groups, ([group, rows]) => {
    const styles = new Map(), before = new Map(), after = new Map()
    let orders = 0
    for (const { entries, domAt, layouts, styles: updates } of rows) {
      const count = (map, event) => {
        const key = report(event, entries)
        map.set(key, (map.get(key) || 0) + 1)
      }
      if (skip) assert.equal(entries.filter(e => e.name === 'skipped-preview-reset').length, 1, '每键应只跳过一次预览复位')
      if (entries.some(e => e.name === 'LayoutInvalidationTracking' && e.ts < layouts[0]?.ts &&
        e.args.data.nodeName?.includes('selection-order'))) orders++
      for (const e of updates) if (e.ts < domAt) count(styles, e)
      for (const e of layouts) count(e.ts < domAt ? before : after, e)
    }
    const format = map => Array.from(map, ([key, n]) => `${key} × ${n}`).join(', ') || '0'
    return {
      scenario, group, 编号失效键数: orders,
      DOM内样式: format(styles), DOM内布局: format(before), DOM后布局: format(after)
    }
  })
}

async function main() {
  const symbols = await loadSymbols()
  const report = stackReporter(symbols)
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' })
  try {
    console.log(`Node ${process.version}, Chromium ${browser.version()}, ${symbols.fileName}`)
    const results = []
    for (const { scenario, layout, prepare, fromTask } of [
      { scenario: '紧凑', layout: 'compact' },
      { scenario: '分栏', layout: 'split' },
      { scenario: '分栏跳过复位', layout: 'split', prepare: skipPreviewReset },
      { scenario: '分栏另起任务', layout: 'split', fromTask: true }
    ]) {
      const groups = await collect(browser, layout, { trace: true, stacks: true, prepare, fromTask })
      results.push(...summarize(scenario, groups, report, !!prepare))
    }
    console.log('每组 40 键：首次布局前涉及选择编号的布局失效键数；各调用栈的样式更新、布局次数')
    console.table(results)
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
