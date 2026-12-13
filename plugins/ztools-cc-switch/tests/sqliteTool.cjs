'use strict'

/**
 * 测试用 SQLite 执行器。
 *
 * Windows 没有内置 sqlite3 CLI，而 Rust sidecar 三平台都有原生产物。夹具创建与
 * 断言读取都经这里解析，SQLite 用例才能在 Windows 上真正执行；否则它们会像以前
 * 那样静默 skip，等于这条链路从来没被验证过。
 */

const path = require('node:path')
const { execFile: execFileCallback } = require('node:child_process')
const { promisify } = require('node:util')
const execFile = promisify(execFileCallback)
const { binaryFilename, createSidecarClient } = require('../preload/sidecarClient')

const sidecar = createSidecarClient({
  binaryPath: path.join(__dirname, '..', 'preload', 'bin', binaryFilename()),
  timeoutMs: 15000
})

function cliTool() {
  return {
    engine: 'cli',
    sidecar: null,
    exec: (db, sql) => execFile('sqlite3', [db, sql]).then(() => undefined),
    query: async (db, sql) => JSON.parse((await execFile('sqlite3', ['-readonly', '-json', db, sql])).stdout || '[]')
  }
}

function sidecarTool() {
  return {
    engine: 'sidecar',
    sidecar,
    exec: (db, sql) => sidecar.executeSqliteBatch(db, sql),
    query: (db, sql) => sidecar.querySqlite(db, sql, { maxRows: 5000 })
  }
}

async function resolveSqliteTool() {
  if (sidecar.isAvailable()) return sidecarTool()
  try { await execFile('sqlite3', ['-version']) } catch { return null }
  return cliTool()
}

module.exports = { sidecar, resolveSqliteTool }