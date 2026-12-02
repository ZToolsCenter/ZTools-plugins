import { expect, test } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boot, closeTestApp, executeView, install, launch, screenshot, settings } from './host.js'
import { installWebsiteFixtures, providerInput } from './fixtures.js'

const production = fileURLToPath(new URL('../../src-ztools', import.meta.url))
const fragment = '/translatehub/dist/window.html'
const isMac = process.platform === 'darwin'
const isWindows = process.platform === 'win32'
const supportsWindowOpacity = isMac || isWindows

function windowState(app) {
  return app.evaluate(({ BrowserWindow, screen }, fragment) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes(fragment))
    if (!window) return null
    return {
      id: window.id,
      focused: window.isFocused(),
      display: screen.getDisplayMatching(window.getBounds()).label,
      visible: window.isVisible(),
      minimized: window.isMinimized(),
      pinned: window.isAlwaysOnTop(),
      opacity: window.getOpacity(),
      size: window.getSize(),
    }
  }, fragment)
}

async function closeTranslationWindow(app, page) {
  if (!isMac) {
    await page.getByRole('button', { name: '关闭窗口' }).click()
    return
  }
  await app.evaluate(({ BrowserWindow }, fragment) => {
    BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes(fragment)).close()
  }, fragment)
}

test('真实 ZTools 中验证聚合网页、配置和独立窗口', async ({}, testInfo) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'translatehub-e2e-'))
  const directory = path.join(root, 'translatehub')
  let app
  try {
    await fs.cp(production, directory, { recursive: true })
    app = await boot(root)
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    await installWebsiteFixtures(app)
    const run = await settings(app)
    await install(run, directory)
    const open = (type = 'text', text = '') => launch(run, directory, 'translatehub', type, text)
    await open('over', 'Hello, world!')
    await expect.poll(() => windowState(app)).toMatchObject({ visible: true, size: [1280, 800] })
    if (process.env.ZTOOLS_E2E_DISPLAY_NAME) {
      expect(await windowState(app)).toMatchObject({
        display: process.env.ZTOOLS_E2E_DISPLAY_NAME, focused: false,
      })
    }
    const id = (await windowState(app)).id
    const view = script => executeView(app, fragment, script)
    const page = app.windows().find(page => page.url().includes(fragment))
    const tabs = page.getByRole('tab')
    await expect(page.locator('.tab .drag')).toHaveCSS('-webkit-app-region', 'drag')
    await expect(page.getByRole('button', { name: '关闭窗口' })).toHaveCount(isMac ? 0 : 1)
    await expect(page.getByRole('button', { name: '隐藏窗口 (Esc)', exact: true })).toHaveCount(isMac ? 0 : 1)
    if (isMac) {
      const nativeControls = await app.evaluate(({ BrowserWindow }, id) => {
        const window = BrowserWindow.fromId(id)
        return {
          position: window.getWindowButtonPosition?.() ?? window.getTrafficLightPosition?.(),
          closable: window.isClosable(),
          minimizable: window.isMinimizable(),
          maximizable: window.isMaximizable(),
          fullscreenable: window.isFullScreenable(),
        }
      }, id)
      expect(nativeControls).toEqual({
        position: { x: 15, y: 13 },
        closable: true,
        minimizable: true,
        maximizable: false,
        fullscreenable: false,
      })
      expect(await view("document.querySelector('.provider-tab').getBoundingClientRect().left")).toBeGreaterThan(75)
    }
    await expect(tabs).toHaveText(['腾讯翻译', '有道翻译', '搜狗翻译'])
    await expect(page.locator('.tab')).toHaveCSS('box-shadow', 'none')
    await expect(page.locator('.tab')).toHaveCSS('padding-bottom', '0px')
    await expect.poll(() => providerInput(app, 'fanyi.qq.com')).toBe('Hello, world!')
    await expect.poll(() => view("Array.from(document.querySelectorAll('.tab-content img')).every(img => img.complete && img.naturalWidth > 0)")).toBe(true)
    const titlebarColors = () => view(`[
      getComputedStyle(document.querySelector('.tab')).backgroundColor,
      getComputedStyle(document.querySelector('.provider-tab:not(.is-active)')).backgroundColor,
      getComputedStyle(document.querySelector('.provider-tab.is-active')).backgroundColor,
      getComputedStyle(document.querySelector('.tab')).color,
    ]`)
    const titlebarBackground = isWindows ? 'rgba(128, 128, 128, 0.03)' : 'rgba(0, 0, 0, 0)'
    await expect.poll(titlebarColors).toEqual([
      titlebarBackground, 'rgba(0, 0, 0, 0)', 'rgba(255, 255, 255, 0.55)', 'rgb(32, 33, 36)',
    ])
    await page.getByRole('tab', { name: '有道翻译' }).hover()
    const hoveredTab = () => view(`(() => {
      const tab = document.querySelector('.provider-tab:not(.is-active):hover')
      if (!tab) return null
      const highlight = getComputedStyle(tab, '::before')
      const { top, bottom } = tab.getBoundingClientRect()
      const highlightCenter = (top + parseFloat(highlight.top) + bottom - parseFloat(highlight.bottom)) / 2
      const contentCentered = [...tab.querySelectorAll('img, .tab-title, .tab-close')].every(element => {
        const { top, bottom } = element.getBoundingClientRect()
        return Math.abs((top + bottom) / 2 - highlightCenter) < 0.5
      })
      return {
        background: highlight.backgroundColor,
        bottomRadius: highlight.borderBottomLeftRadius,
        topGap: top - document.querySelector('.tab').getBoundingClientRect().top,
        contentCentered,
      }
    })()`)
    await expect.poll(hoveredTab).toEqual({
      background: 'rgba(24, 72, 78, 0.18)', bottomRadius: '10px', topGap: 6, contentCentered: true,
    })
    await screenshot(app, fragment, testInfo, 'main')
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await expect.poll(titlebarColors).toEqual([
      titlebarBackground, 'rgba(0, 0, 0, 0)', 'rgba(255, 255, 255, 0.16)', 'rgba(255, 255, 255, 0.92)',
    ])
    await expect.poll(hoveredTab).toMatchObject({ background: 'rgba(255, 255, 255, 0.12)' })
    await screenshot(app, fragment, testInfo, 'main-dark')
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })

    await providerInput(app, 'fanyi.qq.com', 'Keep the source text')
    const youdaoScrollTop = () => app.evaluate(({ webContents }) => {
      const guest = webContents.getAllWebContents().find(contents =>
        contents.getType() === 'webview' && contents.getURL().startsWith('https://fanyi.youdao.com/'))
      return guest?.executeJavaScript('document.querySelector(".web-frame-content-scroll-container")?.scrollTop')
    })
    await expect.poll(youdaoScrollTop).toBe(176)
    await page.getByRole('tab', { name: '有道翻译' }).click()
    await expect.poll(() => providerInput(app, 'fanyi.youdao.com')).toBe('Keep the source text')
    await expect.poll(youdaoScrollTop).toBe(0)
    await page.getByRole('tab', { name: '搜狗翻译' }).click()
    await expect.poll(() => providerInput(app, 'fanyi.sogou.com')).toBe('Keep the source text')

    await page.getByRole('button', { name: '设置' }).click()
    const providerSettings = page.getByRole('dialog', { name: '设置' })
    const providerSwitches = providerSettings.getByRole('switch')
    await expect(providerSwitches).toHaveCount(9)
    await expect(providerSwitches.nth(2)).toHaveAccessibleName('搜狗翻译')
    await expect(providerSwitches.nth(3)).toHaveAccessibleName('百度翻译')
    await expect(providerSettings).toHaveCSS('background-color', 'rgb(252, 252, 253)')
    await screenshot(app, fragment, testInfo, 'settings')
    const opacitySlider = providerSettings.getByRole('slider', { name: '窗口透明度' })
    if (supportsWindowOpacity) {
      await expect(opacitySlider).toHaveValue('100')
      const { x, y, width, height } = await opacitySlider.boundingBox()
      await page.mouse.move(x + width / 2, y + height / 2)
      await page.mouse.down()
      try {
        await expect(opacitySlider).toHaveValue('70')
        await expect.poll(async () => (await windowState(app)).opacity).toBeCloseTo(0.7, 2)
      } finally {
        await page.mouse.up()
      }
    } else {
      await expect(opacitySlider).toHaveCount(0)
    }
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await expect(providerSettings).toHaveCSS('background-color', 'rgb(37, 38, 41)')
    await screenshot(app, fragment, testInfo, 'settings-dark')
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    const deeplSwitch = providerSettings.getByRole('switch', { name: 'DeepL 翻译' })
    await deeplSwitch.click({ position: { x: 16, y: 16 } })
    await expect(deeplSwitch).toHaveAttribute('aria-checked', 'true')
    await providerSettings.getByRole('switch', { name: '有道翻译' }).click()
    await page.locator('.setting-backdrop').click({ position: { x: 120, y: 130 } })
    await expect(tabs).toHaveText(['腾讯翻译', '搜狗翻译', 'DeepL 翻译'])
    const tabWidth = id => view(`document.querySelector('[data-provider="${id}"]').parentElement.getBoundingClientRect().width`)
    expect(await tabWidth('deepl')).toBeGreaterThan(await tabWidth('qq'))
    await page.getByRole('tab', { name: 'DeepL 翻译' }).click()
    await expect.poll(() => providerInput(app, 'www.deepl.com')).toBe('Keep the source text')

    const additionalProviders = [
      ['bing', 'cn.bing.com'],
      ['caiyunapp', 'fanyi.caiyunapp.com'],
      ['cnki', 'dict.cnki.net'],
      ['google', 'translate.google.com'],
      ['baidu', 'fanyi.baidu.com'],
    ]
    await page.getByRole('button', { name: '设置' }).click()
    for (const [provider] of additionalProviders) {
      await providerSettings.locator('[data-provider="' + provider + '"]').click()
    }
    await page.locator('.setting-backdrop').click({ position: { x: 120, y: 130 } })
    for (const [provider, hostname] of additionalProviders) {
      await page.locator(`[role=tab][data-provider="${provider}"]`).click()
      await expect.poll(() => providerInput(app, hostname)).toBe('Keep the source text')
    }
    await page.getByRole('tab', { name: 'DeepL 翻译' }).click()
    await expect.poll(() => providerInput(app, 'www.deepl.com')).toBe('Keep the source text')
    await page.getByRole('button', { name: '设置' }).click()
    for (const [provider] of additionalProviders) {
      await providerSettings.locator('[data-provider="' + provider + '"]').click()
    }
    await page.locator('.setting-backdrop').click({ position: { x: 120, y: 130 } })

    const guestPages = () => app.evaluate(({ webContents }) => Object.fromEntries(
      webContents.getAllWebContents()
        .filter(contents => contents.getType() === 'webview')
        .map(contents => [contents.getURL(), contents.id]),
    ))
    await expect.poll(async () => Object.keys(await guestPages())).toHaveLength(3)
    const pagesBeforeDrag = await guestPages()
    const moving = page.getByRole('tab', { name: 'DeepL 翻译' })
    const first = page.getByRole('tab', { name: '腾讯翻译' })
    await moving.dragTo(first, { targetPosition: { x: 3, y: 16 } })
    await expect(tabs).toHaveText(['DeepL 翻译', '腾讯翻译', '搜狗翻译'])
    await expect(moving).toHaveAttribute('aria-selected', 'true')
    expect(await guestPages()).toEqual(pagesBeforeDrag)
    await expect.poll(() => providerInput(app, 'www.deepl.com')).toBe('Keep the source text')

    await page.getByRole('button', { name: '置顶窗口', exact: true }).click()
    await expect.poll(() => windowState(app)).toMatchObject({ pinned: true })
    await page.getByRole('button', { name: '取消置顶' }).click()
    await expect.poll(() => windowState(app)).toMatchObject({ pinned: false })

    await app.evaluate(({ webContents }) => {
      const guest = webContents.getAllWebContents().find(item =>
        item.getType() === 'webview' && item.getURL().includes('www.deepl.com'))
      return guest.executeJavaScript("window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }))")
    })
    await expect.poll(() => windowState(app)).toMatchObject({ visible: false })
    await open('over', 'A second entry')
    await expect.poll(() => windowState(app)).toMatchObject({ id, visible: true })
    await expect.poll(() => providerInput(app, 'www.deepl.com')).toBe('A second entry')

    if (isMac) {
      await app.evaluate(({ BrowserWindow }, id) => { BrowserWindow.fromId(id).minimize() }, id)
      await expect.poll(() => windowState(app)).toMatchObject({ id, minimized: true })
      await open('over', 'Restore the minimized window')
      await expect.poll(() => windowState(app)).toMatchObject({ id, visible: true, minimized: false })
      await expect.poll(() => providerInput(app, 'www.deepl.com')).toBe('Restore the minimized window')
      if (process.env.ZTOOLS_E2E_DISPLAY_NAME) {
        expect(await windowState(app)).toMatchObject({ display: process.env.ZTOOLS_E2E_DISPLAY_NAME, focused: false })
      }
    }

    await closeTranslationWindow(app, page)
    await expect.poll(() => windowState(app)).toBe(null)
    await open()
    await expect.poll(() => windowState(app)).toMatchObject({ visible: true })
    expect((await windowState(app)).id).not.toBe(id)
    if (supportsWindowOpacity) expect((await windowState(app)).opacity).toBeCloseTo(0.7, 2)
    await expect.poll(() => view("Array.from(document.querySelectorAll('[role=tab]'), tab => tab.dataset.provider)"))
      .toEqual(['deepl', 'qq', 'sogou'])
    await expect.poll(() => providerInput(app, 'www.deepl.com')).toBe('')

    await closeTestApp(app)
    app = undefined
    app = await boot(root)
    await installWebsiteFixtures(app)
    const reopenedRun = await settings(app)
    await launch(reopenedRun, directory, 'translatehub', 'over', 'Text passed at launch')
    await expect.poll(() => windowState(app)).toMatchObject({ visible: true })
    await expect.poll(() => executeView(app, fragment,
      "Array.from(document.querySelectorAll('[role=tab]'), tab => tab.dataset.provider)"))
      .toEqual(['deepl', 'qq', 'sogou'])

    const reopenedPage = app.windows().find(page => page.url().includes(fragment))
    const reopenedTabs = reopenedPage.getByRole('tab')
    const closeTab = name => reopenedPage.getByRole('button', { name: `关闭 ${name} 标签`, exact: true })
    await expect.poll(() => providerInput(app, 'www.deepl.com')).toBe('Text passed at launch')
    await providerInput(app, 'www.deepl.com', 'Keep the text when closing')
    await closeTab('腾讯翻译').click()
    await expect(reopenedTabs).toHaveText(['DeepL 翻译', '搜狗翻译'])
    await expect(reopenedPage.getByRole('tab', { name: 'DeepL 翻译' })).toHaveAttribute('aria-selected', 'true')
    await closeTab('DeepL 翻译').click()
    await expect(reopenedTabs).toHaveText(['搜狗翻译'])
    await expect.poll(() => providerInput(app, 'fanyi.sogou.com')).toBe('Keep the text when closing')
    await expect(closeTab('搜狗翻译')).toBeDisabled()
    await screenshot(app, fragment, testInfo, 'last-tab')

    await reopenedPage.getByRole('button', { name: '设置' }).click()
    const reopenedSettings = reopenedPage.getByRole('dialog', { name: '设置' })
    if (supportsWindowOpacity) {
      expect((await windowState(app)).opacity).toBeCloseTo(0.7, 2)
      await expect(reopenedSettings.getByRole('slider', { name: '窗口透明度' })).toHaveValue('70')
    }
    const sogouSwitch = reopenedSettings.getByRole('switch', { name: '搜狗翻译' })
    await expect(sogouSwitch).toBeDisabled()
    await expect(sogouSwitch).toHaveAttribute('aria-checked', 'true')
    const qqSwitch = reopenedSettings.getByRole('switch', { name: '腾讯翻译' })
    await expect(qqSwitch).toHaveAttribute('aria-checked', 'false')
    await qqSwitch.click()
    await reopenedPage.locator('.setting-backdrop').click({ position: { x: 120, y: 130 } })
    await reopenedPage.getByRole('tab', { name: '腾讯翻译' }).click()
    await expect.poll(() => providerInput(app, 'fanyi.qq.com')).toBe('Keep the text when closing')
    await closeTab('腾讯翻译').click()
    await expect(reopenedTabs).toHaveText(['搜狗翻译'])
    await expect(reopenedTabs).toHaveAttribute('aria-selected', 'true')

    await closeTranslationWindow(app, reopenedPage)
    await expect.poll(() => windowState(app)).toBe(null)
    await launch(reopenedRun, directory, 'translatehub')
    await expect.poll(() => executeView(app, fragment,
      "Array.from(document.querySelectorAll('[role=tab]'), tab => tab.dataset.provider)"))
      .toEqual(['sogou'])
  } finally {
    try { await closeTestApp(app) }
    finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})

