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
      if (!bitmap[index + 3]) continue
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

    await settings(electronApp)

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
    if (process.env.ZTOOLS_E2E_EXPECTED_TEXT) {
      expect(inspection.text).toContain(process.env.ZTOOLS_E2E_EXPECTED_TEXT)
    }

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

async function boot(dataRoot, { systemClipboard = false } = {}) {
  const executablePath = await resolveZToolsExecutable()
  const appRoot = process.env.ZTOOLS_E2E_APP_ROOT?.trim()
  const legacyRoot = path.join(dataRoot, 'legacy')
  await fs.mkdir(legacyRoot, { recursive: true })
  const app = await electron.launch({
    executablePath,
    args: appRoot ? [appRoot] : [],
    colorScheme: null,
    env: { ...process.env, ZTOOLS_DATA_ROOT: path.join(dataRoot, 'host'),
      ZTOOLS_E2E: '1', ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot },
  })
  await app.firstWindow()
  if (!systemClipboard) {
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = text => { globalThis.ossDriveTestClipboard = text }
    })
  }
  return app
}

async function settings(app) {
  const page = await app.firstWindow()
  const input = page.locator('.search-input')
  const result = page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first()
  await expect(input).toBeVisible()
  await expect.poll(async () => {
    if (await result.isVisible()) return true
    if (await input.inputValue() !== '通用设置') await input.fill('通用设置')
    return false
  }).toBe(true)
  await result.click()
  await expect.poll(() => readSettingsText(app)).not.toBe('')
  return code => executeInSettings(app, code)
}

function launch(run, plugin, code = 'open', payload = '') {
  const definition = { path: plugin, type: 'plugin', name: 'OSS 网盘', featureCode: code,
    param: { payload, type: Array.isArray(payload) ? 'files' : 'text', code } }
  return run(`ztools.internal.launch(${JSON.stringify(definition)})`)
}

function view(app, url, script) {
  return app.evaluate(({ webContents }, { url, script }) => {
    const contents = webContents.getAllWebContents().find(item => item.getURL() === url && !item.isLoading())
    return contents?.executeJavaScript(script) ?? null
  }, { url, script })
}

function click(view, selector, label) {
  return view(`(() => {
    const buttons = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const label = ${JSON.stringify(label ?? '')};
    const button = label ? buttons.find(item => item.textContent.trim() === label) : buttons[0];
    if (!button) throw new Error('缺少按钮');
    button.click();
  })()`)
}

async function edit(view, name, value) {
  const result = await view(`(() => {
    try {
      const field = document.querySelector(${JSON.stringify('input[name="' + name + '"]')});
      if (!field) return '输入框未找到';
      if (field.type === 'checkbox') {
        if (field.checked !== ${JSON.stringify(value)}) field.click();
      } else {
        field.value = ${JSON.stringify(value)};
        field.dispatchEvent(new window.Event('input', { bubbles: true }));
      }
      return 'ok';
    } catch (error) { return error.message; }
  })()`)
  expect(result, name).toBe('ok')
}

function rows(view, selector) {
  return view(`Array.from(document.querySelectorAll(${JSON.stringify(selector)}), row => ({
    status: row.dataset.status, text: row.textContent
  }))`)
}

async function screenshot(app, url, testInfo, name, previous) {
  let shot
  await expect.poll(async () => {
    shot = await inspectPluginView(app, url)
    return shot.nonBackgroundPixels > 50 && shot.png !== previous
  }).toBe(true)
  const file = testInfo.outputPath(name + '.png')
  await fs.writeFile(file, Buffer.from(shot.png, 'base64'))
  await testInfo.attach(name, { path: file, contentType: 'image/png' })
  return shot.png
}

