import { expect, test, _electron as electron } from '@playwright/test'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** 项目根目录。 */
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
/** 仓库内可安装插件目录（E2E 验证的构建产物来源）。 */
const sourcePluginRoot = path.join(projectRoot, 'src-ztools')
/** 与 src/todo/storage.ts 保持一致的存储键；v2 未改名，用于验证旧数据可迁移。 */
const STORAGE_KEY = 'todo-plugin-state-v1'
/** 单个用例的硬超时（毫秒）：真实宿主冷启动 + 插件安装较慢。 */
const TEST_TIMEOUT = 180_000
/** 设置插件页面 URL 片段。 */
const settingsUrlFragment = 'internal-plugins/setting/index.html'

/**
 * 读取由当前运行中 ZTools 进程注入的宿主可执行文件路径。
 * @returns {Promise<string>} ZTools 可执行文件绝对路径。
 * @throws 宿主路径缺失、不是绝对路径或不可执行时抛出。
 */
async function resolveZToolsExecutable() {
  const executablePath = String(process.env.ZTOOLS_E2E_EXECUTABLE_PATH || '').trim()
  if (!executablePath) throw new Error('未设置 ZTOOLS_E2E_EXECUTABLE_PATH，请指向 ZTools 可执行文件')
  if (!path.isAbsolute(executablePath)) throw new Error('ZTOOLS_E2E_EXECUTABLE_PATH 必须是绝对路径')
  try {
    await fs.access(executablePath, fsConstants.X_OK)
    return executablePath
  } catch {
    throw new Error('当前 ZTools 宿主不存在或不可执行：' + executablePath)
  }
}

/**
 * 归一化 URL，供比较使用。
 * Windows 短路径下 pathToFileURL 会把 ~ 编码为 %7E，而 webContents.getURL() 返回原始 ~，
 * 因此必须解码、统一分隔符并忽略大小写后再比较。
 * @param {string} value 原始 URL。
 * @returns {string} 归一化后的 URL。
 */
function normalizeUrl(value) {
  return decodeURI(String(value || ''))
    .replace(/\\/g, '/')
    .toLowerCase()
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
    // 注意：这里必须在宿主进程内重新声明归一化逻辑，闭包无法跨进程传递。
    const normalize = (value) =>
      decodeURI(String(value || ''))
        .replace(/\\/g, '/')
        .toLowerCase()
    const contents = webContents
      .getAllWebContents()
      .find((item) => normalize(item.getURL()) === normalize(targetUrl))
    if (!contents || contents.isLoading()) {
      return { ready: false, text: '', png: '', width: 0, height: 0, nonBackgroundPixels: 0 }
    }

    // 页面 reload 期间执行上下文会被销毁，脚本或截图可能抛错；此时返回未就绪交给轮询重试。
    // 注意：这里必须用 textContent 而不是 innerText——宿主把插件视图隐藏时
    // innerText 依赖布局会返回空串，导致 reload 后误判页面未渲染。
    let text = ''
    try {
      text = await contents.executeJavaScript('document.body?.textContent || ""')
    } catch {
      return { ready: false, text: '', png: '', width: 0, height: 0, nonBackgroundPixels: 0 }
    }
    if (!text.trim()) return { ready: false, text: '', png: '', width: 0, height: 0, nonBackgroundPixels: 0 }
    // 截图失败（例如 reload 后合成层尚未重建，或视图被隐藏时 capturePage 永久挂起）
    // 不影响「DOM 已就绪」的判定，只是本次没有 png，由调用方在需要截图时重试。
    let image = null
    try {
      image = await Promise.race([
        contents.capturePage(),
        new Promise((resolve) => setTimeout(() => resolve(null), 1_500)),
      ])
    } catch {
      return { ready: true, text, png: '', width: 0, height: 0, nonBackgroundPixels: 0 }
    }
    if (!image) return { ready: true, text, png: '', width: 0, height: 0, nonBackgroundPixels: 0 }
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
 * 在插件页面中执行交互脚本并返回结果。
 * @param {import('@playwright/test').ElectronApplication} electronApp 隔离的 Electron 应用。
 * @param {string} expectedUrl 插件生产页面 URL。
 * @param {string} source 要执行的页面脚本。
 * @returns {Promise<unknown>} 脚本执行结果。
 * @throws 插件页面尚未就绪时抛出错误。
 */
async function executeInPlugin(electronApp, expectedUrl, source) {
  // 页面 reload 期间执行上下文会被销毁，这里做有限次短重试，
  // 避免调用方（尤其是 expect.poll 回调）因瞬时异常直接失败。
  let lastError = null
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      return await electronApp.evaluate(
        async ({ webContents }, { targetUrl, script }) => {
          const normalize = (value) =>
            decodeURI(String(value || ''))
              .replace(/\\/g, '/')
              .toLowerCase()
          const contents = webContents
            .getAllWebContents()
            .find((item) => normalize(item.getURL()) === normalize(targetUrl))
          if (!contents || contents.isLoading()) throw new Error('插件页面尚未就绪')
          return contents.executeJavaScript(script)
        },
        { targetUrl: expectedUrl, script: source },
      )
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }
  throw lastError instanceof Error ? lastError : new Error('插件页面脚本执行失败')
}

/**
 * 创建完全隔离的数据目录与插件副本。
 * @returns {Promise<{dataRoot: string, legacyRoot: string, pluginRoot: string, pluginConfigPath: string, manifest: Record<string, unknown>, featureCode: string, expectedUrl: string}>} 隔离环境描述。
 * @throws 构建产物缺失时抛出错误。
 */
async function createIsolatedWorkspace() {
  const entryPath = path.join(sourcePluginRoot, 'dist', 'index.html')
  try {
    await fs.access(entryPath)
  } catch {
    throw new Error('缺少构建产物 src-ztools/dist/index.html，请先执行 npm run build')
  }

  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-e2e-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const pluginRoot = path.join(dataRoot, 'plugin')
  await fs.mkdir(legacyRoot, { recursive: true })
  await fs.cp(sourcePluginRoot, pluginRoot, { recursive: true })

  const pluginConfigPath = path.join(pluginRoot, 'plugin.json')
  const manifest = JSON.parse(await fs.readFile(pluginConfigPath, 'utf8'))
  // 隔离副本禁用开发入口，确保本用例验证构建后的本地页面。
  delete manifest.development
  await fs.writeFile(pluginConfigPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')

  return {
    dataRoot,
    legacyRoot,
    pluginRoot,
    pluginConfigPath,
    manifest,
    featureCode: manifest.features?.[0]?.code || 'open',
    expectedUrl: pathToFileURL(path.resolve(pluginRoot, manifest.main)).href,
  }
}

/**
 * 启动隔离的 ZTools 宿主进程。
 * @param {string} executablePath 宿主可执行文件绝对路径。
 * @param {{dataRoot: string, legacyRoot: string}} workspace 隔离目录。
 * @returns {Promise<import('@playwright/test').ElectronApplication>} Electron 应用实例。
 */
async function launchHost(executablePath, workspace) {
  const developmentAppRoot = String(process.env.ZTOOLS_E2E_APP_ROOT || '').trim()
  return electron.launch({
    executablePath,
    args: developmentAppRoot ? [developmentAppRoot] : [],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([, value]) => value)),
      ZTOOLS_DATA_ROOT: workspace.dataRoot,
      ZTOOLS_E2E: '1',
      ZTOOLS_LEGACY_USER_DATA_PATH: workspace.legacyRoot,
    },
  })
}

/**
 * 通过设置页内部 API 导入、安装并启动当前构建产物。
 * @param {import('@playwright/test').ElectronApplication} electronApp 隔离的 Electron 应用。
 * @param {ReturnType<typeof createIsolatedWorkspace> extends Promise<infer T> ? T : never} workspace 隔离环境描述。
 * @returns {Promise<void>} 无返回值。
 * @throws 导入、安装或启动失败时抛出错误。
 */
async function installAndLaunchPlugin(electronApp, workspace) {
  const page = await electronApp.firstWindow()
  const searchInput = page.locator('.search-input')
  await expect(searchInput).toBeVisible()
  await searchInput.fill('通用设置')
  await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
  await expect.poll(() => readSettingsText(electronApp), { timeout: 15_000 }).not.toBe('')

  const imported = await executeInSettings(
    electronApp,
    'window.ztools.internal.importDevPlugin(' + JSON.stringify(workspace.pluginConfigPath) + ')',
  )
  expect(imported, JSON.stringify(imported)).toMatchObject({ success: true })

  const installed = await executeInSettings(
    electronApp,
    'window.ztools.internal.installDevPlugin(' + JSON.stringify(workspace.manifest.name) + ')',
  )
  expect(installed, JSON.stringify(installed)).toMatchObject({ success: true })

  const launchPayload = JSON.stringify({
    payload: '',
    type: 'text',
    code: workspace.featureCode,
  })
  const launchResult = await executeInSettings(
    electronApp,
    'window.ztools.internal.launch({path: ' +
      JSON.stringify(workspace.pluginRoot) +
      ", type: 'plugin', name: " +
      JSON.stringify(workspace.manifest.title) +
      ', param: ' +
      launchPayload +
      '})',
  )
  expect(launchResult, JSON.stringify(launchResult)).toMatchObject({ success: true })
}

/** 单次页面探测的超时毫秒数；reload 期间探测可能永不返回。 */
const PROBE_TIMEOUT_MS = 2_500

/** E2E 起始时间，用于输出相对耗时。 */
const E2E_START = Date.now()

/**
 * 输出带相对时间的阶段标记，仅当设置 ZTOOLS_E2E_TRACE 时打印。
 * @param {string} label 阶段名。
 * @returns {void}
 */
function mark(label) {
  if (process.env.ZTOOLS_E2E_TRACE) console.log('[e2e +' + (Date.now() - E2E_START) + 'ms] ' + label)
}

/**
 * 给任意 Promise 加超时；超时返回 null 而不抛错。
 * @template T
 * @param {Promise<T>} promise 目标 Promise。
 * @param {number} ms 超时毫秒数。
 * @returns {Promise<T | null>} 原值或 null。
 */
