'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createSessionManager } = require('../preload/sessionManager')
const { resolveSqliteTool } = require('./sqliteTool.cjs')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-switch-trash-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const db = path.join(root, 'xdg', 'opencode', 'opencode.db')
  await fs.mkdir(path.dirname(db), { recursive: true })
  const options = {
    homeDir: root, dataDir: path.join(root, 'data'), xdgDataHome: path.join(root, 'xdg'),
    codexHome: path.join(root, 'codex'), codexSqliteHome: root, hermesHome: path.join(root, 'hermes')
  }
  const sqlite = await resolveSqliteTool()
  if (!sqlite) { t.skip('需要 sidecar 或 sqlite3'); return }
  await sqlite.exec(db, `
    CREATE TABLE session(id TEXT PRIMARY KEY,title TEXT,directory TEXT,time_created INTEGER,time_updated INTEGER);
    CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT);
    CREATE TABLE part(message_id TEXT,session_id TEXT,time_created INTEGER,data TEXT,payload BLOB);
    INSERT INTO session VALUES('ses_a','Demo','/tmp',1,2);
    INSERT INTO message VALUES('m1','ses_a',1,'{}');
    INSERT INTO part VALUES('m1','ses_a',1,'text',x'00ff03');
  `)
  return { db, sqlite, options, args: ['opencode', 'ses_a', 'sqlite:' + db + ':ses_a'] }
}