async function dragFiles(app, url, files) {
  await app.evaluate(async ({ webContents }, { url, files }) => {
    const contents = webContents.getAllWebContents().find(item => item.getURL() === url)
    const point = await contents.executeJavaScript(`(() => {
      const rect = document.querySelector('.dropzone').getBoundingClientRect()
      return { x: rect.left + 15, y: rect.top + 15 }
    })()`)
    const debug = contents.debugger
    debug.attach('1.3')
    try {
      const data = { items: [], files, dragOperationsMask: 1 }
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await debug.sendCommand('Input.dispatchDragEvent', { type, ...point, data })
      }
    } finally {
      debug.detach()
    }
  }, { url, files })
}

test('通过真实宿主验证批量上传、分片重试、链接和历史删除', async ({}, testInfo) => {
  test.setTimeout(90_000)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oss-drive-e2e-'))
  const plugin = path.join(root, 'plugin')
  const config = path.join(plugin, 'plugin.json')
  const url = pathToFileURL(path.join(plugin, 'dist/index.html')).href
  const { startMinIO } = await import('./minio.js')
  const { createRequire } = await import('node:module')
  const require = createRequire(path.join(sourcePluginRoot, 'preload', 'services.js'))
  const { S3Client, CreateBucketCommand, ListObjectsV2Command, ListMultipartUploadsCommand } = require('@aws-sdk/client-s3')
  let server
  let s3
  let app
  try {
    await fs.cp(sourcePluginRoot, plugin, { recursive: true })
    const manifest = JSON.parse(await fs.readFile(config, 'utf8'))
    delete manifest.development
    await fs.writeFile(config, JSON.stringify(manifest))
    server = await startMinIO(root)
    const credentials = { accessKeyId: server.accessKeyId, secretAccessKey: server.secretAccessKey }
    const Bucket = 'oss-drive-e2e'
    s3 = new S3Client({ region: 'us-east-1', endpoint: server.endpoint, forcePathStyle: true, credentials: { ...credentials } })
    await s3.send(new CreateBucketCommand({ Bucket }))

    const small = path.join(root, '报告 #1.txt')
    const empty = path.join(root, '空文件.txt')
    const large = path.join(root, '视频样本.bin')
    await fs.writeFile(small, 'OSS 网盘测试')
    await fs.writeFile(empty, '')
    await fs.writeFile(large, Buffer.alloc(18 * 1024 * 1024, 42))

    app = await boot(root)
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    let run = await settings(app)
    expect(await run(`ztools.internal.importDevPlugin(${JSON.stringify(config)})`)).toMatchObject({ success: true })
    expect(await run(`ztools.internal.installDevPlugin(${JSON.stringify(manifest.name)})`)).toMatchObject({ success: true })
    expect(await launch(run, plugin)).toMatchObject({ success: true })

    const panel = script => view(app, url, script)
    await expect.poll(() => panel('Boolean(document.querySelector("[name=name]") && window.ossDrive)')).toBe(true)
    for (const [name, value] of Object.entries({
      name: '测试存储', endpoint: server.endpoint, bucket: Bucket, ...credentials,
    })) await edit(panel, name, value)
    await click(panel, 'summary')
    await edit(panel, 'prefix', 'fixtures/上传')
    await edit(panel, 'publicBase', 'https://files.example.com')
    await edit(panel, 'pathStyle', true)
    await click(panel, '[data-testid=probe]')
    await expect.poll(() => panel('document.querySelector("[data-testid=profile-message]")?.textContent')).toContain('Bucket 可访问')
    await click(panel, '[data-testid=save-profile]')
    await expect.poll(() => panel('document.querySelector("[data-testid=target]")?.selectedOptions[0]?.textContent')).toBe('测试存储')

    await click(panel, '[data-testid=settings-tab]')
    await click(panel, '[data-testid=new-profile]')
    for (const [name, value] of Object.entries({
      name: '备用连接', endpoint: server.endpoint, bucket: Bucket, ...credentials,
    })) await edit(panel, name, value)
    await click(panel, '[data-testid=save-profile]')
    await expect.poll(() => panel('document.querySelector("[data-testid=target]")?.selectedOptions[0]?.textContent')).toBe('备用连接')
    await panel(`(() => {
      const select = document.querySelector('[data-testid=target]')
      select.selectedIndex = 0
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await expect.poll(() => panel('document.querySelector("[data-testid=target]")?.selectedOptions[0]?.textContent')).toBe('测试存储')

    await dragFiles(app, url, [small])
    await expect.poll(() => rows(panel, '[data-status=staged]')).toHaveLength(1)
    await click(panel, '[data-status=staged] button', '移除')

    await app.evaluate(({ dialog }, files) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files })
    }, [small, empty])
    await click(panel, '[data-testid=choose]')
    await expect.poll(() => rows(panel, '[data-status=staged]')).toHaveLength(2)
    await click(panel, '[data-testid=start]')
    await expect.poll(() => rows(panel, '[data-status=done]')).toHaveLength(2)
    expect((await s3.send(new ListObjectsV2Command({ Bucket }))).Contents).toHaveLength(2)

    const clipboard = () => app.evaluate(() => globalThis.ossDriveTestClipboard)
    await click(panel, '[data-status=done]:first-child [data-testid=signed-link]')
    await expect.poll(clipboard).toContain('X-Amz-Signature=')
    const signed = await fetch(await clipboard())
    expect(await signed.text()).toBe('OSS 网盘测试')
    await click(panel, '[data-status=done]:first-child [data-testid=public-link]')
    await expect.poll(clipboard).toMatch(/^https:\/\/files\.example\.com\/fixtures\//)
    expect(decodeURIComponent(await clipboard())).toMatch(/报告 #1\.txt$/)
    await screenshot(app, url, testInfo, 'upload-light')

    const payload = [{ path: large, name: path.basename(large), isFile: true, isDirectory: false }]
    expect(await launch(run, plugin, 'upload-files', payload)).toMatchObject({ success: true })
    await expect.poll(() => rows(panel, '[data-status=staged]')).toHaveLength(1)
    const hold = server.holdParts()
    await click(panel, '[data-testid=start]')
    await expect.poll(() => hold.hit).toBe(true)
    await expect.poll(() => rows(panel, '[data-status=uploading]')).toHaveLength(1)
    await click(panel, '[data-status=uploading] button', '取消')
    hold.release()
    await expect.poll(() => rows(panel, '[data-status=cancelled]')).toHaveLength(1)
    expect(server.counts().aborts).toBe(1)
    expect((await s3.send(new ListMultipartUploadsCommand({ Bucket }))).Uploads ?? []).toHaveLength(0)
    expect((await s3.send(new ListObjectsV2Command({ Bucket }))).Contents).toHaveLength(2)
    await click(panel, '[data-status=cancelled] button', '重试')
    await expect.poll(() => rows(panel, 'li[data-status=done]').then(items => items?.some(item => item.text.includes('视频样本.bin')))).toBe(true)
    expect(server.counts().multipart).toBe(2)
    expect((await s3.send(new ListObjectsV2Command({ Bucket }))).Contents).toHaveLength(3)

    await app.close()
    app = await boot(root)
    run = await settings(app)
    expect(await launch(run, plugin)).toMatchObject({ success: true })
    await expect.poll(() => panel('document.querySelector("[data-testid=target]")?.selectedOptions[0]?.textContent')).toBe('测试存储')
    await click(panel, '[data-testid=history-tab]')
    await expect.poll(() => rows(panel, '[data-testid=history] li')).toHaveLength(3)
    await click(panel, '[data-testid=history] li:first-child [data-testid=signed-link]')
    await expect.poll(clipboard).toContain('X-Amz-Signature=')
    const sharedLink = await clipboard()
    const downloaded = Buffer.from(await (await fetch(sharedLink)).arrayBuffer())
    expect(downloaded.equals(Buffer.alloc(18 * 1024 * 1024, 42))).toBe(true)

    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await expect.poll(() => panel('matchMedia("(prefers-color-scheme: dark)").matches')).toBe(true)
    expect(await panel('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
    const historyImage = await screenshot(app, url, testInfo, 'history-dark')
    await click(panel, '[data-testid=settings-tab]')
    await expect.poll(() => panel('document.querySelector("[name=secretAccessKey]")?.placeholder')).toContain('已保存')
    expect(await panel('document.querySelector("[name=secretAccessKey]").value')).toBe('')
    expect(await panel('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
    await screenshot(app, url, testInfo, 'settings-dark', historyImage)

    await click(panel, '[data-testid=history-tab]')
    const firstRow = '[data-testid=history] li:first-child'
    const original = (await s3.send(new ListObjectsV2Command({ Bucket }))).Contents.map(item => item.Key)
    const target = await panel(`document.querySelector(${JSON.stringify(firstRow + ' strong')})?.title`)
    expect(target).toMatch(/视频样本\.bin$/)
    const ask = firstRow + ' [data-testid=delete-remote]'
    await click(panel, ask)
    await expect.poll(() => panel('document.querySelector("[data-testid=delete-confirm]")?.textContent')).toContain('视频样本.bin')
    await screenshot(app, url, testInfo, 'history-delete-dark', historyImage)
    expect(server.counts().objectDeletes).toBe(0)
    await click(panel, '[data-testid=cancel-delete]')
    expect(await panel('Boolean(document.querySelector("[data-testid=delete-confirm]"))')).toBe(false)
    expect(server.counts().objectDeletes).toBe(0)

    server.denyNextObjectDelete()
    await click(panel, ask)
    await click(panel, '[data-testid=confirm-delete]')
    await expect.poll(() => panel('document.querySelector("[data-testid=delete-error]")?.textContent')).toContain('删除被拒绝')
    expect(await rows(panel, '[data-testid=history] li')).toHaveLength(3)
    expect((await s3.send(new ListObjectsV2Command({ Bucket }))).Contents.map(item => item.Key)).toEqual(original)

    await click(panel, '[data-testid=confirm-delete]')
    await expect.poll(() => rows(panel, '[data-testid=history] li')).toHaveLength(2)
    expect(await panel('document.querySelector("[data-testid=notice]")?.textContent')).toBe('已删除远端文件')
    expect(server.counts().objectDeletes).toBe(2)
    expect((await s3.send(new ListObjectsV2Command({ Bucket }))).Contents.map(item => item.Key)).toEqual(original.filter(key => key !== target))
    const removed = await fetch(sharedLink)
    expect(removed.status).toBe(404)
    await removed.arrayBuffer()
    expect((await fs.stat(large)).size).toBe(downloaded.length)

    await app.close()
    app = await boot(root)
    run = await settings(app)
    expect(await launch(run, plugin)).toMatchObject({ success: true })
    await expect.poll(() => panel('Boolean(document.querySelector("[data-testid=history-tab]"))')).toBe(true)
    await click(panel, '[data-testid=history-tab]')
    await expect.poll(() => rows(panel, '[data-testid=history] li')).toHaveLength(2)
    expect((await rows(panel, '[data-testid=history] li')).some(item => item.text.includes('视频样本.bin'))).toBe(false)
  } finally {
    try {
      await app?.close()
    } finally {
      s3?.destroy()
      await server?.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  }
})

test('交付的 ZIP 可直接安装并发出 S3 签名请求', async () => {
  const archive = process.env.ZTOOLS_E2E_ARCHIVE_PATH
  test.skip(!archive, '提供 ZTOOLS_E2E_ARCHIVE_PATH 以验证最终交付的 ZIP')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oss-drive-archive-e2e-'))
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  let probeReceived = false
  const server = createServer((request, response) => {
    probeReceived = request.method === 'HEAD' && request.url.startsWith('/oss-drive-archive') &&
      request.headers.authorization?.startsWith('AWS4-HMAC-SHA256')
    response.writeHead(probeReceived ? 200 : 400).end()
  })
  let app
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    app = await boot(root)
    const run = await settings(app)
    const installed = await run(`ztools.internal.installPluginFromPath(${JSON.stringify(path.resolve(archive))})`)
    expect(installed, JSON.stringify(installed)).toMatchObject({ success: true })
    const entry = await run("(async () => (await ztools.internal.getAllPlugins()).find(plugin => plugin.name === 'oss-drive'))()")
    const { version } = JSON.parse(await fs.readFile(path.join(sourcePluginRoot, 'plugin.json'), 'utf8'))
    expect(entry).toMatchObject({ name: 'oss-drive', version })
    expect(await launch(run, entry.path)).toMatchObject({ success: true })
    const url = pathToFileURL(path.join(entry.path, 'dist/index.html')).href
    const panel = script => view(app, url, script)
    await expect.poll(() => panel('Boolean(document.querySelector("[name=name]") && window.ossDrive)')).toBe(true)
    for (const [name, value] of Object.entries({
      name: '安装包测试', endpoint: 'http://127.0.0.1:' + server.address().port, bucket: 'oss-drive-archive',
      accessKeyId: 'test-archive-key', secretAccessKey: 'test-archive-secret',
    })) await edit(panel, name, value)
    await click(panel, 'summary')
    await edit(panel, 'pathStyle', true)
    await click(panel, '[data-testid=probe]')
    await expect.poll(() => panel('document.querySelector("[data-testid=profile-message]")?.textContent')).toContain('Bucket 可访问')
    expect(probeReceived).toBe(true)
  } finally {
    try {
      await app?.close()
    } finally {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      await fs.rm(root, { recursive: true, force: true })
    }
  }
})

test('通过系统剪贴板在两个隔离 ZTools 实例之间迁移存储连接', async () => {
  test.setTimeout(60_000)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oss-drive-transfer-e2e-'))
  const plugin = path.join(root, 'plugin')
  const config = path.join(plugin, 'plugin.json')
  const url = pathToFileURL(path.join(plugin, 'dist/index.html')).href
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const { randomUUID } = await import('node:crypto')
  const credentials = { accessKeyId: 'fixture-transfer-id', secretAccessKey: 'fixture-transfer-secret' }
  const touched = []
  let signedRequest
  const server = createServer((request, response) => {
    signedRequest = request.headers.authorization?.includes('Credential=' + credentials.accessKeyId + '/')
    response.writeHead(signedRequest ? 200 : 403).end()
  })
  let source
  let destination
  let clipboardBackedUp = false
  async function openProfilePage(app) {
    const run = await settings(app)
    expect(await run(`ztools.internal.importDevPlugin(${JSON.stringify(config)})`)).toMatchObject({ success: true })
    expect(await run("ztools.internal.installDevPlugin('oss-drive')")).toMatchObject({ success: true })
    expect(await launch(run, plugin)).toMatchObject({ success: true })
    const panel = script => view(app, url, script)
    await expect.poll(() => panel('Boolean(document.querySelector("[name=name]") && window.ossDrive)')).toBe(true)
    return panel
  }

  try {
    await fs.cp(sourcePluginRoot, plugin, { recursive: true })
    const manifest = JSON.parse(await fs.readFile(config, 'utf8'))
    delete manifest.development
    await fs.writeFile(config, JSON.stringify(manifest))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const fields = { name: '迁移测试', endpoint: 'http://127.0.0.1:' + server.address().port,
      bucket: 'oss-drive-transfer', region: 'us-east-1', publicBase: 'https://files.example.com/store',
      prefix: '跨设备/上传', pathStyle: true, ...credentials }

    source = await boot(path.join(root, 'source'), { systemClipboard: true })
    const sourcePanel = await openProfilePage(source)
    clipboardBackedUp = await source.evaluate(async ({ clipboard }) => {
      const formats = clipboard.availableFormats()
      if (formats.some(format => format !== 'text/plain')) return false
      globalThis.ossDriveOriginalClipboard = formats.length ? await clipboard.readText() : null
      return true
    })
    test.skip(!clipboardBackedUp, '剪贴板含非纯文本格式，保留当前剪贴板内容')
    await click(sourcePanel, 'summary')
    for (const [name, value] of Object.entries(fields)) await edit(sourcePanel, name, value)
    await click(sourcePanel, '[data-testid=save-profile]')
    await expect.poll(() => sourcePanel('Boolean(document.querySelector("[data-testid=target]"))')).toBe(true)
    await click(sourcePanel, '[data-testid=settings-tab]')
    await click(sourcePanel, '[data-testid=copy-profile]')
    const message = panel => panel('document.querySelector("[data-testid=profile-message]")?.textContent')
    await expect.poll(() => message(sourcePanel)).toBe('已复制配置和访问密钥')
    const copied = await source.evaluate(({ clipboard }) => clipboard.readText())
    const transfer = JSON.parse(copied)
    expect(transfer).toEqual({ format: 'ztools-oss-drive-profile', version: 1, profile: fields })
    touched.push(copied)

    destination = await boot(path.join(root, 'destination'), { systemClipboard: true })
    const panel = await openProfilePage(destination)
    const importButton = '[data-testid=import-profile]'
    const profileCount = () => panel('window.ossDrive.listProfiles().profiles.length')
    const setClipboard = async text => {
      touched.push(text)
      await source.evaluate(({ clipboard }, text) => clipboard.writeText(text), text)
    }
    await click(panel, importButton)
    await expect.poll(() => message(panel)).toBe('已导入并保存连接')
    expect(await profileCount()).toBe(1)
    const local = await panel(`(() => {
      const state = window.ossDrive.listProfiles()
      const stored = ztools.dbStorage.getItem('oss-drive.profiles.v1').profiles[0]
      return {
        profile: state.profiles[0], isDefault: state.defaultId === state.profiles[0].id,
        hasEncryptedCredentials: /^(local|system):/.test(stored.sealed) &&
          !Object.hasOwn(stored, 'accessKeyId') && !Object.hasOwn(stored, 'secretAccessKey'),
        formKey: document.querySelector('[name=secretAccessKey]').value,
      }
    })()`)
    const { accessKeyId, secretAccessKey, ...settings } = fields
    expect(local).toMatchObject({ profile: { ...settings, hasCredentials: true },
      isDefault: true, hasEncryptedCredentials: true, formKey: '' })
    await click(panel, '[data-testid=probe]')
    await expect.poll(() => message(panel)).toContain('Bucket 可访问')
    expect(signedRequest).toBe(true)

    await click(panel, importButton)
    await expect.poll(() => message(panel)).toBe('此连接已存在，已选中')
    expect(await profileCount()).toBe(1)

    await setClipboard(JSON.stringify({ ...transfer, profile: { ...fields, prefix: '第二个前缀' } }))
    await click(panel, importButton)
    await expect.poll(() => message(panel)).toBe('已导入并保存连接')
    expect(await panel('window.ossDrive.listProfiles().profiles.map(profile => profile.name)')).toEqual(['迁移测试', '迁移测试 (2)'])
    await click(panel, importButton)
    await expect.poll(() => message(panel)).toBe('此连接已存在，已选中')
    expect(await profileCount()).toBe(2)

    await setClipboard('invalid-oss-config-' + randomUUID())
    await click(panel, importButton)
    await expect.poll(() => message(panel)).toBe('剪贴板中没有有效的 OSS 网盘配置')
    expect(await profileCount()).toBe(2)
  } finally {
    try {
      if (clipboardBackedUp && touched.length) {
        await source.evaluate(async ({ clipboard }, touched) => {
          if (clipboard.availableFormats().some(format => format !== 'text/plain')) return
          if (!touched.includes(await clipboard.readText())) return
          const previous = globalThis.ossDriveOriginalClipboard
          if (previous === null) await clipboard.clear()
          else await clipboard.writeText(previous)
        }, touched)
      }
    } finally {
      await Promise.allSettled([source?.close(), destination?.close()])
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      await fs.rm(root, { recursive: true, force: true })
    }
  }
})