async function withTimeout(promise, ms) {
  let timer = null
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 轻量探测插件页面是否已渲染出内容（不截图，避免合成层依赖）。
 * @param {import('@playwright/test').ElectronApplication} electronApp 隔离的 Electron 应用。
 * @param {string} expectedUrl 插件生产页面 URL。
 * @returns {Promise<{ok: boolean, textLength: number, preview?: string, error?: string}>} 探测结果。
 */
async function probePluginReady(electronApp, expectedUrl) {
  try {
    const result = await electronApp.evaluate(async ({ webContents }, targetUrl) => {
      const normalize = (value) =>
        decodeURI(String(value || ''))
          .replace(/\\/g, '/')
          .toLowerCase()
      const contents = webContents
        .getAllWebContents()
        .find((item) => normalize(item.getURL()) === normalize(targetUrl))
      if (!contents || contents.isLoading()) return { ok: false, textLength: 0, reason: 'loading' }
      const text = await contents.executeJavaScript('document.body?.textContent || ""')
      return { ok: true, textLength: text.length, preview: text.slice(0, 40) }
    }, expectedUrl)
    return result
  } catch (error) {
    return { ok: false, textLength: 0, error: String(error).slice(0, 160) }
  }
}

/**
 * 等待插件页面真正渲染出内容。
 * @param {import('@playwright/test').ElectronApplication} electronApp 隔离的 Electron 应用。
 * @param {string} expectedUrl 插件生产页面 URL。
 * @param {number} timeout 超时毫秒数。
 * @returns {Promise<void>} 无返回值。
 * @throws 页面始终未就绪时抛出带 WebContents 列表的错误。
 */
async function waitForPluginReady(electronApp, expectedUrl, timeout = 20_000) {
  const samples = []
  const deadline = Date.now() + timeout
  let ready = false
  // 手写重试循环而不是 expect.poll：reload 期间 executeJavaScript 可能既不返回也不抛错，
  // 必须给每次探测加超时竞速，否则整轮轮询会永久挂起。
  while (Date.now() < deadline) {
    const probe = await withTimeout(probePluginReady(electronApp, expectedUrl), PROBE_TIMEOUT_MS)
    if (samples.length < 10) samples.push(probe)
    if (probe.ok && probe.textLength > 0) {
      ready = true
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  if (ready) return
  {
    const state = await electronApp.evaluate(({ webContents }) =>
      webContents.getAllWebContents().map((item) => ({
        url: item.getURL(),
        loading: item.isLoading(),
      })),
    )
    throw new Error(
      '插件页面未就绪，WebContents：' + JSON.stringify(state) + ' | 轮询样本：' + JSON.stringify(samples),
    )
  }
}

/**
 * 在指定隔离工作区内启动宿主并安装、启动生产插件（用于同一数据目录的宿主重启复验）。
 * @param {object} workspace 隔离环境描述。
 * @returns {Promise<{electronApp: import('@playwright/test').ElectronApplication, workspace: object, expectedUrl: string, run: (script: string) => Promise<unknown>, closeHost: () => Promise<void>}>} 会话对象。
 */
async function launchSessionForWorkspace(workspace) {
  const executablePath = await resolveZToolsExecutable()
  let electronApp = null
  try {
    electronApp = await launchHost(executablePath, workspace)
    await installAndLaunchPlugin(electronApp, workspace)
    await waitForPluginReady(electronApp, workspace.expectedUrl)
  } catch (error) {
    await electronApp?.close()
    throw error
  }
  return {
    electronApp,
    workspace,
    expectedUrl: workspace.expectedUrl,
    run: (script) => executeInPlugin(electronApp, workspace.expectedUrl, script),
    closeHost: async () => {
      await electronApp.close()
    },
  }
}

/**
 * 打开一个完整的插件会话：隔离目录 + 宿主进程 + 已启动插件。
 * @returns {Promise<{electronApp: import('@playwright/test').ElectronApplication, workspace: object, expectedUrl: string, run: (script: string) => Promise<unknown>, closeHost: () => Promise<void>, close: () => Promise<void>}>} 会话对象。
 */
async function openPluginSession() {
  const workspace = await createIsolatedWorkspace()
  try {
    const session = await launchSessionForWorkspace(workspace)
    return {
      ...session,
      close: async () => {
        await session.closeHost()
        await fs.rm(workspace.dataRoot, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await fs.rm(workspace.dataRoot, { recursive: true, force: true })
    throw error
  }
}

/**
 * 重新加载插件页面（模拟退出后重进）。
 * @param {object} session 插件会话。
 * @returns {Promise<void>} 无返回值。
 */
async function reloadPlugin(session) {
  await session.electronApp.evaluate(async ({ webContents }, targetUrl) => {
    const normalize = (value) =>
      decodeURI(String(value || ''))
        .replace(/\\/g, '/')
        .toLowerCase()
    const contents = webContents
      .getAllWebContents()
      .find((item) => normalize(item.getURL()) === normalize(targetUrl))
    if (!contents) throw new Error('未找到插件页面')
    // 记录 reload 前后的渲染进程日志，便于定位 reload 后页面空白的原因。
    globalThis.__e2eReloadLogs = []
    contents.on('console-message', (event, level, message) => {
      globalThis.__e2eReloadLogs.push({ level, message: String(message).slice(0, 300) })
    })
    contents.on('render-process-gone', (event, details) => {
      globalThis.__e2eReloadLogs.push({ gone: details })
    })
    contents.on('did-fail-load', (event, code, desc) => {
      globalThis.__e2eReloadLogs.push({ failLoad: code + ':' + desc })
    })
    contents.reload()
    // 在宿主进程内等 did-finish-load，避免 reload 后立刻执行页面脚本导致的挂起。
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 15_000)
      contents.once('did-finish-load', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }, session.expectedUrl)
  mark('reload:evaluated')
  // 等一帧让 reload 真正开始，避免立刻探测到旧页面已就绪的假阳性。
  await new Promise((resolve) => setTimeout(resolve, 200))
  try {
    await waitForPluginReady(session.electronApp, session.expectedUrl)
    mark('reload:ready')
  } catch (error) {
    const diagnostics = await session.electronApp.evaluate(async ({ webContents }, targetUrl) => {
      const normalize = (value) =>
        decodeURI(String(value || ''))
          .replace(/\\/g, '/')
          .toLowerCase()
      const contents = webContents
        .getAllWebContents()
        .find((item) => normalize(item.getURL()) === normalize(targetUrl))
      const state = { loading: contents ? contents.isLoading() : null, logs: globalThis.__e2eReloadLogs || [] }
      if (!contents) return state
      try {
        state.readyState = await contents.executeJavaScript('document.readyState')
        state.htmlLength = await contents.executeJavaScript('document.documentElement.outerHTML.length')
        state.appChildren = await contents.executeJavaScript(
          'document.querySelector("#app") ? document.querySelector("#app").childElementCount : -1',
        )
      } catch (probeError) {
        state.probeError = String(probeError).slice(0, 300)
      }
      return state
    }, session.expectedUrl)
    throw new Error(
      (error instanceof Error ? error.message : String(error)) + ' | 诊断：' + JSON.stringify(diagnostics),
    )
  }
}

/**
 * 读取宿主存储中的待办状态。
 * @param {object} session 插件会话。
 * @returns {Promise<any>} 已解析的状态对象；无数据时为 null。
 */
async function readStoredState(session) {
  return session.run(
    '(() => { const value = window.ztools.dbStorage.getItem(' +
      JSON.stringify(STORAGE_KEY) +
      '); return typeof value === "string" ? JSON.parse(value) : (value ?? null) })()',
  )
}

/**
 * 轮询宿主存储直到满足断言条件；用于在重载前确认防抖写入已落盘。
 * @param {object} session 插件会话。
 * @param {(state: any) => boolean} predicate 判定函数。
 * @param {string} description 失败时的描述。
 * @returns {Promise<void>} 无返回值。
 */
async function waitForStored(session, predicate, description) {
  await expect
    .poll(
      async () => {
        try {
          const state = await readStoredState(session)
          return predicate(state)
        } catch {
          return false
        }
      },
      { timeout: 10_000, intervals: [100, 150, 250] },
    )
    .toBe(true)
}

/**
 * 直接写入存储并重载页面，用于预置数据。
 * @param {object} session 插件会话。
 * @param {unknown} state 要写入的状态。
 * @returns {Promise<void>} 无返回值。
 */
async function seedState(session, state) {
  await session.run(
    'window.ztools.dbStorage.setItem(' + JSON.stringify(STORAGE_KEY) + ', ' + JSON.stringify(state) + '); true',
  )
  await reloadPlugin(session)
}

/**
 * 通过新建框提交一条任务（模拟真实输入：native setter + input 事件 + Enter）。
 * @param {object} session 插件会话。
 * @param {string} text 任务文本（可含换行）。
 * @returns {Promise<void>} 无返回值。
 */
async function addTask(session, text) {
  await session.run(
    '(() => {' +
      ' const input = document.querySelector(".new-task-input");' +
      ' const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;' +
      ' setter.call(input, ' + JSON.stringify(text) + ');' +
      ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
      ' input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));' +
      ' return true;' +
      '})()',
  )
}

/**
 * 读取指定分组的计数徽标文本。
 * @param {object} session 插件会话。
 * @param {'pending' | 'done' | 'all'} group 分组。
 * @returns {Promise<string>} 计数文本。
 */
function groupCount(session, group) {
  const selector = '[data-count="' + group + '"]'
  return session.run('document.querySelector(' + JSON.stringify(selector) + ')?.textContent ?? ""')
}

/**
 * 切换到指定分组。
 * @param {object} session 插件会话。
 * @param {'pending' | 'done' | 'all'} group 分组。
 * @returns {Promise<void>} 无返回值。
 */
async function switchGroup(session, group) {
  const selector = '.group-item[data-group="' + group + '"]'
  const clicked = await session.run(
    '(() => { const el = document.querySelector(' +
      JSON.stringify(selector) +
      '); if (!el) return false; el.click(); return true })()',
  )
  expect(clicked, '未找到分组入口 ' + group).toBe(true)
  await expect
    .poll(() => session.run('document.querySelector(".group-item.active")?.dataset.group ?? ""'), {
      timeout: 10_000,
    })
    .toBe(group)
}

/**
 * 读取当前列表中的任务 id 顺序。
 * @param {object} session 插件会话。
 * @returns {Promise<string[]>} 任务 id 数组。
 */
function cardIds(session) {
  return session.run('[...document.querySelectorAll(".task-card")].map((card) => card.dataset.id)')
}

/**
 * 向插件页面注入真实键盘事件（走 Chromium 默认行为，例如 textarea 换行）。
 * @param {object} session 插件会话。
 * @param {string} keyCode Electron 键码。
 * @param {string[]} modifiers 修饰键列表，如 ['control']。
 * @returns {Promise<void>} 无返回值。
 */
async function sendKey(session, keyCode, modifiers = []) {
  await session.electronApp.evaluate(async ({ webContents }, payload) => {
    const normalize = (value) =>
      decodeURI(String(value || ''))
        .replace(/\\/g, '/')
        .toLowerCase()
    const contents = webContents
      .getAllWebContents()
      .find((item) => normalize(item.getURL()) === normalize(payload.targetUrl))
    if (!contents) throw new Error('未找到插件页面')
    contents.focus()
    contents.sendInputEvent({ type: 'keyDown', keyCode: payload.keyCode, modifiers: payload.modifiers })
    contents.sendInputEvent({ type: 'keyUp', keyCode: payload.keyCode, modifiers: payload.modifiers })
  }, { targetUrl: session.expectedUrl, keyCode, modifiers })
}

/**
 * 向插件页面注入真实鼠标移动事件，用于验证 hover 样式。
 * @param {object} session 插件会话。
 * @param {number} x 视口 X 坐标（CSS 像素）。
 * @param {number} y 视口 Y 坐标（CSS 像素）。
 * @returns {Promise<void>} 无返回值。
 */
async function sendMouseMove(session, x, y) {
  await session.electronApp.evaluate(async ({ webContents }, payload) => {
    const normalize = (value) =>
      decodeURI(String(value || ''))
        .replace(/\\/g, '/')
        .toLowerCase()
    const contents = webContents
      .getAllWebContents()
      .find((item) => normalize(item.getURL()) === normalize(payload.targetUrl))
    if (!contents) throw new Error('未找到插件页面')
    contents.focus()
    contents.sendInputEvent({ type: 'mouseMove', x: Math.round(payload.x), y: Math.round(payload.y) })
  }, { targetUrl: session.expectedUrl, x, y })
}

/**
 * 构造 v2 结构的待办状态。
 * @param {{text: string, done?: boolean, createdAt?: number, completedAt?: number | null}[]} entries 任务描述。
 * @param {Record<string, boolean>} settings 设置覆盖项。
 * @returns {object} 完整状态对象。
 */
function buildState(entries, settings = {}) {
  const now = Date.now()
  return {
    version: 2,
    items: entries.map((entry, index) => ({
      id: 'seed-' + index,
      text: entry.text,
      done: entry.done === true,
      createdAt: entry.createdAt ?? now - index * 60_000,
      completedAt: entry.done === true ? entry.completedAt ?? now : null,
    })),
    settings: {
      renderMarkdown: false,
      showCreatedAt: false,
      showCompletedAt: true,
      groupDoneByDate: true,
      ...settings,
    },
  }
}

test('可在隔离的真实 ZTools 中安装并显示生产插件，基础交互与持久化正常', async ({}, testInfo) => {
  // 注意：test 的第二个参数是 TestDetails，其中的 timeout 不会生效，必须调用 test.setTimeout。
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    const screenshotPath = testInfo.outputPath('plugin-view.png')
    // 截图依赖合成层，reload/首帧期间可能短暂失败，轮询到拿到有效截图再断言。
    let inspection = null
    await expect
      .poll(
        async () => {
          inspection = await inspectPluginView(session.electronApp, session.expectedUrl)
          return inspection.png.length > 0 && inspection.nonBackgroundPixels > 1000
        },
        { timeout: 20_000 },
      )
      .toBe(true)
    expect(inspection.width).toBeGreaterThan(0)
    expect(inspection.height).toBeGreaterThan(0)
    expect(inspection.nonBackgroundPixels).toBeGreaterThan(1000)
    expect(inspection.text).toContain('待处理')

    await fs.writeFile(screenshotPath, Buffer.from(inspection.png, 'base64'))
    await testInfo.attach('plugin-view', { path: screenshotPath, contentType: 'image/png' })

    expect(await groupCount(session, 'pending')).toBe('0')
    expect(await groupCount(session, 'done')).toBe('0')

    // 新建两条任务：Enter 提交，新任务进入待处理分组。
    await addTask(session, 'E2E 任务一')
    await addTask(session, 'E2E 任务二')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('2')
    expect(await groupCount(session, 'done')).toBe('0')
    expect(await session.run('document.body.innerText')).toContain('E2E 任务一')

    // 勾选后自动移入已完成。
    await session.run('document.querySelector(".task-card .check").click(); true')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('1')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('1')

    // 已完成分组里任务保持勾选态。
    await switchGroup(session, 'done')
    await expect
      .poll(
        () =>
          session.run(
            'document.body.innerText.includes("E2E 任务二") && Boolean(document.querySelector(".task-card .check[aria-checked=\\"true\\"]"))',
          ),
        { timeout: 10_000 },
      )
      .toBe(true)
    expect(await groupCount(session, 'done')).toBe('1')

    // 取消勾选后回到待处理。
    await session.run('document.querySelector(".task-card .check").click(); true')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('2')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('0')

    await switchGroup(session, 'pending')
    await expect.poll(() => session.run('document.querySelectorAll(".task-card").length'), { timeout: 10_000 }).toBe(2)

    // ? 打开设置面板，切换 Markdown 开关，Esc 关闭。
    await session.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true })); true')
    await expect
      .poll(() => session.run('document.body.innerText.includes("快捷键")'), { timeout: 10_000 })
      .toBe(true)
    await session.run('document.querySelector(".settings-panel .switch").click(); true')
    await expect
      .poll(
        () => session.run('document.querySelector(".settings-panel .switch").getAttribute("aria-checked")'),
        { timeout: 10_000 },
      )
      .toBe('true')
    await session.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true')
    await expect.poll(() => session.run('!document.querySelector(".settings-panel")'), { timeout: 10_000 }).toBe(true)

    // 两段式清空已完成：首次点击只武装确认。
    await session.run('document.querySelector(".task-card .check").click(); true')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('1')
    await session.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true })); true')
    await expect
      .poll(() => session.run('document.querySelector(".settings-panel") !== null'), { timeout: 10_000 })
      .toBe(true)
    await session.run('document.querySelector(".danger-button").click(); true')
    await expect
      .poll(() => session.run('document.querySelector(".danger-button").textContent.includes("再次点击")'), {
        timeout: 10_000,
      })
      .toBe(true)
    expect(await groupCount(session, 'done')).toBe('1')
    await session.run('document.querySelector(".danger-button").click(); true')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('0')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('1')
    await session.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true')
    await expect.poll(() => session.run('!document.querySelector(".settings-panel")'), { timeout: 10_000 }).toBe(true)

    // 重载前确认防抖写入已落盘（清空已完成 + Markdown 设置），否则重载会读到旧快照。
    await waitForStored(
      session,
      (state) =>
        state?.settings?.renderMarkdown === true &&
        Array.isArray(state.items) &&
        state.items.length === 1 &&
        state.items[0].done === false,
      '清空已完成与设置尚未落盘',
    )

    // 重载后任务与设置从宿主存储恢复。
    await reloadPlugin(session)
    mark('base:reloaded')
    const reloaded = await inspectPluginView(session.electronApp, session.expectedUrl)
    mark('base:inspected')
    expect(reloaded.text).toContain('待处理')
    expect(reloaded.text).toContain('E2E 任务一')
    expect(reloaded.text).not.toContain('E2E 任务二')
    expect(await groupCount(session, 'pending')).toBe('1')
    expect(await groupCount(session, 'done')).toBe('0')

    await session.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true })); true')
    await expect
      .poll(
        () => session.run('document.querySelector(".settings-panel .switch[data-setting=\\"renderMarkdown\\"]").getAttribute("aria-checked")'),
        { timeout: 10_000 },
      )
      .toBe('true')

    // 最终截图是尽力而为：reload 后插件视图可能被宿主隐藏，capturePage 会返回空图。
    // 首屏截图已在用例开头验证过非背景像素，这里拿不到就复用首屏截图，保证产物不缺失。
    const finalScreenshotPath = testInfo.outputPath('plugin-view-final.png')
    let finalInspection = await inspectPluginView(session.electronApp, session.expectedUrl)
    if (!finalInspection.png) {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      finalInspection = await inspectPluginView(session.electronApp, session.expectedUrl)
    }
    const finalPng = finalInspection.png || inspection.png
    await fs.writeFile(finalScreenshotPath, Buffer.from(finalPng, 'base64'))
    await testInfo.attach('plugin-view-final', { path: finalScreenshotPath, contentType: 'image/png' })
  } finally {
    await session.close()
  }
})

