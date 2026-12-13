'use strict'

const { fork } = require('node:child_process')
const path = require('node:path')

// Match the sidecar lifecycle. The synchronous database must not run on
// Electron's renderer thread or keep a connection open after a request.
function request(message, timeoutMs) {
  return new Promise((resolve, reject) => {
    const env = { ELECTRON_RUN_AS_NODE: '1' }
    for (const key of ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) {
      if (process.env[key]) env[key] = process.env[key]
    }
    const child = fork(path.join(__dirname, 'sqliteProcess.js'), [], {
      env, execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    })
    let failure
    let response
    function stop(error) {
      failure = error
      child.kill('SIGKILL')
    }
    const timer = setTimeout(() => stop(new Error('内置 SQLite 操作超时，请重新扫描并核对结果')), timeoutMs)
    child.once('error', error => { failure = error })
    child.once('message', value => { response = value })
    // Wait for the connection to close, including on timeout, before a
    // caller checks the live database to reconcile an uncertain result.
    child.once('close', () => {
      clearTimeout(timer)
      if (failure) reject(failure)
      else if (!response) reject(new Error('内置 SQLite 子进程未返回操作结果'))
      else if (!response.ok) reject(new Error(response.error))
      else resolve(response.result)
    })
    child.send(message, error => { if (error) stop(error) })
  })
}

const builtin = {
  engine: 'node:sqlite',
  querySqlite(dbPath, sql, options = {}) {
    const { maxRows = 5000, maxOutputBytes = 16 * 1024 * 1024, timeoutMs = 8000 } = options
    return request({ operation: 'query', dbPath, sql, maxRows, maxOutputBytes }, timeoutMs)
  },
  vacuumSqliteInto(dbPath, destPath) {
    return request({ operation: 'backup', dbPath, destPath }, 20000)
  },
  executeSqliteBatch(dbPath, sql) {
    return request({ operation: 'write', dbPath, sql }, 15000)
  }
}

// Choose by capability before starting. A failed write may have committed
// already, so failures must never trigger a retry on a different backend.
function resolveSqliteBackend({ sidecar, builtinSqlite } = {}) {
  if (sidecar?.isAvailable?.()) return sidecar
  if (builtinSqlite === false) return null
  try {
    const { DatabaseSync, StatementSync } = require('node:sqlite')
    if (DatabaseSync && StatementSync?.prototype.iterate) return builtin
  } catch (error) {
    if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE' && error.code !== 'MODULE_NOT_FOUND') throw error
  }
  return null
}

module.exports = { resolveSqliteBackend }
