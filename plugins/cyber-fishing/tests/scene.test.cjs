const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function canvas(clientWidth, clientHeight) {
  function gradient(...values) {
    assert.ok(values.every(Number.isFinite), 'gradient coordinates must be finite')
    return { addColorStop() {} }
  }
  const ctx = {
    createLinearGradient: gradient, createRadialGradient: gradient,
    fillRect() {}, save() {}, restore() {}, translate() {},
    drawImage() { element.draws++ }
  }
  const element = { clientWidth, clientHeight, draws: 0, getContext: () => ctx }
  return element
}

function openLake(width, height) {
  const lake = canvas(width, height)
  const events = {}
  const elements = { lake }
  const document = {
    hidden: false,
    addEventListener(name, handle) { events[name] = handle },
    createElement: () => canvas(),
    getElementById(id) { return elements[id] ??= { dataset: {}, setAttribute() {} } }
  }
  const frames = new Map()
  let handle = 0
  let now = 0
  const context = vm.createContext({
    window: { addEventListener() {}, matchMedia: () => ({ matches: false }) },
    document, performance: { now: () => now },
    requestAnimationFrame(fn) {
      frames.set(++handle, fn)
      return handle
    },
    cancelAnimationFrame(id) { frames.delete(id) }
  })
  const scripts = ['runtime.js', 'src/fishery.js', 'src/landscape.js', 'src/scene.js', 'src/atlas.js', 'src/game.js']
  for (const file of scripts) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    vm.runInContext(source, context, { filename: file })
  }
  function visible(value) {
    document.hidden = !value
    events.visibilitychange()
    assert.equal(frames.size, value ? 1 : 0)
  }
  function nextFrame(w, h) {
    lake.clientWidth = w
    lake.clientHeight = h
    assert.equal(frames.size, 1)
    const [draw] = frames.values()
    frames.clear()
    now += 50
    draw()
    assert.equal(frames.size, 1)
  }
  return { lake, visible, nextFrame }
}

test('opening before layout retries until both canvas dimensions are positive', () => {
  const { lake, nextFrame } = openLake(0, 0)
  nextFrame(0, 560)
  nextFrame(800, 0)
  assert.equal(lake.draws, 0)
  nextFrame(800, 560)
  assert.equal(lake.width, 400)
  assert.ok(lake.draws > 0)
})

test('resuming at zero size preserves the scene and keeps the frame loop alive', () => {
  const { lake, visible, nextFrame } = openLake(788, 537)
  const draws = lake.draws
  assert.ok(draws > 0)
  visible(false)
  lake.clientWidth = lake.clientHeight = 0
  visible(true)
  nextFrame(0, 0)
  assert.equal(lake.width, 411)
  assert.equal(lake.draws, draws)
  nextFrame(788, 537)
  assert.ok(lake.draws > draws)
  nextFrame(600, 560)
  assert.equal(lake.width, 300)
})
