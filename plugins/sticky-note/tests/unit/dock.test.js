import assert from 'node:assert/strict'
import test from 'node:test'
import dock from '../../src-ztools/preload/dock.js'

test('贴边使用便签当前屏幕的工作区并适配负坐标', () => {
  const display = { workArea: { x: -1920, y: 25, width: 1920, height: 1055 } }
  assert.deepEqual(dock.getDockTarget({ x: -1800, y: 800, width: 310, height: 330 }, display),
    { side: 'left', bounds: { x: -1920, y: 933, width: 16, height: 64 } })
  assert.deepEqual(dock.getDockTarget({ x: -400, y: 0, width: 310, height: 330 }, display),
    { side: 'right', bounds: { x: -16, y: 133, width: 16, height: 64 } })
})

test('恢复条保持在可用工作区内', () => {
  const display = { bounds: { x: 400, y: 200, width: 800, height: 600 } }
  assert.deepEqual(dock.getDockTarget({ x: 900, y: 750, width: 310, height: 710 }, display),
    { side: 'right', bounds: { x: 1184, y: 736, width: 16, height: 64 } })
  assert.deepEqual(dock.getDockTarget({ x: 420, y: 180, width: 310, height: 40 }, display),
    { side: 'left', bounds: { x: 400, y: 200, width: 16, height: 40 } })
  assert.deepEqual(dock.getDockTarget({ x: 420, y: 200, width: 310, height: 330 }, {
    bounds: { ...display.bounds, height: 40 },
  }), { side: 'left', bounds: { x: 400, y: 200, width: 16, height: 40 } })
  assert.throws(() => dock.getDockTarget({}, null), /无法确定便签所在的屏幕/)
})
