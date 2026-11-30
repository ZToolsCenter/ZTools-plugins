// @ts-check
import { onBeforeUnmount, ref } from 'vue'

const SIDEBAR_MIN_WIDTH = 220
const SIDEBAR_MAX_WIDTH = 420

/**
 * 侧栏展开状态与拖拽调宽。拖拽事件合并到下一绘制帧，结束时同步提交最后位置。
 * @returns {{sidebarOpen: import('vue').Ref<boolean>, sidebarWidth: import('vue').Ref<number>, sidebarResizing: import('vue').Ref<boolean>, handleResizePointerDown: (event: PointerEvent) => void, handleResizePointerMove: (event: PointerEvent) => void, finishResize: (event: PointerEvent) => void}} 侧栏布局状态。
 */
export function useSidebarLayout() {
  const sidebarOpen = ref(true)
  const sidebarWidth = ref(SIDEBAR_MIN_WIDTH)
  const sidebarResizing = ref(false)
  let originX = 0
  let baseWidth = 0
  let latestX = 0
  let frame = 0

  /**
   * 将侧栏目标宽度限制在可用拖拽范围内。
   * @param {number} width 用户拖拽得到的目标宽度。
   * @returns {number} 取整并限制后的侧栏宽度。
   */
  function clampWidth(width) {
    return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)))
  }

  /**
   * 根据最新指针横坐标更新侧栏宽度。
   * @param {number} clientX 指针相对视口的横坐标。
   * @returns {void} 无返回值。
   */
  function applyResize(clientX) {
    sidebarWidth.value = clampWidth(baseWidth + clientX - originX)
  }

  /**
   * 开始侧栏宽度拖拽并捕获当前指针。
   * @param {PointerEvent} event 侧栏分隔区域的指针按下事件。
   * @returns {void} 无返回值。
   */
  function handleResizePointerDown(event) {
    if (event.button !== 0) return
    event.preventDefault()
    const target = /** @type {HTMLElement} */ (event.currentTarget)
    // 以拖拽开始时的实际宽度为基准，避免连续增量产生累积误差。
    originX = event.clientX
    latestX = event.clientX
    baseWidth = sidebarWidth.value
    target.setPointerCapture(event.pointerId)
    sidebarResizing.value = true
  }

  /**
   * 记录侧栏拖拽中的最新指针位置并调度宽度刷新。
   * @param {PointerEvent} event 侧栏分隔区域的指针移动事件。
   * @returns {void} 无返回值。
   */
  function handleResizePointerMove(event) {
    if (!(/** @type {HTMLElement} */ (event.currentTarget).hasPointerCapture(event.pointerId))) return
    latestX = event.clientX
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      applyResize(latestX)
    })
  }

  /**
   * 完成或取消侧栏拖拽，并提交最后一次指针位置。
   * @param {PointerEvent} event 侧栏分隔区域的指针结束事件。
   * @returns {void} 无返回值。
   */
  function finishResize(event) {
    const target = /** @type {HTMLElement} */ (event.currentTarget)
    if (!target.hasPointerCapture(event.pointerId)) return
    // 结束时取消尚未执行的帧任务，并同步提交最终位置。
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    latestX = event.clientX
    applyResize(latestX)
    target.releasePointerCapture(event.pointerId)
    sidebarResizing.value = false
  }

  onBeforeUnmount(() => {
    if (frame) cancelAnimationFrame(frame)
  })

  return { sidebarOpen, sidebarWidth, sidebarResizing, handleResizePointerDown, handleResizePointerMove, finishResize }
}
