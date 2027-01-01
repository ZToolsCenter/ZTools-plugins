import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { chromium } from '@playwright/test'

// npm run build 后单独运行：node --test tests/layout.smoke.js。使用本机 Chrome 和模拟宿主。
async function openClipboard(t, { records, favorites = [], deviceScaleFactor = 1, enter = 'copy', failFirstRead = false, replayEnter = false } = {}) {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 800, height: 552 }, deviceScaleFactor })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url())
    if (origin !== 'https://clipboard.invalid' || !/^\/(index\.html|assets\/[\w.-]+\.(css|js))$/.test(pathname)) {
      return route.abort()
    }
    return route.fulfill({ path: path.join('src-ztools/dist', pathname) })
  })
  await page.addInitScript(({ records, favorites, enter, failFirstRead, replayEnter }) => {
    const host = window.host = { records, queries: [], writes: [], layouts: [], listeners: 0, copies: [] }
    // 模拟会保留所有回调的宿主，避免后注册覆盖旧回调掩盖重复订阅。
    const inputs = [], enters = [], outs = []
    host.focuses = host.inputCalls = host.clears = 0
    host.search = text => inputs.forEach(cb => { host.inputCalls++; cb({ text }) })
    host.enter = () => enters.forEach(cb => cb({ payload: '私密正文', path: '/私密路径' }))
    host.out = () => outs.forEach(cb => cb())
    host.registrations = () => [inputs.length, enters.length, outs.length]
    // 捕获浏览器原生复制事件，避免测试改写系统剪贴板。
    document.addEventListener('copy', event => {
      host.copies.push(getSelection().toString())
      event.preventDefault()
    })
    window.clipbookActionPreferences = { read: () => ({ enter, doubleClick: 'paste' }) }
    host.pins = []
    host.rules = { days: 0, limit: 0 }
    window.clipbookHistoryPreferences = {
      readPins: () => host.pins,
      togglePin(id) {
        return host.pins = host.pins.includes(id) ? host.pins.filter(x => x !== id) : [id, ...host.pins]
      },
      readRules: () => host.rules,
      saveRules: next => (host.rules = next),
      readMotion: () => host.motion ?? 'system',
      saveMotion: next => (host.motion = next)
    }
    window.clipbookViewPreferences = {
      readTheme: () => localStorage.theme,
      saveTheme: value => (localStorage.theme = value),
      readOrder: () => JSON.parse(localStorage.order || '[]'),
      saveOrder(keys) { localStorage.order = JSON.stringify(keys); return keys },
      read: () => ({ layout: localStorage.layout, hoverPreview: localStorage.hoverPreview === 'true',
        splitPercent: Number(localStorage.splitPercent) || 40 }),
      save(layout, hoverPreview, splitPercent) {
        if (host.fail) throw new Error('模拟存储失败')
        host.layouts.push(layout)
        localStorage.layout = layout
        localStorage.hoverPreview = hoverPreview
        localStorage.splitPercent = splitPercent
      }
    }
    window.ztools = {
      getAppVersion: () => '3.0.2',
      db: { promises: { get: async () => ({ favorites }) } },
      setSubInput(cb, placeholder, autoFocus) {
        inputs.push(cb)
        if (autoFocus) this.subInputFocus()
      },
      setSubInputValue(value) { host.clears++; host.search(value) },
      subInputFocus() { host.focuses++; host.input?.focus() },
      onPluginOut(cb) { outs.push(cb) },
      onPluginEnter(cb) {
        enters.push(cb)
        if (replayEnter) queueMicrotask(host.enter)
      },
      clipboard: {
        onChange(cb) { host.listeners++; host.changed = cb },
        write(...args) { host.writes.push(args); return true },
        writeContent(...args) { host.writes.push(args); return true },
        getHistory(page, size, keyword, options) {
          host.queries.push([page, keyword, options?.type])
          if (failFirstRead && host.queries.length === 1) return Promise.reject(new Error('首屏私密正文'))
          if (host.records) return { items: host.records.slice((page - 1) * size, page * size), total: host.records.length }
          const items = Array.from({ length: size }, (_, i) => {
            const id = (page - 1) * size + i
            const content = keyword === '稀疏' && id % 20 ? '普通文本' : `const visible = ${id};`
            return { id, type: 'text', content, timestamp: Date.now() - id * 60000, appName: '编辑器' }
          })
          return { items, total: 100 }
        }
      }
    }
  }, { records, favorites, enter, failFirstRead, replayEnter })
  await page.goto('https://clipboard.invalid/index.html')
  await page.locator(failFirstRead ? '.load-error' : '.clipboard-item.active').waitFor()
  return page
}


const render = page => page.evaluate(() => new Promise(resolve => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
}))

const historyRows = () => Array.from({ length: 45 }, (_, id) => ({ id, type: 'text', content: `记录${id}` }))

test('跨页置顶、按自定义日期清理和取消置顶：不漏页、不重复，不删除收藏或新记录', async t => {
  const records = historyRows().map(item => ({ ...item, timestamp: +new Date(2026, 3, 1, 23, 59) }))
  records[1].timestamp = +new Date(2026, 3, 2)
  const page = await openClipboard(t, { records, favorites: [records[2]] })
  await page.evaluate(() => {
    ztools.clipboard.delete = id => {
      host.records = host.records.filter(item => item.id !== id)
      host.changed()
      return true
    }
    document.querySelector('.clipboard-list').scrollTop = 900
  })
  await page.locator('[data-text-id="21"]').click({ button: 'right' })
  await page.locator('.context-menu').getByRole('button', { name: '置顶' }).click()
  const first = page.locator('.clipboard-item').first()
  await first.locator('.pin-icon').waitFor()
  assert.equal(await first.locator('.content-text').innerText(), '记录21')
  await page.evaluate(() => { document.querySelector('.clipboard-list').scrollTop = 900 })
  await page.locator('[data-text-id="30"]').waitFor()
  assert.equal(await page.locator('[data-text-id="21"]').count(), 1)
  await page.locator('.settings-btn').click()
  await page.locator('.clear-btn').click()
  await page.locator('#cleanup-range').selectOption('custom')
  await page.getByLabel('开始日期').fill('2026-04-01')
  assert.ok(await page.locator('.confirm-cleanup').isDisabled())
  await page.getByLabel('结束日期').fill('2026-04-01')
  await page.evaluate(() => host.records.push({ id: 90, type: 'text', timestamp: +new Date(2026, 3, 1) }))
  await page.getByRole('button', { name: '删除 42 条' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.clipboard-item').length === 4)
  assert.deepEqual(await page.evaluate(() => host.records.map(item => item.id)), [1, 2, 21, 90])
  await first.click({ button: 'right' })
  await page.locator('.context-menu').getByRole('button', { name: '取消置顶' }).click()
  await first.locator('.pin-icon').waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => host.pins), [])
})

test('规则输入校验、取消与确认，退出插件后自动清理，普通记录独占限额', async t => {
  const records = historyRows().slice(0, 8).map(item => ({ ...item, timestamp: Date.now() - item.id * 86400000 }))
  records[1].pinned = true
  const page = await openClipboard(t, { records, favorites: [records[0]] })
  await page.clock.install()
  await page.evaluate(() => {
    ztools.clipboard.delete = id => {
      host.records = host.records.filter(item => item.id !== id)
      host.changed()
      return true
    }
  })
  await page.locator('.settings-btn').click()
  await page.getByLabel('自动过期').fill('5')
  await page.getByLabel('最大保留数量').fill('-1')
  assert.ok(await page.locator('.apply-btn').isDisabled())
  await page.getByLabel('最大保留数量').fill('2')
  await page.locator('.apply-btn').click()
  await page.getByText('预计删除 4 条记录').waitFor()
  await page.keyboard.press('Escape')
  assert.deepEqual(await page.evaluate(() => host.rules), { days: 0, limit: 0 })
  await page.locator('.apply-btn').click()
  await page.locator('.confirm-cleanup').click()
  assert.deepEqual(await page.evaluate(() => host.rules), { days: 5, limit: 2 })
  await page.evaluate(() => host.out())
  await page.clock.fastForward(1600)
  assert.deepEqual(await page.evaluate(() => host.records.map(item => item.id)), [0, 1, 2, 3])
  await page.evaluate(() => {
    host.records.unshift({ id: 8, type: 'text', content: '新记录', timestamp: Date.now() })
    host.changed()
  })
  await page.clock.fastForward(1600)
  assert.deepEqual(await page.evaluate(() => host.records.map(item => item.id)), [8, 0, 1, 2])
  await page.evaluate(() => host.enter())
  await page.locator('.settings-btn').click()
  assert.equal(await page.getByLabel('最大保留数量').inputValue(), '2')
  assert.deepEqual(await page.evaluate(() => host.writes), [])
})

test('动画四档即时切换并记忆，窄窗深色设置无横向溢出，仅跟随系统时响应减少动态效果', async t => {
  const page = await openClipboard(t)
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 360, height: 500 })
  await page.locator('.settings-btn').click()
  const dialog = page.locator('.settings-dialog')
  const motion = dialog.getByRole('group', { name: '界面动画' })
  const duration = () => page.locator('.tab-indicator').evaluate(el => getComputedStyle(el).transitionDuration.split(',')[0])
  assert.equal(await duration(), '0.25s')
  assert.ok(await dialog.evaluate(el => el.scrollWidth === el.clientWidth))
  await motion.getByText('轻柔').click()
  assert.equal(await duration(), '0.12s')
  await motion.getByText('关闭').click()
  assert.equal(await duration(), '0s')
  await page.evaluate(() => { host.out(); host.enter() })
  await page.locator('.settings-btn').click()
  assert.equal(await motion.getByText('关闭').getAttribute('aria-pressed'), 'true')
  await motion.getByText('标准').click()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await duration(), '0.25s')
  await motion.getByText('轻柔').click()
  assert.equal(await duration(), '0.12s')
  assert.equal(await dialog.locator('.reduced-note').isVisible(), false)
  await motion.getByText('跟随系统').click()
  assert.equal(await duration(), '0s')
  assert.equal(await dialog.locator('.reduced-note').isVisible(), true)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.waitForSelector('[data-motion="standard"]')
  assert.equal(await duration(), '0.25s')
})

