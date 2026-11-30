import assert from 'node:assert/strict'
import test from 'node:test'
import { useSidebarLayout } from '../../src/features/sidebar/use-sidebar-layout.js'

/**
 * 创建带指针捕获记录的拖拽手柄替身。
 * @returns {Record<string, any>} 手柄替身。
 */
function createHandle() {
  const captured = new Set()
  return {
    setPointerCapture: (id) => captured.add(id),
    releasePointerCapture: (id) => captured.delete(id),
    hasPointerCapture: (id) => captured.has(id),
  }
}

const pointerEvent = (currentTarget, clientX, button = 0) => ({
  button,
  clientX,
  pointerId: 7,
  currentTarget,
  preventDefault() {},
})

/**
 * 在组件之外创建布局状态，并屏蔽 Vue 关于缺少组件实例的提示。
 * @returns {ReturnType<typeof useSidebarLayout>} 侧栏布局状态。
 */
function createLayout() {
  const originalWarn = console.warn
  console.warn = () => {}
  try {
    return useSidebarLayout()
  } finally {
    console.warn = originalWarn
  }
}

test('拖拽侧栏分隔条会捕获指针、更新宽度并在结束时释放', () => {
  globalThis.requestAnimationFrame = () => 1
  globalThis.cancelAnimationFrame = () => {}
  const layout = createLayout()
  const handle = createHandle()

  layout.handleResizePointerDown(pointerEvent(handle, 220))
  assert.equal(layout.sidebarResizing.value, true)
  assert.equal(handle.hasPointerCapture(7), true)

  layout.handleResizePointerMove(pointerEvent(handle, 300))
  layout.finishResize(pointerEvent(handle, 320))

  assert.equal(layout.sidebarWidth.value, 320)
  assert.equal(layout.sidebarResizing.value, false)
  assert.equal(handle.hasPointerCapture(7), false)
})

test('侧栏宽度被限制在允许范围内，非主键按下不会开始拖拽', () => {
  globalThis.requestAnimationFrame = () => 1
  globalThis.cancelAnimationFrame = () => {}
  const layout = createLayout()
  const handle = createHandle()

  layout.handleResizePointerDown(pointerEvent(handle, 220, 2))
  assert.equal(layout.sidebarResizing.value, false)

  layout.handleResizePointerDown(pointerEvent(handle, 220))
  layout.finishResize(pointerEvent(handle, 2000))
  assert.equal(layout.sidebarWidth.value, 420)

  layout.handleResizePointerDown(pointerEvent(handle, 420))
  layout.finishResize(pointerEvent(handle, 0))
  assert.equal(layout.sidebarWidth.value, 220)
})