test('R1 拖动排序与键盘 Alt+↓ 移动均生效且顺序持久化', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    await addTask(session, '排序 A')
    await addTask(session, '排序 B')
    await addTask(session, '排序 C')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('3')

    const before = await cardIds(session)
    expect(before).toHaveLength(3)

    // 用 DataTransfer 触发 HTML5 拖放：把第一张卡拖到第二张卡下半部分（插入到其后）。
    const dragResult = await session.run(
      '(() => {' +
        ' const cards = [...document.querySelectorAll(".task-card")];' +
        ' if (cards.length < 2) return { ok: false, reason: "cards" };' +
        ' const source = cards[0];' +
        ' const target = cards[1];' +
        ' const dataTransfer = new DataTransfer();' +
        ' source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));' +
        ' const rect = target.getBoundingClientRect();' +
        ' const clientY = rect.bottom - 2;' +
        ' target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer, clientY }));' +
        ' target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer, clientY }));' +
        ' source.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer }));' +
        ' return { ok: true, before: cards.map((card) => card.dataset.id) };' +
        '})()',
    )
    expect(dragResult, JSON.stringify(dragResult)).toMatchObject({ ok: true })

    await expect
      .poll(async () => (await cardIds(session))[0], { timeout: 10_000 })
      .toBe(before[1])
    const afterDrag = await cardIds(session)
    expect(afterDrag).toEqual([before[1], before[0], before[2]])

    // 250ms 防抖后写入宿主存储，items 顺序即用户可见顺序。
    await expect
      .poll(
        async () => {
          const state = await readStoredState(session)
          const items = Array.isArray(state?.items) ? state.items : []
          return items
            .filter((item) => before.includes(item.id))
            .map((item) => item.id)
            .join(',')
        },
        { timeout: 10_000, intervals: [100, 200] },
      )
      .toBe(afterDrag.join(','))

    // 重载后顺序保持。
    await reloadPlugin(session)
    await expect.poll(async () => (await cardIds(session)).join(','), { timeout: 10_000 }).toBe(afterDrag.join(','))

    // 键盘兜底：选中第一张卡后 Alt+↓ 与下一张交换。
    await session.run('document.querySelector(".task-card").click(); true')
    await session.run(
      'window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true })); true',
    )
    const expectedAfterKeyboard = [afterDrag[1], afterDrag[0], afterDrag[2]]
    await expect
      .poll(async () => (await cardIds(session)).join(','), { timeout: 10_000 })
      .toBe(expectedAfterKeyboard.join(','))

    // 键盘移动同样持久化（顺序已在上面断言过）。
    await expect
      .poll(
        async () => {
          const state = await readStoredState(session)
          const items = Array.isArray(state?.items) ? state.items : []
          return items
            .filter((item) => before.includes(item.id))
            .map((item) => item.id)
            .join(',')
        },
        { timeout: 10_000, intervals: [100, 200] },
      )
      .toBe(expectedAfterKeyboard.join(','))
  } finally {
    await session.close()
  }
})

test('R2 150 条数据下的性能冒烟与渲染上限', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    const now = Date.now()
    const entries = []
    for (let index = 0; index < 25; index += 1) {
      entries.push({ text: '待处理任务 ' + (index + 1), done: false, createdAt: now - index * 60_000 })
    }
    for (let index = 0; index < 125; index += 1) {
      // 前 40 条落在近三天，其余归入「更早」，用于验证分批渲染上限。
      const completedAt = index < 40 ? now - index * 60_000 : now - 10 * 86_400_000 - index * 60_000
      entries.push({ text: '已完成任务 ' + (index + 1), done: true, completedAt })
    }
    await seedState(session, buildState(entries))

    // 打开到可交互：从重载到首张卡片出现。
    const started = Date.now()
    await reloadPlugin(session)
    await expect
      .poll(() => session.run('document.querySelectorAll(".task-card").length'), { timeout: 10_000 })
      .toBeGreaterThan(0)
    const interactiveMs = Date.now() - started
    expect(interactiveMs, '打开到可交互耗时 ' + interactiveMs + 'ms').toBeLessThan(3000)

    // 连续 20 次搜索输入不超时。
    const searchMs = await session.run(
      '(async () => {' +
        ' const input = document.querySelector(".search-input");' +
        ' const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;' +
        ' const begin = performance.now();' +
        ' for (let index = 0; index < 20; index += 1) {' +
        '   setter.call(input, "任务 " + index);' +
        '   input.dispatchEvent(new Event("input", { bubbles: true }));' +
        '   await new Promise((resolve) => setTimeout(resolve, 16));' +
        ' }' +
        ' return performance.now() - begin;' +
        '})()',
    )
    expect(searchMs, '20 次搜索输入耗时 ' + searchMs + 'ms').toBeLessThan(5000)

    // 搜索过滤结果正确（防抖 120ms 后生效）。
    await session.run(
      '(() => {' +
        ' const input = document.querySelector(".search-input");' +
        ' const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;' +
        ' setter.call(input, "待处理任务 1");' +
        ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' return true;' +
        '})()',
    )
    // 防抖生效前列表仍是全量，必须轮询到过滤结果稳定。
    await expect
      .poll(
        () =>
          session.run(
            '[...document.querySelectorAll(".task-text")].every((node) => node.textContent.includes("待处理任务 1"))',
          ),
        { timeout: 10_000 },
      )
      .toBe(true)
    const filteredCount = await session.run('document.querySelectorAll(".task-card").length')
    expect(filteredCount, '搜索 "待处理任务 1" 命中数 ' + filteredCount).toBeGreaterThan(0)
    expect(filteredCount).toBeLessThan(25)
    // 清空搜索。
    await session.run(
      '(() => {' +
        ' const input = document.querySelector(".search-input");' +
        ' const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;' +
        ' setter.call(input, "");' +
        ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' return true;' +
        '})()',
    )
    await expect.poll(() => session.run('document.querySelectorAll(".task-card").length'), { timeout: 10_000 }).toBe(25)

    // 已完成分组：DOM 中 .task-card 数量 <= 60（近三天 40 + 更早首批 20）。
    await switchGroup(session, 'done')
    await expect
      .poll(() => session.run('document.querySelectorAll(".task-card").length'), { timeout: 10_000 })
      .toBeGreaterThan(0)
    const doneCardCount = await session.run('document.querySelectorAll(".task-card").length')
    expect(doneCardCount, '已完成分组卡片数 ' + doneCardCount).toBeLessThanOrEqual(60)
    expect(await session.run('Boolean(document.querySelector(".done-section[data-section=\\"older\\"] .load-more"))')).toBe(
      true,
    )

    // 连续勾选 10 次：防抖写入，写盘次数很少。
    await switchGroup(session, 'pending')
    await session.run(
      '(() => {' +
        ' window.__todoWriteCount = 0;' +
        ' const storage = window.ztools.dbStorage;' +
        ' if (!storage.__todoPatched) {' +
        '   const original = storage.setItem.bind(storage);' +
        '   storage.setItem = (key, value) => { window.__todoWriteCount += 1; return original(key, value); };' +
        '   storage.__todoPatched = true;' +
        ' }' +
        ' return true;' +
        '})()',
    )
    const toggleResult = await session.run(
      '(async () => {' +
        ' let count = 0;' +
        ' for (let index = 0; index < 10; index += 1) {' +
        '   const check = document.querySelector(".task-card .check");' +
        '   if (!check) break;' +
        '   check.click();' +
        '   count += 1;' +
        '   await new Promise((resolve) => setTimeout(resolve, 30));' +
        ' }' +
        ' return count;' +
        '})()',
    )
    expect(toggleResult).toBe(10)
    // 等待防抖窗口结束（250ms）后再统计写盘次数。
    await session.run('new Promise((resolve) => setTimeout(resolve, 800))')
    const writeCount = await session.run('window.__todoWriteCount')
    expect(writeCount, '连续 10 次勾选的写盘次数 ' + writeCount).toBeLessThanOrEqual(3)
  } finally {
    await session.close()
  }
})

test('R3 多行文本新建后保留换行', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    const multiline = '多行第一行\n多行第二行\n多行第三行'
    await addTask(session, multiline)
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('1')

    const textContent = await session.run('document.querySelector(".task-card .task-text").textContent')
    expect(textContent).toContain('\n')
    expect(textContent).toBe(multiline)
    const whiteSpace = await session.run(
      'getComputedStyle(document.querySelector(".task-card .task-text")).whiteSpace',
    )
    expect(whiteSpace).toBe('pre-wrap')

    // 换行同时写入宿主存储，重载后仍保留。
    await expect
      .poll(
        async () => {
          const state = await readStoredState(session)
          return state?.items?.[0]?.text ?? ''
        },
        { timeout: 10_000, intervals: [100, 200] },
      )
      .toBe(multiline)
    await reloadPlugin(session)
    const reloadedText = await session.run('document.querySelector(".task-card .task-text").textContent')
    expect(reloadedText).toContain('\n')
    expect(reloadedText).toBe(multiline)
  } finally {
    await session.close()
  }
})