test('设置和空格预览渐入渐出，分类指示器平移，首批数据按切换方向滑入', async t => {
  const page = await openClipboard(t)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    host.fades = []
    host.slides = []
    document.addEventListener('transitionrun', e => {
      if (e.target.matches('dialog') && e.propertyName === 'opacity' && !e.pseudoElement) {
        host.fades.push([e.target.className, e.target.open])
      }
      if (e.target.matches('.tab-indicator') && e.propertyName === 'transform') host.moved = true
    })
    document.addEventListener('animationstart', e => {
      if (e.target.matches('.clipboard-list') && e.animationName === 'tab-slide') {
        const animation = e.target.getAnimations().find(a => a.animationName === 'tab-slide')
        host.slides.push(parseFloat(animation.effect.getKeyframes()[0].translate))
      }
    })
  })
  for (const name of ['settings-dialog', 'record-preview']) {
    if (name === 'settings-dialog') await page.locator('.settings-btn').click()
    else {
      await page.locator('.clipboard-item').first().click()
      await page.keyboard.press('Space')
    }
    await page.locator(`dialog.${name}[open]`).evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => host.fades.length === 2)
    assert.deepEqual(await page.evaluate(() => host.fades.splice(0)), [[name, true], [name, false]])
    assert.equal(await page.locator('dialog:modal').count(), 0)
  }
  await page.evaluate(() => {
    const query = ztools.clipboard.getHistory
    ztools.clipboard.getHistory = (...args) => new Promise(resolve => {
      host.finish = () => { ztools.clipboard.getHistory = query; resolve(query(...args)) }
    })
  })
  await page.locator('.tab-item').nth(1).click()
  await page.waitForFunction(() => host.moved && host.finish)
  assert.deepEqual(await page.evaluate(() => host.slides), [])
  await page.evaluate(() => host.finish())
  await page.waitForFunction(() => host.slides.length && !document.querySelector('main').dataset.slide)
  await page.keyboard.press('ArrowLeft')
  await page.waitForFunction(() => host.slides.length === 2)
  assert.deepEqual(await page.evaluate(() => host.slides), [18, -18])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.keyboard.press('ArrowRight')
  await render(page)
  assert.equal(await page.locator('.clipboard-list').evaluate(el => getComputedStyle(el).animationName), 'none')
})

test('回放进入事件和连续进出均只注册一次，输入只查询一次，关闭设置和快捷键恢复焦点', async t => {
  const page = await openClipboard(t, { replayEnter: true })
  const logs = []
  page.on('console', message => logs.push(message.text()))
  await page.clock.install()
  await page.evaluate(() => {
    host.input = document.body.appendChild(document.createElement('input'))
    host.input.addEventListener('input', () => host.search(host.input.value))
    ztools.setSubInputValue = value => {
      host.clears++
      host.input.value = value
      host.search(value)
    }
  })
  assert.deepEqual(await page.evaluate(() => [host.focuses, host.queries.length]), [1, 1])
  const focused = () => page.evaluate(() => document.activeElement === host.input)
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => {
      host.input.blur()
      host.out()
      host.search('私密关键词：退出后')
      host.enter()
    })
    assert.equal(await focused(), true)
    assert.equal(await page.evaluate(() => host.input.value), '')
    await page.keyboard.insertText(`私密关键词${i}`)
    await page.clock.fastForward(200)
    assert.deepEqual(await page.evaluate(() => host.queries.slice(-2).map(q => q[1])), [undefined, `私密关键词${i}`])
  }
  assert.deepEqual(await page.evaluate(() => [host.registrations(), host.inputCalls, host.queries.length, host.clears, host.focuses]),
    [[1, 1, 1], 15, 11, 5, 6])
  await page.locator('.settings-btn').click()
  await page.keyboard.press('ControlOrMeta+f')
  assert.equal(await focused(), false)
  await page.getByRole('button', { name: '关闭设置' }).click()
  assert.equal(await focused(), true)
  await page.evaluate(() => host.input.blur())
  await page.keyboard.press('ControlOrMeta+f')
  assert.equal(await focused(), true)
  assert.equal(await page.evaluate(() => host.focuses), 8)
  assert.deepEqual(logs, [])
})

test('清空响应迟到不抢弹窗焦点，重进时宿主异常不泄露正文、路径或关键词', async t => {
  const page = await openClipboard(t, { replayEnter: true })
  const logs = []
  page.on('console', message => logs.push(message.text()))
  await page.evaluate(() => {
    ztools.setSubInputValue = () => new Promise(resolve => { host.finish = resolve })
    host.out()
    host.enter()
  })
  await page.locator('.settings-btn').click()
  await page.evaluate(() => host.finish())
  assert.equal(await page.evaluate(() => host.focuses), 1)
  assert.equal(await page.evaluate(() => document.activeElement.closest('.settings-dialog') != null), true)
  await page.evaluate(() => {
    const fail = () => { throw new Error('私密正文 /私密路径 私密关键词') }
    clipbookActionPreferences.read = clipbookViewPreferences.read = fail
    ztools.setSubInputValue = fail
    ztools.subInputFocus = async () => fail()
    host.out()
    host.enter()
  })
  await render(page)
  assert.deepEqual(logs, ['读取剪贴簿设置失败', '读取剪贴簿布局失败', '清空搜索框失败', '聚焦搜索框失败'])
})

test('历史复制和粘贴失败仅显示固定提示，保留活动行，等待和手动重试均不补发粘贴', async t => {
  const page = await openClipboard(t, { records: historyRows(), enter: 'paste' })
  await page.clock.install()
  const logs = []
  page.on('console', message => logs.push(message.text()))
  await page.evaluate(() => {
    ztools.clipboard.write = (id, paste) => {
      host.writes.push([id, paste])
      const content = host.records[id].content
      if (host.writes.length === 1) return { success: false, error: content }
      if (host.writes.length === 2) throw new Error(content)
      return { success: true }
    }
  })
  const notice = page.getByRole('alert')
  await page.locator('.clipboard-item').nth(3).click()
  await page.keyboard.press('ControlOrMeta+c')
  assert.equal(await notice.textContent(), '复制失败，请重试。')
  await page.keyboard.press('Enter')
  assert.equal(await notice.textContent(), '粘贴失败，请先检查目标窗口。')
  await page.clock.fastForward(5000)
  assert.equal(await notice.count(), 0)
  assert.equal(await page.locator('.clipboard-item.active.selected .content-text').textContent(), '记录3')
  assert.deepEqual(await page.evaluate(() => host.writes), [[3, false], [3, true]])
  await page.locator('.copy-btn').click()
  assert.equal(await notice.count(), 0)
  assert.deepEqual(await page.evaluate(() => host.writes), [[3, false], [3, true], [3, false]])
  assert.deepEqual(logs, [])
})

test('反向多选粘贴被拒绝后不重复触发底栏按钮，保留滚动、顺序和范围锚点', async t => {
  const page = await openClipboard(t, { records: historyRows() })
  await page.clock.install()
  await page.evaluate(() => {
    ztools.clipboard.writeContent = async (payload, paste) => {
      host.writes.push([payload, paste])
      if (paste) throw new Error(payload.content)
      return true
    }
  })
  const list = page.locator('.clipboard-list')
  const rows = list.locator('.clipboard-item')
  await list.evaluate(el => { el.scrollTop = 120 })
  await rows.nth(7).click()
  await rows.nth(6).click({ modifiers: ['Shift'] })
  await page.locator('.paste-btn').focus()
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.equal(await page.getByRole('alert').textContent(), '粘贴失败，请先检查目标窗口。')
  assert.equal(await list.evaluate(el => el.scrollTop), 120)
  assert.equal(await list.locator('.active .content-text').textContent(), '记录6')
  assert.deepEqual(await list.locator('.selection-order').allTextContents(), ['2', '1'])
  const paste = [{ type: 'text', content: '记录7\n记录6' }, true]
  assert.deepEqual(await page.evaluate(() => host.writes), [paste])
  await page.keyboard.press('Shift+ArrowUp')
  await page.keyboard.press('ControlOrMeta+c')
  assert.equal(await page.getByRole('alert').count(), 0)
  await page.clock.fastForward(5000)
  assert.deepEqual(await page.evaluate(() => host.writes), [paste, [{ type: 'text', content: '记录7\n记录6\n记录5' }, false]])
})

test('收藏代码复制失败在预览内提示，保留焦点，退出重进忽略迟到的失败', async t => {
  const favorite = { id: 9, type: 'text', content: 'const example = "仅供测试";' }
  const page = await openClipboard(t, { records: historyRows(), favorites: [favorite] })
  await page.setViewportSize({ width: 360, height: 460 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => {
    ztools.clipboard.writeContent = (payload, paste) => {
      host.writes.push([payload, paste])
      if (host.writes.length === 1) return { success: false, message: payload.content }
      return new Promise(resolve => { host.finish = () => resolve(false) })
    }
  })
  await page.getByRole('button', { name: /^收藏/ }).click()
  await page.locator('.clipboard-item').first().click()
  await page.keyboard.press('Space')
  const preview = page.getByRole('dialog', { name: '记录预览' })
  const button = preview.getByRole('button', { name: '复制整条' })
  await button.click()
  const notice = preview.getByRole('alert')
  assert.equal(await notice.textContent(), '复制失败，请重试。')
  assert.equal(await notice.isVisible(), true)
  assert.equal(await button.evaluate(el => el === document.activeElement), true)
  assert.equal(await preview.evaluate(el => el.scrollWidth <= el.clientWidth), true)
  await page.keyboard.press('ControlOrMeta+c')
  assert.equal(await notice.count(), 0)
  await page.evaluate(() => { host.out(); host.enter(); host.finish() })
  await render(page)
  assert.equal(await page.getByRole('alert').count(), 0)
  const copy = [{ type: 'text', content: favorite.content }, false]
  assert.deepEqual(await page.evaluate(() => host.writes), [copy, copy])
})

test('收藏保存失败保留原备注和数量，重复确认只写一次，修改后重试只新增一条', async t => {
  const original = { id: 0, type: 'text', content: '不同正文', remark: '原收藏' }
  const page = await openClipboard(t, { records: historyRows(), favorites: [original] })
  await page.evaluate(() => {
    host.saves = []
    host.messages = []
    ztools.showToast = ztools.showNotification = message => host.messages.push(message)
    ztools.db.promises.put = async doc => {
      host.saves.push(doc.favorites.map(entry => entry.remark))
      if (host.saves.length === 1) return new Promise(resolve => { host.finish = resolve })
      if (host.saves.length === 2) throw new Error('模拟写入异常')
      return { ok: true }
    }
  })
  await page.locator('.clipboard-item').first().click({ button: 'right' })
  await page.locator('.context-menu').getByText('收藏').click()
  const dialog = page.getByRole('dialog', { name: '添加收藏' })
  const input = dialog.getByRole('textbox', { name: '备注' })
  const error = dialog.getByRole('alert')
  const count = page.locator('.tab-count')
  await input.fill('  初始备注  ')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.deepEqual(await page.evaluate(() => host.saves), [])
  await input.press('Enter')
  assert.equal(await dialog.getByRole('button', { name: '保存中…' }).isDisabled(), true)
  assert.equal(await input.isEditable(), false)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await page.mouse.click(2, 2)
  assert.equal(await dialog.isVisible(), true)
  assert.deepEqual(await page.evaluate(() => host.saves), [['初始备注', '原收藏']])
  await page.evaluate(() => host.finish({ ok: false, error: 'failed' }))
  await error.waitFor()
  assert.equal(await error.textContent(), '收藏保存失败，请重试。')
  assert.equal(await count.textContent(), '(1)')
  assert.equal(await input.inputValue(), '  初始备注  ')
  assert.equal(await input.isEditable(), true)
  await dialog.getByRole('button', { name: '重试' }).click()
  await error.waitFor()
  assert.equal(await count.textContent(), '(1)')
  assert.equal(await input.inputValue(), '  初始备注  ')
  assert.equal(await input.evaluate(el => el === document.activeElement), true)
  assert.deepEqual(await page.evaluate(() => host.messages), [])
  await input.fill('  最终备注 ')
  await input.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await count.textContent(), '(2)')
  assert.deepEqual(await page.evaluate(() => host.saves), [
    ['初始备注', '原收藏'], ['初始备注', '原收藏'], ['最终备注', '原收藏']
  ])
  await page.getByRole('button', { name: /^收藏/ }).click()
  assert.deepEqual(await page.locator('.meta-remark').allTextContents(), ['最终备注', '原收藏'])
  assert.deepEqual(await page.evaluate(() => host.writes), [])
})

