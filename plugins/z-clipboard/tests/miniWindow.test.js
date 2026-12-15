import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  createMiniWindowController,
  resolveMiniUrl,
  resolvePosition,
  normalizeSize,
  isAlive,
  isErrorResult
} = require('../src-ztools/preload/mini-window.js')

test('resolves mini page url from plugin dist base', () => {
  assert.equal(resolveMiniUrl('file:///C:/plugin/dist'), 'file:///C:/plugin/dist/mini.html')
  assert.equal(resolveMiniUrl('file:///C:/plugin/dist/'), 'file:///C:/plugin/dist/mini.html')
  assert.equal(resolveMiniUrl(''), 'mini.html')
  assert.equal(resolveMiniUrl(null), 'mini.html')
})

test('normalizes window size within bounds', () => {
  assert.deepEqual(normalizeSize({ width: 330, height: 440 }), { width: 330, height: 440 })
  assert.deepEqual(normalizeSize({ width: 10, height: 9999 }), { width: 260, height: 820 })
  assert.deepEqual(normalizeSize({}), { width: 330, height: 440 })
})

test('keeps window position inside work area', () => {
  const workArea = { x: 0, y: 0, width: 1000, height: 700 }
  const size = { width: 330, height: 440 }
  assert.deepEqual(resolvePosition({ x: 100, y: 100 }, workArea, size), { x: 124, y: 124 })
  assert.deepEqual(resolvePosition({ x: 990, y: 690 }, workArea, size), { x: 646, y: 236 })
})

test('detects destroyed or error window results', () => {
  assert.equal(isAlive(null), false)
  assert.equal(isAlive({ isDestroyed: () => true }), false)
  assert.equal(isAlive({ isDestroyed: () => false }), true)
  assert.equal(isErrorResult(new Error('boom')), true)
  assert.equal(isErrorResult({ message: 'boom' }), true)
  assert.equal(isErrorResult({ id: 1, show() {} }), false)
})

test('opens an always-on-top frameless window with expected options', () => {
  let captured = null
  const fakeWin = {
    id: 7,
    isDestroyed: () => false,
    setAlwaysOnTop(value) { this.top = value },
    show() { this.shown = true },
    focus() { this.focused = true }
  }
  const creator = (url, options) => {
    captured = { url, options }
    return fakeWin
  }
  const ztools = {
    getCursorScreenPoint: () => ({ x: 50, y: 50 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 700 } })
  }
  const controller = createMiniWindowController({
    ztools,
    dirUrl: 'file:///C:/plugin/dist',
    createWindow: creator
  })

  const win = controller.open()
  assert.equal(win, fakeWin)
  assert.equal(captured.url, 'file:///C:/plugin/dist/mini.html')
  assert.equal(captured.options.alwaysOnTop, true)
  assert.equal(captured.options.frame, false)
  assert.equal(captured.options.skipTaskbar, true)
  assert.equal(win.top, true)
  assert.equal(win.shown, true)
  assert.equal(win.focused, true)
})

test('reuses a live window and recreates a destroyed one', () => {
  let destroyed = false
  const firstWin = {
    id: 8,
    isDestroyed() { return destroyed },
    show() {}, focus() {}, setAlwaysOnTop() {}
  }
  const secondWin = {
    id: 9,
    isDestroyed() { return false },
    show() {}, focus() {}, setAlwaysOnTop() {}
  }
  let created = 0
  const controller = createMiniWindowController({
    ztools: {},
    dirUrl: '',
    createWindow: () => { created++; return created === 1 ? firstWin : secondWin }
  })

  controller.open()
  controller.open()
  assert.equal(created, 1)
  destroyed = true
  controller.open()
  assert.equal(created, 2)
})

test('throws when host returns an error result', () => {
  const controller = createMiniWindowController({
    ztools: {},
    dirUrl: '',
    createWindow: () => new Error('unsupported')
  })
  assert.throws(() => controller.open(), /unsupported/)
})
