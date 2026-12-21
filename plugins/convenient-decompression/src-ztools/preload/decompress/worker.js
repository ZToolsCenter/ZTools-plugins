'use strict'

/**
 * 解压子进程入口。
 *
 * 由 preload/services.js 通过 child_process.fork 启动（ELECTRON_RUN_AS_NODE），
 * 每个任务一个进程：任务结束后由父进程回收，任务取消时父进程连同子进程一起结束。
 * 这样 7zz / fflate 的同步执行不会阻塞渲染进程，界面进度与取消功能才可用；
 * 原生引擎的 7z.exe 也在这个进程下启动，暂停/继续由引擎自己挂起/恢复该进程。
 */

const engines = require('../engines')
const { TaskControl } = require('../engines/control')
/** 解压清理记录：成功时删除，取消/失败时由父进程按记录清理 */
const journal = require('./journal')

/** 当前任务的暂停/继续控制；同一时刻只有一个任务 */
let control = null

function send(message) {
  if (!process.connected) return
  process.send(message)
}

process.on('message', async (message) => {
  if (!message) return

  if (message.type === 'job') {
    const { jobId, action, payload } = message
    control = new TaskControl()
    // 引擎选定后立刻告诉界面「本次能否暂停」，避免用户点了才知道不支持
    control.setAnnounceHandler((info) => send({ type: 'job-ready', jobId, ...info }))
    try {
      const result = await engines.runJob(
        action,
        // jobId 透传给引擎：解压时用它写「本次创建条目」的清理记录
        { ...(payload || {}), jobId },
        (progress) => send({ type: 'progress', jobId, progress }),
        control
      )
      // 解压成功：不再需要清理记录
      if (action === 'extract') journal.clear(jobId)
      send({ type: 'done', jobId, result, engine: result && result.engine, pausable: control.pausable })
    } catch (err) {
      send({
        type: 'error',
        jobId,
        error: {
          code: err && err.code ? err.code : 'UNKNOWN',
          message: (err && err.message) || String(err)
        }
      })
    }
    return
  }

  if (message.type === 'pause' || message.type === 'resume') {
    if (!control) {
      send({ type: 'pause-state', jobId: message.jobId, ok: false, paused: false, message: '任务尚未开始' })
      return
    }
    const result = message.type === 'pause' ? await control.pause() : await control.resume()
    send({
      type: 'pause-state',
      jobId: message.jobId,
      ok: !!result.ok,
      paused: !!control.paused,
      message: result.message || ''
    })
  }
})

// 父进程意外退出时自我结束，避免残留进程
process.on('disconnect', () => process.exit(0))