async function notifyBurst(page) {
  await page.evaluate(() => {
    host.queries = []
    for (let i = 0; i < 5; i++) host.changed()
  })
  await page.clock.fastForward(500)
  return page.evaluate(() => host.queries.length)
}

test('顶部连续通知只读一次，慢刷新期间开始多选或离开时不替换旧列表', async t => {
  const page = await openClipboard(t, { records: historyRows(), enter: 'paste' })
  await page.clock.install()
  await page.evaluate(() => host.records.unshift({ id: -1, type: 'text', content: '最新记录' }))
  assert.equal(await notifyBurst(page), 1)
  const rows = page.locator('.clipboard-item')
  assert.equal(await rows.first().locator('.content-text').textContent(), '最新记录')
  assert.equal(await page.locator('.active .content-text').textContent(), '记录0')
  assert.equal(await page.locator('.clipboard-list').evaluate(el => el.scrollTop), 0)
  await page.evaluate(() => {
    const read = ztools.clipboard.getHistory
    ztools.clipboard.getHistory = (...args) => {
      const result = read(...args)
      return new Promise(resolve => { host.finish = () => resolve(result) })
    }
    host.records.shift()
  })
  assert.equal(await notifyBurst(page), 1)
  await rows.nth(2).click({ modifiers: ['Control'] })
  await page.evaluate(() => host.finish())
  const refresh = page.getByRole('button', { name: '有新记录，点击刷新' })
  await refresh.waitFor()
  assert.equal(await rows.first().locator('.content-text').textContent(), '最新记录')
  assert.equal(await page.locator('.clipboard-item.selected').count(), 2)
  await page.locator('.clipboard-list').evaluate(el => { el.scrollTop = 120 })
  await refresh.click()
  await page.evaluate(() => { host.out(); host.finish() })
  assert.equal(await notifyBurst(page), 0)
  await page.evaluate(() => { host.enter(); host.finish() })
  await page.clock.fastForward(500)
  assert.deepEqual(await page.evaluate(() => [host.queries.length, host.listeners]), [1, 1])
  assert.equal(await rows.first().locator('.content-text').textContent(), '记录0')
  assert.deepEqual(await page.locator('.selected .content-text').allTextContents(), ['记录0', '记录1'])
  assert.equal(await page.locator('.clipboard-list').evaluate(el => el.scrollTop), 76)
})

test('滚动和反向多选时五次通知零查询，手动刷新保留首行、选区顺序和 Shift 锚点', async t => {
  const page = await openClipboard(t, { records: historyRows(), enter: 'paste' })
  await page.clock.install()
  const list = page.locator('.clipboard-list')
  const rows = list.locator('.clipboard-item')
  await list.evaluate(el => { el.scrollTop = 120 })
  await rows.nth(7).click()
  await rows.nth(6).click({ modifiers: ['Shift'] })
  await page.evaluate(() => host.records.unshift({ id: -1, type: 'text', content: '新记录' }))
  assert.equal(await notifyBurst(page), 0)
  assert.equal(await list.evaluate(el => el.scrollTop), 120)
  assert.deepEqual(await list.locator('.selection-order').allTextContents(), ['2', '1'])
  assert.equal(await page.locator('.paste-btn').isDisabled(), true)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+c')
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  await page.setViewportSize({ width: 360, height: 552 })
  assert.ok(await page.locator('.action-bar').evaluate(el => el.scrollWidth <= el.clientWidth))
  const refresh = page.getByRole('button', { name: '有新记录，点击刷新' })
  await refresh.click()
  assert.equal(await list.evaluate(el => el.scrollTop), 164)
  assert.equal(await list.locator('.active .content-text').textContent(), '记录6')
  assert.deepEqual(await list.locator('.selection-order').allTextContents(), ['2', '1'])
  await page.keyboard.press('Shift+ArrowUp')
  await page.keyboard.press('Control+c')
  assert.deepEqual(await page.evaluate(() => host.writes.splice(0)), [[{ type: 'text', content: '记录7\n记录6\n记录5' }, false]])
  await page.evaluate(() => { host.records.splice(7, 1) })
  assert.equal(await notifyBurst(page), 0)
  await refresh.click()
  await page.getByText('记录已失效，请重新选择').waitFor()
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('.paste-btn').isDisabled(), true)
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  await rows.nth(5).click()
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => host.writes), [[4, true]])
})

test('预览、菜单、设置与搜索期间只提示，收藏不响应历史通知', async t => {
  const page = await openClipboard(t, { favorites: [{ id: 0, type: 'text', content: '收藏' }] })
  await page.clock.install()
  const refresh = page.getByRole('button', { name: '有新记录，点击刷新' })
  await page.keyboard.press('Space')
  assert.equal(await notifyBurst(page), 0)
  assert.equal(await page.locator('dialog.record-preview').isVisible(), true)
  assert.equal(await page.getByRole('button', { name: '复制整条' }).isDisabled(), true)
  await page.keyboard.press('Control+c')
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  await page.keyboard.press('Escape')
  await refresh.click()
  await page.locator('.clipboard-item').first().click({ button: 'right' })
  assert.equal(await notifyBurst(page), 0)
  await page.locator('.clipboard-item').nth(4).click()
  await refresh.click()
  await page.locator('.settings-btn').click()
  assert.equal(await notifyBurst(page), 0)
  await page.keyboard.press('Escape')
  await refresh.click()
  await page.getByRole('button', { name: '分栏预览' }).click()
  assert.equal(await notifyBurst(page), 0)
  await page.getByRole('button', { name: '紧凑列表' }).click()
  await page.evaluate(() => host.search('visible'))
  await page.clock.fastForward(100)
  assert.equal(await notifyBurst(page), 0)
  await refresh.click()
  assert.deepEqual(await page.evaluate(() => host.queries), [[1, 'visible', undefined]])
  await page.getByRole('button', { name: /^收藏/ }).click()
  assert.equal(await notifyBurst(page), 0)
  assert.equal(await refresh.count(), 0)
  assert.equal(await page.locator('.copy-btn').isEnabled(), false)
  await page.evaluate(() => host.search('收藏'))
  assert.equal(await page.locator('.copy-btn').isEnabled(), true)
})

test('批量删除等待最后一条，仅提示失败数量，合并逐条和迟到通知且不泄露正文', async t => {
  const page = await openClipboard(t, { records: historyRows().slice(0, 8) })
  await page.clock.install()
  const logs = []
  page.on('console', message => logs.push(message.text()))
  await page.evaluate(() => {
    host.queries = []
    host.deletes = []
    host.notices = []
    ztools.showToast = ztools.showNotification = message => host.notices.push(message)
    ztools.clipboard.delete = id => {
      host.deletes.push(id)
      host.changed()
      const { content } = host.records.find(item => item.id === id)
      if (id === 0) throw new Error(content)
      if (id === 1) return Promise.reject({ content })
      if (id === 2) return false
      if (id === 3) return new Promise(resolve => {
        host.finish = () => resolve({ success: false, error: content })
      })
      host.records = host.records.filter(item => item.id !== id)
      return id === 4 ? true : { success: true }
    }
  })
  const notice = page.getByRole('alert')
  await page.locator('.clipboard-item').nth(5).click({ modifiers: ['Shift'] })
  await page.keyboard.press('Delete')
  await page.locator('.btn-confirm').click()
  await page.clock.fastForward(500)
  assert.deepEqual(await page.evaluate(() => host.queries), [])
  assert.equal(await notice.count(), 0)
  await page.evaluate(() => host.finish())
  assert.equal(await notice.textContent(), '有 4 条记录删除失败。')
  await page.evaluate(() => { host.changed(); host.changed() })
  await page.clock.fastForward(500)
  assert.deepEqual(await page.locator('.clipboard-item .content-text').allTextContents(),
    ['记录0', '记录1', '记录2', '记录3', '记录6', '记录7'])
  assert.equal(await notice.textContent(), '有 4 条记录删除失败。')
  await page.keyboard.press('Enter')
  await page.clock.fastForward(5000)
  assert.equal(await notice.count(), 0)
  assert.deepEqual(await page.evaluate(() => host.deletes), [0, 1, 2, 3, 4, 5])
  assert.equal(await page.evaluate(() => host.queries.length), 1)
  assert.deepEqual(await page.evaluate(() => host.notices), [])
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  assert.deepEqual(logs, [])
})

test('全部删除失败且无通知时只刷新一次，刷新失败可单独重试，右键删除成功清除旧提示', async t => {
  const page = await openClipboard(t, { records: historyRows().slice(0, 3) })
  await page.clock.install()
  const logs = []
  page.on('console', message => logs.push(message.text()))
  await page.evaluate(() => {
    host.queries = []
    host.deletes = []
    ztools.clipboard.delete = id => {
      host.deletes.push(id)
      if (host.deletes.length <= 2) return { success: false, error: host.records[id].content }
      host.records = host.records.filter(item => item.id !== id)
      return { success: true }
    }
    const read = ztools.clipboard.getHistory
    ztools.clipboard.getHistory = (...args) => {
      const result = read(...args)
      if (host.queries.length === 1) throw new Error(host.records[0].content)
      return result
    }
  })
  const rows = page.locator('.clipboard-item')
  await rows.nth(1).click({ modifiers: ['Shift'] })
  await page.keyboard.press('Delete')
  await page.locator('.btn-confirm').click()
  await page.clock.fastForward(500)
  assert.equal(await page.getByRole('alert').textContent(), '有 2 条记录删除失败。')
  assert.equal(await page.evaluate(() => host.queries.length), 1)
  await page.getByRole('button', { name: '刷新失败，点击重试' }).click()
  assert.equal(await page.evaluate(() => host.queries.length), 2)
  assert.deepEqual(await page.evaluate(() => host.deletes), [0, 1])
  await rows.first().click({ button: 'right' })
  await page.locator('.context-menu-item--danger').click()
  await page.locator('.btn-confirm').click()
  await page.clock.fastForward(500)
  assert.equal(await page.getByRole('alert').count(), 0)
  assert.equal(await rows.count(), 2)
  assert.equal(await page.evaluate(() => host.queries.length), 3)
  assert.deepEqual(await page.evaluate(() => host.deletes), [0, 1, 0])
  assert.deepEqual(logs, [])
})