test('R4 已完成按近三天/更早分区并显示完成日期', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    // v1 旧数据：已完成但缺少 completedAt，必须归入「更早」并标注完成时间未知。
    const legacyState = {
      version: 1,
      items: [
        {
          id: 'legacy-done-1',
          text: '旧数据已完成任务',
          done: true,
          createdAt: Date.now() - 40 * 86_400_000,
        },
        {
          id: 'legacy-pending-1',
          text: '旧数据待处理任务',
          done: false,
          createdAt: Date.now() - 30 * 86_400_000,
        },
      ],
      settings: {
        renderMarkdown: false,
        showCreatedAt: false,
        showCompletedAt: true,
        groupDoneByDate: true,
      },
    }
    await seedState(session, legacyState)

    // 新建一条并勾选完成，产生带 completedAt 的「近三天」数据。
    await addTask(session, '今天完成的任务')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('2')
    await session.run('document.querySelector(".task-card .check").click(); true')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('2')

    await switchGroup(session, 'done')
    await expect
      .poll(() => session.run('Boolean(document.querySelector(".done-section[data-section=\\"recent\\"]"))'), {
        timeout: 10_000,
      })
      .toBe(true)

    const recentText = await session.run(
      'document.querySelector(".done-section[data-section=\\"recent\\"]")?.textContent ?? ""',
    )
    expect(recentText).toContain('今天')
    expect(recentText).toContain('完成于')
    expect(recentText).toContain('今天完成的任务')

    const olderText = await session.run(
      'document.querySelector(".done-section[data-section=\\"older\\"]")?.textContent ?? ""',
    )
    expect(olderText).toContain('旧数据已完成任务')
    expect(olderText).toContain('完成时间未知')
    expect(olderText).not.toContain('今天完成的任务')

    // 存储里旧条目被补上 completedAt: null，且 id 顺序不变。
    // 写入有 250ms 防抖，需要轮询到迁移后的 v2 快照落盘。
    await expect
      .poll(
        async () => {
          const snapshot = await readStoredState(session)
          return snapshot?.version ?? 0
        },
        { timeout: 10_000, intervals: [100, 200] },
      )
      .toBe(2)
    const state = await readStoredState(session)
    const legacyItem = state?.items?.find((item) => item.id === 'legacy-done-1')
    expect(legacyItem?.completedAt).toBeNull()
    expect(legacyItem?.done).toBe(true)
    expect(state?.version).toBe(2)
    expect(state?.items?.find((item) => item.id === 'legacy-pending-1')?.text).toBe('旧数据待处理任务')
  } finally {
    await session.close()
  }
})

test('R5/R6/R7 侧边栏宽度、设置面板与 Ctrl+Enter 行为', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    // R5：侧边栏宽度 120~160（设计值 148）。
    const sidebarWidth = await session.run('document.querySelector(".sidebar").offsetWidth')
    expect(sidebarWidth, '侧边栏宽度 ' + sidebarWidth).toBeGreaterThanOrEqual(120)
    expect(sidebarWidth, '侧边栏宽度 ' + sidebarWidth).toBeLessThanOrEqual(160)

    // R6：四个设置开关 + 快捷键表与实际绑定一致。
    await session.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true })); true')
    await expect
      .poll(() => session.run('document.querySelector(".settings-panel") !== null'), { timeout: 10_000 })
      .toBe(true)

    const settingKeys = await session.run(
      '[...document.querySelectorAll(".settings-panel button.switch[data-setting]")].map((node) => node.dataset.setting)',
    )
    expect(settingKeys).toEqual(['renderMarkdown', 'showCreatedAt', 'showCompletedAt', 'groupDoneByDate', 'copySubtreeMultiline'])

    const shortcutText = await session.run(
      '[...document.querySelectorAll(".settings-panel .shortcut-row")].map((row) => row.textContent).join("\\n")',
    )
    expect(shortcutText).toContain('Alt+↑')
    expect(shortcutText).toContain('Ctrl+Enter')
    expect(shortcutText).toContain('Enter')
    const shortcutRows = await session.run(
      '[...document.querySelectorAll(".settings-panel .shortcut-row")].map((row) => ({ label: row.querySelector("dt")?.textContent ?? "", keys: row.querySelector("dd")?.textContent ?? "" }))',
    )
    expect(shortcutRows).toEqual([
      { label: '下一个任务', keys: 'J / ↓' },
      { label: '上一个任务', keys: 'K / ↑' },
      { label: '上一个分组', keys: 'H / ←' },
      { label: '下一个分组', keys: 'L / →' },
      { label: '完成 / 取消完成', keys: 'Space' },
      { label: '编辑任务', keys: 'Enter 或 I' },
      { label: '派生子待办', keys: 'Ctrl+B' },
      { label: '进入编辑', keys: '双击' },
      { label: '新建任务', keys: 'Tab 或 Ctrl+N' },
      { label: '搜索', keys: '/' },
      { label: '取消编辑 / 关闭设置 / 失焦', keys: 'Esc' },
      { label: '删除任务', keys: 'DD 或 Delete' },
      { label: '撤销最近删除', keys: 'Ctrl+Z' },
      { label: '跳到顶部', keys: 'GG' },
      { label: '跳到底部', keys: 'G' },
      { label: '打开设置', keys: '?' },
      { label: '上移 / 下移待处理任务', keys: 'Alt+↑ / Alt+↓' },
      { label: '新建 / 编辑框内换行', keys: 'Ctrl+Enter（或 Cmd+Enter）' },
    ])
    expect(
      await session.run(
        '[...document.querySelectorAll(".settings-panel h3")].some((node) => node.textContent.trim() === "快捷键") && !document.querySelector(".settings-panel").textContent.includes("Vim 快捷键")',
      ),
    ).toBe(true)

    // 切换 showCompletedAt：aria-checked 变化并持久化。
    const switchSelector = 'document.querySelector(".settings-panel .switch[data-setting=\\"showCompletedAt\\"]")'
    expect(await session.run(switchSelector + '.getAttribute("aria-checked")')).toBe('true')
    await session.run(switchSelector + '.click(); true')
    await expect
      .poll(() => session.run(switchSelector + '.getAttribute("aria-checked")'), { timeout: 10_000 })
      .toBe('false')
    await expect
      .poll(
        async () => {
          const state = await readStoredState(session)
          return state?.settings?.showCompletedAt
        },
        { timeout: 10_000, intervals: [100, 200] },
      )
      .toBe(false)

    // 关闭设置面板。
    await session.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true')
    await expect.poll(() => session.run('!document.querySelector(".settings-panel")'), { timeout: 10_000 }).toBe(true)

    // R7：新建框 Enter 提交。
    const countBefore = await session.run('document.querySelectorAll(".task-card").length')
    await session.run(
      '(() => {' +
        ' const input = document.querySelector(".new-task-input");' +
        ' const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;' +
        ' setter.call(input, "回车提交任务");' +
        ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' return true;' +
        '})()',
    )
    const enterResult = await session.run(
      '(() => {' +
        ' const input = document.querySelector(".new-task-input");' +
        ' const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });' +
        ' input.dispatchEvent(event);' +
        ' return { prevented: event.defaultPrevented, value: input.value };' +
        '})()',
    )
    expect(enterResult.prevented).toBe(true)
    await expect
      .poll(() => session.run('document.querySelectorAll(".task-card").length'), { timeout: 10_000 })
      .toBe(countBefore + 1)
    // v-model 在下一帧清空输入框，需要轮询而不是同步断言。
    await expect
      .poll(() => session.run('document.querySelector(".new-task-input").value'), { timeout: 10_000 })
      .toBe('')

    // R7：Ctrl+Enter 不提交，且不阻止默认换行行为。
    await session.run(
      '(() => {' +
        ' const input = document.querySelector(".new-task-input");' +
        ' const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;' +
        ' setter.call(input, "第一行");' +
        ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' input.focus();' +
        ' input.setSelectionRange(input.value.length, input.value.length);' +
        ' return true;' +
        '})()',
    )
    const ctrlEnterResult = await session.run(
      '(() => {' +
        ' const input = document.querySelector(".new-task-input");' +
        ' const event = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });' +
        ' input.dispatchEvent(event);' +
        ' return { prevented: event.defaultPrevented, value: input.value };' +
        '})()',
    )
    // 插件显式 preventDefault 并手动插入换行（跨平台一致），因此 defaultPrevented 为 true。
    // 插入换行后 Vue 在下一帧才把新值写回 textarea，必须轮询而不是同步读取。
    expect(ctrlEnterResult.prevented).toBe(true)
    await expect
      .poll(
        async () => {
          const value = await session.run('document.querySelector(".new-task-input").value')
          return typeof value === 'string' ? value : ''
        },
        { timeout: 10_000 },
      )
      .toContain('\n')
    const valueAfterCtrlEnter = await session.run('document.querySelector(".new-task-input").value')
    expect(valueAfterCtrlEnter.replace(/\n/g, '')).toBe('第一行')
    expect(await session.run('document.querySelectorAll(".task-card").length')).toBe(countBefore + 1)

    // 真实键盘事件同样只插入换行、不提交。
    await sendKey(session, 'Enter', ['control'])
    await expect
      .poll(async () => {
        const value = await session.run('document.querySelector(".new-task-input").value')
        return typeof value === 'string' && value.includes('\n')
      }, { timeout: 10_000 })
      .toBe(true)
    const valueAfterRealKey = await session.run('document.querySelector(".new-task-input").value')
    expect(valueAfterRealKey.replace(/\n/g, '')).toBe('第一行')
    expect(await session.run('document.querySelectorAll(".task-card").length')).toBe(countBefore + 1)
  } finally {
    await session.close()
  }
})

test('R8/R9 待办树派生、肘形连接线、完成折叠与复制按钮', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    await addTask(session, '旁支任务')
    await addTask(session, '父任务')

    /**
     * 点击指定待办的派生按钮，并通过底部输入框提交子待办。
     * @param {string} parentText 父待办文字。
     * @param {string} childText 子待办文字。
     * @returns {Promise<void>} 无返回值。
     */
    async function deriveChild(parentText, childText) {
      const clicked = await session.run(
        '(() => {' +
          ' const card = [...document.querySelectorAll(".task-card")].find((node) => (node.querySelector(".task-text")?.textContent || "") === ' +
          JSON.stringify(parentText) +
          ');' +
          ' if (!card) return false;' +
          ' const button = card.querySelector(".derive-btn"); if (!button) return false;' +
          ' button.click(); return true;' +
          '})()',
      )
      expect(clicked, '未找到派生入口 ' + parentText).toBe(true)
      await expect
        .poll(
          () =>
            session.run(
              'document.querySelector(".derive-bar")?.textContent.includes(' + JSON.stringify(parentText) + ') ?? false',
            ),
          { timeout: 10_000 },
        )
        .toBe(true)
      await session.run(
        '(() => {' +
          ' const input = document.querySelector(".new-task-input");' +
          ' const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;' +
          ' setter.call(input, ' +
          JSON.stringify(childText) +
          ');' +
          ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
          ' input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));' +
          ' return true;' +
          '})()',
      )
      await expect.poll(() => session.run('document.querySelector(".derive-bar") === null'), { timeout: 10_000 }).toBe(true)
    }

    await deriveChild('父任务', '子任务一')
    await deriveChild('父任务', '子任务二')
    await deriveChild('子任务一', '孙任务')

    const tree = await session.run(
      '(() => {' +
        ' const nodes = [...document.querySelectorAll(".tree-node")];' +
        ' const rect = (node) => node.querySelector(":scope > .task-card").getBoundingClientRect();' +
        ' const find = (text) => nodes.find((node) => node.querySelector(":scope > .task-card .task-text")?.textContent === text);' +
        ' const parentRect = rect(find("父任务"));' +
        ' const childRects = nodes.filter((node) => node.dataset.depth === "1").map(rect);' +
        ' const grandRect = rect(find("孙任务"));' +
        ' const childNodes = [...document.querySelectorAll(".tree-children > .tree-node")];' +
        ' const lastBefore = getComputedStyle(childNodes.find((node) => node.dataset.depth === "1" && node.matches(":last-child")), "::before");' +
        ' const elbow = getComputedStyle(childNodes[0], "::after");' +
        ' return {' +
        '   order: nodes.map((node) => node.querySelector(":scope > .task-card .task-text")?.textContent || ""),' +
        '   depths: nodes.map((node) => Number(node.dataset.depth)),' +
        '   childrenContainers: document.querySelectorAll(".tree-children").length,' +
        '   childIndent: Math.round((childRects[0].left - parentRect.left) * 100) / 100,' +
        '   grandIndent: Math.round((grandRect.left - childRects[0].left) * 100) / 100,' +
        '   lastLineHeight: lastBefore.height,' +
        '   elbowTop: elbow.top,' +
        '   elbowWidth: elbow.width' +
        ' };' +
        '})()',
    )
    expect(tree.order).toEqual(['父任务', '子任务二', '子任务一', '孙任务', '旁支任务'])
    expect(tree.depths).toEqual([0, 1, 1, 2, 0])
    expect(tree.childrenContainers).toBe(2)
    expect(tree.childIndent).toBe(26)
    expect(tree.grandIndent).toBe(26)
    expect(tree.lastLineHeight).toBe('26px')
    expect(tree.elbowTop).toBe('19px')
    expect(tree.elbowWidth).toBe('14px')

    // 复制按钮：每条待办右侧末尾、默认隐藏；点击复制原始文字，不进入编辑。
    const copyButtons = await session.run(
      '[...document.querySelectorAll(".task-card")].map((card) => {' +
        ' const button = card.querySelector(".copy-btn");' +
        ' const actions = card.querySelector(".task-actions");' +
        ' const style = actions ? getComputedStyle(actions) : null;' +
        ' return {' +
        '   hasCopy: Boolean(button),' +
        '   isLast: card.lastElementChild === actions,' +
        '   position: style?.position ?? null,' +
        '   opacity: style?.opacity ?? null' +
        ' };' +
        '})',
    )
    const hoverNone = await session.run('window.matchMedia("(hover: none)").matches')
    expect(
      copyButtons.every(
        (entry) =>
          entry.hasCopy &&
          entry.isLast &&
          entry.position === 'absolute' &&
          (hoverNone || entry.opacity === '0'),
      ),
      'copyButtons=' + JSON.stringify(copyButtons),
    ).toBe(true)
    await session.run(
      '[...document.querySelectorAll(".task-card")].find((card) => (card.querySelector(".task-text")?.textContent || "") === "孙任务").querySelector(".copy-btn").click(); true',
    )
    await expect
      .poll(() => session.run('document.querySelector(".task-card .copy-btn.copied") !== null'), { timeout: 10_000 })
      .toBe(true)
    const copied = await session.electronApp.evaluate(({ clipboard }) => clipboard.readText())
    expect(copied).toBe('孙任务')
    expect(await session.run('document.querySelector(".edit-input") === null')).toBe(true)

    // 完成父待办：待处理分支整体折叠，已完成分组只显示父待办本身（平铺、无派生入口）。
    await session.run(
      '[...document.querySelectorAll(".task-card")].find((card) => (card.querySelector(".task-text")?.textContent || "") === "父任务").querySelector(".check").click(); true',
    )
    await expect
      .poll(
        () => session.run('[...document.querySelectorAll(".task-card .task-text")].map((node) => node.textContent).join("|")'),
        { timeout: 10_000 },
      )
      .toBe('旁支任务')
    expect(await session.run('document.querySelectorAll(".tree-children").length')).toBe(0)
    expect(await session.run('document.querySelectorAll(".tree-node").length')).toBe(1)

    await switchGroup(session, 'done')
    await expect
      .poll(
        () => session.run('[...document.querySelectorAll(".task-card .task-text")].map((node) => node.textContent).join("|")'),
        { timeout: 10_000 },
      )
      .toBe('父任务')
    expect(
      await session.run(
        'document.querySelector(".task-card .derive-btn") === null && document.querySelector(".task-card .copy-btn") !== null',
      ),
    ).toBe(true)
    // 已完成根任务默认折叠，点击展开后必须能看到随父任务移入的待处理子分支。
    expect(
      await session.run(
        'document.querySelector(".tree-node > .branch-toggle")?.getAttribute("aria-expanded") === "false" && document.querySelectorAll(".tree-node").length === 1',
      ),
    ).toBe(true)
    await session.run('document.querySelector(".tree-node > .branch-toggle").click(); true')
    await expect
      .poll(
        () => session.run('[...document.querySelectorAll(".task-card .task-text")].map((node) => node.textContent).join("|")'),
        { timeout: 10_000 },
      )
      .toBe('父任务|子任务二|子任务一|孙任务')

    await session.run('document.querySelector(".task-card .check").click(); true')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('0')
    await switchGroup(session, 'pending')
    await expect.poll(() => session.run('document.querySelectorAll(".tree-node").length'), { timeout: 10_000 }).toBe(5)
    expect(await session.run('document.querySelectorAll(".tree-children").length')).toBe(2)
  } finally {
    await session.close()
  }
})

