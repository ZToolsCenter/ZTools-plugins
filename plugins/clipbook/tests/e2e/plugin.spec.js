import { expect, test, _electron as electron } from '@playwright/test'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const sourceRoot = fileURLToPath(new URL('../../src-ztools/', import.meta.url))
const recordText = '剪贴板构建入口测试'

/**
 * 在目标插件的 WebContentsView 中执行断言或操作。
 * @param {import('@playwright/test').ElectronApplication} app 隔离的 Electron 宿主。
 * @param {string} urlFragment 识别目标页面的 URL 片段。
 * @param {string} expression 在页面执行的表达式。
 * @returns {Promise<unknown>} 表达式结果，页面尚未打开时为 null。
 */
function evaluateView(app, urlFragment, expression) {
  return app.evaluate(async ({ webContents }, { urlFragment, expression }) => {
    const view = webContents.getAllWebContents().find((item) => item.getURL().includes(urlFragment))
    return view ? await view.executeJavaScript(expression) : null
  }, { urlFragment, expression })
}

test('从独立的 src-ztools 目录加载生产页面和 CommonJS preload', async () => {
  const executablePath = process.env.ZTOOLS_E2E_EXECUTABLE_PATH
  const appRoot = process.env.ZTOOLS_E2E_APP_ROOT
  const settingsUrl = process.env.ZTOOLS_SETTING_DEV_SERVER_URL
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME

  // 按显式传入的宿主启动，避免误用其它安装版本。
  expect(executablePath && path.isAbsolute(executablePath), '请指定当前 ZTools 可执行文件的绝对路径').toBe(true)
  await fs.access(executablePath, constants.X_OK)
  if (appRoot) expect(settingsUrl, '源码宿主需要已启动的设置插件开发服务器').toBeTruthy()
  if (displayName) expect(appRoot, '后台显示器夹具需要源码宿主路径').toBeTruthy()

  // Windows 的临时目录可能是 8.3 短路径，统一为 Electron 页面使用的完整路径。
  const dataRoot = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'ztools-clipbook-build-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const pluginRoot = path.join(dataRoot, 'clipbook')
  const configPath = path.join(pluginRoot, 'plugin.json')
  let app
  try {
    await fs.mkdir(legacyRoot)
    await fs.cp(sourceRoot, pluginRoot, { recursive: true })
    const manifest = JSON.parse(await fs.readFile(configPath, 'utf8'))
    expect(manifest.main).toBe('dist/index.html')
    expect(manifest.preload).toBe('preload/preload.js')
    // 禁用隔离副本的开发入口，确保验证的是随插件目录分发的页面。
    delete manifest.development
    await fs.writeFile(configPath, JSON.stringify(manifest))
    const args = displayName
      ? ['-r', path.join(appRoot, 'tests/e2e/fixtures/background-display.cjs'), appRoot]
      : appRoot ? [appRoot] : []
    app = await electron.launch({
      executablePath,
      args,
      cwd: appRoot || undefined,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot
      }
    })
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeVisible()

    const pageUrl = pathToFileURL(path.join(pluginRoot, manifest.main)).href
    const focusCount = await app.evaluateHandle(({ ipcMain }, url) => {
      const count = { value: 0 }
      ipcMain.on('sub-input-focus', event => {
        if (event.sender.getURL().includes(url)) count.value++
      })
      return count
    }, pageUrl)

    // 模拟旧宿主忽略类型参数，混合分页中只有首条和第 41 条是文本。
    const imagePath = path.join(pluginRoot, 'logo.png')
    const calls = await app.evaluateHandle(({ ipcMain }, { content, imagePath }) => {
      const log = { keywords: [], writes: [], deletes: [], refreshes: 0 }
      const now = Date.now()
      const records = [
        { id: 'clipboard-build-check', type: 'text', content, timestamp: now },
        { id: 'image', type: 'image', imagePath, appName: '画图', timestamp: now - 1 },
        ...Array.from({ length: 38 }, (_, i) => ({
          id: 'file-' + i, type: 'file', files: [], timestamp: now - i - 1
        })),
        { id: 'older', type: 'text', content: '三天前的文本', timestamp: now - 3 * 86400000 }
      ]
      let failedSecondPage = false
      ipcMain.removeHandler('clipboard:get-history')
      ipcMain.handle('clipboard:get-history', (_event, page, pageSize, keyword) => {
        if (log.deletes.length && page === 1) log.refreshes++
        if (keyword) log.keywords.push(keyword)
        // 旧宿主内部异常可能返回空页；显式失败也可能携带输入和正文。
        if (page === 2 && !failedSecondPage) {
          failedSecondPage = true
          return { items: [], total: 0, page, pageSize }
        }
        if (keyword && log.keywords.length === 1) {
          return { success: false, items: [], total: 0, error: `${keyword}：${content}` }
        }
        const matches = keyword ? records.filter(item => item.content?.includes(keyword)) : records
        return {
          items: matches.slice((page - 1) * pageSize, page * pageSize),
          total: matches.length, page, pageSize
        }
      })
      // 只删除夹具中的第一条，另一条返回带正文的失败对象。
      ipcMain.removeHandler('clipboard:delete')
      ipcMain.handle('clipboard:delete', (_event, id) => {
        log.deletes.push(id)
        if (id !== 'clipboard-build-check') return { success: false, error: records.at(-1).content }
        records.shift()
        return { success: true }
      })
      // 两个写入接口分别模拟失败，手动重试复制时成功。全程不操作系统剪贴板。
      for (const channel of ['clipboard:write', 'clipboard:write-content']) {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, (_event, ...args) => {
          log.writes.push([channel, ...args])
          if (channel === 'clipboard:write') return false
          if (log.writes.length === 2) return { success: false, error: args[0].content }
          return true
        })
      }
      return log
    }, { content: recordText, imagePath })
    /**
     * 使用宿主的正常指令入口打开设置或剪贴板。
     * @param {string} target 要执行的指令。
     * @returns {Promise<unknown>} 宿主返回的启动结果。
     */
    const openCommand = (target) => host.evaluate((target) =>
      window.ztools.commands.execute({ target, source: 'global-shortcut', context: { searchQuery: '' } }),
    target)
    expect(await openCommand('通用设置')).toMatchObject({ success: true })

    const settingsPage = evaluateView.bind(null, app, settingsUrl || 'internal-plugins/setting/index.html')
    await expect.poll(() => settingsPage('document.body?.innerText.includes("紧凑顶部栏")')).toBe(true)
    expect(await settingsPage(`ztools.internal.importDevPlugin(${JSON.stringify(configPath)})`))
      .toMatchObject({ success: true })
    expect(await settingsPage(`ztools.internal.installDevPlugin(${JSON.stringify(manifest.name)})`))
      .toMatchObject({ success: true })
    const launchOptions = {
      path: pluginRoot,
      type: 'plugin',
      featureCode: manifest.features[0].code,
      name: manifest.title,
      param: { payload: '', type: 'text' }
    }
    const launched = await settingsPage(`ztools.internal.launch(${JSON.stringify(launchOptions)})`)
    expect(launched, JSON.stringify(launched)).toMatchObject({ success: true })

    const inClipboard = evaluateView.bind(null, app, pageUrl)
    await expect.poll(() => inClipboard('document.querySelector(".clipboard-item")?.textContent'))
      .toContain(recordText)
    const consoleState = await app.evaluateHandle(async ({ webContents }, url) => {
      const state = { listening: false, leaked: false }
      const view = webContents.getAllWebContents().find(item => item.getURL().includes(url))
      // console-message 可能只显示 [object Object]，检查 DevTools 中的对象预览。
      view.debugger.attach()
      view.debugger.on('message', (_event, method, params) => {
        if (method !== 'Runtime.consoleAPICalled' && method !== 'Runtime.exceptionThrown') return
        if (params.args?.[0]?.value === 'clipboard-console-check') state.listening = true
        if (/三天|天前|剪贴板构建入口测试|私密载荷|私密路径/.test(JSON.stringify(params.args ?? params.exceptionDetails))) {
          state.leaked = true
        }
      })
      await view.debugger.sendCommand('Runtime.enable')
      return state
    }, pageUrl)
    await inClipboard(`console.info('clipboard-console-check')`)
    // 夹具不提供分辨率或摘要，直接核对浏览器解码的尺寸和 preload 读取的字节数。
    const png = await fs.readFile(imagePath)
    await expect.poll(() => inClipboard(`document.querySelector('.thumbnail')?.naturalWidth`)).toBe(png.readUInt32BE(16))
    await inClipboard(`document.querySelectorAll('.clipboard-item')[1].click()`)
    await inClipboard(`document.querySelector('.preview-btn').click()`)
    await expect.poll(() => inClipboard(`Array.from(document.querySelectorAll('.image-details dd'), el => el.textContent)`))
      .toEqual(['PNG', `${png.readUInt32BE(16)} × ${png.readUInt32BE(20)} px`, `${Number((png.length / 1024 / 1024).toFixed(2))} MB`])
    expect(await inClipboard(`document.querySelector('.record-preview footer .source').textContent`)).toBe('画图')
    await inClipboard(`document.querySelector('[aria-label="关闭预览"]').click()`)
    const readError = () => inClipboard(`document.querySelector('.load-error span')?.textContent.trim()`)
    const retry = () => inClipboard(`document.querySelector('.load-error button').click()`)
    await inClipboard('document.querySelectorAll(".tab-item")[1].click()')
    await expect.poll(readError).toBe('加载更多记录失败')
    expect(await inClipboard('document.querySelector(".clipboard-item.active .content-text").textContent')).toBe(recordText)
    await retry()
    await expect.poll(() => inClipboard('document.querySelector(".clipboard-list")?.textContent'))
      .toContain('三天前的文本')
    expect(await inClipboard('document.querySelectorAll(".clipboard-item").length')).toBe(2)
    expect(await inClipboard('window.clipbookActionPreferences.read()'))
      .toEqual({ doubleClick: 'paste', enter: 'paste' })
    expect(await inClipboard('window.clipbookHistoryPreferences.readRules()')).toEqual({ days: 0, limit: 0 })
    expect(await inClipboard('window.clipbookViewPreferences.read()')).toEqual({ layout: 'compact', hoverPreview: false, splitPercent: 40 })
    await inClipboard('document.querySelector(".settings-btn").click()')
    await inClipboard('document.querySelector(".clear-btn").click()')
    await expect.poll(() => inClipboard('document.querySelector(".cleanup-info p")?.textContent')).toContain('预计删除 0 条')
    await inClipboard('document.querySelector(".cleanup-dialog footer button").click()')

    const search = host.locator('.search-input')
    await expect(search).toBeFocused()
    await search.evaluate(input => {
      const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', bubbles: true, cancelable: true
      }))
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      input.value = '三'
      enter()
      input.dispatchEvent(new CompositionEvent('compositionend', { data: '三', bubbles: true }))
      input.value = '三天'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      enter()
    })
    await expect.poll(readError).toBe('读取剪贴板历史失败')
    expect(await inClipboard('document.querySelector(".empty-state, .clipboard-item") === null')).toBe(true)
    expect(await calls.jsonValue()).toEqual({ keywords: ['三天'], writes: [], deletes: [], refreshes: 0 })
    await retry()
    await expect.poll(() => inClipboard('document.querySelector(".clipboard-item.active .content-text")?.textContent'))
      .toBe('三天前的文本')
    expect(await consoleState.jsonValue()).toEqual({ listening: true, leaked: false })
    expect(await focusCount.jsonValue()).toEqual({ value: 1 })
    await search.press('Enter')
    const actionNotice = () => inClipboard(`document.querySelector('.action-notice')?.textContent || ''`)
    await expect.poll(actionNotice).toBe('粘贴失败，请先检查目标窗口。')
    expect(await inClipboard('document.querySelector(".clipboard-item.active.selected .content-text")?.textContent'))
      .toBe('三天前的文本')
    expect(await calls.jsonValue()).toEqual({
      keywords: ['三天', '三天'], writes: [['clipboard:write', 'older', true]], deletes: [], refreshes: 0
    })
    // 使用临时数据目录中的真实数据库，核对首次保存的返回值和落库内容。
    await inClipboard(`document.querySelector('.clipboard-item.active').dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    )`)
    await inClipboard(`document.querySelector('.context-menu-item').click()`)
    await inClipboard(`{
      const input = document.querySelector('#favorite-remark')
      input.value = '  测试备注  '
      input.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('.dialog-content .btn-confirm').click()
    }`)
    await expect.poll(() => inClipboard(`document.querySelector('#favorite-remark') === null`)).toBe(true)
    expect(await inClipboard(`ztools.db.promises.get('clipbook_favorites').then(doc =>
      doc.favorites.map(({ id, remark }) => ({ id, remark }))
    )`)).toEqual([{ id: 'older', remark: '测试备注' }])
    await inClipboard(`document.querySelector('.tab-count').closest('button').click()`)
    await expect.poll(actionNotice).toBe('')
    await inClipboard(`document.querySelector('.copy-btn').click()`)
    await expect.poll(actionNotice).toBe('复制失败，请重试。')
    await inClipboard(`document.querySelector('.copy-btn').click()`)
    await expect.poll(actionNotice).toBe('')
    const copy = ['clipboard:write-content', { type: 'text', content: '三天前的文本' }, false]
    await expect.poll(async () => (await calls.jsonValue()).writes).toEqual([
      ['clipboard:write', 'older', true], copy, copy
    ])
    await search.fill('')
    await inClipboard('document.querySelectorAll(".tab-item")[1].click()')
    const texts = () => inClipboard(`Array.from(document.querySelectorAll('.clipboard-item .content-text'), el => el.textContent)`)
    await expect.poll(texts).toEqual([recordText, '三天前的文本'])
    await inClipboard(`{
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))
    }`)
    await inClipboard(`document.querySelector('.dialog-content .btn-confirm').click()`)
    await expect.poll(actionNotice).toBe('有 1 条记录删除失败。')
    await expect.poll(texts).toEqual(['三天前的文本'])
    expect(await calls.jsonValue()).toMatchObject({ deletes: ['clipboard-build-check', 'older'], refreshes: 1 })
    await inClipboard('document.querySelector(".settings-btn").click()')
    await expect.poll(() => inClipboard('document.querySelector(".settings-dialog[open] h2")?.textContent'))
      .toBe('剪贴簿设置')

    await search.evaluate(input => input.blur())
    await inClipboard(`document.querySelector('.settings-dialog .close-btn').click()`)
    await expect(search).toBeFocused()
    expect(await focusCount.jsonValue()).toEqual({ value: 2 })

    // 经宿主退出再唤起同一实例。直接从键盘输入，避免 fill 自动聚焦掩盖问题。
    const keywords = (await calls.jsonValue()).keywords
    const reopen = { ...launchOptions, param: { type: 'text', payload: '私密载荷 /私密路径' } }
    for (const keyword of ['三天', '天前', '三天']) {
      const { refreshes } = await calls.jsonValue()
      await inClipboard('ztools.outPlugin()')
      expect(await settingsPage(`ztools.internal.launch(${JSON.stringify(reopen)})`))
        .toMatchObject({ success: true })
      await expect.poll(async () => (await calls.jsonValue()).refreshes).toBe(refreshes + 1)
      await expect(search).toHaveValue('')
      await expect(search).toBeFocused()
      await host.keyboard.insertText(keyword)
      keywords.push(keyword)
      await expect.poll(async () => (await calls.jsonValue()).keywords).toEqual(keywords)
      await expect.poll(texts).toEqual(['三天前的文本'])
      expect((await calls.jsonValue()).refreshes).toBe(refreshes + 2)
    }
    expect((await calls.jsonValue()).keywords).toEqual(keywords)
    expect(await inClipboard(`{
      const prefs = window.clipbookViewPreferences
      prefs.saveTheme('#155d98')
      prefs.saveOrder(['image','all'])
      ;[prefs.readTheme(), prefs.readOrder()]
    }`)).toEqual(['#155d98', ['image','all']])
    // 使用独立数据库验证偏好实际落盘，历史删除仍只走上面的模拟处理器。
    expect(await inClipboard(`{ clipbookViewPreferences.save('split', true, 47.5); clipbookViewPreferences.read() }`))
      .toEqual({ layout: 'split', hoverPreview: true, splitPercent: 47.5 })
    expect(await inClipboard(`{
      const prefs = window.clipbookHistoryPreferences
      prefs.togglePin('file-0')
      prefs.saveMotion('subtle')
      prefs.saveRules({ days: 0, limit: 100 })
      ;[prefs.readPins(), prefs.readMotion(), prefs.readRules()]
    }`)).toEqual([['file-0'], 'subtle', { days: 0, limit: 100 }])
    await inClipboard('document.querySelector(".settings-btn").click()')
    await inClipboard('document.querySelector(".clear-btn").click()')
    await inClipboard(`{
      const range = document.querySelector('#cleanup-range')
      range.value = 'all'
      range.dispatchEvent(new Event('change'))
    }`)
    // 剩余 40 条中，一条置顶、一条收藏。
    await expect.poll(() => inClipboard('document.querySelector(".confirm-cleanup")?.textContent')).toContain('删除 38 条')
    expect((await calls.jsonValue()).deletes).toEqual(['clipboard-build-check', 'older'])
    expect(await consoleState.jsonValue()).toEqual({ listening: true, leaked: false })

    if (displayName) {
      // 验证窗口完整落在目标屏幕且没有获得系统焦点。
      const state = await app.evaluate(({ BrowserWindow, screen }) => {
        const window = BrowserWindow.getAllWindows().find((item) => item.getTitle() === 'ZTools')
        const rect = window.getBounds()
        const display = screen.getDisplayMatching(rect)
        const bounds = display.bounds
        return {
          name: display.label,
          focused: window.isFocused(),
          inside: rect.x >= bounds.x && rect.x + rect.width <= bounds.x + bounds.width &&
            rect.y >= bounds.y && rect.y + rect.height <= bounds.y + bounds.height
        }
      })
      expect(state).toEqual({ name: displayName, focused: false, inside: true })
    }
  } finally {
    // 只清理本次测试创建的目录与实例。
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