test('逐条删除通知、延迟完成和按时间清理各合并为一次刷新，删除后回车不误贴其他记录', async t => {
  const page = await openClipboard(t, { records: historyRows().map(item => ({ ...item, timestamp: Date.now() })) })
  await page.clock.install()
  await page.evaluate(() => {
    host.queries = []
    ztools.clipboard.delete = id => {
      host.records = host.records.filter(item => item.id !== id)
      host.changed()
      if (id === 1) return new Promise(resolve => { host.finish = resolve })
      return true
    }
    ztools.clipboard.clear = () => { throw new Error('不得绕过保护直接清空') }
  })
  await page.locator('.clipboard-item').nth(1).click({ modifiers: ['Control'] })
  await page.keyboard.press('Delete')
  await page.locator('.btn-confirm').click()
  await page.clock.fastForward(500)
  assert.deepEqual(await page.evaluate(() => host.queries), [])
  await page.evaluate(() => host.finish(true))
  await page.evaluate(() => host.changed())
  await page.clock.fastForward(500)
  assert.equal(await page.evaluate(() => host.queries.length), 1)
  assert.equal(await page.getByRole('alert').count(), 0)
  assert.equal(await page.locator('.clipboard-item.active').count(), 0)
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  await page.locator('.settings-btn').click()
  await page.locator('.clear-btn').click()
  await page.locator('#cleanup-range').selectOption('all')
  await page.getByRole('button', { name: '删除 43 条' }).click()
  await page.clock.fastForward(500)
  // 预览和确认各读取一次全量范围，删除后只刷新一次。
  assert.equal(await page.evaluate(() => host.queries.length), 4)
  assert.equal(await page.locator('.clipboard-item').count(), 0)
})

test('首次读取失败可重试，搜索失败和未确认的空页不误报无匹配，提示与日志不带正文或关键词', async t => {
  const page = await openClipboard(t, { failFirstRead: true })
  const logs = []
  page.on('console', message => logs.push(message.text()))
  const retry = page.getByRole('button', { name: '重试', exact: true })
  const list = page.locator('.clipboard-list')
  assert.equal(await list.innerText(), '读取剪贴板历史失败\n重试')
  assert.equal(await page.locator('.copy-btn').isDisabled(), true)
  await page.keyboard.press('Enter')
  await retry.press('Enter')
  await page.locator('.clipboard-item.active').waitFor()
  assert.deepEqual(await page.evaluate(() => host.queries.map(q => q[0])), [1, 1])
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  await page.getByRole('button', { name: '代码', exact: true }).click()
  await page.locator('.clipboard-item.active').waitFor()
  await page.evaluate(() => {
    host.queries = []
    ztools.clipboard.getHistory = (page, size, keyword, options) => {
      host.queries.push([page, keyword, options.type])
      if (host.queries.length === 1) return { success: false, items: [], total: 0, error: `正文${keyword}` }
      if (host.queries.length === 2) return { items: [], total: 0, page, pageSize: size }
      return { items: [{ id: 1, type: 'text', content: '普通文本' }], total: 1 }
    }
    host.search('私密关键词')
  })
  await retry.waitFor()
  assert.equal(await list.innerText(), '读取剪贴板历史失败\n重试')
  assert.equal(await page.locator('.empty-state').count(), 0)
  await retry.click()
  await page.getByText('本次未读取到记录').waitFor()
  assert.doesNotMatch(await list.innerText(), /未找到|已找到|暂无|查看全部文本|私密关键词|正文/)
  await retry.click()
  await page.getByText('未找到代码', { exact: true }).waitFor()
  assert.equal(await retry.count(), 0)
  assert.deepEqual(await page.evaluate(() => host.queries), Array(3).fill([1, '私密关键词', 'text']))
  assert.deepEqual(logs, [])
})

test('预取失败时重试入口可见，保留滚动与反向多选，仅重读失败页', async t => {
  const page = await openClipboard(t, { records: historyRows() })
  const logs = []
  page.on('console', message => logs.push(message.text()))
  await page.evaluate(() => {
    const read = ztools.clipboard.getHistory
    host.queries = []
    ztools.clipboard.getHistory = (...args) => {
      const result = read(...args)
      if (args[0] === 2 && host.queries.length === 2) throw new Error(`私密正文${args[2]}`)
      return result
    }
    host.search('私密关键词')
  })
  const list = page.locator('.clipboard-list')
  const rows = list.locator('.clipboard-item')
  await rows.nth(9).click()
  await rows.nth(8).click({ modifiers: ['Shift'] })
  const top = await list.evaluate(el => el.scrollTop = el.scrollHeight - el.clientHeight - 60)
  const retry = page.getByRole('button', { name: '重试', exact: true })
  await retry.waitFor()
  assert.ok(await retry.evaluate(el => el.getBoundingClientRect().bottom <= el.closest('.clipboard-list').getBoundingClientRect().bottom))
  assert.equal(await page.getByRole('alert').innerText(), '加载更多记录失败\n重试')
  assert.equal(await rows.count(), 20)
  assert.deepEqual(await list.locator('.selection-order').allTextContents(), ['2', '1'])
  assert.equal(await list.evaluate(el => el.scrollTop), top)
  await retry.click()
  await rows.nth(39).waitFor({ state: 'attached' })
  assert.equal(await list.evaluate(el => el.scrollTop), top)
  assert.equal(await list.locator('.active .content-text').textContent(), '记录8')
  assert.deepEqual(await list.locator('.selection-order').allTextContents(), ['2', '1'])
  assert.deepEqual(await page.evaluate(() => host.queries), [1, 2, 2].map(n => [n, '私密关键词', undefined]))
  assert.equal(await retry.count(), 0)
  assert.deepEqual(logs, [])
})

test('快速输入合并请求，等待期间不写回，旧响应晚到不覆盖新记录', async t => {
  const page = await openClipboard(t, { enter: 'paste' })
  await page.evaluate(() => {
    host.queries = []
    host.pending = {}
    ztools.clipboard.getHistory = (page, size, keyword) => {
      host.queries.push(keyword)
      return new Promise(resolve => {
        host.pending[keyword] = () => resolve({
          items: [{ id: keyword, type: 'text', content: keyword, timestamp: Date.now() }], total: 1
        })
      })
    }
    host.search('旧请求')
  })
  await page.waitForFunction(() => !!host.pending['旧请求'])
  await page.evaluate(() => {
    for (const keyword of ['剪', '剪贴', '剪贴板', '剪贴板']) host.search(keyword)
    host.changed()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    if (host.queries.length !== 1) throw new Error('等待期间提前查询')
  })
  await page.getByRole('status').filter({ hasText: '正在更新' }).waitFor()
  assert.equal(await page.locator('.paste-btn').isDisabled(), true)
  assert.equal(await page.locator('.copy-btn').isDisabled(), true)
  await page.waitForFunction(() => !!host.pending['剪贴板'])
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+c')
  await page.evaluate(() => { host.search('剪贴板'); host.pending['剪贴板']() })
  const active = page.locator('.clipboard-item.active')
  await active.waitFor()
  await page.evaluate(() => {
    host.pending['旧请求']()
    host.search('剪贴板')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true }))
  })
  assert.deepEqual(await page.evaluate(() => host.queries), ['旧请求', '剪贴板'])
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  assert.equal(await page.locator('.clipboard-item').count(), 1)
  assert.equal(await active.locator('.content-text').textContent(), '剪贴板')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => host.writes), [['剪贴板', true]])
})

test('中文输入法确认候选词不触发粘贴，普通回车仍按偏好写入', async t => {
  const page = await openClipboard(t, { enter: 'paste' })
  const untouched = await page.evaluate(() => {
    const key = options => window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', cancelable: true, ...options
    }))
    window.dispatchEvent(new CompositionEvent('compositionstart'))
    const events = [key({}), key({ key: 'ArrowRight' }), key({ key: ' ' })]
    window.dispatchEvent(new CompositionEvent('compositionend', { data: '中文' }))
    events.push(key({ isComposing: true }), key({ keyCode: 229 }))
    return events
  })
  assert.ok(untouched.every(Boolean))
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  assert.equal(await page.locator('dialog.record-preview').count(), 0)
  assert.equal(await page.evaluate(() => host.queries.length), 1)
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => host.writes), [[0, true]])
})

test('有旧选区时立即回车被忽略，清空、切分类和重新进入不受定时器影响', async t => {
  const page = await openClipboard(t, { enter: 'paste', favorites: [{ id: 1, type: 'text', content: '收藏' }] })
  const queries = await page.evaluate(() => {
    host.queries = []
    const old = document.querySelector('.clipboard-item.active')
    host.search('快速输入')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    old.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    document.querySelector('.paste-btn').click()
    host.search('')
    host.search('切换')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    host.search('退出前')
    host.out()
    host.search('退出后')
    host.changed()
    host.enter()
    return host.queries
  })
  assert.deepEqual(queries, [[1, undefined, undefined], [1, '切换', 'text'], [1, undefined, 'text']])
  await page.getByRole('button', { name: /^收藏/ }).click()
  await page.locator('.clipboard-item.active').waitFor()
  await page.evaluate(() => { host.search('查找收藏'); host.changed() })
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  assert.deepEqual(await page.evaluate(() => host.queries), queries)
})