test('F1-F4 复制模式与分行设置、滚动定位、拖动编号、已完成树占位与删除保树', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    // ---------- F1: 双复制模式与分行设置 ----------
    const now = Date.now()
    await seedState(session, {
      version: 2,
      items: [
        { id: 'r1', text: '父任务', done: false, createdAt: now - 5000, completedAt: null, parentId: null },
        { id: 'c1', text: '子任务一', done: false, createdAt: now - 4000, completedAt: null, parentId: 'r1' },
        { id: 'g1', text: '孙任务\n第二行', done: false, createdAt: now - 3000, completedAt: null, parentId: 'c1' },
        { id: 'c2', text: '子任务二', done: false, createdAt: now - 2000, completedAt: null, parentId: 'r1' },
      ],
      settings: { renderMarkdown: false, showCreatedAt: false, showCompletedAt: true, groupDoneByDate: true },
    })
    const actionOverlay = await session.run(
      '(() => {' +
        ' const card = document.querySelector(\'.task-card[data-id="r1"]\');' +
        ' const actions = card.querySelector(".task-actions");' +
        ' const body = card.querySelector(".task-body");' +
        ' const cardRect = card.getBoundingClientRect();' +
        ' const bodyRect = body.getBoundingClientRect();' +
        ' const style = getComputedStyle(actions);' +
        ' return {' +
        '   position: style.position,' +
        '   opacity: style.opacity,' +
        '   rightGap: Math.round(cardRect.right - bodyRect.right)' +
        ' };' +
        '})()',
    )
    const hoverNone = await session.run('window.matchMedia("(hover: none)").matches')
    expect(actionOverlay.position).toBe('absolute')
    expect(actionOverlay.rightGap, '任务正文右侧留白 ' + actionOverlay.rightGap + 'px').toBeLessThanOrEqual(14)
    expect(hoverNone || actionOverlay.opacity === '0').toBe(true)
    if (!hoverNone) {
      const cardRect = await session.run(
        '(() => { const rect = document.querySelector(\'.task-card[data-id="r1"]\').getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; })()',
      )
      await sendMouseMove(session, cardRect.x + cardRect.width / 2, cardRect.y + cardRect.height / 2)
      await expect
        .poll(
          () =>
            session.run(
              'getComputedStyle(document.querySelector(\'.task-card[data-id="r1"] .task-actions\')).opacity',
            ),
          { timeout: 10_000 },
        )
        .toBe('0.9')
      await sendMouseMove(session, 2, 2)
      await expect
        .poll(
          () =>
            session.run(
              'getComputedStyle(document.querySelector(\'.task-card[data-id="r1"] .task-actions\')).opacity',
            ),
          { timeout: 10_000 },
        )
        .toBe('0')
    }
    await session.run('document.querySelector(\'.task-card[data-id="r1"] .copy-btn\').click(); true')
    await expect
      .poll(() => session.electronApp.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 10_000 })
      .toBe('父任务')
    await session.run('document.querySelector(\'.task-card[data-id="r1"] .copy-branch-btn\').click(); true')
    await expect
      .poll(() => session.electronApp.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 10_000 })
      .toBe('父任务\n  1. 子任务一\n    A. 孙任务\n第二行\n  2. 子任务二')
    await session.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true })); true')
    await expect.poll(() => session.run('Boolean(document.querySelector(".settings-panel"))'), { timeout: 10_000 }).toBe(true)
    expect(
      await session.run(
        '[...document.querySelectorAll(".settings-panel button.switch[data-setting]")].map((node) => node.dataset.setting)',
      ),
    ).toEqual(['renderMarkdown', 'showCreatedAt', 'showCompletedAt', 'groupDoneByDate', 'copySubtreeMultiline'])
    const copySwitch = 'document.querySelector(".settings-panel .switch[data-setting=\\"copySubtreeMultiline\\"]")'
    expect(await session.run(copySwitch + '.getAttribute("aria-checked")')).toBe('true')
    await session.run(copySwitch + '.click(); true')
    await expect.poll(() => session.run(copySwitch + '.getAttribute("aria-checked")'), { timeout: 10_000 }).toBe('false')
    await waitForStored(session, (state) => state?.settings?.copySubtreeMultiline === false, '普通开关持久化')
    await session.run('document.querySelector(".settings-close").click(); true')
    await session.run('document.querySelector(\'.task-card[data-id="r1"] .copy-branch-btn\').click(); true')
    await expect
      .poll(() => session.electronApp.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 10_000 })
      .toBe('父任务；1. 子任务一；A. 孙任务 第二行；2. 子任务二')

    // ---------- F2: 滚动定位（点击靠后子项 / Enter 新增子项 / Enter 新增根项） ----------
    const scrollItems = []
    for (let i = 0; i < 35; i += 1) {
      scrollItems.push({ id: 't-' + i, text: '列表任务 ' + i, done: false, createdAt: now - (35 - i) * 1000, completedAt: null, parentId: null })
    }
    scrollItems.push({ id: 't-28-c', text: '靠后子任务', done: false, createdAt: now, completedAt: null, parentId: 't-28' })
    await seedState(session, { version: 2, items: scrollItems, settings: { renderMarkdown: false, showCreatedAt: false, showCompletedAt: true, groupDoneByDate: true, copySubtreeMultiline: true } })
    const scrollCheck = await session.run(
      '(async () => {' +
        ' const list = document.querySelector(".task-list");' +
        ' list.scrollTop = list.scrollHeight;' +
        ' await new Promise((r) => setTimeout(r, 80));' +
        ' const child = document.querySelector(\'.task-card[data-id="t-28-c"]\');' +
        ' child.click();' +
        ' await new Promise((r) => setTimeout(r, 160));' +
        ' const lr = list.getBoundingClientRect();' +
        ' const cr = child.getBoundingClientRect();' +
        ' const afterClick = { scrollTop: list.scrollTop, visible: cr.top >= lr.top - 1 && cr.bottom <= lr.bottom + 1 };' +
        ' document.querySelector(\'.task-card[data-id="t-28"] .derive-btn\').click();' +
        ' await new Promise((r) => setTimeout(r, 80));' +
        ' const input = document.querySelector(".new-task-input");' +
        ' const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;' +
        ' setter.call(input, "Enter新增子待办");' +
        ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));' +
        ' await new Promise((r) => setTimeout(r, 160));' +
        ' const newChild = [...document.querySelectorAll(".task-card")].find((c) => (c.querySelector(".task-text")?.textContent || "") === "Enter新增子待办");' +
        ' const ncr = newChild?.getBoundingClientRect();' +
        ' const afterChild = { exists: Boolean(newChild), scrollTop: list.scrollTop, visible: Boolean(ncr && ncr.top >= lr.top - 1 && ncr.bottom <= lr.bottom + 1) };' +
        ' setter.call(input, "Enter新增根待办");' +
        ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));' +
        ' await new Promise((r) => setTimeout(r, 160));' +
        ' const newRoot = [...document.querySelectorAll(".task-card")].find((c) => (c.querySelector(".task-text")?.textContent || "") === "Enter新增根待办");' +
        ' const rcr = newRoot?.getBoundingClientRect();' +
        ' const afterRoot = { exists: Boolean(newRoot), scrollTop: list.scrollTop, visible: Boolean(rcr && rcr.top >= lr.top - 1 && rcr.bottom <= lr.bottom + 1) };' +
        ' return { afterClick, afterChild, afterRoot, scrollHeight: list.scrollHeight };' +
        '})()',
    )
    expect(scrollCheck.afterClick.visible).toBe(true)
    expect(scrollCheck.afterClick.scrollTop).toBeGreaterThan(200)
    expect(scrollCheck.afterChild.exists).toBe(true)
    expect(scrollCheck.afterChild.visible).toBe(true)
    expect(scrollCheck.afterChild.scrollTop).toBeGreaterThan(200)
    expect(scrollCheck.afterRoot.exists).toBe(true)
    expect(scrollCheck.afterRoot.visible).toBe(true)

    // ---------- F3: 拖拽按钮循环层级编号 ----------
    const deepItems = [
      { id: 'd0', text: '根', done: false, createdAt: now, completedAt: null, parentId: null },
      { id: 'd1-a', text: 'L1-1', done: false, createdAt: now, completedAt: null, parentId: 'd0' },
      { id: 'd1-b', text: 'L1-2', done: false, createdAt: now, completedAt: null, parentId: 'd0' },
      { id: 'd2-a', text: 'L2-A', done: false, createdAt: now, completedAt: null, parentId: 'd1-a' },
      { id: 'd2-b', text: 'L2-B', done: false, createdAt: now, completedAt: null, parentId: 'd1-a' },
      { id: 'd3-a', text: 'L3-a', done: false, createdAt: now, completedAt: null, parentId: 'd2-a' },
      { id: 'd4-a', text: 'L4-1', done: false, createdAt: now, completedAt: null, parentId: 'd3-a' },
      { id: 'd5-a', text: 'L5-A', done: false, createdAt: now, completedAt: null, parentId: 'd4-a' },
      { id: 'd6-a', text: 'L6-a', done: false, createdAt: now, completedAt: null, parentId: 'd5-a' },
    ]
    await seedState(session, { version: 2, items: deepItems, settings: { renderMarkdown: false, showCreatedAt: false, showCompletedAt: true, groupDoneByDate: true, copySubtreeMultiline: true } })
    const handles = await session.run(
      '(() => { const out = {}; for (const card of document.querySelectorAll(".task-card")) {' +
        ' const h = card.querySelector(".drag-handle"); out[card.dataset.id] = { label: h?.dataset.handleLabel || "", cycle: h?.dataset.depthCycle || "", svg: Boolean(h?.querySelector("svg")) };' +
        ' } return out; })()',
    )
    expect(handles.d0).toEqual({ label: '', cycle: '', svg: true })
    expect(handles['d1-a'].label).toBe('1')
    expect(handles['d1-b'].label).toBe('2')
    expect(handles['d2-a'].label).toBe('A')
    expect(handles['d2-b'].label).toBe('B')
    expect(handles['d3-a'].label).toBe('a')
    expect(handles['d4-a'].label).toBe('1')
    expect(handles['d5-a'].label).toBe('A')
    expect(handles['d6-a'].label).toBe('a')

    // ---------- F4: 已完成树索引绑定、空圈占位、删除分支级联销毁全部后代、全部完成后恢复完整结构 ----------
    await seedState(session, {
      version: 2,
      items: [
        { id: 'p', text: '总任务P', done: false, createdAt: now - 5000, completedAt: null, parentId: null },
        { id: 'm', text: '中间子任务M', done: true, createdAt: now - 4000, completedAt: now - 2000, parentId: 'p' },
        { id: 'g', text: '孙任务G', done: true, createdAt: now - 3000, completedAt: now - 1000, parentId: 'm' },
        { id: 's', text: '未完成兄弟S', done: false, createdAt: now - 2500, completedAt: null, parentId: 'p' },
      ],
      settings: { renderMarkdown: false, showCreatedAt: false, showCompletedAt: true, groupDoneByDate: true, copySubtreeMultiline: true },
    })
    await switchGroup(session, 'done')
    const snapDone = '(() => {' +
      ' const p = document.querySelector(\'.tree-node[data-id="p"]\');' +
      ' const m = document.querySelector(\'.tree-node[data-id="m"]\');' +
      ' const g = document.querySelector(\'.tree-node[data-id="g"]\');' +
      ' const s = document.querySelector(\'.tree-node[data-id="s"]\');' +
      ' return {' +
      '   pPlaceholder: p?.dataset.placeholder || null,' +
      '   pHasCircle: Boolean(p?.querySelector(":scope > .placeholder-node .placeholder-circle")),' +
      '   pIndex: p?.dataset.nodeIndex ?? null,' +
      '   pText: p?.querySelector(":scope > .task-card .task-text")?.textContent || null,' +
      '   mExists: Boolean(m),' +
      '   gExists: Boolean(g),' +
      '   gDepth: g?.dataset.depth ?? null,' +
      '   gParentIndex: g?.dataset.parentIndex ?? null,' +
      '   gInsideP: Boolean(p?.contains(g)),' +
      '   sVisible: Boolean(s),' +
      '   placeholders: document.querySelectorAll(".placeholder-node").length,' +
      '   pBranchBtn: Boolean(p?.querySelector(":scope > .task-card .copy-branch-btn"))' +
      ' };' +
      '})()'
    const beforeDelete = await session.run(snapDone)
    expect(beforeDelete.pPlaceholder).toBe('true')
    expect(beforeDelete.pHasCircle).toBe(true)
    expect(beforeDelete.pIndex).toBe('0')
    expect(beforeDelete.gDepth).toBe('2')
    expect(beforeDelete.gParentIndex).toBe(beforeDelete.pIndex === '0' ? '1' : '1')
    expect(beforeDelete.sVisible).toBe(false)
    // 删除非根分支 M 同样级联销毁孙任务 G，不把 G 越级提升到 P 下。
    await session.run('document.querySelector(\'.task-card[data-id="m"] .delete-btn\').click(); true')
    await expect.poll(() => session.run(snapDone + '.mExists'), { timeout: 10_000 }).toBe(false)
    const afterDelete = await session.run(snapDone)
    expect(afterDelete.gExists).toBe(false)
    expect(afterDelete.pPlaceholder).toBeNull()
    expect(afterDelete.placeholders).toBe(0)
    await switchGroup(session, 'pending')
    expect(await session.run('Boolean(document.querySelector(\'.task-card[data-id="s"]\'))')).toBe(true)
    await session.run('document.querySelector(\'.task-card[data-id="p"] .check\').click(); true')
    await switchGroup(session, 'done')
    await expect.poll(() => session.run(snapDone + '.pText'), { timeout: 10_000 }).toBe('总任务P')
    const afterComplete = await session.run(snapDone)
    expect(afterComplete.pPlaceholder).toBeNull()
    expect(afterComplete.placeholders).toBe(0)
    expect(afterComplete.gExists).toBe(false)
    expect(afterComplete.pBranchBtn).toBe(true)
    // 包含根任务的已完成分支默认折叠，展开后未完成子任务仍要显示。
    expect(
      await session.run(
        'document.querySelector(\'.tree-node[data-id="p"] > .branch-toggle\')?.getAttribute("aria-expanded")',
      ),
    ).toBe('false')
    await session.run('document.querySelector(\'.tree-node[data-id="p"] > .branch-toggle\').click(); true')
    await expect.poll(() => session.run(snapDone + '.sVisible'), { timeout: 10_000 }).toBe(true)
    const afterExpand = await session.run(snapDone)
    expect(afterExpand.gExists).toBe(false)
    expect(afterExpand.sVisible).toBe(true)
    expect(
      await session.run('document.querySelector(\'.task-card[data-id="s"]\')?.dataset.done'),
    ).toBe('false')
  } finally {
    await session.close()
  }
})

