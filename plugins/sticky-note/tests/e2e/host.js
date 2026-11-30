import { expect, _electron as electron } from '@playwright/test'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export async function boot(root) {
  const executablePath = process.env.ZTOOLS_E2E_EXECUTABLE_PATH
  if (!executablePath || !path.isAbsolute(executablePath)) throw new Error('请提供当前运行的 ZTools 可执行文件路径')
  await fs.access(executablePath, constants.X_OK)
  const appRoot = process.env.ZTOOLS_E2E_APP_ROOT
  const legacy = path.join(root, 'legacy')
  await fs.mkdir(legacy, { recursive: true })
  const env = { ...process.env, ZTOOLS_E2E: '1',
    ZTOOLS_DATA_ROOT: path.join(root, 'host'), ZTOOLS_LEGACY_USER_DATA_PATH: legacy }
  if (appRoot && !env.ZTOOLS_SETTING_DEV_SERVER_URL) {
    const settings = path.join(appRoot, 'internal-plugins/setting/dist/index.html')
    await fs.access(settings)
    env.ZTOOLS_SETTING_DEV_SERVER_URL = pathToFileURL(settings).href
  }
  const app = await electron.launch({ executablePath, args: appRoot ? [appRoot] : [], cwd: appRoot, colorScheme: null, env })
  return app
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
  const run = script => executeView(app, process.env.ZTOOLS_SETTING_DEV_SERVER_URL ?? '/internal-plugins/setting/', script)
  await expect.poll(() => run('Boolean(window.ztools?.internal?.launch)')).toBe(true)
  return run
}

export async function install(run, directory) {
  const config = path.join(directory, 'plugin.json')
  expect(await run(`ztools.internal.importDevPlugin(${JSON.stringify(config)})`)).toMatchObject({ success: true })
  expect(await run("ztools.internal.installDevPlugin('sticky-note')")).toMatchObject({ success: true })
}

export async function launch(run, directory, code) {
  const action = { path: directory, type: 'plugin', name: '悬浮便签', featureCode: code, param: { code, type: 'text', payload: '' } }
  expect(await run(`ztools.internal.launch(${JSON.stringify(action)})`)).toMatchObject({ success: true })
}

export function executeView(app, fragment, script) {
  return app.evaluate(({ webContents }, { fragment, script }) => {
    const view = webContents.getAllWebContents().find(item => item.getURL().includes(fragment) && !item.isLoading())
    return view?.executeJavaScript(script) ?? null
  }, { fragment, script })
}

export async function clickView(app, fragment, selector) {
  const clicked = await executeView(app, fragment, `(() => {
    const button = document.querySelector(${JSON.stringify(selector)})
    if (!button) return false
    button.click()
    return true
  })()`)
  expect(clicked, selector).toBe(true)
}

export async function capture(app, fragment, testInfo, name) {
  const png = await app.evaluate(async ({ webContents }, fragment) => {
    const view = webContents.getAllWebContents().find(item => item.getURL().includes(fragment) && !item.isLoading())
    await view.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const image = await view.capturePage()
    return image.toPNG().toString('base64')
  }, fragment)
  const filename = testInfo.outputPath(name + '.png')
  await fs.writeFile(filename, Buffer.from(png, 'base64'))
  await testInfo.attach(name, { path: filename, contentType: 'image/png' })
}

export async function openFloatPage(app, expected) {
  await expect.poll(() => app.windows().some(page => page.url().includes(expected))).toBe(true)
  return app.windows().find(page => page.url().includes(expected))
}