for (const layout of ['紧凑列表', '分栏预览']) {
  test(`${layout}连续按键跨页并反向越过视口，活动行可见且 Shift 锚点和复制顺序不变`, async t => {
    const page = await openClipboard(t, { records: historyRows() })
    const split = layout === '分栏预览'
    if (split) await page.getByRole('button', { name: layout }).click()
    const list = page.getByRole('listbox')
    const { keyboard } = page
    // 连发期间不逐键等滚动定时器，只在检查点等渲染完成。
    async function repeat(key, count, target) {
      for (let i = 0; i < count; i++) await keyboard.down(key)
      await render(page)
      const state = await list.evaluate(el => {
        const active = el.querySelector('.clipboard-item.active')
        const box = el.getBoundingClientRect()
        const row = active.getBoundingClientRect()
        return {
          id: Number(active.querySelector('.content-text').dataset.textId),
          visible: row.top >= box.top && row.bottom <= box.bottom,
          split: el.classList.contains('split')
        }
      })
      assert.deepEqual(state, { id: target, visible: true, split })
      if (split) assert.equal(await page.locator('.preview-text').textContent(), `记录${target}`)
    }

    await repeat('ArrowDown', 15, 15)
    await keyboard.up('ArrowDown')
    await keyboard.down('Shift')
    await repeat('ArrowDown', 4, 19)
    await list.getByRole('option').nth(20).waitFor({ state: 'attached' })
    await repeat('ArrowDown', 12, 31)
    await keyboard.up('ArrowDown')
    await keyboard.up('Shift')
    await keyboard.press('Control+c')
    await keyboard.down('Shift')
    await repeat('ArrowUp', 31, 0)
    await keyboard.up('ArrowUp')
    await keyboard.up('Shift')
    await keyboard.press('Control+c')
    assert.deepEqual(await page.evaluate(() => host.queries.map(([page]) => page)), [1, 2])
    const forward = historyRows().slice(15, 32)
    const reverse = historyRows().slice(0, 16).reverse()
    assert.deepEqual(await page.evaluate(() => host.writes), [forward, reverse].map(rows => [
      { type: 'text', content: rows.map(row => row.content).join('\n') }, false
    ]))
  })
}

test('紧凑列表方向键跨类型扩选、收缩和反向选择时，活动行、复选框与编号一致', async t => {
  const records = historyRows().slice(0, 5)
  records[2] = { id: 2, type: 'file', files: [{ name: '示例.txt', path: '/示例.txt' }] }
  const page = await openClipboard(t, { records })
  const rows = page.locator('.clipboard-item')
  const check = async (active, order) => {
    const actual = await rows.evaluateAll(items => items.map(row => ({
      active: row.classList.contains('active'),
      selected: row.classList.contains('selected'),
      aria: row.getAttribute('aria-selected'),
      checked: row.querySelector('input').checked,
      number: row.querySelector('.selection-order')?.textContent ?? ''
    })))
    assert.deepEqual(actual, records.map(({ id }) => ({
      active: id === active, selected: order.includes(id), aria: String(order.includes(id)),
      checked: order.includes(id), number: order.length > 1 && order.includes(id) ? String(order.indexOf(id) + 1) : ''
    })))
  }
  await page.keyboard.press('ArrowDown')
  await check(1, [1])
  await page.keyboard.press('Shift+ArrowDown')
  await check(3, [1, 3])
  await page.keyboard.press('Shift+ArrowUp')
  await check(1, [1])
  await page.keyboard.press('Shift+ArrowUp')
  await check(0, [1, 0])
  await page.keyboard.press('Control+a')
  await check(0, [0, 1, 3, 4])
  await rows.nth(1).getByRole('checkbox').click()
  await check(4, [0, 3, 4])
  await page.keyboard.press('Shift+ArrowUp')
  await check(3, [4, 3])
  await page.keyboard.press('Control+c')
  assert.deepEqual(await page.evaluate(() => host.writes), [[{ type: 'text', content: '记录4\n记录3' }, false]])
  await page.keyboard.press('Escape')
  await check(3, [3])
  await rows.nth(3).getByRole('checkbox').click()
  await check(null, [])
})

test('同 ID 原位刷新更新未选行的摘要，选中内容变化后禁止误贴', async t => {
  const page = await openClipboard(t, { records: historyRows(), enter: 'paste' })
  await page.clock.install()
  const rows = page.locator('.clipboard-item')
  await page.evaluate(() => { host.records[1].content = '新内容' })
  assert.equal(await notifyBurst(page), 1)
  assert.equal(await rows.nth(1).locator('.content-text').textContent(), '新内容')
  await page.keyboard.press('ArrowDown')
  await page.evaluate(() => { host.records[1].content = '再次替换' })
  assert.equal(await notifyBurst(page), 1)
  await page.getByText('记录已失效，请重新选择').waitFor()
  assert.equal(await rows.nth(1).locator('.content-text').textContent(), '再次替换')
  assert.equal(await rows.locator('input:checked').count(), 0)
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => host.writes), [])
})

test('同 ID 收藏拖拽和键盘排序后，插入标记、活动项及行操作跟随新位置', async t => {
  const favorites = ['甲', '乙'].map(remark => ({ id: 1, type: 'text', content: '相同正文', remark }))
  const page = await openClipboard(t, { favorites })
  await page.evaluate(() => { ztools.db.promises.put = async () => ({ ok: true }) })
  await page.getByRole('button', { name: /^收藏/ }).click()
  const rows = page.locator('.clipboard-item')
  const handles = rows.locator('.drag-handle')
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  await handles.first().dispatchEvent('dragstart', { dataTransfer })
  assert.equal(await page.locator('.is-dragging .meta-remark').textContent(), '甲')
  const target = rows.nth(1)
  const { y, height } = await target.boundingBox()
  await target.dispatchEvent('dragover', { dataTransfer, clientY: y + 1 })
  assert.equal(await page.locator('.drop-before .meta-remark').textContent(), '乙')
  await target.dispatchEvent('dragover', { dataTransfer, clientY: y + height - 1 })
  assert.equal(await page.locator('.drop-after .meta-remark').textContent(), '乙')
  await target.dispatchEvent('drop', { dataTransfer })
  assert.equal(await page.locator('.is-dragging, .drop-before, .drop-after').count(), 0)
  assert.deepEqual(await rows.locator('.meta-remark').allTextContents(), ['乙', '甲'])
  assert.equal(await page.locator('.active .meta-remark').textContent(), '甲')
  assert.equal(await target.getByRole('checkbox', { name: '选择第 2 条记录' }).isChecked(), true)
  await handles.nth(1).press('ArrowUp')
  assert.deepEqual(await rows.locator('.meta-remark').allTextContents(), ['甲', '乙'])
  await target.locator('.delete-btn').click()
  assert.deepEqual(await rows.locator('.meta-remark').allTextContents(), ['甲'])
  assert.equal(await handles.count(), 0)
})

test('分隔线拖动时实时调整，松开只保存一次，重开、键盘微调和双击复位均保留选区', async t => {
  const page = await openClipboard(t)
  const handle = page.getByRole('separator', { name: '调整列表宽度' })
  const widths = () => page.locator('.clipboard-list, aside.record-preview').evaluateAll(els => els.map(el => el.offsetWidth))
  await page.getByRole('button', { name: '分栏预览' }).click()
  assert.deepEqual(await widths(), [320, 480])
  await page.mouse.move(320, 240)
  await page.mouse.down()
  await page.mouse.move(400, 240, { steps: 4 })
  assert.deepEqual(await widths(), [400, 400])
  assert.equal(await page.evaluate(() => host.layouts.length), 1)
  await page.mouse.up()
  assert.equal(await page.evaluate(() => host.layouts.length), 2)
  await page.reload()
  await handle.waitFor()
  assert.deepEqual(await widths(), [400, 400])
  await page.keyboard.press('Shift+ArrowDown')
  await handle.press('ArrowRight')
  assert.deepEqual(await widths(), [416, 384])
  await handle.dblclick()
  assert.deepEqual(await widths(), [320, 480])
  await handle.press('ArrowLeft')
  assert.deepEqual(await widths(), [304, 496])
  await handle.press('Enter')
  assert.deepEqual(await widths(), [320, 480])
  assert.deepEqual(await page.locator('.selection-order').allTextContents(), ['1', '2'])
  assert.deepEqual(await page.evaluate(() => [host.queries.length, host.writes.length]), [1, 0])
})

test('紧凑与最窄分栏仅预览显示来源、时间靠右同排；旧收藏按时间戳刷新', async t => {
  const now = Date.now()
  const records = [
    { type: 'text', content: '一段很长的正文'.repeat(12) },
    { type: 'text', content: `const example = "${'示例'.repeat(50)}";` },
    { type: 'text', content: 'https://example.org/long/path' },
    { type: 'image', imagePath: '/test.png', resolution: '1600 × 900' },
    { type: 'file', files: [{ name: '会议纪要.txt', path: '/a.txt' }] }
  ].map((item, id) => ({ ...item, id, timestamp: now - id * 86400000, appName: '测试来源' }))
  const favorites = records.slice(0, 2).map(item => ({ ...item, time: '刚刚', remark: '很长的收藏备注' }))
  const page = await openClipboard(t, { records, favorites })
  const rows = page.locator('.clipboard-item')
  const checkRows = async () => {
    assert.doesNotMatch((await rows.allTextContents()).join(''), /刚刚/)
    assert.doesNotMatch((await rows.allTextContents()).join(''), /测试来源/)
    assert.ok(await rows.evaluateAll(items => items.every(row => {
      const rect = selector => row.querySelector(selector).getBoundingClientRect()
      const checkbox = rect('.selection-checkbox')
      const icon = rect('.record-icon, .thumbnail')
      const text = rect('.content-text')
      const time = rect('.meta-time')
      const center = r => r.top + r.height / 2
      return [icon, text, time].every(r => r.width > 0 && Math.abs(center(r) - center(checkbox)) < 1) &&
        checkbox.right <= icon.left && icon.right <= text.left && text.right <= time.left &&
        Math.abs(time.right - rect('.item-content').right) < 1 && time.right <= row.getBoundingClientRect().right
    })))
  }
  await checkRows()
  assert.match(await rows.first().locator('.meta-time').textContent(), /^\d\d:\d\d$/)
  await page.setViewportSize({ width: 720, height: 552 })
  await page.getByRole('button', { name: '分栏预览' }).click()
  await page.mouse.move(288, 250)
  await page.mouse.down()
  await page.mouse.move(50, 250)
  await page.mouse.up()
  assert.equal(await page.locator('.clipboard-list').evaluate(el => el.offsetWidth), 216)
  await checkRows()
  assert.equal(await page.locator('aside footer .source').textContent(), '测试来源')
  await page.getByRole('button', { name: /^收藏/ }).click()
  await checkRows()
  await rows.last().click()
  assert.equal(await rows.last().locator('.meta-time').textContent(), '一天前')
  assert.equal(await page.locator('aside footer time').textContent(), '一天前')
})