test('N1-N6 设置图标、悬停操作区、Ctrl+B 分支、根分支拖入、级联删除与撤销', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    const now = Date.now()
    await seedState(session, {
      version: 2,
      items: [
        { id: 'root-a', text: '根分支 A', done: false, createdAt: now - 5000, completedAt: null, parentId: null },
        { id: 'child-a', text: 'A 的子任务', done: false, createdAt: now - 4000, completedAt: null, parentId: 'root-a' },
        { id: 'grand-a', text: 'A 的孙任务', done: false, createdAt: now - 3000, completedAt: null, parentId: 'child-a' },
        { id: 'root-b', text: '根分支 B', done: false, createdAt: now - 2000, completedAt: null, parentId: null },
      ],
      settings: {
        renderMarkdown: false,
        showCreatedAt: false,
        showCompletedAt: true,
        groupDoneByDate: true,
        copySubtreeMultiline: true,
      },
    })

    // 1/2：设置图标改为带圆角底托的 24 视图齿轮，并移除与输入框 placeholder 重复的换行提示。
    const sidebarUi = await session.run(
      '(() => {' +
        ' const sidebar = document.querySelector(".sidebar");' +
        ' const button = sidebar.querySelector(".settings-btn");' +
        ' const icon = button.querySelector(".settings-icon svg");' +
        ' return {' +
        '   hintExists: Boolean(sidebar.querySelector(".sidebar-hint")),' +
        '   textHasNewlineHint: sidebar.innerText.includes("Ctrl+Enter 换行"),' +
        '   iconViewBox: icon?.getAttribute("viewBox") ?? "",' +
        '   iconShapes: icon ? icon.children.length : 0,' +
        '   hasKeyHint: button.querySelector(".settings-key")?.textContent === "?"' +
        ' };' +
        '})()',
    )
    expect(sidebarUi.hintExists).toBe(false)
    expect(sidebarUi.textHasNewlineHint).toBe(false)
    expect(sidebarUi.iconViewBox).toBe('0 0 24 24')
    expect(sidebarUi.iconShapes).toBe(2)
    expect(sidebarUi.hasKeyHint).toBe(true)
    expect(await session.run('document.querySelector(".new-task-input").placeholder')).toContain('Ctrl+Enter')

    // 8：选中待处理任务后按 Ctrl+B 进入派生模式，并创建子待办。
    await session.run('document.querySelector(\'.task-card[data-id="root-b"]\').click(); true')
    await session.run(
      'window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true })); true',
    )
    await expect
      .poll(
        () =>
          session.run(
            'document.querySelector(".derive-bar")?.textContent.includes("根分支 B") ?? false',
          ),
        { timeout: 10_000 },
      )
      .toBe(true)
    await session.run(
      '(() => {' +
        ' const input = document.querySelector(".new-task-input");' +
        ' const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;' +
        ' setter.call(input, "B 的子任务");' +
        ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));' +
        ' return true;' +
        '})()',
    )
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('5')
    await waitForStored(
      session,
      (state) =>
        state?.items?.some((item) => item.text === 'B 的子任务' && item.parentId === 'root-b') === true,
      'Ctrl+B 子任务未写入父级',
    )

    // 3：把根分支 A 拖到根分支 B 的中部，A 连同子树成为 B 的子分支。
    await session.run(
      '(() => {' +
        ' const source = document.querySelector(\'.task-card[data-id="root-a"]\');' +
        ' const target = document.querySelector(\'.task-card[data-id="root-b"]\');' +
        ' const dt = new DataTransfer();' +
        ' source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));' +
        ' const rect = target.getBoundingClientRect();' +
        ' const clientY = rect.top + rect.height / 2;' +
        ' target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt, clientY }));' +
        ' return true;' +
        '})()',
    )
    await expect
      .poll(
        () =>
          session.run(
            '(() => { const target = document.querySelector(\'.task-card[data-id="root-b"]\'); return { badge: target.querySelector(".drop-nest-badge")?.textContent ?? "", dropInside: target.classList.contains("drop-inside") }; })()',
          ),
        { timeout: 10_000 },
      )
      .toEqual({ badge: '松手加入此分支', dropInside: true })
    await session.run(
      '(() => {' +
        ' const source = document.querySelector(\'.task-card[data-id="root-a"]\');' +
        ' const target = document.querySelector(\'.task-card[data-id="root-b"]\');' +
        ' const dt = new DataTransfer();' +
        ' target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));' +
        ' source.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt }));' +
        ' return true;' +
        '})()',
    )
    await expect
      .poll(
        () =>
          session.run(
            '(() => { const node = document.querySelector(\'.tree-node[data-id="root-a"]\'); return { depth: node?.dataset.depth ?? "", parent: node?.parentElement.closest(".tree-node")?.dataset.id ?? "" }; })()',
          ),
        { timeout: 10_000 },
      )
      .toEqual({ depth: '1', parent: 'root-b' })
    expect(await session.run('document.querySelector(\'.tree-node[data-id="grand-a"]\')?.dataset.depth')).toBe('3')
    await waitForStored(
      session,
      (state) => {
        const items = state?.items ?? []
        return (
          items.find((item) => item.id === 'root-a')?.parentId === 'root-b' &&
          items.find((item) => item.id === 'child-a')?.parentId === 'root-a' &&
          items.find((item) => item.id === 'grand-a')?.parentId === 'child-a'
        )
      },
      '根分支拖入后父级关系未落盘',
    )

    // 4/5：删除根分支会销毁其全部后代；点击撤销按钮恢复整棵分支及父级关系。
    await session.run('document.querySelector(\'.task-card[data-id="root-b"] .delete-btn\').click(); true')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('0')
    expect(
      await session.run('document.querySelector(".undo-bar")?.textContent.includes("根分支") ?? false'),
    ).toBe(true)
    await waitForStored(
      session,
      (state) => Array.isArray(state?.items) && state.items.length === 0,
      '根分支级联删除未落盘',
    )
    await session.run('document.querySelector(".undo-action").click(); true')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('5')
    await waitForStored(
      session,
      (state) => {
        const items = state?.items ?? []
        return (
          items.length === 5 &&
          items.find((item) => item.id === 'root-a')?.parentId === 'root-b' &&
          items.find((item) => item.id === 'grand-a')?.parentId === 'child-a'
        )
      },
      '撤销根分支删除后数据未恢复',
    )

    // 5：Ctrl+Z 同样撤销最近一次删除。
    await session.run('document.querySelector(\'.task-card[data-id="root-b"] .delete-btn\').click(); true')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('0')
    await session.run(
      'window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true })); true',
    )
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('5')
    await waitForStored(
      session,
      (state) => Array.isArray(state?.items) && state.items.length === 5,
      'Ctrl+Z 撤销未落盘',
    )
  } finally {
    await session.close()
  }
})

