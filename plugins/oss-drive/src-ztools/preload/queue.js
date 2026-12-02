'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const mime = require('mime-types')
const { S3FileClient } = require('./s3-file-client')
const { storageTarget } = require('./profiles')

const HISTORY_KEY = 'oss-drive.history.v1'
const MAX_TASKS = 100
const MAX_HISTORY = 200
const MAX_BYTES = 5 * 1024 ** 4
const PARALLEL_FILES = 2

function makeKey(prefix, name, id) {
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '/')
  // Keep object names URL-safe without losing Unicode or spaces.
  const filename = name.replace(/[\\\x00-\x1f\x7f]/g, '_')
  return [prefix, date, id.slice(0, 12) + '-' + filename].filter(Boolean).join('/')
}

function createQueue(storage, profiles) {
  const tasks = new Map()
  const deleting = new Set()
  const deletedRemotely = new Set()
  let running = 0
  let revision = 0

  function history() {
    const items = storage.getItem(HISTORY_KEY)
    return Array.isArray(items) ? items.filter(item => item && typeof item.key === 'string') : []
  }

  function snapshot() {
    return { revision, tasks: Array.from(tasks.values(), ({ path, controller, target, ...task }) => task) }
  }

  async function add(paths) {
    if (!Array.isArray(paths)) return { added: 0, errors: ['未收到有效的文件路径'] }
    const errors = []
    let added = 0
    if (paths.length > 50) errors.push('一次最多选择 50 个文件')
    for (const value of new Set(paths.slice(0, 50))) {
      try {
        if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('收到无效的文件路径')
        const filepath = path.normalize(value)
        const name = path.basename(filepath)
        if (Array.from(tasks.values()).some(task => task.path === filepath && task.status === 'staged')) continue
        const stat = await fs.stat(filepath).catch(() => null)
        if (!stat?.isFile()) throw new Error(name + ' 不是可读取的普通文件')
        if (stat.size > MAX_BYTES) throw new Error(name + ' 超过 5 TiB')
        if (tasks.size >= MAX_TASKS) {
          errors.push('队列最多保留 100 个任务，请先清理已结束的任务')
          break
        }
        const id = randomUUID()
        tasks.set(id, {
          id, name, size: stat.size, mtime: stat.mtimeMs, path: filepath, loaded: 0,
          contentType: mime.lookup(name) || 'application/octet-stream', status: 'staged',
        })
        added += 1
      } catch (error) {
        errors.push(error.message)
      }
    }
    return { added, errors }
  }

  function schedule() {
    for (const task of tasks.values()) {
      if (running >= PARALLEL_FILES) return
      if (task.status === 'waiting') {
        running += 1
        task.status = 'uploading'
        task.controller = new AbortController()
        void run(task).finally(() => {
          delete task.controller
          running -= 1
          schedule()
        })
      }
    }
  }

  async function run(task) {
    let client
    const signal = task.controller.signal
    try {
      const stat = await fs.stat(task.path).catch(() => null)
      if (!stat?.isFile() || stat.size !== task.size || stat.mtimeMs !== task.mtime) {
        throw new Error('源文件已移动或修改，请重新添加')
      }
      signal.throwIfAborted()
      const { profile, credentials } = profiles.get(task.profileId, task.target)
      client = new S3FileClient(profile, credentials)
      await client.upload(task, signal, loaded => {
        if (Number.isFinite(loaded)) task.loaded = Math.max(task.loaded, Math.min(task.size, loaded))
      })
      const item = {
        id: task.id, name: task.name, size: task.size, key: task.key, profileId: task.profileId,
        profileName: profile.name, target: task.target, completedAt: Date.now(),
      }
      task.loaded = task.size
      task.status = 'done'
      try {
        storage.setItem(HISTORY_KEY, [item, ...history().filter(record => record.id !== item.id)].slice(0, MAX_HISTORY))
        revision += 1
      } catch {
        task.error = '文件已上传，保存历史失败。请先复制链接。'
      }
    } catch (error) {
      task.status = signal.aborted ? 'cancelled' : 'failed'
      task.error = signal.aborted ? '' : error.message
    } finally {
      client?.close()
    }
  }

  function start(profileId) {
    const { profile } = profiles.get(profileId)
    for (const task of tasks.values()) {
      if (task.status !== 'staged') continue
      task.profileId = profile.id
      task.profileName = profile.name
      task.target = storageTarget(profile)
      task.key = makeKey(profile.prefix, task.name, task.id)
      task.status = 'waiting'
    }
    schedule()
  }

  function cancel(id) {
    const task = tasks.get(id)
    if (task?.status === 'waiting') task.status = 'cancelled'
    if (task?.status === 'uploading') {
      task.status = 'cancelling'
      task.controller.abort()
    }
  }

  function retry(id) {
    const task = tasks.get(id)
    if (!task || !['cancelled', 'failed'].includes(task.status)) return
    profiles.get(task.profileId, task.target)
    task.loaded = 0
    task.error = ''
    task.status = 'waiting'
    schedule()
  }

  function remove(id) {
    const task = tasks.get(id)
    if (task && ['staged', 'done', 'failed', 'cancelled'].includes(task.status)) tasks.delete(id)
  }

  function clearFinished() {
    for (const task of tasks.values()) {
      if (['done', 'failed', 'cancelled'].includes(task.status)) tasks.delete(task.id)
    }
  }

  function cancelOutstanding() {
    for (const task of tasks.values()) cancel(task.id)
  }

  async function link(id, kind) {
    if (deleting.has(id) || deletedRemotely.has(id)) throw new Error('此文件正在删除或已删除')
    const task = tasks.get(id)
    const item = task?.status === 'done' ? task : history().find(record => record.id === id)
    if (!item) throw new Error('此文件尚未上传成功')
    if (kind === 'key') return item.key
    if (kind !== 'signed' && kind !== 'public') throw new Error('链接类型无效')
    const { profile, credentials } = profiles.get(item.profileId, item.target)
    const client = new S3FileClient(profile, credentials)
    try {
      return kind === 'public' ? client.publicLink(item.key) : await client.signedLink(item.key)
    } finally {
      client.close()
    }
  }

  async function deleteRemote(id) {
    const item = history().find(record => record.id === id)
    if (!item) throw new Error('未找到此上传记录')
    if (!item.profileId || typeof item.target !== 'string' || !item.target || !item.key) {
      throw new Error('此记录缺少原始存储位置，无法删除远端文件')
    }
    if (deleting.has(id)) throw new Error('此文件正在删除')
    deleting.add(id)
    let client
    try {
      if (!deletedRemotely.has(id)) {
        const { profile, credentials } = profiles.get(item.profileId, item.target)
        client = new S3FileClient(profile, credentials)
        await client.deleteObject(item.key)
        deletedRemotely.add(id)
        tasks.delete(id)
      }
      try {
        storage.setItem(HISTORY_KEY, history().filter(record => record.id !== id))
      } catch {
        throw new Error('远端文件已删除，但历史保存失败，请重试')
      }
      deletedRemotely.delete(id)
      revision += 1
    } finally {
      deleting.delete(id)
      client?.close()
    }
  }

  return { add, start, cancel, retry, remove, clearFinished, cancelOutstanding, link, history, snapshot, deleteRemote }
}

module.exports = { createQueue }
