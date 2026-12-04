import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron as electron, expect } from '@playwright/test'

async function useTestDisplay(electronApp, displayName) {
  await electronApp.evaluate(async ({ app, BrowserWindow, screen }, name) => {
    await app.whenReady()
    const displays = screen.getAllDisplays()
    const display = displays.find(item => item.label === name)
    if (!display) {
      throw new Error(`找不到 E2E 屏幕「${name}」，当前屏幕为 ${displays.map(item => item.label).join('、')}`)
    }

    const { x, y, width, height } = display.workArea
    const center = { x: Math.floor(x + width / 2), y: Math.floor(y + height / 2) }
    // ZTools uses the cursor display again when showing or resizing its main panel.
    // Override only this isolated instance's Electron API.
    screen.getCursorScreenPoint = () => center
    app.focus = () => {}

    function placeWindow(window) {
      const bounds = window.getBounds()
      if (bounds.width <= 1 || bounds.height <= 1) return
      window.sdqdE2EWasFocused = window.isFocused()
      window.on('focus', () => { window.sdqdE2EWasFocused = true })
      window.setFocusable(false)
      window.focus = () => {}
      window.show = window.showInactive.bind(window)
      window.setPosition(
        Math.max(x, Math.floor(center.x - bounds.width / 2)),
        Math.max(y, Math.floor(center.y - bounds.height / 2)),
      )
    }
    app.on('browser-window-created', (_event, window) => placeWindow(window))
    BrowserWindow.getAllWindows().forEach(placeWindow)
  }, displayName)
}

export async function boot(root) {
  const executablePath = process.env.ZTOOLS_E2E_EXECUTABLE_PATH
  if (!executablePath || !path.isAbsolute(executablePath)) throw new Error('请设置当前运行的 ZTools 可执行文件路径')
  await fs.access(executablePath, constants.X_OK)
  const legacyPath = path.join(root, 'legacy')
  await fs.mkdir(legacyPath, { recursive: true })
  const appRoot = process.env.ZTOOLS_E2E_APP_ROOT
  const env = { ...process.env, ZTOOLS_E2E: '1', ZTOOLS_DATA_ROOT: path.join(root, 'host'), ZTOOLS_LEGACY_USER_DATA_PATH: legacyPath }
  if (appRoot && !env.ZTOOLS_SETTING_DEV_SERVER_URL) {
    env.ZTOOLS_SETTING_DEV_SERVER_URL = pathToFileURL(path.join(appRoot, 'internal-plugins/setting/dist/index.html')).href
  }
  const app = await electron.launch({ executablePath, args: appRoot ? [appRoot] : [], cwd: appRoot, env, colorScheme: null })
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME ?? (process.platform === 'darwin' ? '虚拟 16:9' : undefined)
  if (displayName) {
    try {
      await useTestDisplay(app, displayName)
    } catch (error) {
      await app.close()
      throw error
    }
  }
  return app
}

export function executeView(app, fragment, source) {
  return app.evaluate(({ webContents }, { fragment, source }) => {
    const view = webContents.getAllWebContents().find(contents => contents.getURL().includes(fragment) && !contents.isLoading())
    return view?.executeJavaScript(source) ?? null
  }, { fragment, source })
}

export async function closeTestApp(app) {
  if (!app) return
  // Let Playwright close every window in the isolated host before quitting.
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.setClosable(true)
  })
  await app.close()
}

export async function settings(app) {
  const root = await app.firstWindow()
  const input = root.locator('.search-input')
  const result = root.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first()
  await expect(input).toBeVisible()
  await expect.poll(async () => {
    if (await result.isVisible()) return true
    if (await input.inputValue() !== '通用设置') await input.fill('通用设置')
    return false
  }).toBe(true)
  await result.click()
  const run = source => executeView(app, process.env.ZTOOLS_SETTING_DEV_SERVER_URL ?? '/internal-plugins/setting/', source)
  await expect.poll(() => run('Boolean(window.ztools?.internal?.launch)')).toBe(true)
  return run
}

export async function install(run, directory) {
  const manifest = path.join(directory, 'plugin.json')
  expect(await run(`ztools.internal.importDevPlugin(${JSON.stringify(manifest)})`)).toMatchObject({ success: true })
  const { name } = JSON.parse(await fs.readFile(manifest, 'utf8'))
  expect(await run(`ztools.internal.installDevPlugin(${JSON.stringify(name)})`)).toMatchObject({ success: true })
}

export async function launch(run, directory, code, type = 'text', payload = '') {
  const action = { path: directory, type: 'plugin', name: '闪电启动', featureCode: code, param: { code, type, payload } }
  expect(await run(`ztools.internal.launch(${JSON.stringify(action)})`)).toMatchObject({ success: true })
}

export async function screenshot(app, fragment, testInfo, name) {
  const image = await app.evaluate(async ({ BrowserWindow, screen, webContents }, { fragment, displayName }) => {
    const view = webContents.getAllWebContents().find(contents => contents.getURL().includes(fragment) && !contents.isLoading())
    if (displayName) {
      const window = BrowserWindow.getAllWindows().find(item =>
        item.webContents.id === view.id ||
        item.contentView.children.some(child => child.webContents?.id === view.id))
      const bounds = window?.getBounds()
      const area = screen.getAllDisplays().find(item => item.label === displayName)?.bounds
      if (!bounds || !area || bounds.x < area.x || bounds.y < area.y ||
          bounds.x + bounds.width > area.x + area.width || bounds.y + bounds.height > area.y + area.height ||
          (window.isFocused() || window.sdqdE2EWasFocused)) {
        throw new Error(`截图时插件窗口须位于「${displayName}」且未取得系统焦点`)
      }
    }
    await view.executeJavaScript(`(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const motions = document.getAnimations().filter(animation =>
        animation.playState === 'running' && Number.isFinite(animation.effect.getComputedTiming().endTime))
      await Promise.allSettled(motions.map(animation => animation.finished))
      await new Promise(resolve => requestAnimationFrame(resolve))
    })()`)
    return (await view.capturePage()).toPNG().toString('base64')
  }, { fragment, displayName: process.env.ZTOOLS_E2E_DISPLAY_NAME ?? (process.platform === 'darwin' ? '虚拟 16:9' : undefined) })
  const target = testInfo.outputPath(name + '.png')
  await fs.writeFile(target, Buffer.from(image, 'base64'))
  await testInfo.attach(name, { path: target, contentType: 'image/png' })
}
