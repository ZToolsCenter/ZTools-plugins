import { expect, test, _electron as electron } from '@playwright/test'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sourcePluginRoot = path.join(projectRoot, 'src-ztools')
const settingsUrlFragment = 'internal-plugins/setting/index.html'

/**
 * 读取由当前运行中 ZTools 进程注入的宿主可执行文件路径。
 * @returns {Promise<string>} ZTools 可执行文件绝对路径。
 * @throws 宿主路径缺失、不是绝对路径或不可执行时抛出。
 */
async function resolveZToolsExecutable() {
  const executablePath = String(process.env.ZTOOLS_E2E_EXECUTABLE_PATH || '').trim()
  if (!executablePath) throw new Error('当前 ZTools 进程未提供宿主路径，请从 ZVC 中运行测试')
  if (!path.isAbsolute(executablePath)) throw new Error('ZTOOLS_E2E_EXECUTABLE_PATH 必须是绝对路径')
  try {
    await fs.access(executablePath, fsConstants.X_OK)
    return executablePath
  } catch {
    throw new Error(`当前 ZTools 宿主不存在或不可执行：${executablePath}`)
  }
}

/**
 * 在设置插件的 WebContentsView 中执行受控脚本。
 * @param {import('@playwright/test').ElectronApplication} electronApp 隔离的 Electron 应用。
 * @param {string} source 要执行的页面脚本。
 * @returns {Promise<unknown>} 页面脚本执行结果。
 * @throws 未找到设置页时抛出错误。
 */
async function executeInSettings(electronApp, source) {
  return electronApp.evaluate(async ({ webContents }, script) => {
    const contents = webContents
      .getAllWebContents()
      .find((item) => item.getURL().includes('internal-plugins/setting/index.html'))
    if (!contents) throw new Error('未找到设置插件 WebContentsView')
    return contents.executeJavaScript(script)
  }, source)
}

/**
 * 读取设置插件正文，供 Playwright 轮询加载状态。
 * @param {import('@playwright/test').ElectronApplication} electronApp 隔离的 Electron 应用。
 * @returns {Promise<string>} 设置页正文；尚未完成加载时为空字符串。
 */
async function readSettingsText(electronApp) {
  return electronApp.evaluate(async ({ webContents }) => {
    const contents = webContents
      .getAllWebContents()
      .find((item) => item.getURL().includes('internal-plugins/setting/index.html'))
    if (!contents || contents.isLoading()) return ''
    return contents.executeJavaScript('document.body?.innerText || ""')
  })
}

/**
 * 在插件页面的 WebContentsView 中执行受控脚本。
 * @param {import('@playwright/test').ElectronApplication} electronApp 隔离的 Electron 应用。
 * @param {string} expectedUrl 插件生产页面 URL。
 * @param {string} source 要执行的页面脚本。
 * @returns {Promise<unknown>} 页面脚本执行结果。
 * @throws 插件页面尚未就绪时抛出错误。
 */
async function executeInPlugin(electronApp, expectedUrl, source) {
  return electronApp.evaluate(async ({ webContents }, { targetUrl, script }) => {
    const contents = webContents.getAllWebContents().find((item) => item.getURL() === targetUrl)
    if (!contents || contents.isLoading()) throw new Error('插件页面尚未就绪')
    return contents.executeJavaScript(script)
  }, { targetUrl: expectedUrl, script: source })
}

/**
 * 读取插件页面状态并统计截图中的非背景像素。
 * @param {import('@playwright/test').ElectronApplication} electronApp 隔离的 Electron 应用。
 * @param {string} expectedUrl 插件生产页面 URL。
 * @returns {Promise<{ready: boolean, text: string, png: string, width: number, height: number, nonBackgroundPixels: number}>} 页面状态和截图。
 * @throws 插件页面脚本或截图失败时抛出错误。
 */