test('N7 已完成分支折叠策略、待处理子任务展示与清空撤销', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    const now = Date.now()
    await seedState(session, {
      version: 2,
      items: [
        { id: 'p', text: '已完成根任务 P', done: true, createdAt: now - 6000, completedAt: now - 1000, parentId: null },
        { id: 'c', text: 'P 的待处理子任务 C', done: false, createdAt: now - 5000, completedAt: null, parentId: 'p' },
        { id: 'd', text: 'P 的已完成孙任务 D', done: true, createdAt: now - 4000, completedAt: now - 2000, parentId: 'c' },
        { id: 'r', text: '未完成根任务 R', done: false, createdAt: now - 3000, completedAt: null, parentId: null },
        { id: 'h', text: 'R 下已完成子任务 H', done: true, createdAt: now - 2500, completedAt: now - 3000, parentId: 'r' },
      ],
      settings: {
        renderMarkdown: false,
        showCreatedAt: false,
        showCompletedAt: true,
        groupDoneByDate: true,
        copySubtreeMultiline: true,
      },
    })
    await switchGroup(session, 'done')
    await expect
      .poll(
        () =>
          session.run(
            '[...document.querySelectorAll(".task-card .task-text")].map((node) => node.textContent).join("|")',
          ),
        { timeout: 10_000 },
      )
      .toBe('已完成根任务 P|R 下已完成子任务 H')

    const branchState = await session.run(
      '(() => {' +
        ' const p = document.querySelector(\'.tree-node[data-id="p"]\');' +
        ' const r = document.querySelector(\'.tree-node[data-id="r"]\');' +
        ' return {' +
        '   pPlaceholder: p?.dataset.placeholder ?? null,' +
        '   pExpanded: p?.querySelector(":scope > .branch-toggle")?.getAttribute("aria-expanded") ?? null,' +
        '   pHasC: Boolean(p?.querySelector(\'.tree-node[data-id="c"]\')),' +
        '   rPlaceholder: r?.dataset.placeholder ?? null,' +
        '   rExpanded: r?.querySelector(":scope > .branch-toggle")?.getAttribute("aria-expanded") ?? null,' +
        '   hVisible: Boolean(r?.querySelector(\'.tree-node[data-id="h"]\'))' +
        ' };' +
        '})()',
    )
    expect(branchState.pPlaceholder).toBeNull()
    expect(branchState.pExpanded).toBe('false')
    expect(branchState.pHasC).toBe(false)
    expect(branchState.rPlaceholder).toBe('true')
    expect(branchState.rExpanded).toBe('true')
    expect(branchState.hVisible).toBe(true)

    // 9：展开包含根任务的已完成分支后，待处理子任务 C 与已完成孙任务 D 都正常显示。
    await session.run('document.querySelector(\'.tree-node[data-id="p"] > .branch-toggle\').click(); true')
    await expect
      .poll(
        () =>
          session.run(
            'Boolean(document.querySelector(\'.tree-node[data-id="p"] .tree-node[data-id="c"]\'))',
          ),
        { timeout: 10_000 },
      )
      .toBe(true)
    expect(await session.run('document.querySelector(\'.task-card[data-id="c"]\')?.dataset.done')).toBe('false')
    expect(await session.run('document.querySelector(\'.task-card[data-id="d"]\')?.dataset.done')).toBe('true')

    // 清空已完成：待处理子任务 C 暂时重挂到根；撤销后恢复 C 的父级与全部已完成任务。
    await session.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true })); true')
    await expect
      .poll(() => session.run('Boolean(document.querySelector(".settings-panel"))'), { timeout: 10_000 })
      .toBe(true)
    await session.run('document.querySelector(".danger-button").click(); true')
    await session.run('document.querySelector(".danger-button").click(); true')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('0')
    await expect
      .poll(() => session.run('Boolean(document.querySelector(".undo-bar"))'), { timeout: 10_000 })
      .toBe(true)
    await session.run('document.querySelector(".settings-close").click(); true')
    await session.run('document.querySelector(".undo-action").click(); true')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('3')
    expect(await groupCount(session, 'pending')).toBe('2')
    await waitForStored(
      session,
      (state) => {
        const items = state?.items ?? []
        return (
          items.length === 5 &&
          items.find((item) => item.id === 'c')?.parentId === 'p' &&
          items.find((item) => item.id === 'p')?.done === true
        )
      },
      '清空已完成后撤销未恢复任务与父级',
    )
  } finally {
    await session.close()
  }
})

test('C1 核心操作实测：新增、编辑、完成/取消完成、删除与宿主重开后持久化', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  const workspace = session.workspace
  let active = session
  try {
    expect(await groupCount(session, 'pending')).toBe('0')

    // 1. 新增两条待办，进入待处理分组。
    await addTask(session, 'C1 待编辑任务')
    await addTask(session, 'C1 待删除任务')
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('2')
    await expect.poll(() => session.run('document.body.innerText'), { timeout: 10_000 }).toContain('C1 待编辑任务')

    // 2. 编辑：双击进入编辑，改写文本后 Enter 保存。
    await session.run(
      '(() => { const card = [...document.querySelectorAll(".task-card")].find((el) => el.textContent.includes("C1 待编辑任务")); if (!card) return false; card.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); return true })()',
    )
    await expect
      .poll(() => session.run('Boolean(document.querySelector(".task-card .edit-input"))'), { timeout: 10_000 })
      .toBe(true)
    await session.run(
      '(() => {' +
        ' const input = document.querySelector(".task-card .edit-input");' +
        ' const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;' +
        ' setter.call(input, "C1 已编辑任务");' +
        ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));' +
        ' return true;' +
        '})()',
    )
    await expect.poll(() => session.run('document.body.innerText'), { timeout: 10_000 }).toContain('C1 已编辑任务')
    await expect
      .poll(() => session.run('Boolean(document.querySelector(".task-card .edit-input"))'), { timeout: 10_000 })
      .toBe(false)
    await expect
      .poll(() => session.run('document.body.innerText.includes("C1 待编辑任务")'), { timeout: 10_000 })
      .toBe(false)

    // 3. 标记完成：任务进入已完成分组。
    await session.run(
      '(() => { const card = [...document.querySelectorAll(".task-card")].find((el) => el.textContent.includes("C1 已编辑任务")); if (!card) return false; card.querySelector(".check").click(); return true })()',
    )
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('1')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('1')

    // 4. 取消完成：任务回到待处理分组。
    await switchGroup(session, 'done')
    await expect.poll(() => session.run('document.body.innerText'), { timeout: 10_000 }).toContain('C1 已编辑任务')
    await session.run(
      '(() => { const card = [...document.querySelectorAll(".task-card")].find((el) => el.textContent.includes("C1 已编辑任务")); if (!card) return false; card.querySelector(".check").click(); return true })()',
    )
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('2')
    await expect.poll(() => groupCount(session, 'done'), { timeout: 10_000 }).toBe('0')
    await switchGroup(session, 'pending')

    // 5. 删除：待删除任务从列表与存储中移除。
    await session.run(
      '(() => { const card = [...document.querySelectorAll(".task-card")].find((el) => el.textContent.includes("C1 待删除任务")); if (!card) return false; card.querySelector(".delete-btn").click(); return true })()',
    )
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('1')
    await expect
      .poll(
        () =>
          session.run(
            '[...document.querySelectorAll(".task-card .task-text")].some((el) => el.textContent.includes("C1 待删除任务"))',
          ),
        { timeout: 10_000 },
      )
      .toBe(false)

    // 6. 编辑与删除结果已写入宿主存储。
    await waitForStored(
      session,
      (state) => {
        const items = state?.items ?? []
        return items.length === 1 && items[0]?.text === 'C1 已编辑任务' && items[0]?.done === false
      },
      '编辑或删除后的状态未落盘',
    )

    // 7. 完全关闭宿主后在同一数据目录重启，任务仍存在且内容一致。
    await session.closeHost()
    active = await launchSessionForWorkspace(workspace)
    await expect.poll(() => groupCount(active, 'pending'), { timeout: 10_000 }).toBe('1')
    await expect.poll(() => groupCount(active, 'done'), { timeout: 10_000 }).toBe('0')
    const reopenedText = await active.run('document.body.innerText')
    expect(reopenedText).toContain('C1 已编辑任务')
    const reopenedCards = await active.run(
      '[...document.querySelectorAll(".task-card .task-text")].map((el) => el.textContent)',
    )
    expect(reopenedCards).toEqual(['C1 已编辑任务'])
    const persisted = await readStoredState(active)
    expect(Array.isArray(persisted?.items)).toBe(true)
    expect(persisted.items).toHaveLength(1)
    expect(persisted.items[0].text).toBe('C1 已编辑任务')
    expect(persisted.items[0].done).toBe(false)
  } finally {
    await active.closeHost().catch(() => {})
    await fs.rm(workspace.dataRoot, { recursive: true, force: true })
  }
})

test('N8 撤销提示 3 秒隐藏、悬浮操作区移开消失与分支拖到根区域独立成根', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    const now = Date.now()
    await seedState(session, {
      version: 2,
      items: [
        { id: 'root-a', text: '根A', done: false, createdAt: now - 4000, completedAt: null, parentId: null },
        { id: 'child-a1', text: '子A1', done: false, createdAt: now - 3000, completedAt: null, parentId: 'root-a' },
        { id: 'grand-a1', text: '孙A1', done: false, createdAt: now - 2000, completedAt: null, parentId: 'child-a1' },
        { id: 'root-b', text: '根B', done: false, createdAt: now - 1000, completedAt: null, parentId: null },
      ],
      settings: {
        renderMarkdown: false,
        showCreatedAt: false,
        showCompletedAt: true,
        groupDoneByDate: true,
        copySubtreeMultiline: true,
      },
    })

    // 悬停操作区：移开后消失；点击按钮后的鼠标焦点不让操作区驻留。
    const hoverNone = await session.run('window.matchMedia("(hover: none)").matches')
    if (!hoverNone) {
      const cardRect = await session.run(
        '(() => { const rect = document.querySelector(\'.task-card[data-id="root-a"]\').getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; })()',
      )
      await sendMouseMove(session, cardRect.x + cardRect.width / 2, cardRect.y + cardRect.height / 2)
      await expect
        .poll(
          () => session.run('getComputedStyle(document.querySelector(\'.task-card[data-id="root-a"] .task-actions\')).opacity'),
          { timeout: 10_000 },
        )
        .toBe('0.9')
      await sendMouseMove(session, 2, 2)
      await expect
        .poll(
          () => session.run('getComputedStyle(document.querySelector(\'.task-card[data-id="root-a"] .task-actions\')).opacity'),
          { timeout: 10_000 },
        )
        .toBe('0')
      const copyBtn = await session.run(
        '(() => { const rect = document.querySelector(\'.task-card[data-id="root-a"] .copy-btn\').getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; })()',
      )
      await sendMouseMove(session, copyBtn.x, copyBtn.y)
      await session.run('document.querySelector(\'.task-card[data-id="root-a"] .copy-btn\').click(); true')
      await sendMouseMove(session, 2, 2)
      await expect
        .poll(
          () => session.run('getComputedStyle(document.querySelector(\'.task-card[data-id="root-a"] .task-actions\')).opacity'),
          { timeout: 10_000 },
        )
        .toBe('0')
    }

    // 撤销提示条 3 秒后自动隐藏，隐藏后 Ctrl+Z 仍可恢复整棵分支。
    await session.run('document.querySelector(\'.task-card[data-id="root-a"] .delete-btn\').click(); true')
    await expect.poll(() => session.run('Boolean(document.querySelector(".undo-bar"))'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => session.run('Boolean(document.querySelector(".undo-bar"))'), { timeout: 8_000 }).toBe(false)
    await session.run(
      'window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true })); true',
    )
    await expect.poll(() => groupCount(session, 'pending'), { timeout: 10_000 }).toBe('4')
    await waitForStored(
      session,
      (state) => {
        const items = state?.items ?? []
        return items.length === 4 && items.find((item) => item.id === 'grand-a1')?.parentId === 'child-a1'
      },
      '撤销未恢复被级联删除的分支',
    )

    // 把非根分支拖到根分支卡片区域：连同子树脱离父级并独立成根。
    await session.run(
      '(() => {' +
        ' const source = document.querySelector(\'.task-card[data-id="child-a1"]\');' +
        ' const target = document.querySelector(\'.task-card[data-id="root-b"]\');' +
        ' const dt = new DataTransfer();' +
        ' source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));' +
        ' const rect = target.getBoundingClientRect();' +
        ' target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt, clientY: rect.top + rect.height * 0.8 }));' +
        ' return true;' +
        '})()',
    )
    await expect
      .poll(
        () =>
          session.run(
            '(() => { const target = document.querySelector(\'.task-card[data-id="root-b"]\'); return { badge: target.querySelector(".drop-root-badge")?.textContent ?? "", dropRoot: target.classList.contains("drop-to-root") }; })()',
          ),
        { timeout: 10_000 },
      )
      .toEqual({ badge: '松手独立成根', dropRoot: true })
    await session.run(
      '(() => {' +
        ' const source = document.querySelector(\'.task-card[data-id="child-a1"]\');' +
        ' const target = document.querySelector(\'.task-card[data-id="root-b"]\');' +
        ' const dt = new DataTransfer();' +
        ' target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));' +
        ' source.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt }));' +
        ' return true;' +
        '})()',
    )
    await waitForStored(
      session,
      (state) => {
        const items = state?.items ?? []
        return (
          items.find((item) => item.id === 'child-a1')?.parentId === null &&
          items.find((item) => item.id === 'grand-a1')?.parentId === 'child-a1'
        )
      },
      '分支拖到根分支区域后未独立成根',
    )
    expect(await session.run('document.querySelector(\'.tree-node[data-id="child-a1"]\')?.dataset.depth')).toBe('0')
    expect(await session.run('document.querySelector(\'.tree-node[data-id="grand-a1"]\')?.dataset.depth')).toBe('1')
  } finally {
    await session.close()
  }
})