test('百度翻译官网接收原文并显示译文建议', async ({}, testInfo) => {
  test.skip(process.env.ZTOOLS_E2E_LIVE_BAIDU !== '1', '设置 ZTOOLS_E2E_LIVE_BAIDU=1 验证百度官网')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'translatehub-baidu-'))
  const directory = path.join(root, 'translatehub')
  const hostname = 'fanyi.baidu.com'
  let app
  try {
    await fs.cp(production, directory, { recursive: true })
    app = await boot(root)
    await installWebsiteFixtures(app, [hostname])
    const run = await settings(app)
    await install(run, directory)
    const open = (text = '') => launch(run, directory, 'translatehub', text ? 'over' : 'text', text)
    await open('Good morning.')
    await expect.poll(() => providerInput(app, 'fanyi.qq.com')).toBe('Good morning.')
    const page = app.windows().find(page => page.url().includes(fragment))
    await page.getByRole('button', { name: '设置' }).click()
    await page.getByRole('switch', { name: '百度翻译' }).click()
    await page.locator('.setting-backdrop').click({ position: { x: 120, y: 130 } })
    await page.getByRole('tab', { name: '百度翻译' }).click()

    const baiduState = () => app.evaluate(({ webContents }, hostname) => {
      const guest = webContents.getAllWebContents().find(contents =>
        contents.getType() === 'webview' && contents.getURL().startsWith('https://' + hostname + '/'))
      return guest?.executeJavaScript(`(() => {
        const editor = document.querySelector('[data-slate-editor]')
        const text = document.body.innerText
        return {
          path: location.pathname,
          source: editor && [...editor.querySelectorAll('[data-slate-string]')].map(leaf => leaf.textContent).join(''),
          morning: /Good morning\\.\\s*(早上好|早安|早晨好)/.test(text),
          thanks: /Thank you\\.\\s*(谢谢|感谢)/.test(text),
        }
      })()`)
    }, hostname)
    await expect.poll(baiduState, { timeout: 20000 }).toMatchObject({
      path: '/mtpe-individual/transText', source: 'Good morning.', morning: true,
    })
    await screenshot(app, fragment, testInfo, 'baidu-live')
    await open('Thank you.')
    await expect.poll(baiduState, { timeout: 20000 }).toMatchObject({ source: 'Thank you.', thanks: true })
    await open()
    await expect.poll(baiduState).toMatchObject({ source: '' })
  } finally {
    try { await closeTestApp(app) }
    finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})
