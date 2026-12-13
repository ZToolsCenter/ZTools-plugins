'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createSessionManager } = require('../preload/sessionManager')
const { createUsageImportManager } = require('../preload/usageImportManager')

let DatabaseSync
try {
  const sqlite = require('node:sqlite')
  if (sqlite.StatementSync?.prototype.iterate) DatabaseSync = sqlite.DatabaseSync
} catch (error) {
  if (!['ERR_UNKNOWN_BUILTIN_MODULE', 'MODULE_NOT_FOUND'].includes(error.code)) throw error
}
const native = { skip: DatabaseSync ? false : '当前 Node 未启用 node:sqlite' }
const missingRust = { isAvailable: () => false }

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cc-switch WAL '测试-"))
  const db = path.join(root, 'xdg', 'opencode', 'opencode.db')
  let connection
  let cliCalls = 0
  t.after(async () => {
    connection?.close()
    await fs.rm(root, { recursive: true, force: true })
    assert.equal(cliCalls, 0, 'the sqlite3 CLI must never be invoked')
  })
  await fs.mkdir(path.dirname(db), { recursive: true })
  connection = new DatabaseSync(db)
  connection.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    CREATE TABLE session(id TEXT PRIMARY KEY,title TEXT,directory TEXT,time_created INTEGER,time_updated INTEGER);
    CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT);
    CREATE TABLE part(message_id TEXT,session_id TEXT,time_created INTEGER,data TEXT,payload BLOB);
    PRAGMA wal_checkpoint(TRUNCATE);
    INSERT INTO session VALUES('ses_wal','仅在 WAL','/demo',1,2);
    INSERT INTO message VALUES('msg_wal','ses_wal',1,'{"role":"user"}');
    INSERT INTO part VALUES('msg_wal','ses_wal',1,'{"type":"text","text":"测试消息"}',x'00ff03');
  `)
  // Leave the writer open so closing the final connection cannot checkpoint
  // the fixture before the manager reads it from a separate process.
  assert.ok((await fs.stat(db + '-wal')).size > 32)
  const options = {
    sidecar: missingRust, homeDir: root, dataDir: path.join(root, 'data'),
    xdgDataHome: path.join(root, 'xdg'), hermesHome: path.join(root, 'hermes'),
    codexHome: path.join(root, 'codex'), codexSqliteHome: path.join(root, 'codex-db'),
    execFile: async () => { cliCalls++; throw new Error('sqlite3 CLI unavailable') }
  }
  return { connection, db, options, args: ['opencode', 'ses_wal', 'sqlite:' + db + ':ses_wal'] }
}

test('a working Rust sidecar wins and opting out on an older host selects the CLI path', () => {
  const { resolveSqliteBackend } = require('../preload/sqliteBackend')
  const rust = { isAvailable: () => true }
  assert.equal(resolveSqliteBackend({ sidecar: rust }), rust)
  assert.equal(resolveSqliteBackend({ sidecar: missingRust, builtinSqlite: false }), null)
  if (!DatabaseSync) assert.equal(resolveSqliteBackend({ sidecar: missingRust }), null)
})

test('without a Rust binary or CLI, live WAL sessions, backups and BLOBs round-trip', native, async t => {
  const { options, args, connection } = await fixture(t)
  const manager = createSessionManager(options)
  const { sessions, issues } = await manager.listSessions(true)
  assert.deepEqual(issues, [])
  assert.equal(manager.getSqliteHealth().engine, 'node:sqlite')
  assert.equal(manager.getSqliteHealth().available, true)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].title, '仅在 WAL')
  const messages = await manager.getSessionMessages(args[0], args[2])
  assert.deepEqual(messages.map(({ role, content }) => [role, content]), [['user', '测试消息']])
  const deleted = await manager.deleteSession(...args)
  assert.equal(deleted.recoverable, true)
  assert.equal(connection.prepare('SELECT count(*) AS n FROM part').get().n, 0)
  const backup = new DatabaseSync(deleted.backupPath, { readOnly: true })
  try {
    assert.equal(backup.prepare('SELECT hex(payload) AS data FROM part').get().data, '00FF03')
  } finally { backup.close() }
  connection.exec("INSERT INTO session VALUES('ses_later','New','/demo',3,4)")
  await manager.restoreTrash(deleted.trashId)
  assert.equal(connection.prepare('SELECT count(*) AS n FROM session').get().n, 2)
  assert.equal(connection.prepare("SELECT count(*) AS n FROM part WHERE typeof(payload)='blob' AND hex(payload)='00FF03'").get().n, 1)
  assert.deepEqual(await manager.listTrash(), [])
})

test('a failed statement halfway through deletion rolls back and does not fall through to CLI', native, async t => {
  const { options, args, connection } = await fixture(t)
  connection.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON message BEGIN SELECT RAISE(ABORT, 'stop-delete'); END;")
  const manager = createSessionManager(options)
  await assert.rejects(manager.deleteSession(...args), /stop-delete/)
  for (const table of ['session', 'message', 'part']) {
    assert.equal(connection.prepare('SELECT count(*) AS n FROM ' + table).get().n, 1)
  }
  assert.deepEqual(await manager.listTrash(), [])
})

test('an error after starting a Rust batch is never replayed through another backend', native, async t => {
  const { options, args, connection } = await fixture(t)
  let writes = 0
  const sidecar = {
    isAvailable: () => true,
    querySqlite(file, sql) {
      const reader = new DatabaseSync(file, { readOnly: true })
      try { return reader.prepare(sql).all() } finally { reader.close() }
    },
    vacuumSqliteInto(_, target) { connection.prepare('VACUUM INTO ?').run(target) },
    executeSqliteBatch() {
      writes++
      connection.exec("UPDATE session SET title='confirmed write' WHERE id='ses_wal'")
      throw new Error('Rust response lost')
    }
  }
  const manager = createSessionManager({ ...options, sidecar })
  await assert.rejects(manager.deleteSession(...args), /Rust response lost/)
  assert.equal(writes, 1)
  assert.equal(connection.prepare('SELECT title FROM session').get().title, 'confirmed write')
})

test('the built-in backend respects read-only mode, row and byte budgets, and yields the event loop', native, async t => {
  const { options, db, connection } = await fixture(t)
  const backend = require('../preload/sqliteBackend').resolveSqliteBackend(options)
  assert.equal(backend.engine, 'node:sqlite')
  await assert.rejects(backend.querySqlite(db, 'DELETE FROM part RETURNING message_id'))
  assert.equal(connection.prepare('SELECT count(*) AS n FROM part').get().n, 1)
  await assert.rejects(backend.querySqlite(db, 'SELECT 1 AS n UNION ALL SELECT 2', { maxRows: 1 }))
  await assert.rejects(backend.querySqlite(db, 'SELECT hex(zeroblob(512)) AS chunk', { maxOutputBytes: 128 }))
  let ticked = false
  setImmediate(() => { ticked = true })
  const rows = await backend.querySqlite(db, `
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<100000)
    SELECT max(n) AS n FROM seq`)
  assert.equal(rows[0].n, 100000)
  assert.equal(ticked, true, 'the synchronous SQLite call must run off the renderer thread')
})

test('without either executable, usage import reads multiple ordered WAL pages without duplication', native, async t => {
  const { options, connection } = await fixture(t)
  connection.exec(`
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<2001)
    INSERT INTO message SELECT printf('m%04d', n),'ses_wal',42,
      '{"role":"assistant","modelID":"test","time":{"created":1,"completed":3},"tokens":{"input":7,"output":2}}'
      FROM seq ORDER BY n DESC;`)
  const ids = []
  const activityStore = {
    async importMany(entries) {
      for (const entry of entries) ids.push(entry.id)
      return { imported: entries.length }
    }
  }
  const manager = createUsageImportManager({ ...options, activityStore })
  const first = await manager.sync()
  assert.deepEqual(first.errors, [])
  assert.equal(first.imported, 2001)
  assert.deepEqual(ids, Array.from({ length: 2001 }, (_, i) => 'opencode_session:m' + String(i + 1).padStart(4, '0')))
  assert.equal((await manager.sync()).imported, 0)
})

test('a timed-out reader releases the WAL and the next request uses a fresh connection', native, async t => {
  const { options, db, connection } = await fixture(t)
  const backend = require('../preload/sqliteBackend').resolveSqliteBackend(options)
  await assert.rejects(backend.querySqlite(db, `
    WITH RECURSIVE seq(n) AS (SELECT count(*) FROM session UNION ALL SELECT n+1 FROM seq WHERE n<100000000)
    SELECT max(n) FROM seq`, { timeoutMs: 100 }), /超时/)
  connection.exec("PRAGMA busy_timeout=3000; UPDATE session SET title='after timeout';")
  assert.equal(connection.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0)
  const rows = await backend.querySqlite(db, 'SELECT title FROM session')
  assert.deepEqual(rows, [{ title: 'after timeout' }])
})

test('backup rejects missing sources and never overwrites an existing destination', native, async t => {
  const { options, db } = await fixture(t)
  const backend = require('../preload/sqliteBackend').resolveSqliteBackend(options)
  const missing = db + '.missing'
  const dest = db + '.backup'
  await assert.rejects(backend.vacuumSqliteInto(missing, dest), /ENOENT|不存在|无效/)
  await assert.rejects(fs.stat(missing), { code: 'ENOENT' })
  await assert.rejects(fs.stat(dest), { code: 'ENOENT' })
  await fs.writeFile(dest, 'keep this file')
  await assert.rejects(backend.vacuumSqliteInto(db, dest), /目标已存在/)
  assert.equal(await fs.readFile(dest, 'utf8'), 'keep this file')
})

test('a lost response after a committed delete leaves the original backup restorable without replay', native, async t => {
  const { options, args, connection } = await fixture(t)
  const builtin = require('../preload/sqliteBackend').resolveSqliteBackend(options)
  let deleteAttempts = 0
  const sidecar = {
    ...builtin,
    isAvailable: () => true,
    async executeSqliteBatch(file, sql) {
      if (!/DELETE FROM/i.test(sql)) return builtin.executeSqliteBatch(file, sql)
      deleteAttempts++
      await builtin.executeSqliteBatch(file, sql)
      throw new Error('lost response after commit')
    }
  }
  const manager = createSessionManager({ ...options, sidecar })
  await assert.rejects(manager.deleteSession(...args), /lost response after commit/)
  assert.equal(deleteAttempts, 1)
  for (const name of ['session', 'message', 'part']) {
    assert.equal(connection.prepare('SELECT count(*) AS n FROM ' + name).get().n, 0)
  }
  // Reopen the manager so this depends on the persisted trash entry.
  const reopened = createSessionManager(options)
  const trash = await reopened.listTrash()
  assert.deepEqual(trash.map(item => item.sessionId), ['ses_wal'])
  await reopened.restoreTrash(trash[0].trashId)
  assert.equal(connection.prepare('SELECT title FROM session').get().title, '仅在 WAL')
  const messages = await reopened.getSessionMessages(args[0], args[2])
  assert.deepEqual(messages.map(item => item.content), ['测试消息'])
  assert.equal(connection.prepare("SELECT count(*) AS n FROM part WHERE typeof(payload)='blob' AND hex(payload)='00FF03'").get().n, 1)
  assert.deepEqual(await reopened.listTrash(), [])
})

test('a manual sync sees WAL-only usage changes and skips an unchanged database', native, async t => {
  const { options, db, connection } = await fixture(t)
  const insert = connection.prepare('INSERT INTO message VALUES(?, ?, ?, ?)')
  const message = JSON.stringify({ role: 'assistant', modelID: 'test', time: { created: 1, completed: 2 }, tokens: { input: 3, output: 4 } })
  const ids = new Set()
  const activityStore = {
    async importMany(items) {
      const before = ids.size
      for (const item of items) ids.add(item.id)
      return { imported: ids.size - before }
    }
  }
  const manager = createUsageImportManager({ ...options, activityStore })
  insert.run('first', 'ses_wal', 1, message)
  assert.equal((await manager.sync()).imported, 1)
  const before = await fs.stat(db)
  const wal = await fs.stat(db + '-wal')
  insert.run('second', 'ses_wal', 2, message)
  const after = await fs.stat(db)
  assert.equal(after.size, before.size)
  assert.equal(after.mtimeMs, before.mtimeMs)
  assert.ok((await fs.stat(db + '-wal')).size > wal.size)
  const second = await manager.sync()
  assert.deepEqual(second.errors, [])
  assert.equal(second.imported, 1)
  assert.deepEqual([...ids], ['opencode_session:first', 'opencode_session:second'])
  const unchanged = await manager.sync()
  assert.deepEqual(unchanged.errors, [])
  assert.equal(unchanged.filesChanged, 0)
  assert.equal(unchanged.recordsParsed, 0)
})
