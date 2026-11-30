// @ts-check
import { createEmptyChatRetryState } from '../services/chat-retry.js'

/**
 * 创建会话级计时器：运行时长时钟和可取消的模型重试退避。
 * @param {{markRaw: <T>(value: T) => T}} deps 非响应式标记函数。
 * @returns {{clearRetryState: Function, cancelRetryWait: Function, waitForRetry: Function, startClock: Function, stopClock: Function}} 计时器接口。
 */
export function createTurnTimers(deps) {
  const { markRaw } = deps

  /**
   * 清除指定会话的瞬时模型重试展示状态。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {void} 无返回值。
   */
  function clearRetryState(runtime) {
    runtime.retryState = createEmptyChatRetryState()
  }

  /**
   * 取消指定会话正在等待的模型重试，并清空倒计时状态。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {void} 无返回值。
   */
  function cancelRetryWait(runtime) {
    const cancel = runtime.retryWaitCancel
    runtime.retryWaitCancel = null
    if (typeof cancel === 'function') cancel()
    clearRetryState(runtime)
  }

  /**
   * 等待一次可被停止按钮立即取消的模型重试退避。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {{delayMs: number}} retry 本次重试状态。
   * @returns {Promise<boolean>} 等待完成返回 true，被停止操作取消返回 false。
   */
  function waitForRetry(runtime, retry) {
    return new Promise((resolve) => {
      // 将取消器绑定到所属会话，切换到其他会话不会影响当前退避。
      const timer = setTimeout(() => {
        if (runtime.retryWaitCancel === cancel) runtime.retryWaitCancel = null
        resolve(true)
      }, retry.delayMs)
      const cancel = markRaw(() => {
        clearTimeout(timer)
        resolve(false)
      })
      runtime.retryWaitCancel = cancel
    })
  }

  /**
   * 按当前时间更新指定会话的持续秒数。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {void} 无返回值。
   */
  function updateClock(runtime) {
    runtime.activeTurnElapsedSeconds = Math.max(0, Math.floor((Date.now() - runtime.activeTurnStartedAt) / 1000))
  }

  /**
   * 从当前时刻启动指定会话的运行计时器。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {void} 无返回值。
   */
  function startClock(runtime) {
    // 新一轮开始前释放旧计时器，避免重复请求造成多个时钟并行更新。
    if (runtime.activeTurnClock) clearInterval(runtime.activeTurnClock)
    runtime.activeTurnStartedAt = Date.now()
    runtime.activeTurnElapsedSeconds = 0
    runtime.activeTurnClock = setInterval(() => updateClock(runtime), 1000)
  }

  /**
   * 停止指定会话的运行计时器并释放定时资源。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {void} 无返回值。
   */
  function stopClock(runtime) {
    if (runtime.activeTurnClock) clearInterval(runtime.activeTurnClock)
    runtime.activeTurnClock = 0
  }

  return { clearRetryState, cancelRetryWait, waitForRetry, startClock, stopClock }
}