async function inspectPluginView(electronApp, expectedUrl) {
  return electronApp.evaluate(async ({ webContents }, targetUrl) => {
    const contents = webContents.getAllWebContents().find((item) => item.getURL() === targetUrl)
    if (!contents || contents.isLoading()) {
      return { ready: false, text: '', png: '', width: 0, height: 0, nonBackgroundPixels: 0 }
    }

    const text = await contents.executeJavaScript('document.body?.innerText || ""')
    const image = await contents.capturePage()
    const bitmap = image.toBitmap()
    let nonBackgroundPixels = 0
    // 防止 DOM 已加载但 Electron 合成层仍为空白。
    for (let index = 0; index < bitmap.length; index += 4) {
      const blue = bitmap[index]
      const green = bitmap[index + 1]
      const red = bitmap[index + 2]
      const spread = Math.max(red, green, blue) - Math.min(red, green, blue)
      if (spread > 8 || (red + green + blue) / 3 < 220) nonBackgroundPixels += 1
    }

    return {
      ready: true,
      text,
      png: image.toPNG().toString('base64'),
      width: image.getSize().width,
      height: image.getSize().height,
      nonBackgroundPixels,
    }
  }, expectedUrl)
}

/**
 * 在隔离数据目录中导入、安装并启动生产构建插件。
 * @param {{}, testInfo} testInfo Playwright 测试信息。
 * @returns {Promise<{electronApp: object, expectedUrl: string, pluginRoot: string, featureCode: string, dataRoot: string}>} 已启动的隔离宿主上下文。
 */
async function setupPlugin(testInfo) {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-e2e-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const pluginRoot = path.join(dataRoot, 'plugin')
  const pluginConfigPath = path.join(pluginRoot, 'plugin.json')
  await fs.cp(sourcePluginRoot, pluginRoot, { recursive: true })
  const manifest = JSON.parse(await fs.readFile(pluginConfigPath, 'utf8'))
  // 隔离副本禁用开发入口，确保本用例验证构建后的本地页面。
  delete manifest.development
  await fs.writeFile(pluginConfigPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  const featureCode = manifest.features?.[0]?.code || 'open'
  const expectedUrl = pathToFileURL(path.resolve(pluginRoot, manifest.main)).href

  await fs.mkdir(legacyRoot, { recursive: true })
  const executablePath = await resolveZToolsExecutable()
  const developmentAppRoot = String(process.env.ZTOOLS_E2E_APP_ROOT || '').trim()
  const electronApp = await electron.launch({
    executablePath,
    args: developmentAppRoot ? [developmentAppRoot] : [],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([, value]) => value)),
      ZTOOLS_DATA_ROOT: dataRoot,
      ZTOOLS_E2E: '1',
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
    },
  })

  const page = await electronApp.firstWindow()
  const searchInput = page.locator('.search-input')
  await expect(searchInput).toBeVisible()
  await searchInput.fill('通用设置')
  await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
  await expect.poll(() => readSettingsText(electronApp), { timeout: 15_000 }).not.toBe('')

  const imported = await executeInSettings(
    electronApp,
    `window.ztools.internal.importDevPlugin(${JSON.stringify(pluginConfigPath)})`,
  )
  expect(imported, JSON.stringify(imported)).toMatchObject({ success: true })
  const installed = await executeInSettings(
    electronApp,
    `window.ztools.internal.installDevPlugin(${JSON.stringify(manifest.name)})`,
  )
  expect(installed, JSON.stringify(installed)).toMatchObject({ success: true })
  const launchResult = await executeInSettings(
    electronApp,
    `window.ztools.internal.launch({path: ${JSON.stringify(pluginRoot)}, type: 'plugin', name: ${JSON.stringify(manifest.title)}, param: {payload: '', type: 'text', code: ${JSON.stringify(featureCode)}}})`,
  )
  expect(launchResult, JSON.stringify(launchResult)).toMatchObject({ success: true })

  await expect.poll(
    async () => (await inspectPluginView(electronApp, expectedUrl)).ready,
    { timeout: 20_000 },
  ).toBe(true)

  return { electronApp, expectedUrl, pluginRoot, featureCode, dataRoot, manifest }
}

/**
 * 通过原生 setter 触发 Vue v-model 更新并执行计算。
 * @param {import('@playwright/test').ElectronApplication} electronApp 隔离的 Electron 应用。
 * @param {string} expectedUrl 插件生产页面 URL。
 * @param {Array<{input: string, value: string}>} inputs 输入项。
 * @param {string} buttonSelector 计算按钮选择器。
 * @returns {Promise<string>} 结果容器文本。
 */