test('跨过本地零点，列表和分栏预览立即同步显示一天前，无需重读历史', async t => {
  const midnight = new Date(2027, 0, 1).getTime()
  const records = [{ id: 1, type: 'text', content: '跨年记录', timestamp: midnight - 2000 }]
  const page = await openClipboard(t, { records })
  await page.evaluate(() => { host.out(); localStorage.layout = 'split' })
  await page.clock.install({ time: midnight - 5000 })
  await page.clock.pauseAt(midnight - 1000)
  await page.evaluate(() => host.enter())
  await page.locator('aside footer').waitFor()
  const times = page.locator('.meta-time, aside footer')
  const reads = await page.evaluate(() => host.queries.length)
  await page.clock.runFor(999)
  assert.deepEqual(await times.allTextContents(), ['23:59', '23:59'])
  await page.clock.runFor(1)
  assert.deepEqual(await times.allTextContents(), ['一天前', '一天前'])
  assert.equal(await page.evaluate(() => host.queries.length), reads)
})

test('连续切换后保留列表、滚动、选区顺序、范围锚点、搜索词和下一页', async t => {
  const page = await openClipboard(t)
  const list = page.locator('.clipboard-list')
  const rows = list.locator('.clipboard-item')
  await page.getByRole('button', { name: '代码', exact: true }).click()
  await page.evaluate(() => { host.queries = []; host.search('visible') })
  await rows.nth(19).waitFor({ state: 'attached' })
  await list.evaluate(el => { window.originalList = el; el.scrollTop = el.scrollHeight })
  await rows.nth(39).waitFor({ state: 'attached' })
  await list.evaluate(el => { el.scrollTop = 16 * 44 + 11 })
  await rows.nth(21).click()
  await rows.nth(19).click({ modifiers: ['Shift'] })
  for (let i = 0; i < 10; i++) {
    const split = i % 2 === 0
    await page.getByRole('button', { name: split ? '分栏预览' : '紧凑列表' }).click()
    await render(page)
    assert.equal(await list.count(), 1)
    assert.equal(await list.evaluate(el => el === window.originalList), true)
    assert.equal(await rows.count(), 40)
    assert.equal(await page.locator('.record-preview').count(), split ? 1 : 0)
    if (split) assert.equal(await page.locator('.preview-text').textContent(), 'const visible = 19;')
    assert.deepEqual(await list.locator('.selection-order').allTextContents(), ['3', '2', '1'])
    assert.equal(await list.evaluate(el => el.scrollTop), Math.round(16.25 * (split ? 52 : 44)))
  }
  assert.deepEqual(await page.evaluate(() => host.queries), [[1, 'visible', 'text'], [2, 'visible', 'text']])
  assert.equal(await page.evaluate(() => host.listeners), 1)
  await page.keyboard.press('Shift+ArrowUp')
  await page.keyboard.press('Control+c')
  const content = [21, 20, 19, 18].map(id => `const visible = ${id};`).join('\n')
  assert.deepEqual(await page.evaluate(() => host.writes), [[{ type: 'text', content }, false]])
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await rows.nth(59).waitFor({ state: 'attached' })
  assert.deepEqual(await page.evaluate(() => host.queries.at(-1)), [3, 'visible', 'text'])
})

test('紧凑列表滚动位置受底部限制时，等用户继续向下滚再翻页', async t => {
  const page = await openClipboard(t)
  const list = page.locator('.clipboard-list')
  await page.getByRole('button', { name: '分栏预览' }).click()
  // 让分栏距离底部超过 100px 的预取阈值，切回单列时才触底。
  await page.setViewportSize({ width: 800, height: 812 })
  await list.evaluate(el => { el.scrollTop = 210 })
  await render(page)
  await page.getByRole('button', { name: '紧凑列表' }).click()
  await render(page)
  assert.equal(await list.evaluate(el => el.scrollTop + el.clientHeight), 20 * 44)
  assert.equal(await page.evaluate(() => host.queries.length), 1)
  await list.hover()
  await page.mouse.wheel(0, 80)
  await list.locator('.clipboard-item').nth(39).waitFor({ state: 'attached' })
  assert.deepEqual(await page.evaluate(() => host.queries.map(q => q[0])), [1, 2])
})

test('悬停预览只在分栏开启后生效，移出和键盘操作恢复活动记录，多选复制顺序不变', async t => {
  const page = await openClipboard(t, { records: historyRows().slice(0, 5) })
  const rows = page.locator('.clipboard-item')
  const text = page.locator('aside .preview-text')
  const setting = page.getByRole('group', { name: '悬停预览' })
  await page.getByRole('button', { name: '分栏预览' }).click()
  await rows.nth(1).hover()
  assert.equal(await text.textContent(), '记录0')
  await page.locator('.settings-btn').click()
  assert.equal(await setting.getByText('关闭').getAttribute('aria-pressed'), 'true')
  await setting.getByText('开启').click()
  await page.keyboard.press('Escape')
  await rows.nth(2).click()
  await rows.first().click({ modifiers: ['Control'] })
  await rows.nth(1).hover()
  assert.equal(await text.textContent(), '记录1')
  assert.deepEqual(await rows.locator('.selection-order').allTextContents(), ['2', '1'])
  assert.equal(await rows.first().getAttribute('aria-selected'), 'true')
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  await page.keyboard.press('Control+c')
  assert.deepEqual(await page.evaluate(() => host.writes), [[{ type: 'text', content: '记录2\n记录0' }, false]])
  assert.equal(await text.textContent(), '记录0')
  await rows.nth(3).hover()
  assert.equal(await text.textContent(), '记录3')
  await text.hover()
  assert.equal(await text.textContent(), '记录0')
  await rows.nth(3).hover()
  await page.keyboard.press('ArrowDown')
  assert.equal(await text.textContent(), '记录1')
  await rows.nth(4).hover()
  await page.setViewportSize({ width: 390, height: 552 })
  await page.locator('aside.record-preview').waitFor({ state: 'detached' })
  await rows.nth(2).hover()
  await page.keyboard.press('Space')
  assert.equal(await page.locator('dialog .preview-text').textContent(), '记录1')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 800, height: 552 })
  await page.reload()
  await rows.nth(3).hover()
  assert.equal(await text.textContent(), '记录3')
  await page.locator('.settings-btn').click()
  await setting.getByText('关闭').click()
  await page.keyboard.press('Escape')
  await rows.nth(1).hover()
  assert.equal(await text.textContent(), '记录0')
})

test('图像预览在文件不可读时保留元数据，快速悬停忽略旧图片的迟到结果', async t => {
  const page = await openClipboard(t, { records: [
    { id: 1, type: 'image', imagePath: '/first.png', resolution: '1920 * 1080', appName: '画图', preview: '[图片] 5.75KB' },
    { id: 2, type: 'image', imagePath: '/second.webp', resolution: '640x480', appName: '浏览器' },
    { id: 3, type: 'image' }
  ] })
  const details = page.locator('.image-details dd')
  await page.locator('.preview-btn').click()
  await page.getByText('无法加载图像').waitFor()
  assert.equal(await page.locator('.record-preview footer .source').textContent(), '画图')
  assert.deepEqual(await details.allTextContents(), ['PNG', '1920 × 1080 px', '5.75 KB'])
  assert.doesNotMatch(await page.locator('.image-details').textContent(), /来源于|图片类型|图片尺寸|图片大小/)
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    window.clipbookImageSize = path => path === '/first.png' ? new Promise(resolve => { host.finish = resolve }) : 1536
    localStorage.layout = 'split'
    localStorage.hoverPreview = 'true'
  })
  await page.locator('.settings-btn').click()
  await page.keyboard.press('Escape')
  const rows = page.locator('.clipboard-item')
  await rows.nth(1).hover()
  assert.equal(await page.locator('aside footer .source').textContent(), '浏览器')
  await page.evaluate(() => host.finish(65536))
  await render(page)
  assert.deepEqual(await details.allTextContents(), ['WEBP', '640 × 480 px', '1.5 KB'])
  await rows.nth(2).hover()
  assert.deepEqual(await details.allTextContents(), ['未知', '未知', '未知'])
  await rows.nth(1).click()
  await page.locator('aside').hover()
  assert.equal(await page.locator('.clipboard-item.active .content-text').textContent(), '图像不可用')
  assert.deepEqual(await details.allTextContents(), ['WEBP', '640 × 480 px', '1.5 KB'])
})

test('键盘切换、窄窗恢复、设置重读、保存失败和暂停分页', async t => {
  const page = await openClipboard(t)
  const split = page.getByRole('button', { name: '分栏预览' })
  const preview = page.locator('aside.record-preview')
  await page.getByRole('button', { name: '代码', exact: true }).click()
  await page.evaluate(() => { host.queries = []; host.search('稀疏') })
  const more = page.getByRole('button', { name: '继续查找' })
  await more.waitFor()
  await split.press('Enter')
  await preview.waitFor()
  await split.press('Space')
  await page.setViewportSize({ width: 360, height: 552 })
  await page.getByText('窗口较窄，已暂用单列').first().waitFor()
  assert.equal(await split.count(), 0)
  assert.equal(await preview.count(), 0)
  await page.locator('.settings-btn').click()
  assert.equal(await split.getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  await page.locator('.clipboard-item').nth(1).click()
  await page.keyboard.press('Space')
  await page.locator('dialog.record-preview[open]').waitFor()
  assert.equal(await page.locator('.preview-text').textContent(), 'const visible = 20;')
  await page.setViewportSize({ width: 720, height: 552 })
  await preview.waitFor()
  assert.equal(await page.locator('.record-preview').count(), 1)
  assert.equal(await page.locator('.preview-text').textContent(), 'const visible = 20;')
  assert.deepEqual(await page.evaluate(() => host.layouts), ['split'])
  assert.deepEqual(await page.evaluate(() => host.writes), [])
  assert.deepEqual(await page.evaluate(() => host.queries.map(q => q[0])), [1, 2, 3])
  await more.click()
  await render(page)
  assert.deepEqual(await page.evaluate(() => host.queries.map(q => q[0])), [1, 2, 3, 4, 5])
  await page.reload()
  await preview.waitFor()
  await page.evaluate(() => { localStorage.layout = 'compact' })
  await page.locator('.settings-btn').click()
  await page.locator('.settings-dialog[open]').waitFor()
  assert.equal(await preview.count(), 0)
  await page.evaluate(() => { host.fail = true })
  await page.locator('.settings-dialog').getByRole('button', { name: '分栏预览' }).click()
  await page.locator('.settings-dialog .layout-notice').filter({ hasText: '布局未保存' }).waitFor()
  await page.keyboard.press('Escape')
  await preview.waitFor()
  await page.evaluate(() => host.enter())
  await preview.waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => host.writes), [])
})

const declaration = 'const visible = "<script>示例</script>";'
const first = `\r\n\t${declaration}\r\n\t// ${'长行'.repeat(80)}\r\n` + '  // 示例\n'.repeat(197)
const second = 'x'.repeat(16383)
const last = '😀末尾\r\n  '
const code = { id: 17, type: 'text', content: first + second + last, appName: '编辑器', timestamp: Date.now() }

