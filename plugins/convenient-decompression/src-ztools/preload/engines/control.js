'use strict'
/**
 * 任务控制（暂停 / 继续）。
 *
 * 为什么需要单独一层：
 *   - 原生 7z.exe 是独立进程，暂停靠「挂起进程」，恢复靠「恢复进程」；
 *   - 流式 ZIP 通道是异步读写，暂停靠「关闸」——后续的读/写回调在闸门前 await，自然形成背压，
 *     不会继续读盘、也不会在内存里堆积数据；
 *   - 7z-wasm / fflate 是同步阻塞调用，中途无法暂停，只能如实标记为「不可暂停」。
 *
 * 适配器在开始时把自己的暂停/恢复实现注册进来，调度器与界面据此展示按钮与文案；
 * 取消不走这里：调用方直接结束子进程（Windows 用 taskkill /T 连带子进程一起回收）。
 */

class TaskControl {
  constructor() {
    /** 当前引擎是否支持暂停，以及不支持的原因 */
    this.pausable = false
    this.pauseReason = ''
    this.paused = false
    this.cancelled = false
    this.pauseHandler = null
    this.resumeHandler = null
    /** 闸门：暂停时挂起所有 await waitWhilePaused() 的调用（流式通道的读/写回调） */
    this.waiters = []
    /** 引擎确定后的通知回调（worker 用它把「是否可暂停」提前告诉界面） */
    this.announceHandler = null
  }

  /** 注册引擎确定时的通知（由 worker 注入） */
  setAnnounceHandler(handler) {
    this.announceHandler = handler
  }

  /** 调度器选定引擎后调用：告诉上层本次用的是谁、能不能暂停 */
  announce(engine, pausable, reason) {
    if (typeof this.announceHandler === 'function') {
      this.announceHandler({ engine, pausable: !!pausable, reason: reason || '' })
    }
  }

  /** 适配器声明「本任务支持暂停」 */
  enablePause(pauseHandler, resumeHandler) {
    this.pausable = true
    this.pauseReason = ''
    this.pauseHandler = pauseHandler || null
    this.resumeHandler = resumeHandler || null
  }

  /** 适配器声明「本任务无法暂停」（同步引擎），并给出面向用户的原因 */
  disablePause(reason) {
    this.pausable = false
    this.pauseReason = reason || '当前引擎不支持暂停'
  }

  /** 流式通道的闸门：暂停期间阻塞，继续时放行 */
  async waitWhilePaused() {
    if (!this.paused || this.cancelled) return
    await new Promise((resolve) => this.waiters.push(resolve))
  }

  /**
   * 暂停任务。
   * - 有挂起实现（原生进程）：调用挂起；
   * - 没有实现（流式通道）：只关闸门。
   * 返回 { ok, message }，失败时界面原样展示原因。
   */
  async pause() {
    if (this.cancelled) return { ok: false, message: '任务已取消' }
    if (!this.pausable) return { ok: false, message: this.pauseReason || '当前引擎不支持暂停' }
    if (this.paused) return { ok: true, paused: true }
    if (!this.pauseHandler) {
      // 流式通道：直接关闸门
      this.paused = true
      return { ok: true, paused: true }
    }
    try {
      // 先真正挂起进程，成功后再置 paused，避免「进程还没挂起就把后续步骤卡住」造成死等
      const result = await this.pauseHandler()
      if (result && result.ok === false) return { ok: false, message: result.message || '暂停失败' }
      this.paused = true
      return { ok: true, paused: true }
    } catch (err) {
      return { ok: false, message: (err && err.message) || '暂停失败' }
    }
  }

  /** 继续任务：先恢复进程，再放行闸门 */
  async resume() {
    if (this.cancelled) return { ok: false, message: '任务已取消' }
    if (!this.paused) return { ok: true, paused: false }
    if (this.resumeHandler) {
      try {
        const result = await this.resumeHandler()
        if (result && result.ok === false) {
          return { ok: false, message: result.message || '继续失败，进程可能已退出' }
        }
      } catch (err) {
        return { ok: false, message: (err && err.message) || '继续失败，进程可能已退出' }
      }
    }
    this.paused = false
    this.release()
    return { ok: true, paused: false }
  }

  /** 放行所有等待中的读取/写入 */
  release() {
    const waiters = this.waiters
    this.waiters = []
    for (const resolve of waiters) resolve()
  }
}

module.exports = { TaskControl }
