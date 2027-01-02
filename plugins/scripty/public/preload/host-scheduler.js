'use strict'

const { isDailyOnceSchedule } = require('./cron-utils')

/** Host daily rule used to approximate Scripty's once-per-local-day schedule. */
const HOST_DAILY_ONCE_TIME = '00:00'

/** Returns the ZTools host scheduled-task API when the running host provides it. */
function getScheduledTasksApi(ztools) {
  const api = ztools?.scheduledTasks
  if (
    !api ||
    typeof api.on !== 'function' ||
    typeof api.create !== 'function' ||
    typeof api.list !== 'function' ||
    typeof api.remove !== 'function'
  ) {
    return null
  }
  return api
}

/** Converts a Scripty task into a host scheduled task creation request, or null for manual/disabled tasks. */
function toHostOptions(task) {
  if (!task || !task.enabled || !task.cron) return null
  const code = typeof task.id === 'string' ? task.id.trim() : ''
  const title = typeof task.name === 'string' ? task.name.trim().slice(0, 120) : ''
  if (!code || !title) return null
  const cron = String(task.cron).trim()
  if (isDailyOnceSchedule(cron)) {
    return {
      code,
      title,
      schedule: { kind: 'daily', time: HOST_DAILY_ONCE_TIME },
      catchUp: true
    }
  }
  return {
    code,
    title,
    schedule: { kind: 'cron', expression: cron },
    catchUp: true
  }
}

