import fs from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, test } from '@playwright/test'
import { boot, closeTestApp, executeView, install, launch, screenshot, settings } from './host.js'

const source = fileURLToPath(new URL('../../src-ztools/', import.meta.url))
const manifest = JSON.parse(await fs.readFile(path.join(source, 'plugin.json'), 'utf8'))
const devPluginName = JSON.stringify(`${manifest.name}__dev`)

async function click(run, selector, text) {
  await expect.poll(() => run(`(() => {
    const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(node =>
      node.getClientRects().length && getComputedStyle(node).visibility === 'visible' && (!${JSON.stringify(text ?? '')} || node.textContent.replace(/\\s/g, '') === ${JSON.stringify((text ?? '').replace(/\s/g, ''))}))
    if (!element || element.disabled || element.getAttribute('aria-disabled') === 'true') return false
    element.click()
    return true
  })()`)).toBe(true)
}

async function fill(run, selector, value) {
  await expect.poll(() => run(`(() => {
    const field = [...document.querySelectorAll(${JSON.stringify(selector)})].find(node =>
      node.getClientRects().length && getComputedStyle(node).visibility === 'visible')
    if (!field || field.disabled) return false
    field.value = ${JSON.stringify(value)}
    field.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)).toBe(true)
}

function listWindowHeight(app, entry) {
  return app.evaluate(({ BrowserWindow }, entry) => {
    for (const window of BrowserWindow.getAllWindows()) {
      const view = window.contentView.children.find(child => child.webContents?.getURL() === entry)
      if (!view) continue
      const bounds = view.getBounds()
      return { view: bounds.height, content: window.getContentBounds().height - bounds.y }
    }
    return null
  }, entry)
}

async function expectCenteredDialogs(view, count = 1) {
  await expect.poll(() => view(`Array.from(document.querySelectorAll('.launcher-dialog'), dialog => {
    const bounds = dialog.getBoundingClientRect()
    const overlay = dialog.closest('.el-overlay')
    const style = getComputedStyle(overlay)
    const dark = document.documentElement.classList.contains('dark')
    const maskColor = dark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(29, 33, 41, 0.25)'
    const panelColor = dark ? 'rgba(55, 55, 57, 0.96)' : 'rgba(255, 255, 255, 0.96)'
    return {
      centered: Math.abs(bounds.x + bounds.width / 2 - innerWidth / 2) <= 1 &&
        Math.abs(bounds.y + bounds.height / 2 - innerHeight / 2) <= 1,
      fits: bounds.width > 0 && bounds.height > 0 && bounds.top >= 11 && bounds.left >= 11,
      hasGlassMask: style.backgroundColor === maskColor,
      hasReadablePanel: getComputedStyle(dialog).backgroundColor === panelColor,
      blur: style.backdropFilter,
      stableCompositing: getComputedStyle(dialog.closest('.el-overlay-dialog')).willChange === 'opacity',
    }
  })`)).toEqual(Array.from({ length: count }, () => ({
    centered: true, fits: true, hasGlassMask: true, hasReadablePanel: true, blur: 'none', stableCompositing: true,
  })))
}

test('真实 ZTools 中运行盒子、Tab、列表、应用添加和桌面盒子', async ({}, testInfo) => {
  test.setTimeout(85_000)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sdqd-e2e-'))
  const directory = path.join(root, 'plugin')
  const marker = path.join(root, 'launched.txt')
  const fixture = path.join(root, 'fixture.sh')
  const output = path.join(root, '测试资料')
  const entry = pathToFileURL(path.join(directory, 'dist', 'index.html')).href
  const box = pathToFileURL(path.join(directory, 'dist', 'box.html')).href
  let app
  try {
    await fs.cp(source, directory, { recursive: true })
    await fs.mkdir(output)
    await fs.writeFile(fixture, '#!/bin/sh\nprintf started > "$1"\n', { mode: 0o700 })
    app = await boot(root)
    let setting = await settings(app)
    await install(setting, directory)

    const view = script => executeView(app, entry, script)
    const desktop = script => executeView(app, box, script)
    const rendered = async code => {
      await launch(setting, directory, code)
      await expect.poll(() => view('document.querySelector(".sdqd-app")?.dataset.route')).toBe(code)
    }
    const state = () => view('window.sdqd.state()')

    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    await rendered('magnet')
    await expect.poll(() => view('document.querySelector(".magnet-title")?.innerText')).toBe('默认')
    await expect.poll(() => view(`({
      glass: document.documentElement.classList.contains('glass'),
      dark: document.documentElement.classList.contains('dark'),
      page: getComputedStyle(document.body).backgroundColor,
      view: getComputedStyle(document.querySelector('.magnet-view')).backgroundColor,
      card: getComputedStyle(document.querySelector('.magnet-box')).backgroundColor,
    })`)).toEqual({
      glass: true, dark: false, page: 'rgba(0, 0, 0, 0)',
      view: 'rgba(0, 0, 0, 0)', card: 'rgba(255, 255, 255, 0.55)',
    })
    await expect.poll(() => view(`Array.from(document.querySelectorAll('.magnet-actions svg'), icon => icon.dataset.icon)`))
      .toEqual(['delete', 'unordered-list', 'plus'])
    await click(view, 'button[aria-label="切换列表模式"]')
    await expect.poll(() => view('Boolean(document.querySelector(".magnet-actions svg[data-icon=insert-row-above]"))')).toBe(true)
    await click(view, 'button[aria-label="切换列表模式"]')
    await expect.poll(() => view('Boolean(document.querySelector(".magnet-actions svg[data-icon=unordered-list]"))')).toBe(true)
    await screenshot(app, entry, testInfo, '01-盒子')
    await rendered('tabView')
    await expect.poll(() => view('document.querySelector(".group-tab.selected")?.innerText')).toBe('默认')
    await screenshot(app, entry, testInfo, '02-Tab')
    await rendered('ListView')
    await expect.poll(() => view('document.querySelector(".list-row")?.innerText')).toContain('应用数「0」')
    await expect.poll(() => listWindowHeight(app, entry)).toEqual({ view: 60, content: 60 })
    await screenshot(app, entry, testInfo, '03-列表')
    await rendered('setting')
    await screenshot(app, entry, testInfo, '04-设置')

    await view(`(() => {
      const animations = window.sdqdDialogAnimations = []
      const record = event => {
        if (!event.target.matches('.el-modal-dialog, .el-overlay-dialog')) return
        animations.push(event.animationName)
        if (animations.length === 2) document.removeEventListener('animationstart', record)
      }
      document.addEventListener('animationstart', record)
    })()`)
    await click(view, '.settings-toolbar button', '分类管理(2)')
    await expect.poll(() => view('window.sdqdDialogAnimations.slice().sort()'))
      .toEqual(['dialog-fade-in', 'modal-fade-in'])
    await expectCenteredDialogs(view)
    await expect.poll(() => view('getComputedStyle(document.querySelector(".launcher-dialog")).backdropFilter'))
      .toContain('blur(40px)')
    await screenshot(app, entry, testInfo, '06-分类管理')
    await click(view, '.el-dialog button', '删除空分类')
    await expectCenteredDialogs(view, 2)
    await screenshot(app, entry, testInfo, '06b-删除空分类确认')
    await click(view, '[aria-label="删除空分类"] .el-dialog__footer button', '取消')
    await expectCenteredDialogs(view)
    await fill(view, 'input[aria-label="新分类名称"]', '测试分类')
    await click(view, '.el-dialog button', '增加分类')
    await expect.poll(async () => (await state()).groups.map(group => group.title)).toEqual(['默认', '测试分类'])
    const id = (await state()).groups[1].id
    await click(view, `[data-group-id="${id}"].el-switch:has([aria-label="搜索"])`)
    await expect.poll(() => view(`ztools.getFeatures().some(feature => feature.code === 'List/${id}')`)).toBe(true)
    await click(view, '.el-dialog__headerbtn')

    await launch(setting, directory, 'addApp', 'files', [{ path: output, name: '测试资料', isDirectory: true }])
    await expect.poll(() => view('document.querySelector(".sdqd-app")?.dataset.route')).toBe('addApp')
    await click(view, '.list-row:first-child')
    await expect.poll(async () => (await state()).groups[0].children[0]?.type).toBe('directory')

    const bookmark = 'http://127.0.0.1:1/path'
    await launch(setting, directory, 'addApp', 'regex', bookmark)
    await expect.poll(() => view('document.querySelector(".sdqd-app")?.dataset.route')).toBe('addApp')
    await click(view, '.list-row:nth-child(2)')
    await expect.poll(async () => (await state()).groups[1].children[0]?.target).toBe(bookmark)

    await rendered('setting')
    await click(view, '.settings-toolbar button', '手动添加(3)')
    await expectCenteredDialogs(view)
    await screenshot(app, entry, testInfo, '07-手动添加')
    await click(view, '.import-form .el-select__wrapper')
    await click(view, '.el-select-dropdown__item', '默认')
    await fill(view, 'input[aria-label="路径输入"]', fixture)
    await click(view, 'button[aria-label="添加路径"]')
    await expect.poll(async () => (await state()).groups[0].children[1]?.target).toBe(fixture)
    await click(view, '.el-dialog__headerbtn')
    const appId = (await state()).groups[0].children[1].id
    const rowActions = `.app-row-actions[data-app-id="${appId}"]`
    await expect.poll(() => view(`Array.from(document.querySelectorAll(${JSON.stringify(rowActions + ' button:has(svg)')}), button => button.title)`))
      .toEqual(['编辑应用', '移除应用'])
    await click(view, `${rowActions} button[aria-label="编辑应用"]`)
    await expectCenteredDialogs(view)
    await screenshot(app, entry, testInfo, '09-应用设置')
    await fill(view, 'input[aria-label="标题"]', '启动测试')
    await fill(view, 'input[aria-label="执行参数"]', '"' + marker + '"')
    await fill(view, 'input[aria-label="关键字"]', '启动测试|测试脚本')
    await click(view, '.el-dialog .el-switch:has([aria-label="ZTools 搜索"])')
    await click(view, '.el-dialog__footer button', '确定')
    await expect.poll(async () => (await state()).groups[0].children[1]?.title).toBe('启动测试')
    await expect.poll(() => view(`ztools.getFeatures().find(feature => feature.code === 'start/1/${appId}')?.cmds`)).toEqual(['启动测试', '测试脚本'])
    await screenshot(app, entry, testInfo, '09b-设置列表操作')

    await click(view, '.settings-toolbar button', '批量启动(Q)')
    await expectCenteredDialogs(view)
    await screenshot(app, entry, testInfo, '10-批量启动')
    await click(view, '.el-dialog button', '增加')
    await fill(view, 'input[aria-label="批量关键字"]', '批量测试')
    await expect.poll(async () => (await state()).batches[0]?.keyword).toBe('批量测试')
    await click(view, '.el-dialog .el-select__wrapper')
    await click(view, '.el-select-dropdown__item', '默认 / 启动测试')
    await expect.poll(async () => (await state()).batches[0]?.appList).toEqual(['1/' + appId])
    await click(view, '.el-dialog .el-switch:has([aria-label="批量搜索"]):not(.is-disabled)')
    const batchId = (await state()).batches[0].id
    await expect.poll(() => view(`ztools.getFeatures().some(feature => feature.code === 'oneStart/${batchId}')`)).toBe(true)
    await click(view, '.el-dialog__headerbtn')

    await expect.poll(() => view('Boolean(document.querySelector(".launcher-dialog"))')).toBe(false)
    await click(view, '.settings-toolbar button', '其他配置(E)')
    await expect.poll(() => view('Boolean(document.querySelector(".launcher-dialog .preferences"))')).toBe(true)
    await screenshot(app, entry, testInfo, '08-其他配置')
    await click(view, '.el-dialog .el-switch:has([aria-label="是否开启启动记录"])')
    await click(view, '.el-dialog .el-tabs__item', '背景图')
    const transparency = () => view('document.querySelector(\'[role="slider"][aria-label="分类背景透明度"]\')?.getAttribute("aria-valuenow")')
    await expect.poll(transparency).toBe('45')
    const background = 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><defs><linearGradient id="fade"><stop stop-color="#bbd7fc"/><stop offset="1" stop-color="#d1eadc"/></linearGradient></defs><rect width="120" height="80" fill="url(#fade)"/></svg>')
    await fill(view, '.el-dialog input[aria-label="背景图片地址"]', background)
    await view(`(async () => {
      const runway = document.querySelector('.card-transparency .el-slider__runway')
      const bounds = runway.getBoundingClientRect()
      const pointer = { clientX: Math.round(bounds.left + bounds.width * .8), clientY: Math.round(bounds.top), bubbles: true }
      runway.dispatchEvent(new MouseEvent('mousedown', pointer))
      await new Promise(resolve => requestAnimationFrame(resolve))
      window.dispatchEvent(new MouseEvent('mouseup', pointer))
    })()`)
    await expect.poll(transparency).toBe('80')
    expect((await state()).settings.magnetCardTransparency).toBe(45)
    await screenshot(app, entry, testInfo, '08b-分类透明度设置')
    await click(view, '.el-dialog__footer button', '确定')
    await rendered('magnet')
    await expect.poll(() => view(`Array.from(document.querySelectorAll('.magnet-box'), card => ({
      background: getComputedStyle(card).backgroundColor, opacity: getComputedStyle(card).opacity,
    }))`)).toEqual(Array.from({ length: 2 }, () => ({ background: 'rgba(255, 255, 255, 0.2)', opacity: '1' })))
    await expect.poll(() => view('getComputedStyle(document.querySelector(".magnet-view")).backgroundImage')).toContain('data:image/svg+xml')
    await screenshot(app, entry, testInfo, '08c-分类底色调整效果')
    await rendered('setting')
    await click(view, '.settings-toolbar button', '分类管理(2)')
    await click(view, `button[data-group-id="${id}"][aria-label="桌面盒子"]`)
    await expect.poll(() => desktop('document.querySelector(".desktop-title")?.textContent')).toBe('测试分类')
    await expect.poll(() => desktop('document.querySelector(".app-tile")?.textContent.trim()')).toBe('127.0.0.1')
    await click(desktop, 'button[aria-label="自动折叠"]')
    await desktop("document.querySelector('.desktop-box').dispatchEvent(new MouseEvent('mouseenter'))")
    await desktop("document.querySelector('.desktop-box').dispatchEvent(new MouseEvent('mouseleave'))")
    await expect.poll(() => desktop('window.innerHeight')).toBe(30)
    await desktop("document.querySelector('.desktop-box').dispatchEvent(new MouseEvent('mouseenter'))")
    await expect.poll(() => desktop('window.innerHeight')).toBe(236)
    await click(desktop, 'button[aria-label="自动折叠"]')
    await expect.poll(() => desktop('document.querySelector(".desktop-actions button:nth-child(2)")?.getAttribute("aria-pressed")')).toBe('false')
    await click(desktop, 'button[aria-label="切换视图"]')
    await expect.poll(() => desktop('Boolean(document.querySelector(".desktop-items.as-list"))')).toBe(true)
    await expect.poll(() => view(`ztools.dbStorage.getItem('desktopBox/${id}')?.mode`)).toBe('list')
    await expect.poll(() => desktop('getComputedStyle(document.querySelector(".desktop-box")).backgroundColor'))
      .toBe('rgba(255, 255, 255, 0.55)')
    await screenshot(app, box, testInfo, '05-桌面盒子')
    await click(view, '.el-dialog__headerbtn')

    await launch(setting, directory, 'start/1/' + appId)
    await expect.poll(() => fs.readFile(marker, 'utf8').catch(() => '')).toBe('started')
    setting = await settings(app)
    await rendered('historyList')
    await expect.poll(() => view('document.querySelector(".list-row strong")?.textContent')).toBe('启动测试')

    await fs.unlink(marker)
    await launch(setting, directory, 'oneStart/' + batchId)
    await expect.poll(() => fs.readFile(marker, 'utf8').catch(() => '')).toBe('started')
    setting = await settings(app)
    await rendered('historyList')
    await expect.poll(async () => (await state()).history[0]?.count).toBe(2)
    await rendered('setting')
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await expect.poll(() => view('document.documentElement.matches("html.glass.dark")')).toBe(true)
    await expect.poll(() => view('getComputedStyle(document.querySelector(".settings-view .el-table")).backgroundColor'))
      .toBe('rgba(35, 35, 36, 0.55)')
    await rendered('magnet')
    await expect.poll(() => view('getComputedStyle(document.querySelector(".magnet-box")).backgroundColor'))
      .toBe('rgba(35, 35, 36, 0.2)')
    await rendered('setting')
    await expect.poll(() => desktop('document.documentElement.matches("html.glass.dark")')).toBe(true)
    await screenshot(app, entry, testInfo, '11-深色设置')
    await click(view, '.settings-toolbar button', '其他配置(E)')
    await expectCenteredDialogs(view)
    await screenshot(app, entry, testInfo, '11b-深色配置弹窗')
    await closeTestApp(app)
    app = null
    app = await boot(root)
    setting = await settings(app)
    await rendered('ListDirectoryApp')
    expect((await state()).settings.magnetCardTransparency).toBe(80)
    await expect.poll(() => view('document.querySelector(".list-row strong")?.textContent')).toBe('测试资料')
    await expect.poll(() => desktop('document.querySelector(".desktop-title")?.textContent')).toBe('测试分类')
    await expect.poll(() => desktop('Boolean(document.querySelector(".desktop-items.as-list"))')).toBe(true)

    await rendered('setting')
    await click(view, `${rowActions} button[aria-label="移除应用"]`)
    await expect.poll(() => view('document.querySelector(".launcher-dialog .el-dialog__body")?.textContent'))
      .toContain('删除「启动测试」？')
    await click(view, '.el-dialog__footer button', '删除')
    await expect.poll(async () => (await state()).groups[0].children.some(item => item.id === appId)).toBe(false)
    await expect(fs.readFile(fixture, 'utf8')).resolves.toContain('#!/bin/sh')
    await click(view, '.settings-toolbar button', '分类管理(2)')
    for (let index = 1; index <= 10; index++) {
      const name = '高度验证-' + String(index).padStart(2, '0')
      await fill(view, 'input[aria-label="新分类名称"]', name)
      await click(view, '.el-dialog button', '增加分类')
    }
    await click(view, '.el-dialog__headerbtn')
    await rendered('ListView')
    await expect.poll(() => view('document.querySelectorAll(".list-row").length')).toBe(12)
    await expect.poll(() => listWindowHeight(app, entry)).toEqual({ view: 600, content: 600 })
    await expect.poll(() => view('document.querySelector(".list-view").scrollHeight')).toBe(720)
    await screenshot(app, entry, testInfo, '12-长列表')
    const search = (await app.firstWindow()).locator('.search-input')
    await search.fill('高度验证-01')
    await expect.poll(() => listWindowHeight(app, entry)).toEqual({ view: 60, content: 60 })
    await search.fill('不存在的分类')
    await expect.poll(() => listWindowHeight(app, entry)).toEqual({ view: 0, content: 0 })
    await search.clear()
    await expect.poll(() => listWindowHeight(app, entry)).toEqual({ view: 600, content: 600 })
  } finally {
    try { await closeTestApp(app) } finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})

test('旧版备份迁移、监控目录和新版备份导出', async ({}, testInfo) => {
  test.setTimeout(75_000)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sdqd-legacy-e2e-'))
  const directory = path.join(root, 'plugin')
  const monitored = path.join(root, 'watch')
  const input = path.join(root, 'legacy-backup.json')
  const output = path.join(root, 'export.json')
  const entry = pathToFileURL(path.join(directory, 'dist', 'index.html')).href
  const fixture = path.join(monitored, '笔记.md')
  let app
  try {
    await fs.cp(source, directory, { recursive: true })
    await fs.mkdir(monitored)
    const legacy = [
      { _id: 'old-device/magnetData/docs', data: JSON.stringify({
        pos: 0, data: {
          id: 'docs', title: '监控目录', monitor: true, monitorObj: { targetPath: monitored, rules: [{ filterType: 'include', value: '\\.md$' }] },
          children: [],
        },
      }) },
      { _id: 'global/magnetData/globalapps', data: JSON.stringify({
        pos: 1, data: { id: 'globalapps', global: true, title: '全局书签', utoolsSearch: true, children: [
          { id: 'website', type: 'URL', title: '文档链接', target: 'https://example.com/docs', utoolsSearchStatus: true, utoolsSearch: '链接' },
        ] },
      }) },
    ]
    await fs.writeFile(input, JSON.stringify(legacy))
    app = await boot(root)
    // Satisfy the isolated instance's file pickers without opening system-modal windows.
    await app.evaluate(({ dialog }, { input, output }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: output })
    }, { input, output })
    const setting = await settings(app)
    await install(setting, directory)
    const view = script => executeView(app, entry, script)
    const state = () => view('sdqd.state()')
    await launch(setting, directory, 'setting')
    await click(view, '.settings-toolbar button', '其他配置(E)')
    await click(view, '[role="tab"]', '数据迁移')
    await click(view, '.el-dialog button', '导入数据')
    await click(view, '.el-dialog .el-select__wrapper')
    await click(view, '.el-select-dropdown__item', 'old-device')
    await click(view, '.el-dialog button', '确认导入')
    await expect.poll(async () => (await state()).groups.map(group => group.title)).toEqual(['监控目录', '全局书签'])
    await expect.poll(() => view("ztools.getFeatures().find(feature => feature.code === 'start/globalapps/website')?.cmds"))
      .toEqual(['链接'])
    await fs.writeFile(fixture, '# 正处于隔离测试目录\n')
    await fs.writeFile(path.join(monitored, '忽略.txt'), '')
    await expect.poll(async () => (await state()).groups[0].children.map(item => item.target)).toEqual([fixture])
    await fs.unlink(fixture)
    await expect.poll(async () => (await state()).groups[0].children.length).toBe(0)
    await click(view, '.el-dialog button', '导出数据')
    await expect.poll(async () => {
      try { return JSON.parse(await fs.readFile(output, 'utf8')).state.groups[1].children[0] }
      catch { return null }
    }).toMatchObject({ title: '文档链接', type: 'url', target: 'https://example.com/docs' })
    await screenshot(app, entry, testInfo, '旧版备份迁移')
  } finally {
    try { await closeTestApp(app) } finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})

test('授权后读取已安装插件并把文件交给对应指令', async ({}, testInfo) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sdqd-plugin-e2e-'))
  const directory = path.join(root, 'plugin')
  const receiver = path.join(root, 'receiver')
  const input = path.join(root, 'fixture.txt')
  const entry = pathToFileURL(path.join(directory, 'dist', 'index.html')).href
  const receiverEntry = pathToFileURL(path.join(receiver, 'index.html')).href
  let app
  try {
    await fs.cp(source, directory, { recursive: true })
    await fs.mkdir(receiver)
    await fs.copyFile(path.join(source, 'logo.png'), path.join(receiver, 'logo.png'))
    await fs.writeFile(input, '只用于隔离 E2E')
    await fs.writeFile(path.join(receiver, 'index.html'), '<!doctype html><body>已接收测试指令</body>')
    await fs.writeFile(path.join(receiver, 'preload.js'), 'window.ztools.onPluginEnter(action => { window.received = action })')
    await fs.writeFile(path.join(receiver, 'plugin.json'), JSON.stringify({
      name: 'sdqd-receiver-fixture', title: '接收测试插件', version: '1.0.0', logo: 'logo.png',
      main: 'index.html', preload: 'preload.js',
      features: [
        { code: 'open-receiver', explain: '打开接收器', cmds: ['测试接收器'] },
        { code: 'receive-files', explain: '接收文本文件', cmds: [{ type: 'files', label: '测试接收文件', fileType: 'file', extensions: ['txt'] }] },
      ],
    }))
    app = await boot(root)
    const setting = await settings(app)
    await install(setting, directory)
    await install(setting, receiver)
    const view = script => executeView(app, entry, script)
    await launch(setting, directory, 'ListPlugApp')
    await expect.poll(() => view('document.querySelector(".permission-action")?.innerText')).toContain('授权读取插件列表')
    // Use the Settings plugin's real approval API only for this disposable profile.
    expect(await setting(`ztools.internal.setPluginInternalApiGrants(${devPluginName}, ['internal:get-plugins','internal:launch'])`))
      .toMatchObject({ success: true })
    await click(view, '.permission-action')
    await expect.poll(() => view('document.querySelector(".list-row strong")?.textContent')).toBe('接收测试插件')
    await screenshot(app, entry, testInfo, '已安装插件列表')

    await launch(setting, directory, 'addApp', 'files', [{ path: input, name: 'fixture.txt', isFile: true }])
    await click(view, '.list-row')
    await expect.poll(() => view('sdqd.state().groups[0]?.children[0]?.target')).toBe(input)

    await launch(setting, directory, 'setting')
    await click(view, '.settings-toolbar button', '右键菜单(1)')
    await click(view, '.el-dialog .el-select__wrapper')
    await click(view, '.el-select-dropdown__item', '接收测试插件')
    await click(view, '.el-dialog button', '添加菜单')
    await click(view, '.el-dialog .el-table__body .el-select__wrapper')
    await click(view, '.el-select-dropdown__item', '测试接收文件')
    await click(view, '.el-dialog .el-table__body .el-switch')
    await click(view, '.el-dialog__headerbtn')

    await launch(setting, directory, 'ListAllApp')
    await expect.poll(() => view(`(() => {
      const item = document.querySelector('.list-row')
      if (!item) return false
      item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 66 }))
      return true
    })()`)).toBe(true)
    await expect.poll(() => view('document.querySelector(".context-menu").getBoundingClientRect().bottom <= innerHeight')).toBe(true)
    await click(view, '.context-menu button', '接收测试插件')
    await expect.poll(() => executeView(app, receiverEntry, 'window.received')).toMatchObject({
      code: 'receive-files', type: 'files', payload: [{ path: input, name: 'fixture.txt', isFile: true, isDirectory: false }],
    })
  } finally {
    try { await closeTestApp(app) } finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})

test('授权后从 ZTools 应用目录读取软件并添加到分类', async ({}, testInfo) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sdqd-app-catalog-e2e-'))
  const directory = path.join(root, 'plugin')
  const entry = pathToFileURL(path.join(directory, 'dist', 'index.html')).href
  let app
  try {
    await fs.cp(source, directory, { recursive: true })
    app = await boot(root)
    const setting = await settings(app)
    await install(setting, directory)
    const view = script => executeView(app, entry, script)
    await launch(setting, directory, 'setting')
    await click(view, '.settings-toolbar button', '软件列表(4)')
    await click(view, '.el-dialog button', '读取应用列表')
    await expect.poll(() => view('document.querySelector(".el-dialog [role=alert]")?.textContent'))
      .toContain('请在 ZTools 中授权读取应用目录')
    expect(await setting(`ztools.internal.resolveInternalApiRequest(${devPluginName}, ['internal:get-commands'])`))
      .toMatchObject({ success: true })

    const expected = await setting(`ztools.internal.getCommands().then(({ commands }) => {
      const apps = commands.filter(command => command.type === 'direct' && command.subType === 'app')
      const app = apps.find(command => command.path.startsWith('/System/Applications/')) ?? apps[0]
      return app ? { title: app.name, target: app.path, icon: app.icon } : null
    })`)
    expect(expected).not.toBeNull()

    await click(view, '.el-dialog button', '读取应用列表')
    await click(view, '.el-dialog button[aria-label="搜索软件名称"]')
    await expectCenteredDialogs(view)
    await fill(view, 'input[aria-label="搜索软件"]', expected.title)
    await expect.poll(() => view(`(() => {
      const row = [...document.querySelectorAll('.el-dialog .el-table__body tr')].find(row =>
        [...row.cells].some(cell => cell.textContent.trim() === ${JSON.stringify(expected.target)}))
      if (!row) return false
      const image = row.querySelector('img')
      if (${JSON.stringify(expected.icon?.startsWith('ztools-icon://') ?? false)} &&
          (!image?.naturalWidth || !image.src.startsWith('data:image/png;base64,'))) return false
      row.querySelector('label.el-checkbox').click()
      return true
    })()`)).toBe(true)
    await click(view, '.el-dialog .el-select__wrapper')
    await click(view, '.el-select-dropdown__item', '默认')
    await screenshot(app, entry, testInfo, 'ZTools 应用目录')
    await click(view, '.el-dialog button', '添加到分类')
    await expect.poll(() => view('sdqd.state().groups[0].children[0]'))
      .toMatchObject({ title: expected.title, target: expected.target, type: 'exe' })
  } finally {
    try { await closeTestApp(app) } finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})

test('手动添加和主窗口导入网址后保存网站图标', async ({}, testInfo) => {
  let releaseFallback
  const fallbackReady = new Promise(resolve => { releaseFallback = resolve })
  const server = createServer(async (request, response) => {
    if (request.url === '/bookmark') {
      response.writeHead(302, { Location: '/docs/start.html' }).end()
      return
    }
    if (request.url === '/docs/start.html' || request.url === '/manual') {
      const link = request.url === '/docs/start.html' ? '<link rel="shortcut icon" href="../assets/logo.svg">' : ''
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<html><head>${link}</head></html>`)
      return
    }
    if (request.url === '/assets/logo.svg' || request.url === '/favicon.ico') {
      if (request.url === '/favicon.ico') await fallbackReady
      const color = request.url === '/assets/logo.svg' ? '#165dff' : '#e36e13'
      response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(
        `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="20" fill="${color}"/><path d="M20 45l18 18 38-38" fill="none" stroke="white" stroke-width="10"/></svg>`)
      return
    }
    response.writeHead(404).end()
  })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sdqd-website-icon-e2e-'))
  const directory = path.join(root, 'plugin')
  const entry = pathToFileURL(path.join(directory, 'dist', 'index.html')).href
  let app
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${server.address().port}`
    const imported = origin + '/bookmark'
    const manual = origin + '/manual'
    const requests = []
    server.on('request', request => requests.push(request.url))
    await fs.cp(source, directory, { recursive: true })
    app = await boot(root)
    let setting = await settings(app)
    await install(setting, directory)
    const view = script => executeView(app, entry, script)
    const bookmark = target => view(`sdqd.state().groups[0].children.find(item => item.target === ${JSON.stringify(target)})`)
    const icon = async target => (await bookmark(target))?.icon ?? ''

    await launch(setting, directory, 'addApp', 'regex', imported)
    await click(view, '.list-row:first-child')
    await expect.poll(() => icon(imported)).toMatch(/^data:image\/png;base64,/)
    expect(requests).toContain('/assets/logo.svg')
    expect(requests).not.toContain('/favicon.ico')

    await launch(setting, directory, 'setting')
    await click(view, '.settings-toolbar button', '手动添加(3)')
    await click(view, '.import-form .el-select__wrapper')
    await click(view, '.el-select-dropdown__item', '默认')
    await fill(view, 'input[aria-label="路径输入"]', manual)
    await click(view, 'button[aria-label="添加路径"]')
    await expect.poll(() => bookmark(manual)).toMatchObject({ type: 'url', icon: '' })
    await click(view, '.el-dialog__headerbtn')
    const manualId = (await bookmark(manual)).id
    await click(view, `.app-row-actions[data-app-id="${manualId}"] button[aria-label="编辑应用"]`)
    await fill(view, 'input[aria-label="标题"]', '手动导入的网址')
    releaseFallback()
    await expect.poll(() => icon(manual)).toMatch(/^data:image\/png;base64,/)
    expect(requests).toContain('/favicon.ico')
    const manualIcon = await icon(manual)
    expect(manualIcon).not.toBe(await icon(imported))
    await click(view, '.el-dialog__footer button', '确定')
    await expect.poll(() => bookmark(manual)).toMatchObject({ title: '手动导入的网址', icon: manualIcon })

    await closeTestApp(app)
    app = null
    await new Promise(resolve => server.close(resolve))
    app = await boot(root)
    setting = await settings(app)
    await launch(setting, directory, 'setting')
    await expect.poll(() => view(`Array.from(document.querySelectorAll('.settings-view .item-icon'), image =>
      image.src.startsWith('data:image/png;base64,') && image.naturalWidth)`)).toEqual([64, 64])
    await screenshot(app, entry, testInfo, '网址图标')
  } finally {
    releaseFallback()
    try { await closeTestApp(app) } finally {
      if (server.listening) await new Promise(resolve => server.close(resolve))
      await fs.rm(root, { recursive: true, force: true })
    }
  }
})

test('盒子分类拖动时预览占位，放下后保存顺序', async ({}, testInfo) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sdqd-magnet-drag-e2e-'))
  const directory = path.join(root, 'plugin')
  const entry = pathToFileURL(path.join(directory, 'dist', 'index.html')).href
  const original = ['默认', '分类二', '分类三', '分类四']
  const reordered = ['分类二', '分类三', '分类四', '默认']
  let app
  try {
    await fs.cp(source, directory, { recursive: true })
    app = await boot(root)
    const setting = await settings(app)
    await install(setting, directory)
    const view = script => executeView(app, entry, script)
    const storedOrder = () => view('sdqd.state().groups.map(group => group.title)')
    const layoutOrder = () => view(`Array.from(document.querySelectorAll('.magnet-box'))
      .sort((a, b) => a.offsetTop - b.offsetTop || a.offsetLeft - b.offsetLeft)
      .map(card => card.querySelector('.magnet-title').textContent.trim())`)
    const placeholder = () => view('document.querySelector(".magnet-box.is-dragging .magnet-title")?.textContent.trim() ?? null')

    await launch(setting, directory, 'setting')
    await click(view, '.settings-toolbar button', '分类管理(2)')
    for (const title of original.slice(1)) {
      await fill(view, 'input[aria-label="新分类名称"]', title)
      await click(view, '.el-dialog button', '增加分类')
    }
    await click(view, '.el-dialog__headerbtn')
    await launch(setting, directory, 'magnet')
    await expect.poll(layoutOrder).toEqual(original)

    const startDrag = () => view(`(() => {
      const grid = document.querySelector('.magnet-view')
      const cards = Array.from(grid.querySelectorAll('.magnet-box'))
      const header = cards[0].querySelector('.magnet-header')
      const dataTransfer = new DataTransfer()
      const slots = cards.map(card => {
        const rect = card.getBoundingClientRect()
        return { clientX: Math.floor(rect.x + rect.width / 2), clientY: Math.floor(rect.y + rect.height / 2) }
      })
      const test = window.magnetDragTest = { header, dataTransfer, slots, otherCardMoved: false }
      const recordMove = event => {
        if (event.propertyName !== 'transform' || event.target.classList.contains('is-dragging')) return
        test.otherCardMoved = true
        grid.removeEventListener('transitionrun', recordMove)
      }
      grid.addEventListener('transitionrun', recordMove)
      header.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    })()`)
    const dragAt = (type, slot) => view(`(() => {
      const { slots, dataTransfer } = window.magnetDragTest
      const position = slots[${slot}]
      const target = document.elementFromPoint(position.clientX, position.clientY)
      target.dispatchEvent(new DragEvent(${JSON.stringify(type)}, { ...position, bubbles: true, cancelable: true, dataTransfer }))
    })()`)

    await startDrag()
    await expect.poll(placeholder).toBe('默认')
    await dragAt('dragover', 3)
    await expect.poll(layoutOrder).toEqual(reordered)
    await expect.poll(() => view("matchMedia('(prefers-reduced-motion: reduce)').matches || window.magnetDragTest.otherCardMoved"))
      .toBe(true)
    await dragAt('dragover', 3)
    await expect.poll(layoutOrder).toEqual(reordered)
    expect(await storedOrder()).toEqual(original)
    await screenshot(app, entry, testInfo, '分类跨行拖动占位')

    await view(`(() => {
      const { header, dataTransfer } = window.magnetDragTest
      header.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }))
    })()`)
    await expect.poll(placeholder).toBeNull()
    await expect.poll(layoutOrder).toEqual(original)
    expect(await storedOrder()).toEqual(original)
    await screenshot(app, entry, testInfo, '取消拖动后的原顺序')

    await startDrag()
    await dragAt('dragover', 3)
    await expect.poll(layoutOrder).toEqual(reordered)
    await dragAt('drop', 3)
    await expect.poll(placeholder).toBeNull()
    await expect.poll(storedOrder).toEqual(reordered)
    await launch(setting, directory, 'tabView')
    await launch(setting, directory, 'magnet')
    await expect.poll(layoutOrder).toEqual(reordered)
  } finally {
    try { await closeTestApp(app) } finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})