test('分栏 Shift 切换已展开的长文本和文件列表，保留展开状态并回到顶部', async t => {
  const texts = [1, 2].map(id => ({ id, type: 'text', content: `第 ${id} 份会议记录\n`.repeat(80) }))
  const files = [3, 4].map(id => ({
    id, type: 'file', files: Array.from({ length: 30 }, (_, i) => ({ name: `${id}-${i}.txt`, path: `/${id}/${i}.txt` }))
  }))
  const page = await openClipboard(t, { records: [...texts, ...files] })
  await page.getByRole('button', { name: '分栏预览' }).click()
  const body = page.locator('aside .preview-body')
  const expand = body.locator('.expand-btn')
  for (const start of [0, 2]) {
    // 两边都先展开，避免切到短内容时浏览器自动夹紧滚动位置，掩盖复位失效。
    for (const index of [start, start + 1]) {
      await page.getByRole('option').nth(index).click()
      await expand.click()
    }
    for (const [key, index] of [['Shift+ArrowUp', start], ['Shift+ArrowDown', start + 1]]) {
      assert.ok(await body.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop }) > 0)
      await page.keyboard.press(key)
      assert.equal(await expand.getAttribute('aria-expanded'), 'true')
      assert.equal(await body.evaluate(el => el.scrollTop), 0)
      if (start === 0) assert.equal(await body.locator('.preview-text').textContent(), texts[index].content)
      else assert.equal(await body.locator('.file-name small').first().textContent(), files[index - start].files[0].path)
    }
  }
  assert.deepEqual(await page.evaluate(() => host.writes), [])
})

test('分栏切换长代码时重置两轴滚动、段号和自动换行，Shift 复制仍使用原文', async t => {
  const other = { ...code, id: 18, content: code.content.replace('visible', 'another') }
  const page = await openClipboard(t, { records: [code, other] })
  const button = name => page.getByRole('button', { name, exact: true })
  await button('分栏预览').click()
  const block = page.locator('aside .code-block')
  // 两条代码都停在首段，确保复用同一个滚动区域时也能复位。
  assert.ok(await block.evaluate(el => {
    el.scrollTo(el.scrollWidth, el.scrollHeight)
    return el.scrollLeft > 0 && el.scrollTop > 0
  }))
  await page.keyboard.press('Shift+ArrowDown')
  assert.equal(await block.textContent(), first.replace('visible', 'another'))
  assert.deepEqual(await block.evaluate(el => [el.scrollLeft, el.scrollTop]), [0, 0])
  await page.keyboard.press('Control+c')
  await button('自动换行').click()
  await button('继续查看').click()
  assert.equal(await block.textContent(), second)
  await page.keyboard.press('Shift+ArrowUp')
  assert.equal(await block.textContent(), first)
  assert.equal(await button('自动换行').getAttribute('aria-pressed'), 'false')
  assert.deepEqual(await block.evaluate(el => [el.scrollLeft, el.scrollTop]), [0, 0])
  assert.deepEqual(await page.evaluate(() => host.writes), [
    [{ type: 'text', content: `${code.content}\n${other.content}` }, false]
  ])
})

async function selectVisible(page, block) {
  const { left, right, y } = await block.locator('code').evaluate(el => {
    const range = document.createRange()
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (walker.nextNode() && !walker.currentNode.textContent.includes('visible')) {}
    const start = walker.currentNode.textContent.indexOf('visible')
    range.setStart(walker.currentNode, start)
    range.setEnd(walker.currentNode, start + 'visible'.length)
    const { left, right, top, height } = range.getBoundingClientRect()
    return { left, right, y: top + height / 2 }
  })
  await page.mouse.move(left + 1, y)
  await page.mouse.down()
  await page.mouse.move(right - 1, y, { steps: 5 })
  await page.mouse.up()
  assert.equal(await page.evaluate(() => getSelection().toString()), 'visible')
}

for (const [theme, scale, background, foreground, accent] of [
  ['light', 1.25, 'rgba(95, 143, 132, 0.06)', 'rgb(25, 44, 43)', 'rgb(0, 105, 86)'],
  ['dark', 1.5, 'rgba(152, 209, 193, 0.043)', 'rgb(237, 245, 244)', 'rgb(130, 223, 196)']
]) {
  test(`${theme} 主题、${scale * 100}% 像素缩放：两种布局的代码底色、换行、分段、局部和整条复制`, async t => {
    const page = await openClipboard(t, { records: [code], deviceScaleFactor: scale })
    await page.emulateMedia({ colorScheme: theme })
    const block = page.locator('.record-preview pre')
    const summary = page.locator('.clipboard-item.active .content-text')
    const button = name => page.getByRole('button', { name, exact: true })
    for (const split of [false, true]) {
      if (split) await button('分栏预览').click()
      else await page.keyboard.press('Space')
      await block.waitFor()
      assert.equal(await summary.textContent(), declaration)
      assert.deepEqual(await summary.evaluate(el => {
        const s = getComputedStyle(el)
        return [s.backgroundColor, s.color, s.borderLeftColor, s.borderLeftWidth, s.height, s.textOverflow]
      }), [background, foreground, accent, '2px', '24px', 'ellipsis'])
      assert.equal(await block.textContent(), first)
      assert.equal(await block.locator('script').count(), 0)
      assert.deepEqual(await block.evaluate(el => {
        const s = getComputedStyle(el)
        return [s.backgroundColor, s.color, s.tabSize, s.whiteSpace, el.scrollWidth > el.clientWidth]
      }), [theme === 'light' ? 'rgb(32, 39, 52)' : 'rgb(13, 17, 26)', 'rgb(230, 237, 245)', '4', 'pre', true])
      assert.equal(await page.locator('.preview-body').evaluate(el => el.scrollWidth <= el.clientWidth), true)
      await button('自动换行').press('Space')
      assert.equal(await button('自动换行').getAttribute('aria-pressed'), 'true')
      assert.equal(await block.evaluate(el => el.scrollWidth <= el.clientWidth), true)
      await selectVisible(page, block)
      await page.keyboard.press('ControlOrMeta+c')
      assert.deepEqual(await page.evaluate(() => host.copies.splice(0)), ['visible'])
      assert.deepEqual(await page.evaluate(() => host.writes), [])
      await block.evaluate(el => { getSelection().removeAllRanges(); el.scrollTop = el.scrollHeight })
      await page.keyboard.press('ControlOrMeta+c')
      assert.equal(await button('上一段').isDisabled(), true)
      await button('继续查看').press('Enter')
      assert.equal(await block.textContent(), second)
      assert.equal(await block.evaluate(el => el.scrollTop), 0)
      assert.equal(await block.evaluate(el => el.scrollWidth <= el.clientWidth), true)
      await button('复制整条').click()
      assert.deepEqual(await page.evaluate(() => host.writes.splice(0)), [[code.id, false], [code.id, false]])
      await button('继续查看').press('Enter')
      await page.keyboard.press('Enter')
      assert.equal(await block.textContent(), last)
      assert.equal(await button('已到末段').isDisabled(), true)
      await button('上一段').click()
      assert.equal(await block.textContent(), second)
      await button('上一段').press('Enter')
      await page.keyboard.press('Enter')
      assert.equal(await block.textContent(), first)
      assert.deepEqual(await page.evaluate(() => host.writes), [])
      if (!split) await page.keyboard.press('Escape')
    }
    assert.equal(await page.evaluate(() => host.queries.length), 1)
  })
}

test('切换记录重置代码段，纯文本和链接沿用原样，收藏和多选使用未截断的原文', async t => {
  const plain = { ...code, id: 18, content: '会议记录\n'.repeat(12) }
  const link = { ...code, id: 19, content: ' https://example.org/docs ' }
  const short = { ...code, id: 20, content: '\n'.repeat(12) + '\t```js\nlet a = 1;\n```' }
  const records = [code, plain, link, short]
  const page = await openClipboard(t, { records, favorites: [{ ...code, remark: '测试备注' }, short] })
  const tab = name => page.locator('.tab-item').filter({ hasText: name }).click()
  const rows = page.locator('.clipboard-item')
  const block = page.locator('.record-preview pre')
  const button = name => page.getByRole('button', { name, exact: true })
  await button('分栏预览').click()
  await tab('文本')
  assert.deepEqual(await rows.locator('.code-summary .content-text').allTextContents(), [declaration, '```js'])
  await rows.first().locator('.selection-checkbox').click()
  await page.getByText('选择记录后在此预览').waitFor()
  assert.equal(await button('复制整条').count(), 0)
  await rows.first().click()
  await button('继续查看').click()
  await rows.nth(3).click()
  assert.equal(await block.textContent(), short.content)
  assert.equal(await button('继续查看').count(), 0)
  await rows.first().click()
  assert.equal(await block.textContent(), first)
  await rows.nth(1).click()
  assert.equal(await block.count(), 0)
  await button('展开全文').click()
  assert.equal(await page.locator('.preview-text').textContent(), plain.content)
  await rows.nth(2).click()
  assert.equal(await page.locator('.domain').textContent(), 'example.org')
  assert.equal(await button('自动换行').count(), 0)
  await tab('全部')
  await rows.nth(1).click()
  await rows.first().click({ modifiers: ['ControlOrMeta'] })
  await button('复制整条').click()
  await rows.nth(2).click({ modifiers: ['ControlOrMeta'] })
  await button('复制').click()
  await tab('代码')
  assert.equal(await rows.locator('.code-summary').count(), 2)
  await tab('收藏')
  assert.equal(await rows.locator('.code-summary').count(), 2)
  await page.setViewportSize({ width: 360, height: 460 })
  await rows.first().click()
  await page.keyboard.press('Space')
  await button('继续查看').click()
  await button('复制整条').click()
  assert.equal(await page.locator('dialog.record-preview').evaluate(el => el.scrollWidth <= el.clientWidth), true)
  assert.deepEqual(await page.evaluate(() => host.writes), [
    [code.id, false],
    [{ type: 'text', content: [plain.content, code.content, link.content].join('\n') }, false],
    [{ type: 'text', content: code.content }, false]
  ])
})

