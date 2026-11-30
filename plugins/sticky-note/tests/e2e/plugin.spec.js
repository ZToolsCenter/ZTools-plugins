import { expect, test } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boot, capture, clickView, executeView, install, launch, openFloatPage, settings } from './host.js'

const production = fileURLToPath(new URL('../../src-ztools', import.meta.url))
const home = '/dist/index.html'
const floating = '/dist/float.html'

async function copyPlugin(source, target) {
  await fs.cp(source, target, { recursive: true })
  const file = path.join(target, 'plugin.json')
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'))
  delete manifest.development
  await fs.writeFile(file, JSON.stringify(manifest))
}

async function records(app) {
  return await executeView(app, home, "ztools.db.allDocs('note-doc-').map(doc => doc.data)") ?? []
}

async function expectHomeMaterial(app, theme, titleColor) {
  await expect.poll(() => executeView(app, home, `(() => {
    const surfaces = ['html', 'body', '#app', '.home', '.main-list']
    return {
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      transparent: surfaces.every(selector => getComputedStyle(document.querySelector(selector))
        .backgroundColor === 'rgba(0, 0, 0, 0)'),
      title: getComputedStyle(document.querySelector('.main-header h1')).color,
    }
  })()`)).toEqual({ dark: theme === 'dark', transparent: true, title: titleColor })
}

async function openTodo(app) {
  await clickView(app, home, '.add-btn')
  await expect.poll(() => executeView(app, home, 'document.querySelectorAll(".select-item").length')).toBe(2)
  const clicked = await executeView(app, home, 'document.querySelectorAll(".select-item")[1].click(); true')
  expect(clicked).toBe(true)
  return openFloatPage(app, floating + '?type=todo')
}

async function openMenu(page, label) {
  await page.getByRole('button', { name: '便签菜单' }).click()
  return page.getByText(label, { exact: true })
}

async function openCustomColor(page) {
  await (await openMenu(page, '背景')).click()
  await page.getByText('自定义颜色', { exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '自定义颜色' })
  await expect(page.locator('.p-tieredmenu')).toBeHidden()
  await expect.poll(() => dialog.evaluate(element =>
    element.getAnimations().every(animation => animation.playState !== 'running'))).toBe(true)
  return dialog
}

async function trackWindowSizes(window) {
  return window.evaluateHandle(win => {
    const sizes = []
    win.on('resize', () => {
      const { width, height } = win.getBounds()
      sizes.push({ width, height })
    })
    return sizes
  })
}

async function recordSlideFrames(page) {
  await page.evaluate(() => {
    const frame = document.querySelector('#noteView')
    const content = frame.querySelector('.float-content')
    const samples = []
    window.stickyTestSlideSamples = samples
    requestAnimationFrame(function record() {
      const [animation] = frame.getAnimations()
      if (animation?.playState === 'running' && animation.currentTime > 0) {
        samples.push({
          viewport: [window.innerWidth, window.innerHeight],
          note: [content.offsetWidth, content.offsetHeight],
          clip: getComputedStyle(frame).clipPath,
          transform: getComputedStyle(content).transform,
        })
      }
      requestAnimationFrame(record)
    })
  })
  return () => page.evaluate(() => window.stickyTestSlideSamples)
}

function expectSlide(nativeSizes, frames, note, destination) {
  // A growing canvas and the final commit are the only native sizes in the slide.
  expect(new Set(nativeSizes.map(size => `${size.width}x${size.height}`)).size).toBeLessThanOrEqual(2)
  expect(nativeSizes.at(-1)).toMatchObject({ width: destination.width, height: destination.height })
  expect(new Set(frames.map(frame => frame.viewport.join('x'))).size).toBe(1)
  expect(new Set(frames.map(frame => frame.note.join('x')))).toEqual(new Set([`${note.width}x${note.height}`]))
  expect(new Set(frames.map(frame => frame.clip)).size).toBeGreaterThan(2)
  expect(new Set(frames.map(frame => frame.transform)).size).toBeGreaterThan(2)
}

const dockSize = { width: 16, height: 64 }

