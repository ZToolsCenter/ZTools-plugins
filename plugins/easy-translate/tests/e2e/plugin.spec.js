import { expect, test } from '@playwright/test'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { namingModes } from '../../src/shared/naming-modes.js'
import { boot, executeView, install, launch, screenshot, settings } from './host.js'

const production = fileURLToPath(new URL('../../src-ztools', import.meta.url))
const fragment = '/easy-translate/dist/index.html'
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jqiwAAAAASUVORK5CYII='

async function prepare(directory) {
  await fs.cp(production, directory, { recursive: true })
  const file = path.join(directory, 'plugin.json')
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'))
  delete manifest.development
  await fs.writeFile(file, JSON.stringify(manifest))
}

async function fixture() {
  const calls = []
  const server = http.createServer((request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
    if (request.method === 'OPTIONS') { response.writeHead(204).end(); return }
    let body = ''
    request.on('data', bytes => { body += bytes })
    request.on('end', () => {
      const payload = JSON.parse(body)
      calls.push({ payload, authorization: request.headers.authorization })
      response.writeHead(200, { 'Content-Type': 'application/json' })
      const reply = () => response.end(JSON.stringify({ data: payload.target_lang === 'EN' ? 'user name' : '你好，世界' }))
      if (payload.text === 'slow test') setTimeout(reply, 1200)
      else reply()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { calls, url: 'http://127.0.0.1:' + server.address().port + '/translate', close: () => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  } }
}


test('真实 ZTools 中验证窗口材质、翻译、图片、备份和设置持久化', async ({}, testInfo) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'easy-translate-e2e-'))
  const directory = path.join(root, 'easy-translate')
  const service = await fixture()
  let app
  const view = script => executeView(app, fragment, script)
  const reload = () => app.evaluate(({ webContents }, fragment) => {
    webContents.getAllWebContents().find(item => item.getURL().includes(fragment)).reload()
  }, fragment)
  const has = text => view(`document.body.innerText.includes(${JSON.stringify(text)})`)
  const value = selector => view(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`)
  const click = (selector, text = '') => view(`(() => {
    const item = [...document.querySelectorAll(${JSON.stringify(selector)})].find(element =>
      element.getClientRects().length && !element.disabled &&
      (!${JSON.stringify(text)} || element.innerText.trim() === ${JSON.stringify(text)}))
    if (!item) return false
    item.click()
    return true
  })()`)
  const dismissTour = async () => expect(await click('button.shepherd-button', '关闭')).toBe(true)
  const enter = () => view(`document.querySelector('.text_wrapper textarea').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))`)
  const source = '.text_wrapper textarea'
  const resultValue = () => view("document.querySelectorAll('.main textarea')[1]?.value ?? null")
  const expectTransparentEditors = async () => {
    const selectors = [
      'html', 'body', '#app', '.translation-view', '.main',
      '.text_wrapper', '.text_wrapper .arco-textarea-wrapper', source,
      '.arco-resizebox .text_readonly', '.text_readonly .arco-textarea-wrapper',
      '.text_readonly textarea',
    ]
    await expect.poll(() => view(`
      ${JSON.stringify(selectors)}.map(selector => {
        const element = document.querySelector(selector)
        if (!element) return null
        const { backgroundColor, backgroundImage } = getComputedStyle(element)
        return [backgroundColor, backgroundImage]
      })
    `)).toEqual(selectors.map(() => ['rgba(0, 0, 0, 0)', 'none']))
    await expect.poll(() => view(`
      ['.provider-tabs', '.provider-tab-indicator', '.translation-controls .arco-select-view-single']
        .every(selector => {
          const element = document.querySelector(selector)
          return element && getComputedStyle(element).backgroundColor.startsWith('rgba(')
        })
    `)).toBe(true)
  }
  const captureActionButtons = async (theme, alpha) => {
    const shadow = `rgba(0, 0, 0, ${alpha}) 0px 1px 4px 0px`
    await expect.poll(() => view(`(() => {
      if (document.querySelector('.text_wrapper :is(.component-scale-enter-active, .custom-fade-enter-active)')) return null
      const clear = document.querySelector('button.mimicry_btn:has([i-line-md-close])')
      const read = document.querySelector('.text_readonly button.mimicry_btn:has([i-akar-icons-sound-on])')
      const copy = document.querySelectorAll('.text_readonly .colorful_btn_main')
      if (!clear?.getClientRects().length || !read?.getClientRects().length || !copy.length) return null
      return [
        getComputedStyle(clear, '::before').boxShadow,
        getComputedStyle(read, '::before').boxShadow,
        ...Array.from(copy, button => getComputedStyle(button).boxShadow),
      ]
    })()`)).toEqual([shadow, shadow, shadow, shadow, shadow])
    await screenshot(app, fragment, testInfo, `action-buttons-${theme}`)
  }
  try {
    await prepare(directory)
    app = await boot(root)
    let run = await settings(app)
    await install(run, directory)
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    await launch(run, directory, 'keyword')
    await expect.poll(() => has('欢迎使用易翻')).toBe(true)
    await expect.poll(() => value(source)).toBe('')
    await dismissTour()
    await expect.poll(() => view("document.querySelectorAll('.segmented-item').length")).toBe(4)
    await view(`document.querySelector(${JSON.stringify(source)}).focus(); true`)
    await expectTransparentEditors()
    await screenshot(app, fragment, testInfo, 'home-light')

    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await expect.poll(() => view("document.body.getAttribute('arco-theme')")).toBe('dark')
    await expectTransparentEditors()

    await view(`(() => {
      ztools.dbStorage.setItem('baseConfig', JSON.stringify({
        homeOption: ['deepl', 'google', 'baidu'], defaultApi: 'deepl', theme: 'dark',
        translationTriggerMode: 'manual', fontSize: 18, copyBtnBehavior: 'closeInput',
      }))
      ztools.dbStorage.setItem('keyConfig', JSON.stringify({
        deepl: { apiType: 'deeplx', deeplxUrl: ${JSON.stringify(service.url)}, deeplxToken: 'fixture-token' },
        baidu: { appid: 'fixture-id', token: 'fixture-secret' },
      }))
      ztools.dbStorage.setItem('lastFromTo', JSON.stringify(['en>>zh']))
    })()`)
    await reload()
    await expect.poll(() => view("document.body.getAttribute('arco-theme')")).toBe('dark')
    await expect.poll(() => has('DeepL')).toBe(true)
    await expectTransparentEditors()
    await screenshot(app, fragment, testInfo, 'home-dark')

    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    await expect.poll(() => view(`[
      document.body.getAttribute('arco-theme'),
      getComputedStyle(document.querySelector('.translation-view')).backgroundColor,
    ]`)).toEqual(['dark', 'rgba(36, 36, 37, 0.76)'])
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })

    await launch(run, directory, 'anyword__fanyi', 'over', 'Hello, world')
    await expect.poll(() => value(source)).toBe('Hello, world')
    await view("window.addEventListener('error', event => window.viewError = event.error?.stack); window.addEventListener('unhandledrejection', event => window.rejection = String(event.reason))")
    await enter()
    await expect.poll(async () => ({
      calls: service.calls.length,
      ready: await view(`({ inputs: Array.from(document.querySelectorAll('.main textarea')).map(item => [item.value, item.placeholder]),
        text: document.body.innerText.slice(0, 180), error: window.viewError ?? window.rejection ?? null,
        insecure: typeof crypto.randomUUID !== 'function' })`),
    })).toMatchObject({ ready: { inputs: [['Hello, world', expect.any(String)], ['你好，世界', expect.any(String)]] } })
    expect(service.calls.at(-1)).toMatchObject({ payload: { text: 'Hello, world', target_lang: 'ZH' }, authorization: 'Bearer fixture-token' })
    await captureActionButtons('dark', 0.24)

    const callCount = service.calls.length
    await expect.poll(() => click('button.i-fluent-text-wrap-off-24-filled')).toBe(true)
    await expect.poll(() => service.calls.length).toBe(callCount + 1)
    expect(service.calls.at(-1).payload).toMatchObject({ text: 'Hello, world', target_lang: 'ZH' })
    await expect.poll(() => resultValue()).toBe('你好，世界')

    await expect.poll(() => click('button.i-fluent-edit-off-24-filled')).toBe(true)
    await expect.poll(() => view("document.querySelector('.text_readonly textarea')?.readOnly")).toBe(false)
    await expect.poll(() => click('button.i-fluent-edit-24-filled')).toBe(true)
    await expect.poll(() => view("document.querySelector('.text_readonly textarea')?.readOnly")).toBe(true)

    await launch(run, directory, 'anyword__fanyi', 'over', 'slow test')
    await expect.poll(() => value(source)).toBe('slow test')
    await enter()
    await expect.poll(() => view(`(() => {
      const loading = document.querySelector('.translation-loading')
      if (!loading) return null
      return {
        background: getComputedStyle(loading).backgroundColor,
        previousResultHidden: getComputedStyle(document.querySelector('.text_readonly')).display === 'none',
      }
    })()`)).toEqual({ background: 'rgba(0, 0, 0, 0)', previousResultHidden: true })
    await expect.poll(() => view(`document.querySelector('.translation-loading') === null &&
      getComputedStyle(document.querySelector('.text_readonly')).display !== 'none'`)).toBe(true)
    await expect.poll(() => resultValue()).toBe('你好，世界')

    await view(`(() => {
      const speechFetch = window.fetch.bind(window)
      window.fetch = (url, options) => {
        if (String(url).endsWith('/v1/audio/speech')) {
          window.lastSpeechRequest = JSON.parse(options.body)
          return Promise.resolve(new Response(new Blob(['audio fixture'], { type: 'audio/mpeg' })))
        }
        return speechFetch(url, options)
      }
      HTMLMediaElement.prototype.play = () => Promise.resolve()
      HTMLMediaElement.prototype.pause = () => {}
    })()`)
    await expect.poll(() => click('.text_readonly button:has(i[i-akar-icons-sound-on])')).toBe(true)
    await expect.poll(() => view('window.lastSpeechRequest')).toMatchObject({
      input: '你好，世界',
      voice: 'zh-CN-XiaoxiaoNeural',
    })
    await expect.poll(() => view(`Boolean(document.querySelector(
      '.text_readonly button:has(i.i-ri-play-fill, i.i-pixelarticons-pause-solid)',
    )?.getClientRects().length)`)).toBe(true)

    await view(`(() => {
      ztools.copyText = text => { window.lastCopied = text; return true }
      ztools.hideMainWindowPasteText = text => { window.lastPasted = text; return true }
      ztools.screenCapture = callback => callback(${JSON.stringify(png)})
      navigator.clipboard.writeText = async text => { window.lastCopied = text }
      const originalFetch = window.fetch.bind(window)
      window.fetch = (url, options) => {
        if (String(url).includes('fanyi-api.baidu.com/api/trans/sdk/picture')) {
          return Promise.resolve(new Response(JSON.stringify({
            error_code: '0', data: { sumDst: '图片译文', pasteImg: ${JSON.stringify(png.split(',')[1])} }
          })))
        }
        return originalFetch(url, options)
      }
    })()`)
    expect(await click('button', '仅复制')).toBe(true)
    await expect.poll(() => view('window.lastCopied')).toBe('你好，世界')
    // The copied/pasted actions share the same debounce interval.
    await expect.poll(async () => {
      await click('button', '复制并输入')
      return view('window.lastPasted')
    }).toBe('你好，世界')

    await launch(run, directory, 'codeMode__setting')
    await expect.poll(() => has('命名翻译设置')).toBe(true)
    await expect.poll(() => view('document.querySelectorAll(".code_mode_setting_wrapper tbody tr").length')).toBe(12)
    await screenshot(app, fragment, testInfo, 'naming')
    expect(await click('button:has(i[i-fe-close])')).toBe(true)
    await launch(run, directory, 'codeMode__camelCase', 'over', 'user name')
    await expect.poll(() => value(source)).toBe('user name')
    await enter()
    await expect.poll(() => resultValue()).toBe('userName')

    await launch(run, directory, 'translateImg', 'img', png)
    await expect.poll(() => view('Array.from(document.querySelectorAll(".img_card img")).map(img => img.getAttribute("src"))')).toEqual([png, png])
    expect(await click('.arco-radio', '文字结果')).toBe(true)
    await expect.poll(() => has('图片译文')).toBe(true)
    await screenshot(app, fragment, testInfo, 'image')
    expect(await click('.arco-modal-close-btn')).toBe(true)
    await launch(run, directory, 'translateImg', 'text', '截图并翻译')
    await expect.poll(() => view('Boolean(document.querySelector(".img_card img")?.complete)')).toBe(true)
    expect(await click('.arco-modal-close-btn')).toBe(true)

    expect(await click('#setting-wrapper')).toBe(true)
    await expect.poll(() => has('文本框字号')).toBe(true)
    if (await has('这里有一些提示')) await dismissTour()
    await screenshot(app, fragment, testInfo, 'settings')
    expect(await click('button', '导出')).toBe(true)
    expect(await click('.arco-modal:has(input[placeholder^="密码"]) button.arco-btn-primary', '确定')).toBe(true)
    await expect.poll(() => view("Boolean(window.lastCopied?.startsWith('U2FsdGVkX1'))")).toBe(true)
    expect(await click('button', '导入')).toBe(true)
    expect(await view(`(() => {
      const input = document.querySelector('textarea[placeholder="请输入配置信息"]')
      if (!input) return false
      input.value = window.lastCopied
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)).toBe(true)
    expect(await click('.arco-modal:has(textarea[placeholder="请输入配置信息"]) button.arco-btn-primary', '确定')).toBe(true)
    await expect.poll(() => has('导入成功')).toBe(true)

    // Exercise a generated service field through the settings form.
    expect(await click('#setting-wrapper')).toBe(true)
    const baiduAppId = '#baidu input[placeholder="请输入百度翻译的APP ID"]'
    await expect.poll(() => value(baiduAppId)).toBe('fixture-id')
    await view(`(() => {
      const input = document.querySelector(${JSON.stringify(baiduAppId)})
      input.value = ' updated-fixture-id '
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    expect(await click('button', '确定')).toBe(true)
    await expect.poll(() => view("JSON.parse(ztools.dbStorage.getItem('keyConfig')).baidu.appid")).toBe('updated-fixture-id')

    await app.close()
    app = await boot(root)
    run = await settings(app)
    await launch(run, directory, 'keyword')
    await expect.poll(() => view("document.body.getAttribute('arco-theme')")).toBe('dark')
    await expect.poll(() => view("JSON.parse(ztools.dbStorage.getItem('keyConfig')).deepl.deeplxToken")).toBe('fixture-token')
    await expect.poll(() => view("JSON.parse(ztools.dbStorage.getItem('keyConfig')).baidu.appid")).toBe('updated-fixture-id')
    await expect.poll(() => view("JSON.parse(ztools.dbStorage.getItem('lastFromTo')).length")).toBeGreaterThan(0)

    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    await view(`(() => {
      const config = JSON.parse(ztools.dbStorage.getItem('baseConfig'))
      ztools.dbStorage.setItem('baseConfig', JSON.stringify({ ...config, theme: 'auto' }))
    })()`)
    await reload()
    await expect.poll(() => view("Boolean(document.querySelector('.text_wrapper textarea')) && !document.documentElement.classList.contains('dark')")).toBe(true)
    await launch(run, directory, 'anyword__fanyi', 'over', 'Hello, world')
    await expect.poll(() => value(source)).toBe('Hello, world')
    await enter()
    await expect.poll(() => resultValue()).toBe('你好，世界')
    await captureActionButtons('light', 0.12)
  } finally {
    try { await app?.close() }
    finally { await service.close(); await fs.rm(root, { recursive: true, force: true }) }
  }
})

test('真实 ZTools 中只同步有变化的命名指令', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'easy-translate-naming-e2e-'))
  const directory = path.join(root, 'easy-translate')
  const camelCase = 'codeMode__camelCase'
  const dialog = '.arco-modal:has(.code_mode_setting_wrapper)'
  let app
  const view = script => executeView(app, fragment, script)
  const readCalls = () => app.evaluate(() => globalThis.namingFeatureCalls.splice(0))
  const waitForEditor = () => expect.poll(() => view("document.querySelectorAll('.main textarea').length")).toBe(2)
  const waitForNaming = () => expect.poll(() => view(`Boolean(document.querySelector('${dialog}')?.getClientRects().length)`)).toBe(true)
  const click = async selector => {
    expect(await view(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)})
      if (!button || button.disabled) return false
      button.click()
      return true
    })()`)).toBe(true)
  }
  async function reload() {
    await app.evaluate(({ webContents }, fragment) => {
      const contents = webContents.getAllWebContents().find(item => item.getURL().includes(fragment))
      return new Promise(resolve => {
        contents.once('did-finish-load', () => resolve())
        contents.reload()
      })
    }, fragment)
    await waitForEditor()
  }
  async function reopenNaming() {
    await expect.poll(() => view(`Boolean(document.querySelector('${dialog}')?.getClientRects().length)`)).toBe(false)
    await view(`document.querySelector('button.i-tabler-code-off').dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, button: 2 })
    )`)
    await waitForNaming()
  }

  try {
    await prepare(directory)
    app = await boot(root)
    await app.evaluate(({ ipcMain }, fragment) => {
      globalThis.namingFeatureCalls = []
      for (const channel of ['get-features', 'set-feature', 'remove-feature']) {
        ipcMain.on(channel, (event, payload) => {
          if (event.sender.getURL().includes(fragment)) {
            globalThis.namingFeatureCalls.push([channel, typeof payload === 'string' ? payload : payload?.code])
          }
        })
      }
    }, fragment)
    const run = await settings(app)
    await install(run, directory)
    await launch(run, directory, 'keyword')
    await waitForEditor()
    expect(await readCalls()).toEqual([
      ['get-features', undefined],
      ...namingModes.map(({ keyConfig }) => ['set-feature', keyConfig.code]),
    ])
    await click('button.shepherd-button')

    await reload()
    expect(await readCalls()).toEqual([['get-features', undefined]])

    await launch(run, directory, 'codeMode__setting')
    await waitForNaming()
    expect(await readCalls()).toEqual([])
    await click(`${dialog} button.arco-btn-primary`)
    expect(await readCalls()).toEqual([['get-features', undefined]])

    await reopenNaming()
    await click(`${dialog} tbody tr:first-child td:last-child button[role="switch"]`)
    await click(`${dialog} button.arco-btn-primary`)
    expect(await readCalls()).toEqual([['get-features', undefined], ['set-feature', camelCase]])
    expect(await view(`ztools.getFeatures(['${camelCase}'])[0]?.cmds`)).toEqual([
      'mmxt(小驼峰)', { type: 'over', label: '小驼峰' },
    ])
    await readCalls()

    await reload()
    expect(await readCalls()).toEqual([['get-features', undefined]])
    await launch(run, directory, 'keyword')
    await reopenNaming()
    await click(`${dialog} tbody tr:first-child td:nth-last-child(3) button[role="switch"]`)
    await click(`${dialog} button.arco-btn-primary`)
    expect(await readCalls()).toEqual([['get-features', undefined], ['remove-feature', camelCase]])
    expect(await view(`ztools.getFeatures(['${camelCase}'])`)).toEqual([])
    await readCalls()

    await reload()
    expect(await readCalls()).toEqual([['get-features', undefined]])
  } finally {
    try { await app?.close() }
    finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})