/** Normalizes a five-field Cron expression for host/local options comparison. */
function normalizeCronExpression(expression) {
  return String(expression ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
}

/** Compares the host rule with the desired Scripty rule without order-sensitive objects. */
function scheduleMatches(hostSchedule, desiredSchedule) {
  if (!hostSchedule || !desiredSchedule || hostSchedule.kind !== desiredSchedule.kind) return false
  if (desiredSchedule.kind === 'cron') {
    return (
      normalizeCronExpression(hostSchedule.expression) === normalizeCronExpression(desiredSchedule.expression) &&
      (hostSchedule.startAt ?? null) === (desiredSchedule.startAt ?? null) &&
      (hostSchedule.endAt ?? null) === (desiredSchedule.endAt ?? null)
    )
  }
  if (desiredSchedule.kind === 'daily') return hostSchedule.time === desiredSchedule.time
  return JSON.stringify(hostSchedule) === JSON.stringify(desiredSchedule)
}

/** True when an active host task exactly mirrors the desired options. */
function matchesHostTask(entry, options) {
  if (!entry || entry.enabled !== true || entry.pausedReason) return false
  if (entry.title !== options.title) return false
  if (Boolean(entry.catchUp) !== Boolean(options.catchUp)) return false
  return scheduleMatches(entry.schedule, options.schedule)
}

/** Creates a bridge from Scripty tasks to ZTools host scheduled tasks with a local-scheduler fallback. */
function createHostSchedulerBridge({ ztools, metadataRepository, startTask }) {
  const api = getScheduledTasksApi(ztools)
  const hostEntries = new Map()
  const managed = new Set()
  let readyPromise = null
  let handlerRegistered = false

  if (api) {
    try {
      api.on(async (trigger) => {
        const code = typeof trigger?.code === 'string' ? trigger.code : ''
        const task = metadataRepository.read('tasks').find(item => item.id === code)
        if (!task) throw new Error('对应的 Scripty 任务不存在或已被删除')
        if (!task.enabled || !task.cron) throw new Error('Scripty 任务已禁用或仅手动运行')
        const result = await startTask(task.id)
        if (result && result.ok === false) {
          const errorCode = result.error?.code
          if (errorCode !== 'RUN_ALREADY_ACTIVE' && errorCode !== 'RUN_LIMIT_REACHED') {
            throw new Error(result.error?.message || 'Scripty 任务启动失败')
          }
        }
      })
      handlerRegistered = true
    } catch {}
  }

  /** Refreshes host task entries, keeps matching schedules managed, and removes stale host tasks. */
  async function refreshFromHost() {
    if (!api || !handlerRegistered) return
    let entries
    try {
      entries = await api.list()
    } catch {
      return
    }
    hostEntries.clear()
    managed.clear()
    const tasks = metadataRepository.read('tasks')
    const tasksById = new Map(tasks.map(task => [task.id, task]))
    const staleCodes = []
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!entry || typeof entry.code !== 'string') continue
      const task = tasksById.get(entry.code)
      const desired = task ? toHostOptions(task) : null
      if (desired && matchesHostTask(entry, desired)) {
        hostEntries.set(entry.code, entry)
        managed.add(entry.code)
      } else {
        staleCodes.push(entry.code)
      }
    }
    if (staleCodes.length > 0) {
      await Promise.all(staleCodes.map(async (code) => {
        try { await api.remove(code) } catch {}
      }))
    }
  }

  /** Loads host task state once and exposes a shared ready promise. */
  function ensureReady() {
    if (!api || !handlerRegistered) return Promise.resolve()
    if (!readyPromise) readyPromise = refreshFromHost()
    return readyPromise
  }

  /** Forces a fresh host list reconciliation, used after bulk task changes such as backup import. */
  async function refresh() {
    hostEntries.clear()
    managed.clear()
    readyPromise = refreshFromHost()
    await readyPromise
  }

  /** Creates or removes one host task to mirror the persisted Scripty task. */
  async function syncTask(task) {
    if (!api || !handlerRegistered) return { success: true, managed: false }
    await ensureReady()
    await refreshFromHost()
    const code = typeof task?.id === 'string' ? task.id : ''
    if (!code) return { success: false, reason: 'invalid', error: '任务缺少有效标识' }
    const desired = toHostOptions(task)
    if (!desired) {
      const result = await removeTask(code)
      return result.success
        ? { success: true, managed: false }
        : { success: false, reason: 'failed', error: result.error, managed: false }
    }
    const existing = hostEntries.get(code)
    if (existing && !matchesHostTask(existing, desired)) {
      try { await api.remove(code) } catch {}
      hostEntries.delete(code)
      managed.delete(code)
    }
    let attempt
    try {
      attempt = await api.create(desired)
    } catch (error) {
      return { success: false, reason: 'failed', error: error instanceof Error ? error.message : String(error), managed: managed.has(code) }
    }
    if (attempt?.success) {
      managed.add(code)
      hostEntries.set(code, { ...desired, enabled: true })
      return { success: true, managed: true }
    }
    if (attempt?.reason === 'key_conflict') {
      try { await api.remove(code) } catch {}
      hostEntries.delete(code)
      managed.delete(code)
      let retry
      try {
        retry = await api.create(desired)
      } catch (error) {
        return { success: false, reason: 'failed', error: error instanceof Error ? error.message : String(error), managed: false }
      }
      if (retry?.success) {
        managed.add(code)
        hostEntries.set(code, { ...desired, enabled: true })
        return { success: true, managed: true }
      }
      return { success: false, reason: retry?.reason || 'failed', error: retry?.error, managed: false }
    }
    return {
      success: false,
      reason: attempt?.reason || 'failed',
      error: attempt?.error || (attempt?.reason === 'cancelled' ? '已取消创建 ZTools 定时任务' : '无法创建 ZTools 定时任务'),
      managed: managed.has(code)
    }
  }

  /** Removes one host task by its Scripty task id without treating a missing task as an error. */
  async function removeTask(code) {
    if (!api || !handlerRegistered) return { success: true }
    const normalized = typeof code === 'string' ? code.trim() : ''
    if (!normalized) return { success: true }
    await ensureReady()
    hostEntries.delete(normalized)
    managed.delete(normalized)
    try {
      const result = await api.remove(normalized)
      if (result?.success || result?.error === '任务不存在') return { success: true }
      return { success: false, error: result?.error || '无法移除 ZTools 定时任务' }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Re-checks the host list before a local timer fires so deleted/disabled host tasks fall back locally. */
  async function isHostManaged(taskId) {
    if (!api || !handlerRegistered) return false
    await ensureReady()
    if (!managed.has(taskId)) return false
    let entries
    try {
      entries = await api.list()
    } catch {
      return managed.has(taskId)
    }
    const task = metadataRepository.read('tasks').find(item => item.id === taskId)
    const desired = task ? toHostOptions(task) : null
    const entry = Array.isArray(entries) ? entries.find(item => item?.code === taskId) : null
    const valid = Boolean(desired && entry && matchesHostTask(entry, desired))
    if (valid) {
      hostEntries.set(taskId, entry)
      managed.add(taskId)
    } else {
      hostEntries.delete(taskId)
      managed.delete(taskId)
    }
    return valid
  }

  /** Reports host availability and which scheduled Scripty tasks still lack a host schedule. */
  async function getState() {
    if (!api || !handlerRegistered) {
      return { available: false, managedTaskIds: [], unscheduledTaskIds: [] }
    }
    await ensureReady()
    await refreshFromHost()
    const tasks = metadataRepository.read('tasks')
    const scheduled = tasks.filter(task => task.enabled && task.cron)
    return {
      available: true,
      managedTaskIds: scheduled.filter(task => managed.has(task.id)).map(task => task.id),
      unscheduledTaskIds: scheduled.filter(task => !managed.has(task.id)).map(task => task.id)
    }
  }

  /** Requests host registration for every enabled scheduled task that is not yet hosted by ZTools. */
  async function syncPending() {
    if (!api || !handlerRegistered) {
      return { available: false, synced: 0, cancelled: false, failed: 0, state: await getState() }
    }
    await ensureReady()
    await refreshFromHost()
    const tasks = metadataRepository.read('tasks')
    const pending = tasks.filter(task => task.enabled && task.cron && !managed.has(task.id) && toHostOptions(task))
    let synced = 0
    let failed = 0
    let cancelled = false
    for (const task of pending) {
      const result = await syncTask(task)
      if (result.success && result.managed) synced += 1
      else if (result.reason === 'cancelled') {
        cancelled = true
        break
      } else failed += 1
    }
    return {
      available: true,
      synced,
      cancelled,
      failed,
      state: await getState()
    }
  }

  return {
    available: () => Boolean(api && handlerRegistered),
    ensureReady,
    getState,
    isHostManaged,
    refresh,
    removeTask,
    syncPending,
    syncTask
  }
}

module.exports = {
  HOST_DAILY_ONCE_TIME,
  createHostSchedulerBridge,
  getScheduledTasksApi,
  matchesHostTask,
  toHostOptions
}