test('三种入口、普通便签、待办、浮窗菜单、数据刷新和重启恢复', async ({}, testInfo) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sticky-note-e2e-'))
  const plugin = path.join(root, 'plugin')
  let app
  try {
    await copyPlugin(production, plugin)
    app = await boot(root)
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    let run = await settings(app)
    await install(run, plugin)
    await launch(run, plugin, 'home')
    await expect.poll(async () => (await records(app)).length).toBe(4)
    await expect.poll(() => executeView(app, home, 'document.querySelectorAll(".note-card .vditor-reset h3").length')).toBe(4)
    await expectHomeMaterial(app, 'light', 'rgb(22, 22, 22)')
    await (await app.firstWindow()).mouse.move(50, 12)
    await capture(app, home, testInfo, 'home-light')

    await launch(run, plugin, 'new-note')
    const notePage = await openFloatPage(app, floating + '?type=normal')
    const guide = notePage.locator('.driver-popover')
    await expect(guide).toBeVisible()
    for (let i = 0; i < 4; i += 1) await guide.locator('.driver-popover-next-btn').click()
    const editor = notePage.locator('.vditor-wysiwyg [contenteditable=true]')
    await expect(editor).toBeVisible()
    await (await openMenu(notePage, '背景')).click()
    await notePage.getByText('紫色', { exact: true }).click()
    await expect(notePage.locator('.p-tieredmenu')).toBeHidden()
    await expect(notePage.locator('#noteBody')).toHaveCSS('background-color', 'rgb(211, 189, 243)')
    await expect(notePage.locator('#windowHeader')).toHaveCSS('background-color', 'rgb(191, 168, 230)')
    const toolbar = notePage.locator('.vditor-toolbar')
    await expect(toolbar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(toolbar).toHaveCSS('border-bottom-width', '0px')
    await expect(toolbar).toHaveCSS('justify-content', 'flex-start')
    expect(await toolbar.evaluate(element => {
      const left = element.getBoundingClientRect().left
      return Array.from(element.querySelectorAll(':scope > .vditor-toolbar__item'), item => {
        const bounds = item.getBoundingClientRect()
        return [bounds.left - left, bounds.width, bounds.height]
      })
    })).toEqual([5, 30, 55, 80, 105, 130, 155].map(left => [left, 25, 25]))
    await capture(app, floating + '?type=normal', testInfo, 'normal-editor')
    await editor.fill('普通便签测试')
    await editor.press('Control+s')
    const noteBody = notePage.locator('#noteBody')
    await expect(noteBody.locator('.float-preview')).toContainText('普通便签测试')
    await noteBody.dblclick()
    const markdown = notePage.getByRole('button', { name: 'Markdown 源码' })
    const source = notePage.locator('.vditor-sv[contenteditable=true]')
    await expect(markdown).toHaveAttribute('aria-pressed', 'false')
    const sourceIcon = markdown.locator('svg use')
    await expect(sourceIcon).toHaveAttribute('href', '#vditor-icon-code')
    await expect.poll(() => sourceIcon.evaluate(icon => icon.getBBox().width)).toBeGreaterThan(0)
    await markdown.click()
    await expect(markdown).toHaveAttribute('aria-pressed', 'true')
    await expect(source).toBeFocused()
    await expect(source).toContainText('普通便签测试')
    await expect(notePage.locator('.vditor-preview')).toBeHidden()
    await source.fill('## 普通便签测试')
    await capture(app, floating + '?type=normal', testInfo, 'markdown-source')
    await markdown.click()
    await expect(markdown).toHaveAttribute('aria-pressed', 'false')
    await expect(editor.locator('h2')).toHaveText('普通便签测试')
    await markdown.click()
    await expect(source).toContainText('## 普通便签测试')
    await source.press('Escape')
    await expect(source).toHaveCount(0)
    await expect(noteBody.locator('.float-preview h2')).toHaveText('普通便签测试')
    await expect.poll(async () => (await records(app)).find(note => note.text.includes('普通便签测试'))?.text.trim())
      .toBe('## 普通便签测试')
    await noteBody.dblclick()
    await editor.press('Escape')
    await expect(editor).toHaveCount(0)
    await expect(noteBody.locator('.float-preview h2')).toHaveText('普通便签测试')
    await expect.poll(() => executeView(app, home, 'document.body.innerText.includes("普通便签测试")')).toBe(true)
    const originalNormal = (await records(app)).find(note => note.text.includes('普通便签测试'))

    await (await openMenu(notePage, '取消置顶')).click()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(win =>
      win.webContents.getURL().includes('/dist/float.html?type=normal') && !win.isAlwaysOnTop()))).toBe(true)
    await expect.poll(async () => (await records(app)).find(note => note.id === originalNormal.id)?.alwaysOnTop).toBe(false)
    await (await openMenu(notePage, '背景')).click()
    await notePage.getByText('蓝色', { exact: true }).click()
    await expect.poll(async () => (await records(app)).find(note => note.id === originalNormal.id)?.background).toBe('#bdd7f3')
    const customColor = await openCustomColor(notePage)
    const hexInput = customColor.getByLabel('HEX 色值')
    await expect(hexInput).toHaveValue('#bdd7f3')
    await customColor.locator('.p-colorpicker-color-selector').click({ position: { x: 110, y: 40 } })
    await expect(hexInput).not.toHaveValue('#bdd7f3')
    await customColor.getByRole('button', { name: '取消' }).click()
    await expect(customColor).toBeHidden()
    await expect(noteBody).toHaveCSS('background-color', 'rgb(189, 215, 243)')
    expect((await records(app)).find(note => note.id === originalNormal.id).background).toBe('#bdd7f3')

    await openCustomColor(notePage)
    await hexInput.fill('not a color')
    await expect(customColor.getByRole('button', { name: '确定' })).toBeDisabled()
    await hexInput.fill('#000')
    await hexInput.press('Enter')
    await expect(customColor).toBeHidden()
    await expect(notePage.locator('#windowHeader')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
    await expect(noteBody).toHaveCSS('background-color', 'rgb(18, 18, 18)')

    await openCustomColor(notePage)
    await expect(hexInput).toHaveValue('#000000')
    await hexInput.fill('2B3850')
    await capture(app, floating + '?type=normal', testInfo, 'custom-color')
    const colorDialogOverflow = await customColor.locator('.p-dialog-content').evaluate(element =>
      Math.max(element.scrollHeight - element.clientHeight, element.scrollWidth - element.clientWidth))
    expect(colorDialogOverflow).toBeLessThanOrEqual(1)
    await hexInput.press('Enter')
    await expect(customColor).toBeHidden()
    await expect(noteBody).toHaveCSS('background-color', 'rgb(43, 56, 80)')
    await expect(notePage.locator('#windowHeader')).toHaveCSS('background-color', 'rgb(37, 49, 70)')
    await expect(noteBody.locator('.float-preview')).toHaveCSS('color', 'rgb(255, 255, 255)')
    await expect.poll(async () => (await records(app)).find(note => note.id === originalNormal.id)?.background).toBe('#2b3850')
    await capture(app, floating + '?type=normal', testInfo, 'custom-color-result')
    await (await openMenu(notePage, '透明度')).click()
    const range = notePage.getByRole('slider')
    await range.press('ArrowLeft')
    await range.press('ArrowLeft')
    await notePage.getByRole('button', { name: '确定', exact: true }).click()
    await expect.poll(async () => (await records(app)).find(note => note.id === originalNormal.id)?.backgroundOpacity).toBe(.98)
    await capture(app, floating + '?type=normal', testInfo, 'normal-preview')

    const window = await app.browserWindow(notePage)
    await window.evaluate(win => win.setBounds({ x: 76, y: 110, width: 370, height: 352 }))
    await expect.poll(async () => (await records(app)).find(note => note.id === originalNormal.id)).toMatchObject({
      winWidth: 370, winHeight: 352, winX: 76, winY: 110,
    })
    await notePage.locator('#noteBody').dblclick({ position: { x: 100, y: 125 } })
    const draft = notePage.locator('.vditor-wysiwyg [contenteditable=true]')
    await draft.fill('贴边前的未保存草稿')
    const workArea = await notePage.evaluate(() => ztools.getDisplayNearestPoint({ x: 261, y: 286 }).workArea)
    const previousBounds = await window.evaluate(win => win.getBounds())
    const previousShadow = await window.evaluate(win => win.hasShadow())
    await notePage.emulateMedia({ reducedMotion: 'no-preference' })
    const sizes = await trackWindowSizes(window)
    const noteFrames = await recordSlideFrames(notePage)
    await notePage.getByRole('button', { name: '贴边收起' }).click()
    const handle = notePage.getByRole('button', { name: '恢复便签' })
    await expect(handle).toHaveAttribute('data-dock-side', 'left')
    await expect.poll(() => window.evaluate(win => win.getBounds())).toEqual({ x: workArea.x, y: 254, ...dockSize })
    const collapsedSizes = await sizes.jsonValue()
    const collapsedFrames = await noteFrames()
    expectSlide(collapsedSizes, collapsedFrames, previousBounds, dockSize)
    await expect(draft).toBeHidden()
    await expect(notePage.locator('#noteView')).toHaveCSS('border-radius', '0px 4px 4px 0px')
    expect(await window.evaluate(win => win.hasShadow())).toBe(false)
    expect(await window.evaluate(win => win.isAlwaysOnTop())).toBe(true)
    await capture(app, floating + '?type=normal', testInfo, 'note-docked')
    await handle.click()
    await expect(handle).toHaveCount(0)
    await expect(notePage.locator('#noteView.is-sliding')).toHaveCount(0)
    await expect(notePage.locator('#noteView')).toHaveCSS('border-radius', '10px')
    await expect(draft).toContainText('贴边前的未保存草稿')
    expect(await window.evaluate(win => win.getBounds())).toEqual(previousBounds)
    expect(await window.evaluate(win => win.hasShadow())).toBe(previousShadow)
    expectSlide((await sizes.jsonValue()).slice(collapsedSizes.length),
      (await noteFrames()).slice(collapsedFrames.length), previousBounds, previousBounds)
    expect(await window.evaluate(win => win.isAlwaysOnTop())).toBe(false)

    await (await openMenu(notePage, '关闭')).click()
    await expect.poll(() => notePage.isClosed()).toBe(true)

    const todo = await openTodo(app)
    await expect(todo.locator('#todoBody')).toBeVisible()
    await todo.locator('.float-todo-title').dblclick()
    const title = todo.getByPlaceholder('输入标题')
    await title.fill('交付清单')
    await title.press('Enter')
    let items = todo.locator('.text-input')
    await expect(items).toHaveCount(1)
    await items.nth(0).fill('检查构建')
    await items.nth(0).press('Enter')
    await items.nth(1).fill('更新文档')
    await items.nth(1).press('Enter')
    await items.nth(2).press('Backspace')
    await expect(items).toHaveCount(2)
    await items.nth(1).press('ArrowUp')
    await expect(items.nth(0)).toBeFocused()
    await items.nth(0).press('Escape')
    await expect(items).toHaveCount(0)
    await expect.poll(async () => (await records(app)).find(note => note.title === '交付清单')?.todoList.length).toBe(2)
    await todo.getByRole('checkbox', { name: '检查构建' }).check()
    await expect.poll(async () => (await records(app)).find(note => note.title === '交付清单')?.todoList[0].completed).toBe(true)
    const todoColor = await openCustomColor(todo)
    const todoHex = todoColor.getByLabel('HEX 色值')
    await expect(todoHex).toHaveValue('#c1f3bd')
    await todoColor.locator('.p-colorpicker-color-selector').click({ position: { x: 80, y: 32 } })
    await expect(todoHex).not.toHaveValue('#c1f3bd')
    const pickedColor = await todoHex.inputValue()
    await todoColor.getByRole('button', { name: '确定' }).click()
    await expect(todoColor).toBeHidden()
    await expect.poll(async () => (await records(app)).find(note => note.title === '交付清单')?.background).toBe(pickedColor)
    const todoBodyColor = await todo.locator('#todoBody').evaluate(element => getComputedStyle(element).backgroundColor)
    await expect(todo.locator('#windowHeader')).not.toHaveCSS('background-color', todoBodyColor)
    await capture(app, floating + '?type=todo', testInfo, 'todo-preview')
    const todoWindow = await app.browserWindow(todo)
    const right = workArea.x + workArea.width
    const todoBounds = { x: right - 340, y: 110, width: 310, height: 330 }
    await todoWindow.evaluate((win, bounds) => win.setBounds(bounds), todoBounds)
    await todo.emulateMedia({ reducedMotion: 'no-preference' })
    const todoSizes = await trackWindowSizes(todoWindow)
    const todoFrames = await recordSlideFrames(todo)
    await todo.getByRole('button', { name: '贴边收起' }).click()
    const todoHandle = todo.getByRole('button', { name: '恢复便签' })
    await expect(todoHandle).toHaveAttribute('data-dock-side', 'right')
    await expect(todo.locator('#noteView')).toHaveCSS('border-radius', '4px 0px 0px 4px')
    const dockedTodoBounds = { x: right - dockSize.width, y: 243, ...dockSize }
    await expect.poll(() => todoWindow.evaluate(win => win.getBounds())).toEqual(dockedTodoBounds)
    expect(await todoWindow.evaluate(win => win.hasShadow())).toBe(false)
    await capture(app, floating + '?type=todo', testInfo, 'todo-docked')
    const collapsedTodoSizes = await todoSizes.jsonValue()
    const collapsedTodoFrames = await todoFrames()
    expectSlide(collapsedTodoSizes, collapsedTodoFrames, todoBounds, dockSize)
    await todoHandle.click()
    await expect(todoHandle).toHaveCount(0)
    await expect(todo.locator('#noteView.is-sliding')).toHaveCount(0)
    await expect(todo.locator('#todoBody')).toContainText('交付清单')
    expect(await todoWindow.evaluate(win => win.getBounds())).toEqual(todoBounds)
    const animatedTodoFrames = await todoFrames()
    expectSlide((await todoSizes.jsonValue()).slice(collapsedTodoSizes.length),
      animatedTodoFrames.slice(collapsedTodoFrames.length), todoBounds, todoBounds)

    await todo.emulateMedia({ reducedMotion: 'reduce' })
    const reducedSizes = await trackWindowSizes(todoWindow)
    await todo.getByRole('button', { name: '贴边收起' }).click()
    await expect(todoHandle).toBeVisible()
    await expect(todo.locator('#noteView.is-sliding')).toHaveCount(0)
    expect(await todoWindow.evaluate(win => win.getBounds())).toEqual(dockedTodoBounds)
    await expect.poll(() => reducedSizes.jsonValue()).toContainEqual(dockSize)
    await todoHandle.click()
    await expect(todoHandle).toHaveCount(0)
    expect(await todoWindow.evaluate(win => win.getBounds())).toEqual(todoBounds)
    const { width, height } = todoBounds
    await expect.poll(() => reducedSizes.jsonValue()).toContainEqual({ width, height })
    expect((await reducedSizes.jsonValue()).every(size =>
      (size.width === dockSize.width && size.height === dockSize.height) ||
      (size.width === width && size.height === height))).toBe(true)
    expect(await todoFrames()).toHaveLength(animatedTodoFrames.length)

    await (await openMenu(todo, '关闭')).click()
    await expect.poll(() => todo.isClosed()).toBe(true)

    const todoId = (await records(app)).find(note => note.title === '交付清单').id
    const todoSelector = `[data-note-id="${todoId}"] input[type=checkbox]`
    await clickView(app, home, todoSelector)
    await expect.poll(async () => (await records(app)).find(note => note.id === todoId)?.todoList[0].completed).toBe(false)

    // The released host window bridge does not expose Electron's event emitter.
    expect(await executeView(app, home, `(() => {
      const createWindow = ztools.createBrowserWindow.bind(ztools)
      const createWithoutEvents = (...args) => {
        const windowHandle = createWindow(...args)
        return new Proxy({}, {
          get(_, key) {
            if (key === 'on') return undefined
            const member = windowHandle[key]
            return typeof member === 'function' ? member.bind(windowHandle) : member
          },
        })
      }
      ztools.createBrowserWindow = createWithoutEvents
      return ztools.createBrowserWindow === createWithoutEvents
    })()`)).toBe(true)
    await clickView(app, home, `[data-note-id="${originalNormal.id}"] [aria-label="查看便签"]`)
    const restored = await openFloatPage(app, 'id=' + originalNormal.id)
    await expect(restored.locator('#noteBody')).toContainText('普通便签测试')
    await expect(restored.locator('#windowHeader')).toHaveCSS('background-color', 'rgba(37, 49, 70, 0.98)')
    expect(await executeView(app, home, 'Boolean(document.querySelector(".home-error"))')).toBe(false)
    const restoredWindow = await app.browserWindow(restored)
    expect(await restoredWindow.evaluate(win => win.getBounds())).toMatchObject({ x: 76, y: 110, width: 370, height: 352 })
    expect(await restoredWindow.evaluate(win => win.isAlwaysOnTop())).toBe(false)
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await expect.poll(() => restored.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
    await expect(await openMenu(restored, '背景')).toBeVisible()
    await expect.poll(() => restored.evaluate(() => {
      const menu = document.querySelector('.p-tieredmenu')
      return Boolean(menu && getComputedStyle(menu).opacity === '1' &&
        menu.getAnimations().every(animation => animation.playState !== 'running'))
    })).toBe(true)
    await capture(app, 'id=' + originalNormal.id, testInfo, 'float-menu-dark')
    await restored.keyboard.press('Escape')
    await expect(restored.locator('.p-tieredmenu')).toBeHidden()
    const darkColor = await openCustomColor(restored)
    await expect(darkColor.getByLabel('HEX 色值')).toHaveValue('#2b3850')
    await capture(app, 'id=' + originalNormal.id, testInfo, 'custom-color-dark')
    await darkColor.getByLabel('HEX 色值').press('Escape')
    await expect(darkColor).toBeHidden()
    await (await openMenu(restored, '关闭')).click()
    await expect.poll(() => restored.isClosed()).toBe(true)

    await launch(run, plugin, 'view-recent-note')
    await expect.poll(() => app.windows().filter(page => page.url().includes(floating)).length).toBe(5)
    expect(app.windows().some(page => page.url().includes('id=sticky-example-0'))).toBe(false)
    await app.close()

    app = await boot(root)
    run = await settings(app)
    await launch(run, plugin, 'home')
    await expect.poll(async () => (await records(app)).length).toBe(6)
    expect((await records(app)).find(note => note.id === originalNormal.id)).toMatchObject({
      background: '#2b3850', backgroundOpacity: .98, alwaysOnTop: false, winWidth: 370,
    })
    expect((await records(app)).find(note => note.id === todoId).background).toBe(pickedColor)
    await expect.poll(() => executeView(app, home, 'document.querySelectorAll(".note-card").length')).toBe(6)
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await expectHomeMaterial(app, 'dark', 'rgb(245, 245, 245)')
    await capture(app, home, testInfo, 'home-dark')
    await clickView(app, home, `[data-note-id="${todoId}"] [aria-label="删除便签"]`)
    await expect.poll(() => executeView(app, home, 'document.querySelector("[role=dialog]")?.textContent')).toContain('是否确定删除该便签？')
    await clickView(app, home, '[role=dialog] button.p-button-danger')
    await expect.poll(async () => (await records(app)).some(note => note.id === todoId)).toBe(false)
  } finally {
    try { await app?.close() } finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})

test('用原版实际生成的便签验证升级、历史字段和 Markdown 勾选', async ({}, testInfo) => {
  const legacy = process.env.ZTOOLS_STICKY_LEGACY_DIR
  test.skip(!legacy, '指定 1.0.13 插件目录以运行原版升级回归')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sticky-note-upgrade-'))
  const plugin = path.join(root, 'plugin')
  let app
  try {
    await copyPlugin(legacy, plugin)
    app = await boot(root)
    let run = await settings(app)
    await install(run, plugin)
    await launch(run, plugin, 'home')
    await expect.poll(async () => (await records(app)).length).toBe(4)
    const before = await records(app)
    const taskNote = before.find(note => note.text.includes('未完成待办'))
    await capture(app, home, testInfo, 'legacy-home')
    await executeView(app, home, `(() => {
      const doc = ztools.db.get(${JSON.stringify('note-doc-' + taskNote.id)})
      delete doc.data.type
      doc.data.retainedField = '旧字段'
      return ztools.db.put(doc)
    })()`)
    await app.close()
    await fs.rm(plugin, { recursive: true, force: true })
    await copyPlugin(production, plugin)
    app = await boot(root)
    run = await settings(app)
    await install(run, plugin)
    await launch(run, plugin, 'home')
    await expect.poll(async () => (await records(app)).length).toBe(4)
    await expect.poll(() => executeView(app, home, 'document.querySelectorAll(".note-card").length')).toBe(4)
    await clickView(app, home, `[data-note-id="${taskNote.id}"] [aria-label="查看便签"]`)
    const preview = await openFloatPage(app, 'id=' + taskNote.id)
    const task = preview.locator('.vditor-task input[type=checkbox]').first()
    await expect(task).toBeEnabled()
    await task.check()
    await expect.poll(async () => (await records(app)).find(note => note.id === taskNote.id)).toMatchObject({
      id: taskNote.id, retainedField: '旧字段', create: taskNote.create, type: 'normal',
      text: expect.stringContaining('[x] 未完成待办'),
    })
    await expect.poll(() => executeView(app, home, `document.querySelector('[data-note-id="${taskNote.id}"] .vditor-task input[type=checkbox]')?.checked`)).toBe(true)
  } finally {
    try { await app?.close() } finally { await fs.rm(root, { recursive: true, force: true }) }
  }
})