test('星标撤销、快捷模板、分组标签编辑和原文粘贴', async t => {
  const page = await openClipboard(t, { records: historyRows() })
  await page.evaluate(() => {
    host.saved = []
    ztools.db.promises.get = async () => ({ favorites: structuredClone(host.saved) })
    ztools.db.promises.put = async doc => { host.saved = doc.favorites; return { ok:true } }
  })
  await page.keyboard.press('Control+d')
  await page.getByText('撤销', {exact:true}).click()
  assert.deepEqual(await page.evaluate(() => host.saved), [])
  await page.keyboard.press('Control+k')
  await page.locator('.settings-dialog[open]').waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+7')
  await page.getByText('新建模板').click()
  await page.getByLabel('模板正文').fill('第一行\n第二行')
  await page.getByLabel('备注', {exact:true}).fill('问候')
  await page.getByLabel('分组', {exact:true}).fill('工作')
  await page.getByLabel('标签', {exact:true}).fill('邮件，答复')
  await page.locator('.dialog-footer .btn-confirm').click()
  await page.keyboard.press('Control+7')
  await page.getByLabel('筛选分组').selectOption({label:'工作'})
  await page.getByLabel('筛选标签').selectOption({label:'邮件'})
  await page.locator('.collection').getByText('快捷模板',{exact:true}).click()
  await page.locator('.clipboard-item').first().hover()
  await page.getByTitle('编辑收藏').click()
  await page.getByLabel('备注', {exact:true}).fill('新问候')
  await page.locator('.dialog-footer .btn-confirm').click()
  await page.locator('.meta-remark').getByText('新问候').or(page.getByText('新问候',{exact:true})).first().waitFor()
  await page.locator('.paste-btn').click()
  assert.deepEqual(await page.evaluate(() => host.writes), [[{type:'text',content:'第一行\n第二行'},true]])
})

test('自定义合并、JSON 视图切换与搜索高亮', async t => {
  const page = await openClipboard(t, {records: [{id:1,type:'text',content:'{"n":12345678901234567890}'},{id:2,type:'text',content:'末行'}]})
  await page.keyboard.press('Shift+ArrowDown')
  await page.getByLabel('合并分隔符').selectOption('custom')
  await page.getByLabel('自定义分隔符').fill(' | ')
  await page.locator('.copy-btn').click()
  assert.deepEqual(await page.evaluate(() => host.writes), [[{type:'text',content:'{"n":12345678901234567890} | 末行'},false]])
  await page.locator('.clipboard-item').first().click()
  await page.getByRole('button',{name:'分栏预览'}).click()
  await page.getByText('格式化',{exact:true}).click()
  assert.match(await page.locator('pre').textContent(), /12345678901234567890/)
  await page.getByText('折叠',{exact:true}).click()
  await page.getByText('复制整条').click()
  assert.deepEqual(await page.evaluate(() => host.writes.at(-1)), [1,false])
  await page.evaluate(() => host.search('末行'))
  await page.locator('mark').waitFor()
})

test('拖动和键盘排序同步数字键、方向键和重开；齿轮直达设置，主题可保存，顺序可复位', async t => {
  const page = await openClipboard(t)
  const tabs = page.locator('.tab-item')
  const labels = () => tabs.allTextContents()
  await tabs.nth(4).dragTo(tabs.nth(1))
  assert.deepEqual(await labels(), ['全部','图像','文本','代码','链接','文件','收藏'])
  await tabs.nth(2).focus()
  await page.keyboard.press('Alt+ArrowLeft')
  assert.deepEqual(await labels(), ['全部','文本','图像','代码','链接','文件','收藏'])
  await page.keyboard.press('Control+3')
  assert.equal(await page.locator('.tab-item.active').innerText(), '图像')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.locator('.tab-item.active').innerText(), '代码')
  await page.locator('.settings-btn').click()
  assert.equal(await page.locator('dialog:modal').count(), 1)
  const dialog = page.locator('.settings-dialog[open]')
  await dialog.getByRole('button', { name: '海湾' }).click()
  const accent = () => page.locator('.tab-item.active').evaluate(el => getComputedStyle(el).color)
  await page.emulateMedia({colorScheme:'light', reducedMotion:'reduce'})
  await page.reload()
  await tabs.first().waitFor()
  assert.equal((await labels())[2], '图像')
  assert.equal(await accent(), 'rgb(21, 93, 152)')
  await page.emulateMedia({colorScheme:'dark'})
  assert.equal(await accent(), 'rgb(137, 198, 255)')
  await page.keyboard.press('Control+k')
  await dialog.getByLabel('自定义主题色').fill('#2a7e61')
  assert.equal(await page.evaluate(() => localStorage.theme), '#2a7e61')
  await dialog.getByText('恢复默认').click()
  await page.keyboard.press('Escape')
  assert.equal((await labels())[4], '图像')
})

test('图片在列表等比展示，混合行高往返切换保留首行和偏移，悬停不挤压摘要', async t => {
  const content = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="blue"/></svg>')
  const favorites = historyRows().map((r,i) => i % 3 ? { ...r, timestamp: Date.now() } :
    { id:i, type:'image', content, size:'320 * 180', timestamp:Date.now(), appName:'画图' })
  const page = await openClipboard(t, { favorites })
  await page.keyboard.press('Control+7')
  const list = page.locator('.clipboard-list')
  const thumb = list.locator('.thumbnail').first()
  await thumb.evaluate(el => el.decode())
  assert.ok(await thumb.evaluate(el => el.naturalWidth === 320 && el.clientWidth >= 140 &&
    el.clientHeight >= 80 && getComputedStyle(el).objectFit === 'contain'))
  assert.equal(await page.locator('.record-preview').count(), 0)
  assert.equal(await list.locator('.image-row .content-text').count(), 0)
  assert.doesNotMatch(await page.locator('.action-bar').textContent(), /320|180|画图/)
  await page.locator('.preview-btn').click()
  await page.locator('.image-preview').evaluate(el => el.decode())
  assert.equal(await page.locator('.image-details dd').nth(1).textContent(), '320 × 180 px')
  for (const selector of ['.image-details', '.image-footer']) {
    assert.equal(await page.locator(selector).evaluate(el => getComputedStyle(el).fontSize), '11px')
  }
  await page.keyboard.press('Escape')
  const row = page.locator('.clipboard-item').nth(1)
  const width = () => row.locator('.summary').evaluate(el => el.offsetWidth)
  const initial = await width()
  await row.hover()
  assert.equal(await width(), initial)
  assert.equal(await row.locator('.meta-time').isVisible(), false)
  await list.evaluate(el => { el.scrollTop = el.children[9].offsetTop + 35 })
  for (const name of ['分栏预览','紧凑列表']) {
    await page.getByRole('button', { name }).click()
    await render(page)
    assert.equal(await list.evaluate(el => el.scrollTop - el.children[9].offsetTop), 35)
  }
})

test('链接摘要保留端口和路径，打开按钮横排，最窄预览及弹窗显示原文且不自动访问', async t => {
  const addresses = [
    'http://127.0.0.1:7864/v1',
    'https://workspace.example.org/account?lang=zh#overview',
    'https://docs.example.org/' + 'a'.repeat(1250)
  ]
  const records = addresses.map((content, id) => ({ id, type: 'text', content }))
  const page = await openClipboard(t, { records })
  await page.evaluate(() => {
    host.opened = []
    ztools.shellOpenExternal = url => host.opened.push(url)
  })
  await page.getByRole('button', {name: '分栏预览'}).click()
  await page.locator('.tab-item').filter({ hasText:'链接' }).click()
  const rows = page.locator('.clipboard-item')
  const open = page.getByRole('button', {name: '打开链接'})
  assert.equal(await rows.first().locator('.content-text').textContent(), '127.0.0.1:7864/v1')
  assert.equal(await page.locator('.domain').textContent(), '127.0.0.1:7864')
  assert.ok(await open.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight &&
    el.clientWidth >= 70 && el.querySelector('span').getClientRects().length === 1))
  assert.equal(await page.locator('.preview-text').textContent(), addresses[0])
  await page.evaluate(() => { localStorage.splitPercent = '65'; host.out(); host.enter() })
  await page.setViewportSize({width:720, height:500})
  await rows.nth(1).click()
  assert.equal(await page.locator('.domain').textContent(), 'workspace.example.org')
  assert.equal(await open.locator('span').isVisible(), false)
  assert.ok(await page.locator('.link-body').evaluate(el => el.scrollWidth <= el.clientWidth))
  assert.deepEqual(await page.evaluate(() => host.opened), [])
  await open.click()
  assert.deepEqual(await page.evaluate(() => host.opened), [addresses[1]])
  await rows.nth(2).click()
  await page.getByRole('button', {name: '展开全文'}).click()
  assert.equal(await page.locator('.preview-text').textContent(), addresses[2])
  assert.ok(await page.locator('.link-body').evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.getByRole('button', {name: '紧凑列表'}).click()
  await page.locator('.preview-btn').click()
  assert.ok(await open.locator('span').isVisible())
  assert.equal(await page.locator('dialog .preview-text').textContent(), addresses[2])
})

test('悬浮缩放不占图片高度，移出隐藏，键盘聚焦可操作', async t => {
  const content = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="900"/>')
  const page = await openClipboard(t, {favorites:[{type:'image', id:2, content}]})
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.keyboard.press('Control+7')
  await page.locator('.preview-btn').click()
  const bar = page.locator('.zoom-tools')
  const image = page.locator('.image-preview')
  await image.evaluate(el => el.decode())
  const opacity = () => bar.evaluate(el => getComputedStyle(el).opacity)
  const height = await image.evaluate(el => el.clientHeight)
  assert.equal(await opacity(), '0')
  await image.hover()
  assert.equal(await opacity(), '1')
  assert.equal(await image.evaluate(el => el.clientHeight), height)
  await bar.getByText('150%').click()
  await page.mouse.move(0,0)
  assert.equal(await opacity(), '0')
  await page.locator('[aria-label="关闭预览"]').focus()
  await page.keyboard.press('Tab')
  // 放大后，可滚动的图片区域也会被 Chrome 纳入焦点顺序。
  if (await page.locator('.image-stage:focus').count()) await page.keyboard.press('Tab')
  assert.equal(await opacity(), '1')
  await page.keyboard.press('Enter')
  assert.equal(await bar.getByText('适应').getAttribute('aria-pressed'), 'true')
})

test('代码语法按需加载，切换语言保留原文，选择新记录恢复自动识别', async t => {
  const content = 'interface Profile { name: string }'
  const page = await openClipboard(t, {records:[{id:1,type:'text',content},{id:2,type:'text',content:'def double(x):\n    return x * 2'}]})
  await page.getByRole('button',{name:'分栏预览'}).click()
  const select = page.getByLabel('代码语言')
  await page.locator('.hljs-keyword').first().waitFor()
  assert.match(await select.locator('option:checked').textContent(), /TypeScript/)
  await select.selectOption('plaintext')
  assert.equal(await page.locator('.hljs-keyword').count(), 0)
  assert.equal(await page.locator('pre').textContent(), content)
  await page.locator('.clipboard-item').nth(1).click()
  assert.match(await select.locator('option:checked').textContent(), /Python/)
  await page.locator('.hljs-number').waitFor()
})