async function runPluginCalc(electronApp, expectedUrl, inputs, buttonSelector) {
  return executeInPlugin(
    electronApp,
    expectedUrl,
    `(() => {
      const setValue = (selector, value) => {
        const el = document.querySelector(selector)
        if (!el) throw new Error('未找到输入框 ' + selector)
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      ${inputs.map((item) => `setValue(${JSON.stringify(item.input)}, ${JSON.stringify(item.value)})`).join('\n')}
      const btn = document.querySelector(${JSON.stringify(buttonSelector)})
      if (!btn) throw new Error('未找到按钮 ' + ${JSON.stringify(buttonSelector)})
      btn.click()
      return true
    })()`,
  )
}

/** 轮询插件页面上某个结果容器的文本。 */
async function pollPluginText(electronApp, expectedUrl, selector, timeout = 8000) {
  const started = Date.now()
  for (;;) {
    const text = await executeInPlugin(
      electronApp,
      expectedUrl,
      `document.querySelector(${JSON.stringify(selector)})?.innerText || ''`,
    ).catch(() => '')
    if (text) return text
    if (Date.now() - started > timeout) return text
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

test('可在隔离的真实 ZTools 中安装并显示生产插件', async ({}, testInfo) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-e2e-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const pluginRoot = path.join(dataRoot, 'plugin')
  const pluginConfigPath = path.join(pluginRoot, 'plugin.json')
  await fs.cp(sourcePluginRoot, pluginRoot, { recursive: true })
  const manifest = JSON.parse(await fs.readFile(pluginConfigPath, 'utf8'))
  // 隔离副本禁用开发入口，确保本用例验证构建后的本地页面。
  delete manifest.development
  await fs.writeFile(pluginConfigPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  const featureCode = manifest.features?.[0]?.code || 'open'
  const expectedUrl = pathToFileURL(path.resolve(pluginRoot, manifest.main)).href
  const screenshotPath = testInfo.outputPath('plugin-view.png')
  let electronApp = null

  await fs.mkdir(legacyRoot, { recursive: true })
  try {
    // 使用当前 ZTools 进程对应的宿主和隔离目录，避免读取或污染用户的真实数据。
    const executablePath = await resolveZToolsExecutable()
    const developmentAppRoot = String(process.env.ZTOOLS_E2E_APP_ROOT || '').trim()
    electronApp = await electron.launch({
      executablePath,
      args: developmentAppRoot ? [developmentAppRoot] : [],
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([, value]) => value)),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
      },
    })

    const page = await electronApp.firstWindow()
    const searchInput = page.locator('.search-input')
    await expect(searchInput).toBeVisible()
    await searchInput.fill('通用设置')
    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect.poll(() => readSettingsText(electronApp), { timeout: 15_000 }).not.toBe('')

    // 通过设置插件的内部 API 导入、安装并启动当前构建产物。
    const imported = await executeInSettings(
      electronApp,
      `window.ztools.internal.importDevPlugin(${JSON.stringify(pluginConfigPath)})`,
    )
    expect(imported, JSON.stringify(imported)).toMatchObject({ success: true })
    const installed = await executeInSettings(
      electronApp,
      `window.ztools.internal.installDevPlugin(${JSON.stringify(manifest.name)})`,
    )
    expect(installed, JSON.stringify(installed)).toMatchObject({ success: true })
    const launchResult = await executeInSettings(
      electronApp,
      `window.ztools.internal.launch({path: ${JSON.stringify(pluginRoot)}, type: 'plugin', name: ${JSON.stringify(manifest.title)}, param: {payload: '', type: 'text', code: ${JSON.stringify(featureCode)}}})`,
    )
    expect(launchResult, JSON.stringify(launchResult)).toMatchObject({ success: true })

    await expect.poll(
      async () => (await inspectPluginView(electronApp, expectedUrl)).ready,
      { timeout: 20_000 },
    ).toBe(true)
    const inspection = await inspectPluginView(electronApp, expectedUrl)
    expect(inspection.width).toBeGreaterThan(0)
    expect(inspection.height).toBeGreaterThan(0)
    expect(inspection.nonBackgroundPixels).toBeGreaterThan(50)
    expect(inspection.text).toContain('IP 子网计算器')
    expect(inspection.text).toContain('网络和 IP 地址计算器')

    await fs.writeFile(screenshotPath, Buffer.from(inspection.png, 'base64'))
    await testInfo.attach('plugin-view', {
      path: screenshotPath,
      contentType: 'image/png',
    })
  } finally {
    // 无论断言是否成功，都释放测试实例并删除本次创建的数据目录。
    await electronApp?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})

