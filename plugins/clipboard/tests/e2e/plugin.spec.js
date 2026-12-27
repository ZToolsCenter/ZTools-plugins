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

  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-clipboard-build-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const pluginRoot = path.join(dataRoot, 'clipboard')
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

    // 模拟旧宿主忽略类型参数，混合分页中只有首条和第 41 条是文本。
    await app.evaluate(({ ipcMain }, content) => {
      const now = Date.now()
      const records = [
        { id: 'clipboard-build-check', type: 'text', content, timestamp: now },
        ...Array.from({ length: 39 }, (_, i) => ({
          id: 'file-' + i, type: 'file', files: [], timestamp: now - i - 1
        })),
        { id: 'older', type: 'text', content: '三天前的文本', timestamp: now - 3 * 86400000 }
      ]
      ipcMain.removeHandler('clipboard:get-history')
      ipcMain.handle('clipboard:get-history', (_event, page, pageSize) => ({
        items: records.slice((page - 1) * pageSize, page * pageSize),
        total: records.length,
        page,
        pageSize
      }))
    }, recordText)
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
      featureCode: 'clipboard',
      name: manifest.title,
      param: { payload: '', type: 'text' }
    }
    const launched = await settingsPage(`ztools.internal.launch(${JSON.stringify(launchOptions)})`)
    expect(launched, JSON.stringify(launched)).toMatchObject({ success: true })

    const pageUrl = pathToFileURL(path.join(pluginRoot, manifest.main)).href
    const inClipboard = evaluateView.bind(null, app, pageUrl)
    await expect.poll(() => inClipboard('document.querySelector(".clipboard-item")?.textContent'))
      .toContain(recordText)
    await inClipboard('document.querySelectorAll(".tab-item")[1].click()')
    await expect.poll(() => inClipboard('document.querySelector(".clipboard-list")?.textContent'))
      .toContain('三天前的文本')
    expect(await inClipboard('document.querySelectorAll(".clipboard-item").length')).toBe(2)
    expect(await inClipboard('window.clipboardActionPreferences.read()'))
      .toEqual({ doubleClick: 'paste', enter: 'paste' })
    await inClipboard('document.querySelector(".settings-btn").click()')
    await expect.poll(() => inClipboard('document.querySelector(".settings-dialog[open] h2")?.textContent'))
      .toBe('剪贴板设置')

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
