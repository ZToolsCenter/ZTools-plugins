'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')

function query(db, { sql, maxRows, maxOutputBytes }) {
  const statement = db.prepare(sql)
  statement.setReadBigInts(true)
  const rows = []
  let bytes = 2
  for (const row of statement.iterate()) {
    if (rows.length >= maxRows) throw new Error('SQLite 结果超过 ' + maxRows + ' 行上限')
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === 'bigint') {
        row[key] = Number.isSafeInteger(Number(value)) ? Number(value) : String(value)
      } else if (value instanceof Uint8Array) {
        row[key] = "x'" + Buffer.from(value).toString('hex') + "'"
      }
    }
    bytes += Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0)
    if (bytes > maxOutputBytes) throw new Error('SQLite 查询结果过大')
    rows.push(row)
  }
  return rows
}

function execute(message) {
  const { operation, dbPath, destPath, sql } = message
  if (!path.isAbsolute(dbPath)) throw new Error('SQLite 数据库需要绝对路径')
  if (operation === 'backup') {
    if (!path.isAbsolute(destPath)) throw new Error('SQLite 备份需要绝对路径')
    if (!fs.statSync(dbPath).isFile()) throw new Error('SQLite 源文件无效')
    if (fs.existsSync(destPath)) throw new Error('SQLite 备份目标已存在')
  }
  const db = new DatabaseSync(dbPath, {
    readOnly: operation === 'query',
    // Match SQLite CLI defaults. The session transaction handles its own
    // child rows and must not cascade deletes into unrelated tables.
    enableForeignKeyConstraints: false
  })
  try {
    db.exec(operation === 'query' ? 'PRAGMA busy_timeout=5000' : 'PRAGMA busy_timeout=10000')
    if (operation === 'query') return query(db, message)
    if (operation === 'backup') {
      db.prepare('VACUUM INTO ?').run(destPath)
      return { backupPath: destPath }
    }
    if (operation !== 'write') throw new Error('不支持的 SQLite 操作')
    db.exec(sql)
    return { lastChanges: db.prepare('SELECT changes() AS n').get().n }
  } finally {
    db.close()
  }
}

if (require.main === module && process.send) {
  process.once('message', message => {
    let response
    try {
      response = { ok: true, result: execute(message) }
    } catch (error) {
      response = { ok: false, error: error.message }
    }
    process.send(response, () => process.disconnect())
  })
}