test('IPv4 子网计算返回网络、可用范围与广播地址', async ({}, testInfo) => {
  let context = null
  try {
    context = await setupPlugin(testInfo)
    const { electronApp, expectedUrl } = context

    await runPluginCalc(electronApp, expectedUrl, [
      { input: '[data-test="ipv4-ip"]', value: '192.168.1.100' },
      { input: '[data-test="ipv4-mask"]', value: '24' },
    ], '[data-test="ipv4-calc-btn"]')

    const text = await pollPluginText(electronApp, expectedUrl, '[data-test="ipv4-calc-results"]')
    expect(text).toContain('192.168.1.0/24')
    expect(text).toContain('255.255.255.0')
    expect(text).toContain('192.168.1.1')
    expect(text).toContain('192.168.1.254')
    expect(text).toContain('192.168.1.255')
    expect(text).toContain('254')

    // 无效输入 → 错误提示
    await runPluginCalc(electronApp, expectedUrl, [
      { input: '[data-test="ipv4-ip"]', value: '999.1.1.1' },
    ], '[data-test="ipv4-calc-btn"]')
    const errorText = await pollPluginText(electronApp, expectedUrl, '[data-test="ipv4-calc-error"]')
    expect(errorText).toContain('请输入有效的 IPv4 地址')
  } finally {
    await context?.electronApp?.close()
    if (context?.dataRoot) await fs.rm(context.dataRoot, { recursive: true, force: true })
  }
})

test('IPv6 前缀计算与类型识别，Tab 切换可用', async ({}, testInfo) => {
  let context = null
  try {
    context = await setupPlugin(testInfo)
    const { electronApp, expectedUrl } = context

    // 切换到 IPv6 Tab
    await executeInPlugin(electronApp, expectedUrl, `
      (() => {
        const tab = document.querySelector('[data-test="tab-ipv6"]')
        if (!tab) throw new Error('未找到 IPv6 Tab')
        tab.click()
        return true
      })()
    `)
    const ipv6Visible = await pollPluginText(electronApp, expectedUrl, '[data-test="ipv6-prefix-card"]')
    expect(ipv6Visible).toContain('IPv6 / 前缀计算')

    await runPluginCalc(electronApp, expectedUrl, [
      { input: '[data-test="ipv6-prefix-input"]', value: '2001:db8::/32' },
    ], '[data-test="ipv6-prefix-btn"]')
    const text = await pollPluginText(electronApp, expectedUrl, '[data-test="ipv6-prefix-results"]')
    expect(text).toContain('2001:db8::/32')
    expect(text).toContain('2001:db8:ffff:ffff:ffff:ffff:ffff:ffff')
    expect(text).toContain('2^96')

    // 地址类型识别
    await runPluginCalc(electronApp, expectedUrl, [
      { input: '[data-test="ipv6-type-input"]', value: 'fe80::1' },
    ], '[data-test="ipv6-type-btn"]')
    const typeText = await pollPluginText(electronApp, expectedUrl, '[data-test="ipv6-type-results"]')
    expect(typeText).toContain('链路本地地址')
    expect(typeText).toContain('fe80::/10')

    const inspection = await inspectPluginView(electronApp, expectedUrl)
    const screenshotPath = testInfo.outputPath('ipv6-view.png')
    await fs.writeFile(screenshotPath, Buffer.from(inspection.png, 'base64'))
    await testInfo.attach('ipv6-view', { path: screenshotPath, contentType: 'image/png' })

    // 切回 IPv4 并截图
    await executeInPlugin(electronApp, expectedUrl, `
      (() => {
        document.querySelector('[data-test="tab-ipv4"]').click()
        return true
      })()
    `)
    const inspection4 = await inspectPluginView(electronApp, expectedUrl)
    const screenshotPath4 = testInfo.outputPath('ipv4-view.png')
    await fs.writeFile(screenshotPath4, Buffer.from(inspection4.png, 'base64'))
    await testInfo.attach('ipv4-view', { path: screenshotPath4, contentType: 'image/png' })
  } finally {
    await context?.electronApp?.close()
    if (context?.dataRoot) await fs.rm(context.dataRoot, { recursive: true, force: true })
  }
})
