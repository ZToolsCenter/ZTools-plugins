'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { resolveSqliteBackend } = require('./sqliteBackend')

function literal(value) {
  const text = String(value)
  if (!text || text.includes('\0')) throw new Error('SQLite 会话引用无效')
  return "'" + text.replace(/'/g, "''") + "'"
}

function sessionTables(providerId, sessionId) {
  const id = literal(sessionId)
  const names = providerId === 'hermes' ? ['sessions', 'messages'] : ['session', 'message', 'part']
  return names.map((name, index) => ({ name, where: (index ? 'session_id' : 'id') + '=' + id }))
}

// Keep all SQLite reads strict. Only the index is allowed to show partial
// results, with a separate list of warnings scoped to that particular scan.
function createSessionSqlite({ sidecar, builtinSqlite, execFile }) {
  let cliUsable = null
  let lastIssues = []
  const backend = () => resolveSqliteBackend({ sidecar, builtinSqlite })

  function health() {
    const driver = backend()
    const engine = driver ? (driver.engine || 'sidecar') : cliUsable === null ? 'unknown' : cliUsable ? 'cli' : 'unavailable'
    return { engine, available: Boolean(driver) || cliUsable, issues: [...lastIssues] }
  }

  async function cli(args, options) {
    try {
      const result = await execFile('sqlite3', args, options)
      cliUsable = true
      return result
    } catch (error) {
      if (error.code === 'ENOENT') {
        cliUsable = false
        throw new Error('Rust sidecar 和内置 SQLite 均不可用，系统也未找到 sqlite3。请检查插件安装后重新扫描。')
      }
      throw error
    }
  }

  async function query(db, sql) {
    try {
      const driver = backend()
      const rows = driver
        ? await driver.querySqlite(db, sql)
        : JSON.parse((await cli(['-readonly', '-json', db, sql], { timeout: 5000, maxBuffer: 12 * 1024 * 1024 })).stdout || '[]')
      if (!Array.isArray(rows)) throw new Error('返回数据格式无效')
      return rows
    } catch (error) {
      throw new Error('无法读取 SQLite 会话：' + error.message)
    }
  }

  async function indexQuery(db, sql, issues, source) {
    try {
      return await query(db, sql)
    } catch (error) {
      if (!issues) throw error
      issues.push(source + ' · ' + error.message)
      return []
    }
  }

  async function write(db, sql, options = { timeout: 15000 }) {
    const driver = backend()
    if (driver) return driver.executeSqliteBatch(db, sql)
    return cli([db, sql], options)
  }

  async function backup(db, target) {
    await fs.mkdir(path.dirname(target), { recursive: true })
    const driver = backend()
    if (driver) return driver.vacuumSqliteInto(db, target)
    return cli([db, 'VACUUM INTO ' + literal(target)], { timeout: 15000 })
  }

  // The existing VACUUM backup is the snapshot. Only counts cross the JSON
  // bridge. The actual values, including BLOBs and int64s, stay in SQLite.
  async function snapshot(providerId, sessionId, db, backupPath) {
    await backup(db, backupPath)
    try {
      const counts = []
      for (const { name, where } of sessionTables(providerId, sessionId)) {
        const rows = await query(backupPath, `SELECT count(*) AS n FROM "${name}" WHERE ${where};`)
        if (rows.length !== 1 || !Number.isSafeInteger(rows[0]?.n) || rows[0].n < 0) {
          throw new Error('SQLite 会话快照不完整')
        }
        counts.push(rows[0].n)
      }
      if (counts[0] !== 1) throw new Error('SQLite 会话已不存在或会话 ID 不唯一')
      return { db, backupPath, format: 'backup-v1', counts }
    } catch (error) {
      await fs.rm(backupPath, { force: true }).catch(() => {})
      throw error
    }
  }

  // If the worker disappears after COMMIT, its error cannot tell us whether
  // the delete happened. Only discard the recovery entry after a positive read.
  async function sessionExists({ providerId, sessionId, sqliteRestore }) {
    const [{ name, where }] = sessionTables(providerId, sessionId)
    const rows = await query(sqliteRestore.db, 'SELECT 1 AS present FROM "' + name + '" WHERE ' + where + ' LIMIT 1')
    return rows[0]?.present === 1
  }

  // Validate inside the same write transaction. Abort before deleting if
  // another app changed even one child row between VACUUM and BEGIN IMMEDIATE.
  async function apply(manifest, restoring) {
    const { providerId, sessionId, sqliteRestore } = manifest
    const { db, backupPath, counts } = sqliteRestore
    const tables = sessionTables(providerId, sessionId)
    if (!Array.isArray(counts) || counts.length !== tables.length || counts[0] !== 1 ||
        counts.some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error('SQLite 会话快照不完整')
    if (!(await fs.lstat(backupPath)).isFile()) throw new Error('SQLite 会话备份文件无效')
    const sql = [
      'ATTACH DATABASE ' + literal(backupPath) + ' AS snapshot;',
      'BEGIN IMMEDIATE;',
      'CREATE TEMP TABLE session_guard(ok INTEGER NOT NULL CONSTRAINT session_unchanged CHECK(ok=1));'
    ]
    const check = condition => sql.push('INSERT INTO session_guard VALUES (' + condition + ');')
    for (const [index, { name, where }] of tables.entries()) {
      const live = `FROM main."${name}" WHERE ${where}`
      const saved = `FROM snapshot."${name}" WHERE ${where}`
      // A column reorder must not turn SELECT * into a positional mismatch.
      check(`(SELECT sql FROM main.sqlite_master WHERE name='${name}' AND type='table') =
             (SELECT sql FROM snapshot.sqlite_master WHERE name='${name}' AND type='table')`)
      check(`(SELECT count(*) ${saved}) = ${counts[index]}`)
      check(`(SELECT count(*) ${live}) = ${restoring ? 0 : counts[index]}`)
      if (!restoring) {
        check(`NOT EXISTS(SELECT * ${live} EXCEPT SELECT * ${saved})`)
        check(`NOT EXISTS(SELECT * ${saved} EXCEPT SELECT * ${live})`)
      }
    }
    if (restoring) {
      for (const { name, where } of tables) {
        sql.push(`INSERT INTO main."${name}" SELECT * FROM snapshot."${name}" WHERE ${where};`)
      }
    } else {
      for (const { name, where } of tables.reverse()) sql.push(`DELETE FROM main."${name}" WHERE ${where};`)
    }
    sql.push('COMMIT;')
    try {
      await write(db, sql.join('\n'))
    } catch (error) {
      if (/session_unchanged|session_guard\.ok/.test(error.message)) {
        throw new Error('SQLite 会话或表结构已变更，操作已取消。请重新扫描后重试。')
      }
      throw error
    }
  }

  return { query, indexQuery, health, recordIssues(issues) { lastIssues = [...issues] }, write, backup, snapshot, apply, sessionExists }
}

module.exports = { createSessionSqlite }
