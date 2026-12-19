'use strict'
/**
 * 解压清理日志（按任务记录「本次可能创建」的文件与目录）。
 *
 * 解决的问题：
 *   - 取消 / 失败时只清理「本次自动创建的目标目录」不够：解压到已有目录时，
 *     已经写进去的文件会残留，用户再次解压就会看到一堆半成品；
 *   - 又不能把目标目录整个删掉，更不能删用户原本就有的文件。
 *
 * 做法：
 *   1. 解压开始前，引擎把「解压前不存在」的条目写进
 *      %LOCALAPPDATA%\convenient-decompression\jobs\<jobId>.json；
 *   2. 取消或失败时，services.js 读这份记录：先删本次产生的文件，
 *      再删本次新建的目录（这些目录里只会有本次产生的条目）；
 *   3. 解压成功时删除记录文件，正常流程不产生额外清理。
 *
 * 注意：记录的是「计划写入」的条目，取消时条目可能还没开始写，
 * 删除不存在的路径是无害的；界面选择「保留已解压文件」时完全不读记录。
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

/** 记录保留时长：进程被强杀时可能留下孤儿记录，超过一天的在下次写入时顺手清掉 */
const STALE_MS = 24 * 60 * 60 * 1000

function jobsDir() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(local, 'convenient-decompression', 'jobs')
}

function journalPath(jobId) {
  return path.join(jobsDir(), `${jobId}.json`)
}

/** 相对路径是否安全（拒绝 ../ 与盘符，防止清理时越出目标目录） */
function isSafeRel(rel) {
  if (!rel) return false
  if (/^[a-zA-Z]:/.test(rel) || rel.startsWith('/')) return false
  return !rel.split('/').some((part) => part === '..')
}

/** 把相对路径拼到目标目录下，并确认没有越界 */
function joinInside(root, rel) {
  if (!isSafeRel(rel)) return ''
  const target = path.resolve(root, rel)
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  return target === root || !target.startsWith(prefix) ? '' : target
}

/** 规划某一相对路径的各级父目录（不含自身） */
function ancestorsOf(relPath) {
  const parts = String(relPath).replace(/\\/g, '/').split('/').filter(Boolean)
  const list = []
  for (let index = 1; index < parts.length; index++) list.push(parts.slice(0, index).join('/'))
  return list
}

/** 清理一天前的孤儿记录（父进程被强杀时留下的），尽力而为，不影响本次任务 */
function pruneStale() {
  let names = []
  try {
    names = fs.readdirSync(jobsDir())
  } catch {
    return
  }
  const now = Date.now()
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const full = path.join(jobsDir(), name)
    try {
      if (now - fs.statSync(full).mtimeMs > STALE_MS) fs.rmSync(full, { force: true })
    } catch {
      // 单个文件清理失败不影响后续
    }
  }
}

/**
 * 写入本次解压的计划清理清单。
 * @param {number} jobId 任务号（负数是列表任务，不记录）
 * @param {string} targetDir 解压目标目录
 * @param {Array<{path:string,isFolder:boolean}>} entries 参与本次解压的条目（相对压缩包根）
 * @returns {{targetDir:string,files:string[],dirs:string[]}|null}
 */
function writePlan(jobId, targetDir, entries) {
  if (!jobId || jobId < 0 || !targetDir) return null
  const root = path.resolve(targetDir)
  const files = []
  const dirs = []
  const dirSeen = new Set()
  const fileSeen = new Set()
  const existsCache = new Map()

  /** 解压前是否已存在（按目录 / 文件分别判断） */
  const existsBefore = (rel, wantDir) => {
    const key = `${wantDir ? 'd' : 'f'}:${rel}`
    if (existsCache.has(key)) return existsCache.get(key)
    let exists = false
    try {
      const stat = fs.statSync(path.join(root, rel))
      exists = wantDir ? stat.isDirectory() : true
    } catch {
      exists = false
    }
    existsCache.set(key, exists)
    return exists
  }

  for (const entry of entries || []) {
    const rel = String((entry && entry.path) || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '')
    if (!rel) continue
    // 越界路径（../ 或盘符）不进入清理记录，避免取消时删到目标目录之外
    if (!isSafeRel(rel)) continue

    for (const ancestor of ancestorsOf(rel)) {
      if (!dirSeen.has(ancestor) && !existsBefore(ancestor, true)) dirSeen.add(ancestor)
    }

    if (entry.isFolder) {
      if (!dirSeen.has(rel) && !existsBefore(rel, true)) dirSeen.add(rel)
      continue
    }

    if (fileSeen.has(rel)) continue
    fileSeen.add(rel)
    if (!existsBefore(rel, false)) files.push(rel)
  }

  // 目录深度倒序：清理时先删子目录，父目录才有机会被整体移除
  dirs.push(...dirSeen)
  dirs.sort((a, b) => b.split('/').length - a.split('/').length)

  const plan = { targetDir: root, createdAt: Date.now(), files, dirs }
  try {
    fs.mkdirSync(jobsDir(), { recursive: true })
    fs.writeFileSync(journalPath(jobId), JSON.stringify(plan), 'utf8')
  } catch {
    // 记录失败时返回 null，调用方退回「整目录删除」的兜底逻辑
    return null
  }
  pruneStale()
  return plan
}

function readPlan(jobId) {
  try {
    return JSON.parse(fs.readFileSync(journalPath(jobId), 'utf8'))
  } catch {
    return null
  }
}

/** 解压成功时删除记录，正常流程不留垃圾文件 */
function clear(jobId) {
  if (!jobId) return
  try {
    fs.rmSync(journalPath(jobId), { force: true })
  } catch {
    // 记录文件被占用时忽略，下次写入会清理过期记录
  }
}

/**
 * 按记录清理本次解压产生的条目。
 * 先删文件再删目录：目录都是「解压前不存在」的，可以整体移除，不会碰到用户原有内容。
 * @returns {{files:number,dirs:number}|null} null 表示没有记录（任务还没开始写盘）
 */
function cleanup(jobId, targetDir) {
  const plan = readPlan(jobId)
  clear(jobId)
  if (!plan) return null
  const root = path.resolve(plan.targetDir || targetDir || '')
  if (!root) return null

  let removedFiles = 0
  for (const rel of Array.isArray(plan.files) ? plan.files : []) {
    try {
      const target = joinInside(root, rel)
      if (!target || !fs.existsSync(target)) continue
      fs.rmSync(target, { force: true })
      removedFiles += 1
    } catch {
      // 文件被占用时跳过，不阻断其余清理
    }
  }

  let removedDirs = 0
  for (const rel of Array.isArray(plan.dirs) ? plan.dirs : []) {
    try {
      const target = joinInside(root, rel)
      if (!target || !fs.existsSync(target)) continue
      fs.rmSync(target, { recursive: true, force: true })
      removedDirs += 1
    } catch {
      // 目录被占用时跳过
    }
  }
  return { files: removedFiles, dirs: removedDirs }
}

module.exports = { writePlan, readPlan, clear, cleanup, jobsDir, journalPath }
