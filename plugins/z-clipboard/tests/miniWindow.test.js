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
  isErrorResult,
  applyTopmost,
  TOPMOST_LEVEL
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
  const topCalls = []
  const fakeWin = {
    id: 7,
    isDestroyed: () => false,
    setAlwaysOnTop(value, level) { topCalls.push({ value, level }) },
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
  assert.deepEqual(topCalls, [{ value: true, level: TOPMOST_LEVEL }])
  assert.equal(TOPMOST_LEVEL, 'screen-saver')
  assert.equal(win.shown, true)
  assert.equal(win.focused, true)
})

test('reuses a live window and recreates a destroyed one', () => {
  let destroyed = false
  const firstTopCalls = []
  const firstWin = {
    id: 8,
    isDestroyed() { return destroyed },
    show() {}, focus() {},
    setAlwaysOnTop(value, level) { firstTopCalls.push({ value, level }) }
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
  assert.deepEqual(firstTopCalls, [{ value: true, level: TOPMOST_LEVEL }])
  controller.open()
  assert.equal(created, 1)
  // 复用时重新提升层级，确保浮窗始终处于最顶层
  assert.equal(firstTopCalls.length, 2)
  assert.deepEqual(firstTopCalls[1], { value: true, level: TOPMOST_LEVEL })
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

test('applyTopmost falls back to plain true when level argument throws', () => {
  const calls = []
  const win = {
    setAlwaysOnTop(value, level) {
      calls.push({ value, level })
      if (level !== undefined) throw new TypeError('level not supported')
    }
  }
  assert.equal(applyTopmost(win), true)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], { value: true, level: TOPMOST_LEVEL })
  assert.deepEqual(calls[1], { value: true, level: undefined })
})

test('applyTopmost falls back on rejected async setAlwaysOnTop', async () => {
  const calls = []
  const win = {
    setAlwaysOnTop(value, level) {
      calls.push({ value, level })
      return level !== undefined ? Promise.reject(new Error('async level error')) : Promise.resolve(true)
    }
  }
  assert.equal(applyTopmost(win), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], { value: true, level: TOPMOST_LEVEL })
  assert.deepEqual(calls[1], { value: true, level: undefined })
})

test('applyTopmost tolerates missing setAlwaysOnTop method', () => {
  assert.equal(applyTopmost(null), false)
  assert.equal(applyTopmost({}), false)
})
