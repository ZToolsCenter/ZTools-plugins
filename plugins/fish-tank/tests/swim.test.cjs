const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const script = fs.readFileSync(path.join(__dirname, '../src/swim.js'), 'utf8')

function boot(devicePixelRatio, clientWidth = 0, clientHeight = 0) {
  let resize
  const frames = []
  const ctx = {
    setTransform() {}, beginPath() {}, arc() {}, stroke() {}, fill() {},
    drawImage(source) {
      // Chromium throws before the observer can attach if either dimension is zero.
      if (!source.width || !source.height) throw new Error('drawImage: zero-sized source canvas')
      assert.equal(source.width, canvas.width)
      assert.equal(source.height, canvas.height)
      frames.push([source.width, source.height])
    }
  }
  const canvas = {
    clientWidth, clientHeight, getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0 })
  }
  const document = { createElement: () => ({ getContext: () => ({}) }) }
  const window = { devicePixelRatio, TankReef() {}, TankPortrait() {} }
  class ResizeObserver {
    constructor(callback) { this.callback = callback }
    observe(target) {
      assert.equal(target, canvas)
      resize = (width, height) => {
        canvas.clientWidth = width
        canvas.clientHeight = height
        this.callback()
      }
    }
  }
  vm.runInNewContext(script, { window, document, ResizeObserver })
  const swim = window.TankSwim(canvas, { fish: [{ cm: 29, seed: 147 }] }, () => {})
  return { frames, resize, swim }
}

for (const ratio of [0.25, 0.4, 0.5, 1, 2]) {
  test('zero-sized startup and restore at DPR ' + ratio, () => {
    const { frames, resize } = boot(ratio)
    resize(800, 560)
    resize(0, 0)
    resize(720, 460)
    const minimum = ratio === 2 ? 2 : 1
    assert.deepEqual(frames, [
      [minimum, minimum], [800 * ratio, 560 * ratio],
      [minimum, minimum], [720 * ratio, 460 * ratio]
    ])
  })
}

test('width and height recover independently without losing fish hit targets', () => {
  const { frames, resize, swim } = boot(0.25, 800, 560)
  resize(0, 560)
  resize(800, 0)
  resize(800, 560)
  assert.deepEqual(frames, [[200, 140], [1, 140], [200, 1], [200, 140]])
  assert.equal(swim.find({ clientX: 192, clientY: 190 }), 0)
})