test('a failed child-table read never deletes the parent or reports a recoverable snapshot', async t => {
  const f = await fixture(t)
  if (!f) return
  const { sqlite, db, options, args } = f
  const sidecar = {
    isAvailable: () => true,
    querySqlite: (file, sql) => {
      if (/FROM\s+"?part"?\s/i.test(sql)) throw new Error('模拟子表读取失败')
      return sqlite.query(file, sql)
    },
    vacuumSqliteInto: (file, target) => sqlite.exec(file, "VACUUM INTO '" + target.replace(/'/g, "''") + "'"),
    executeSqliteBatch: sqlite.exec
  }
  const manager = createSessionManager({ ...options, sidecar })
  await assert.rejects(manager.deleteSession(...args), /模拟子表读取失败/)
  assert.deepEqual(await sqlite.query(db, 'SELECT count(*) AS n FROM session'), [{ n: 1 }])
  assert.deepEqual(await sqlite.query(db, 'SELECT count(*) AS n FROM part'), [{ n: 1 }])
  assert.deepEqual(await manager.listTrash(), [])
})

test('5001 parts and their binary values survive deletion and restore, keeping unrelated new rows', async t => {
  const f = await fixture(t)
  if (!f) return
  const { sqlite, db, options, args } = f
  await sqlite.exec(db, `
    WITH RECURSIVE seq(n) AS (VALUES(2) UNION ALL SELECT n+1 FROM seq WHERE n<5001)
    INSERT INTO part SELECT 'm1','ses_a',n,'text',x'00ff03' FROM seq;`)
  const manager = createSessionManager({ ...options, sidecar: sqlite.sidecar })
  const deleted = await manager.deleteSession(...args)
  assert.deepEqual(await sqlite.query(db, 'SELECT count(*) AS n FROM part'), [{ n: 0 }])
  await sqlite.exec(db, "INSERT INTO session VALUES('ses_b','New','/tmp',1,2)")
  await manager.restoreTrash(deleted.trashId)
  assert.deepEqual(await sqlite.query(db, 'SELECT count(*) AS n FROM session'), [{ n: 2 }])
  assert.deepEqual(await sqlite.query(db, "SELECT count(*) AS n FROM part WHERE typeof(payload)='blob' AND hex(payload)='00FF03'"), [{ n: 5001 }])
})

test('a missing CLI is visible in this scan only, alongside readable file results', async t => {
  const f = await fixture(t)
  if (!f) return
  const { sqlite, options } = f
  const project = path.join(options.homeDir, '.claude/projects/demo')
  await fs.mkdir(project, { recursive: true })
  await fs.writeFile(path.join(project, 'demo.jsonl'), JSON.stringify({ sessionId: 'demo', type: 'user', message: { role: 'user', content: 'Demo' } }))
  let unavailable = true
  const manager = createSessionManager({
    ...options, builtinSqlite: false,
    execFile: async (_, args) => {
      if (unavailable) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return { stdout: JSON.stringify(await sqlite.query(args[2], args[3])) }
    }
  })
  const scan = await manager.listSessions(true)
  assert.match(scan.issues.join(' '), /OpenCode.*sqlite3/)
  assert.deepEqual(scan.sessions.map(s => s.sessionId), ['demo'])
  unavailable = false
  assert.deepEqual((await manager.listSessions(true)).issues, [])
  assert.deepEqual(manager.getSqliteHealth().issues, [])
  assert.equal((await manager.listSessions()).length, 2)
})

test('a transcript query error is distinct from a session with no text', async t => {
  const f = await fixture(t)
  if (!f) return
  const { sqlite, options, args } = f
  const manager = createSessionManager({
    ...options,
    sidecar: { isAvailable: () => true, querySqlite: (file, sql) => {
      if (sql.includes('FROM part')) throw new Error('模拟明细超限')
      return sqlite.query(file, sql)
    } }
  })
  await assert.rejects(manager.getSessionMessages(args[0], args[2]), /模拟明细超限/)
})

test('an update after backup with unchanged row count aborts the delete transaction', async t => {
  const f = await fixture(t)
  if (!f) return
  const { sqlite, db, options, args } = f
  const manager = createSessionManager({
    ...options, sidecar: sqlite.sidecar,
    beforeTrashManifestWrite: () => sqlite.exec(db, "UPDATE part SET data='newer' WHERE session_id='ses_a';")
  })
  await assert.rejects(manager.deleteSession(...args), /已变更/)
  assert.deepEqual(await sqlite.query(db, 'SELECT data FROM part'), [{ data: 'newer' }])
  assert.deepEqual(await sqlite.query(db, 'SELECT id FROM session'), [{ id: 'ses_a' }])
  assert.deepEqual(await manager.listTrash(), [])
})

test('failed manifest persistence leaves the source untouched', async t => {
  const f = await fixture(t)
  if (!f) return
  const { sqlite, db, options, args } = f
  const manager = createSessionManager({
    ...options, sidecar: sqlite.sidecar,
    beforeTrashManifestWrite: () => { throw new Error('disk full') }
  })
  await assert.rejects(manager.deleteSession(...args), /disk full/)
  assert.deepEqual(await sqlite.query(db, 'SELECT id FROM session'), [{ id: 'ses_a' }])
  assert.deepEqual(await manager.listTrash(), [])
})

test('a missing snapshot cannot produce an empty successful restore or consume the manifest', async t => {
  const f = await fixture(t)
  if (!f) return
  const { sqlite, options, args } = f
  const manager = createSessionManager({ ...options, sidecar: sqlite.sidecar })
  const deleted = await manager.deleteSession(...args)
  await fs.rm(deleted.backupPath)
  await assert.rejects(manager.restoreTrash(deleted.trashId), /ENOENT|备份/)
  assert.equal((await manager.listTrash()).length, 1)
})

test('legacy row-based trash manifests remain readable', async t => {
  const f = await fixture(t)
  if (!f) return
  const { sqlite, db, options } = f
  const id = 'aabbccdd-1111-2222-3333-aaaabbbbcccc'
  const dir = path.join(options.dataDir, 'session-trash')
  await fs.mkdir(dir, { recursive: true })
  const sqliteRestore = {
    db, backupPath: path.join(dir, id + '-opencode.db.bak'),
    tables: [{ name: 'session', rows: [{ id: 'ses_old', title: 'Legacy', directory: '/tmp', time_created: 1, time_updated: 2 }] }]
  }
  await fs.writeFile(path.join(dir, id + '.json'), JSON.stringify({ id, providerId: 'opencode', sessionId: 'ses_old', moved: [], sqliteRestore }))
  const manager = createSessionManager({ ...options, sidecar: sqlite.sidecar })
  await manager.restoreTrash(id)
  assert.deepEqual(await sqlite.query(db, 'SELECT id FROM session ORDER BY id'), [{ id: 'ses_a' }, { id: 'ses_old' }])
})

test('system sqlite3 fallback also preserves binary data without sending rows through JSON', async t => {
  const { execFile } = require('node:child_process')
  const execute = require('node:util').promisify(execFile)
  try { await execute('sqlite3', ['-version']) }
  catch { t.skip('系统未提供 sqlite3 CLI'); return }
  const f = await fixture(t)
  if (!f) return
  const { sqlite, db, options, args } = f
  const manager = createSessionManager({ ...options, builtinSqlite: false })
  const deleted = await manager.deleteSession(...args)
  assert.equal(manager.getSqliteHealth().engine, 'cli')
  await manager.restoreTrash(deleted.trashId)
  assert.deepEqual(await sqlite.query(db, 'SELECT typeof(payload) AS kind, hex(payload) AS data FROM part'), [{ kind: 'blob', data: '00FF03' }])
})