test('A1 全部分组包含待处理与已完成，可按创建/完成时间排序', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    const now = Date.now()
    await seedState(session, {
      version: 2,
      items: [
        { id: 'p-old', text: '待处理-早创建', done: false, createdAt: now - 120_000, completedAt: null, parentId: null },
        { id: 'd-mid', text: '已完成-中完成', done: true, createdAt: now - 90_000, completedAt: now - 50_000, parentId: null },
        { id: 'p-new', text: '待处理-新创建', done: false, createdAt: now - 10_000, completedAt: null, parentId: null },
        { id: 'd-new', text: '已完成-新完成', done: true, createdAt: now - 60_000, completedAt: now - 5_000, parentId: null },
      ],
      settings: {
        renderMarkdown: false,
        showCreatedAt: false,
        showCompletedAt: true,
        groupDoneByDate: true,
        copySubtreeMultiline: true,
      },
    })

    // 侧边栏顺序：待处理 -> 已完成 -> 全部；全部计数为待处理与已完成之和。
    const groupOrder = await session.run(
      '[...document.querySelectorAll(".group-item")].map((el) => el.dataset.group)',
    )
    expect(groupOrder).toEqual(['pending', 'done', 'all'])
    await expect.poll(() => groupCount(session, 'all'), { timeout: 10_000 }).toBe('4')
    expect(await groupCount(session, 'pending')).toBe('2')
    expect(await groupCount(session, 'done')).toBe('2')

    await switchGroup(session, 'all')
    expect(await session.run('document.querySelector(".group-title")?.textContent ?? ""')).toBe('全部')
    // 默认按创建时间倒序（最新在前），待处理与已完成混合展示。
    expect(await session.run('document.querySelector(".sort-btn.active")?.dataset.sort')).toBe('created')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['p-new', 'd-new', 'd-mid', 'p-old'])
    await expect
      .poll(
        () => session.run('[...document.querySelectorAll(".task-card .task-text")].map((el) => el.textContent)'),
        { timeout: 10_000 },
      )
      .toEqual(['待处理-新创建', '已完成-新完成', '已完成-中完成', '待处理-早创建'])

    // 按完成时间倒序：已完成在前，无完成时间的待处理按创建时间倒序在后。
    await session.run('document.querySelector(\'.sort-btn[data-sort="completed"]\').click(); true')
    expect(await session.run('document.querySelector(".sort-btn.active")?.dataset.sort')).toBe('completed')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['d-new', 'd-mid', 'p-new', 'p-old'])

    // 切回创建时间。
    await session.run('document.querySelector(\'.sort-btn[data-sort="created"]\').click(); true')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['p-new', 'd-new', 'd-mid', 'p-old'])

    // 全部分组中的搜索结果同样按当前排序字段展示。
    await session.run(
      '(() => {' +
        ' const input = document.querySelector(".search-input");' +
        ' const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;' +
        ' setter.call(input, "已完成");' +
        ' input.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' return true;' +
        '})()',
    )
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['d-new', 'd-mid'])
  } finally {
    await session.close()
  }
})
test('A2 全部分组保留待办树，按根创建时间和整树最新完成时间排序，完成子任务移到分支末尾', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    const now = Date.now()
    await seedState(session, {
      version: 2,
      items: [
        { id: 't1', text: '树一-根', done: false, createdAt: now - 200_000, completedAt: null, parentId: null },
        { id: 'a', text: '树一-子任务A', done: false, createdAt: now - 1_000, completedAt: null, parentId: 't1' },
        { id: 'a1', text: '树一-孙任务A1', done: false, createdAt: now - 2_000, completedAt: null, parentId: 'a' },
        { id: 'b', text: '树一-子任务B', done: false, createdAt: now - 170_000, completedAt: null, parentId: 't1' },
        { id: 'c', text: '树一-已完子任务C', done: true, createdAt: now - 160_000, completedAt: now - 30_000, parentId: 't1' },
        { id: 't2', text: '树二-已完成根', done: true, createdAt: now - 100_000, completedAt: now - 50_000, parentId: null },
        { id: 't3', text: '树三-新根', done: false, createdAt: now - 5_000, completedAt: null, parentId: null },
      ],
      settings: {
        renderMarkdown: false,
        showCreatedAt: false,
        showCompletedAt: true,
        groupDoneByDate: true,
        copySubtreeMultiline: true,
      },
    })

    await switchGroup(session, 'all')

    // 创建时间以每棵树根待办的 createdAt 为准；子任务更晚创建不会把树拆开或提前。
    // 子任务保持树层级；已完成子任务 C 位于分支末尾。
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['t3', 't2', 't1', 'a', 'a1', 'b', 'c'])
    const depths = await session.run(
      'Object.fromEntries([...document.querySelectorAll(".tree-node")].map((el) => [el.dataset.id, el.dataset.depth]))',
    )
    expect(depths.t1).toBe('0')
    expect(depths.a).toBe('1')
    expect(depths.a1).toBe('2')
    expect(depths.b).toBe('1')
    expect(depths.c).toBe('1')

    // 完成时间以整棵树最新分支任务完成时间为准：树一（C 于 30 秒前完成）排在树二（50 秒前）前，
    // 没有任何完成任务的树三排在最后。
    await session.run('document.querySelector(\'.sort-btn[data-sort="completed"]\').click(); true')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['t1', 'a', 'a1', 'b', 'c', 't2', 't3'])

    // 在全部中勾选子任务 A：A 连同其子分支移动到树一分支末尾，排在已完成子任务 C 之后。
    await session.run('document.querySelector(\'.task-card[data-id="a"] .check\').click(); true')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['t1', 'b', 'c', 'a', 'a1', 't2', 't3'])
    await waitForStored(
      session,
      (state) => {
        const items = state?.items ?? []
        const a = items.find((item) => item.id === 'a')
        const c = items.find((item) => item.id === 'c')
        const a1 = items.find((item) => item.id === 'a1')
        return (
          a?.done === true &&
          typeof a.completedAt === 'number' &&
          typeof c?.completedAt === 'number' &&
          a.completedAt > c.completedAt &&
          a.parentId === 't1' &&
          a1?.done === false &&
          a1.parentId === 'a'
        )
      },
      '勾选完成后子任务 A 的完成时间、父子关系或子分支状态未写盘',
    )
    const doneA = await session.run(
      'document.querySelector(\'.task-card[data-id="a"]\')?.dataset.done ?? ""',
    )
    expect(doneA).toBe('true')
    expect(await session.run('Boolean(document.querySelector(\'.task-card[data-id="a1"]\'))')).toBe(true)

    // 切回创建时间：仍按根 t1/t2/t3 排序，树一内部保持 待处理 B 在前、已完成 C/A 在后。
    await session.run('document.querySelector(\'.sort-btn[data-sort="created"]\').click(); true')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['t3', 't2', 't1', 'b', 'c', 'a', 'a1'])
  } finally {
    await session.close()
  }
})
test('A3 全部保留层级编号，树根右侧悬浮按钮可折叠展开子分支', async () => {
  test.setTimeout(TEST_TIMEOUT)
  const session = await openPluginSession()
  try {
    const now = Date.now()
    await seedState(session, {
      version: 2,
      items: [
        { id: 'r', text: '树根R', done: false, createdAt: now - 100_000, completedAt: null, parentId: null },
        { id: 'a', text: '子任务A', done: false, createdAt: now - 90_000, completedAt: null, parentId: 'r' },
        { id: 'a1', text: '孙任务A1', done: false, createdAt: now - 80_000, completedAt: null, parentId: 'a' },
        { id: 'a1a', text: '曾孙任务A1a', done: false, createdAt: now - 70_000, completedAt: null, parentId: 'a1' },
        { id: 'b', text: '子任务B', done: false, createdAt: now - 60_000, completedAt: null, parentId: 'r' },
        { id: 'b1', text: '孙任务B1', done: false, createdAt: now - 50_000, completedAt: null, parentId: 'b' },
        { id: 'd', text: '已完树根D', done: true, createdAt: now - 200_000, completedAt: now - 40_000, parentId: null },
        { id: 'dc', text: '已完子任务DC', done: true, createdAt: now - 190_000, completedAt: now - 30_000, parentId: 'd' },
      ],
      settings: {
        renderMarkdown: false,
        showCreatedAt: false,
        showCompletedAt: true,
        groupDoneByDate: false,
        copySubtreeMultiline: true,
      },
    })

    await switchGroup(session, 'all')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['r', 'a', 'a1', 'a1a', 'b', 'b1', 'd', 'dc'])
    // 全部保留与待处理一致的层级编号：数字 -> 大写字母 -> 小写字母循环；根任务无编号。
    const allLabels = await session.run(
      'Object.fromEntries([...document.querySelectorAll(".task-card")].map((card) => [card.dataset.id, card.querySelector(".branch-label")?.textContent ?? ""]))',
    )
    expect(allLabels).toEqual({ r: '', a: '1', a1: 'A', a1a: 'a', b: '2', b1: 'A', d: '', dc: '1' })

    // 右侧悬浮操作区：只有带子分支的根任务出现折叠按钮。
    expect(await session.run('Boolean(document.querySelector(\'.task-card[data-id="r"] .collapse-btn\'))')).toBe(true)
    expect(await session.run('Boolean(document.querySelector(\'.task-card[data-id="a"] .collapse-btn\'))')).toBe(false)
    expect(await session.run('Boolean(document.querySelector(\'.task-card[data-id="d"] .collapse-btn\'))')).toBe(true)
    expect(await session.run('document.querySelector(\'.task-card[data-id="r"] .collapse-btn\').getAttribute("aria-expanded")')).toBe('true')

    // 点击根任务折叠按钮：子分支整体收起；再次点击恢复。
    await session.run('document.querySelector(\'.task-card[data-id="r"] .collapse-btn\').click(); true')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['r', 'd', 'dc'])
    expect(await session.run('Boolean(document.querySelector(\'.tree-node[data-id="a"]\'))')).toBe(false)
    expect(await session.run('document.querySelector(\'.task-card[data-id="r"] .collapse-btn\').getAttribute("aria-expanded")')).toBe('false')
    expect(await session.run('document.querySelector(\'.task-card[data-id="r"] .collapse-btn\').getAttribute("title")')).toBe('展开子任务')
    expect(
      await session.run(
        '(() => { const btn = document.querySelector(\'.tree-node[data-id="r"] > .branch-toggle\'); return btn ? { text: btn.textContent, expanded: btn.getAttribute("aria-expanded") } : null })()',
      ),
    ).toEqual({ text: '展开子任务（2）', expanded: 'false' })
    await session.run('document.querySelector(\'.task-card[data-id="r"] .collapse-btn\').click(); true')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['r', 'a', 'a1', 'a1a', 'b', 'b1', 'd', 'dc'])
    expect(await session.run('Boolean(document.querySelector(\'.tree-node[data-id="r"] > .branch-toggle\'))')).toBe(false)

    // 待处理分组同样提供右侧折叠按钮，层级编号仍由拖拽手柄展示。
    await switchGroup(session, 'pending')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['r', 'a', 'a1', 'a1a', 'b', 'b1'])
    expect(await session.run('document.querySelector(\'.task-card[data-id="a"] .drag-handle.numbered .handle-label\')?.textContent ?? ""')).toBe('1')
    expect(await session.run('document.querySelector(\'.task-card[data-id="a1"] .drag-handle.numbered .handle-label\')?.textContent ?? ""')).toBe('A')
    expect(await session.run('Boolean(document.querySelector(\'.task-card[data-id="r"] .collapse-btn\'))')).toBe(true)
    await session.run('document.querySelector(\'.task-card[data-id="r"] .collapse-btn\').click(); true')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['r'])
    expect(
      await session.run(
        '(() => { const btn = document.querySelector(\'.tree-node[data-id="r"] > .branch-toggle\'); return btn ? { text: btn.textContent, expanded: btn.getAttribute("aria-expanded") } : null })()',
      ),
    ).toEqual({ text: '展开子任务（2）', expanded: 'false' })
    await session.run('document.querySelector(\'.task-card[data-id="r"] .collapse-btn\').click(); true')
    await expect
      .poll(() => cardIds(session), { timeout: 10_000 })
      .toEqual(['r', 'a', 'a1', 'a1a', 'b', 'b1'])

    // 已完成分组根任务默认折叠；右侧折叠按钮与原有底部展开/收起入口状态同步。
    await switchGroup(session, 'done')
    await expect.poll(() => cardIds(session), { timeout: 10_000 }).toEqual(['d'])
    expect(await session.run('Boolean(document.querySelector(\'.branch-toggle\'))')).toBe(true)
    expect(
      await session.run(
        '(() => { const btn = document.querySelector(\'.tree-node[data-id="d"] > .branch-toggle\'); return btn ? { text: btn.textContent, expanded: btn.getAttribute("aria-expanded") } : null })()',
      ),
    ).toEqual({ text: '展开子任务（1）', expanded: 'false' })
    expect(await session.run('document.querySelector(\'.task-card[data-id="d"] .collapse-btn\').getAttribute("aria-expanded")')).toBe('false')
    await session.run('document.querySelector(\'.task-card[data-id="d"] .collapse-btn\').click(); true')
    await expect.poll(() => cardIds(session), { timeout: 10_000 }).toEqual(['d', 'dc'])
    expect(await session.run('document.querySelector(\'.task-card[data-id="d"] .collapse-btn\').getAttribute("aria-expanded")')).toBe('true')
    await session.run('document.querySelector(\'.branch-toggle\').click(); true')
    await expect.poll(() => cardIds(session), { timeout: 10_000 }).toEqual(['d'])
  } finally {
    await session.close()
  }
})
