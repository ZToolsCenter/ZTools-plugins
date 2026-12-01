import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron as electron, expect } from '@playwright/test'

export async function boot(root) {
  const executablePath = process.env.ZTOOLS_E2E_EXECUTABLE_PATH
  if (!executablePath || !path.isAbsolute(executablePath)) throw new Error('请设置当前运行的 ZTools 可执行文件路径')
  const legacyPath = path.join(root, 'legacy')
  await fs.mkdir(legacyPath, { recursive: true })
  const appRoot = process.env.ZTOOLS_E2E_APP_ROOT
  const env = { ...process.env, ZTOOLS_E2E: '1', ZTOOLS_DATA_ROOT: path.join(root, 'host'), ZTOOLS_LEGACY_USER_DATA_PATH: legacyPath }
  if (appRoot && !env.ZTOOLS_SETTING_DEV_SERVER_URL) {
    env.ZTOOLS_SETTING_DEV_SERVER_URL = pathToFileURL(path.join(appRoot, 'internal-plugins/setting/dist/index.html')).href
  }
  return electron.launch({ executablePath, args: appRoot ? [appRoot] : [], cwd: appRoot, env, colorScheme: null })
}

export function executeView(app, fragment, source) {
  return app.evaluate(({ webContents }, { fragment, source }) => {
    const view = webContents.getAllWebContents().find(contents => contents.getURL().includes(fragment) && !contents.isLoading())
    return view?.executeJavaScript(source) ?? null
  }, { fragment, source })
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
  expect(await run("ztools.internal.installDevPlugin('easy-translate')")).toMatchObject({ success: true })
}

export async function launch(run, directory, code, type = 'text', payload = '') {
  const action = { path: directory, type: 'plugin', name: '易翻翻译', featureCode: code, param: { code, type, payload } }
  expect(await run(`ztools.internal.launch(${JSON.stringify(action)})`)).toMatchObject({ success: true })
}

export async function screenshot(app, fragment, testInfo, name) {
  const image = await app.evaluate(async ({ webContents }, fragment) => {
    const view = webContents.getAllWebContents().find(contents => contents.getURL().includes(fragment) && !contents.isLoading())
    await view.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    return (await view.capturePage()).toPNG().toString('base64')
  }, fragment)
  const target = testInfo.outputPath(name + '.png')
  await fs.writeFile(target, Buffer.from(image, 'base64'))
  await testInfo.attach(name, { path: target, contentType: 'image/png' })
}
