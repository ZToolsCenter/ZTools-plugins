import assert from 'node:assert/strict'
import test from 'node:test'
import { dimensions, repair } from '../src/operations.mjs'
import { screenInput, matte } from '../src/inference.mjs'

test('plan image allocation before decode to canvas, including the ×3 output', () => {
  assert.deepEqual(dimensions(1920, 1080, 'upscale'), { width: 5760, height: 3240 })
  assert.deepEqual(dimensions(11, 8, 'extend', { margin: 20 }), { width: 15, height: 12 })
  assert.deepEqual(dimensions(1, 1, 'extend', { margin: 1 }), { width: 3, height: 3 })
  assert.throws(() => dimensions(3300, 3000, 'upscale'), /2400/)
  assert.throws(() => dimensions(8000, 4000, 'cutout'), /2400/)
  assert.throws(() => dimensions(1, 40, 'extend', { margin: 80 }), /比例/)
  for (const size of [0, Infinity, NaN, -1, 16385, 12.3]) assert.throws(() => dimensions(size, 2, 'import'))
})

test('prepare normalized RGB planes without interpreting alpha as another pixel', () => {
  const input = screenInput([255, 0, 0, 255, 0, 255, 255, 0])
  assert.equal(input.length, 6)
  assert.ok(Math.abs(input[0] - (1 - 0.485) / 0.229) < 1e-6)
  assert.ok(Math.abs(input[1] + 0.485 / 0.229) < 1e-6)
  assert.equal(input[2], input[3])
  assert.equal(input[4], input[5])
})

test('matte adjustment retains absolute transparency and opaque centers', () => {
  for (const strength of [-20, 0, 20]) {
    const result = matte([0.25, 0.5, 0.75], strength)
    assert.deepEqual([...result], [0, strength < 0 ? 64 : strength ? 180 : 128, 255])
  }
  assert.throws(() => matte([1, 1], 0), /主体/)
  assert.throws(() => matte([1, NaN], 0), /主体/)
})

test('repair removes marked colors, including corner masks, without mutating other pixels', () => {
  const width = 7, height = 4
  const data = new Uint8ClampedArray(width * height * 4)
  const mask = new Uint8Array(width * height)
  for (let i = 0; i < mask.length; i++) {
    mask[i] = i % width < 3 || i === mask.length - 1 ? 255 : 0
    data.set(mask[i] ? [5, 0, 255, 44] : [13, 24, 94, 200], 4 * i)
  }
  repair({ data, width, height }, mask)
  for (let i = 0; i < mask.length; i++) assert.deepEqual([...data.slice(4 * i, 4 * i + 4)], [13, 24, 94, 200])
})

test('invalid, empty and full-canvas selections fail before any edits', () => {
  const original = { width: 2, height: 1, data: new Uint8ClampedArray(8) }
  assert.throws(() => repair(original, [1, 1]), /背景/)
  assert.throws(() => repair(original, [0, 0]), /涂抹/)
  assert.throws(() => repair(original), /涂抹/)
  assert.throws(() => repair(original, [1]), /涂抹/)
})
