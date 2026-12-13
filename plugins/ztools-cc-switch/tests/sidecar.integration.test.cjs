'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { sidecar, resolveSqliteTool } = require('./sqliteTool.cjs')

const provider = {
  name: 'Integration Provider',
  apiKey: 'sk-integration',
  baseUrl: 'https://api.example.com/v1',
  model: 'integration-model',
  wireApi: 'chat_completions',
  claudeAuthField: 'ANTHROPIC_API_KEY'
}

test('Rust sidecar responds over JSON Lines', { skip: !sidecar.isAvailable() }, async () => {
  const info = await sidecar.ping()
  assert.equal(info.name, 'cc-switch-sidecar')
  assert.equal(info.protocol, 1)
})

test('Rust sidecar applies all client configurations transactionally', { skip: !sidecar.isAvailable() }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-sidecar-integration-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))

  await fs.mkdir(path.join(root, '.claude'), { recursive: true })
  await fs.writeFile(path.join(root, '.claude', 'settings.json'), JSON.stringify({ env: { KEEP: 'yes' } }))
  await sidecar.applyClient('claude', root, provider)
  const claude = JSON.parse(await fs.readFile(path.join(root, '.claude', 'settings.json'), 'utf8'))
  assert.equal(claude.env.KEEP, 'yes')
  assert.equal(claude.env.ANTHROPIC_API_KEY, provider.apiKey)
  assert.equal(claude.env.ANTHROPIC_AUTH_TOKEN, undefined)
  assert.ok(await fs.stat(path.join(root, '.claude', 'settings.json.bak')))

  await fs.mkdir(path.join(root, '.codex'), { recursive: true })
  await fs.writeFile(path.join(root, '.codex', 'config.toml'), 'approval_policy = "on-request"\n')
  await fs.writeFile(path.join(root, '.codex', 'auth.json'), JSON.stringify({ tokens: { access_token: 'keep' } }))
  await sidecar.applyClient('codex', root, provider)
  const codex = await fs.readFile(path.join(root, '.codex', 'config.toml'), 'utf8')
  const auth = JSON.parse(await fs.readFile(path.join(root, '.codex', 'auth.json'), 'utf8'))
  assert.match(codex, /wire_api = "chat_completions"/)
  assert.match(codex, /approval_policy = "on-request"/)
  assert.equal(auth.tokens.access_token, 'keep')
  assert.equal(auth.OPENAI_API_KEY, provider.apiKey)

  await fs.mkdir(path.join(root, '.gemini'), { recursive: true })
  await fs.writeFile(path.join(root, '.gemini', '.env'), 'KEEP=value\nGEMINI_API_KEY=old\n')
  await sidecar.applyClient('gemini', root, provider)
  const geminiEnv = await fs.readFile(path.join(root, '.gemini', '.env'), 'utf8')
  const geminiSettings = JSON.parse(await fs.readFile(path.join(root, '.gemini', 'settings.json'), 'utf8'))
  assert.match(geminiEnv, /KEEP=value/)
  assert.equal((geminiEnv.match(/GEMINI_API_KEY=/g) || []).length, 1)
  assert.equal(geminiSettings.security.auth.selectedType, 'gemini-api-key')
})

test('Rust sidecar 结构化合并、剥离并提取 Codex 通用 TOML', { skip: !sidecar.isAvailable() }, async () => {
  const config = '# keep\napproval_policy = "on-request"\nmodel = "gpt"\n[model_providers.custom]\nbase_url = "https://api.example.com"\n[mcp_servers.demo]\ncommand = "npx"\n'
  const snippet = '# shared\napproval_policy = "never"\n[tui]\nnotifications = false\n'
  const merged = await sidecar.updateTomlCommonConfig(config, snippet, true)
  assert.match(merged, /# keep/); assert.match(merged, /approval_policy = "never"/); assert.match(merged, /\[tui\]/)
  const removed = await sidecar.updateTomlCommonConfig(merged, snippet, false)
  assert.doesNotMatch(removed, /\[tui\]/)
  const extracted = await sidecar.extractCodexCommonConfig(config)
  assert.match(extracted, /approval_policy/); assert.doesNotMatch(extracted, /model_providers|mcp_servers|model =/)
})

test('Rust sidecar owns and reverses the Codex unified-history TOML route', { skip: !sidecar.isAvailable() }, async () => {
  const enabled = await sidecar.updateCodexHistoryToml('approval_policy = "on-request"\n', true)
  assert.equal(enabled.changed, true); assert.match(enabled.configToml, /model_provider = "ztools_cc_switch"/); assert.match(enabled.configToml, /requires_openai_auth = true/)
  const disabled = await sidecar.updateCodexHistoryToml(enabled.configToml, false)
  assert.equal(disabled.changed, true); assert.doesNotMatch(disabled.configToml, /model_provider/); assert.match(disabled.configToml, /approval_policy/)
})

test('Rust sidecar transactionally migrates Codex state SQLite with a consistent backup', { skip: !sidecar.isAvailable() }, async (t) => {
  const sqlite = await resolveSqliteTool()
  if (!sqlite) { t.skip('没有可用 SQLite 引擎：sidecar 未构建且系统没有 sqlite3'); return }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-sidecar-state-')); t.after(() => fs.rm(root, { recursive: true, force: true }))
  const db = path.join(root, 'state_5.sqlite'); const backup = path.join(root, 'backup')
  await sqlite.exec(db, "CREATE TABLE threads(id TEXT PRIMARY KEY, model_provider TEXT); INSERT INTO threads VALUES('a','openai'),('b','openai');")
  const result = await sidecar.updateCodexStateProviders({ dbPaths: [db], sourceProvider: 'openai', targetProvider: 'ztools_cc_switch', threadIds: ['a'], filterThreadIds: true, backupDir: backup })
  assert.equal(result.changedRows, 1); assert.deepEqual(result.threadIds, ['a'])
  assert.equal((await sidecar.querySqlite(db, "SELECT model_provider AS p FROM threads WHERE id='a';"))[0].p, 'ztools_cc_switch')
  assert.equal((await sidecar.querySqlite(db, "SELECT model_provider AS p FROM threads WHERE id='b';"))[0].p, 'openai')
  assert.ok((await fs.readdir(backup)).some((name) => name.endsWith('state_5.sqlite')))
})

test('Rust sidecar 读写 SQLite：批处理报告改动行数，类型与 BLOB 如实映射', { skip: !sidecar.isAvailable() }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-sidecar-sqlite-')); t.after(() => fs.rm(root, { recursive: true, force: true }))
  const db = path.join(root, 'test.db')
  await sidecar.executeSqliteBatch(db, 'CREATE TABLE rows_test(id INTEGER, payload BLOB); CREATE TABLE types_test(t TEXT, i INTEGER, r REAL, n TEXT);')
  assert.equal((await sidecar.executeSqliteBatch(db, "INSERT INTO rows_test(id, payload) VALUES(1, x'00ff'),(2, x'0a');")).lastChanges, 2)
  // BLOB 必须能被调用方一眼认出是二进制，静默转成 null 或乱码文本才是难查的坑。
  assert.deepEqual(await sidecar.querySqlite(db, 'SELECT id, payload FROM rows_test ORDER BY id;'), [{ id: 1, payload: "x'00ff'" }, { id: 2, payload: "x'0a'" }])
  await sidecar.executeSqliteBatch(db, "INSERT INTO types_test VALUES('txt', 42, 1.5, NULL);")
  assert.deepEqual(await sidecar.querySqlite(db, 'SELECT t, i, r, n FROM types_test;'), [{ t: 'txt', i: 42, r: 1.5, n: null }])
  await assert.rejects(sidecar.querySqlite(db, 'SELECT id FROM rows_test;', { maxRows: 1 }), /超过 1 行上限/)
  await assert.rejects(sidecar.querySqlite('relative.db', 'SELECT 1;'), /绝对路径/)
  assert.deepEqual(await sidecar.querySqlite(path.join(root, 'missing.db'), 'SELECT 1;'), [])
})

test('Rust sidecar VACUUM INTO 产出可独立读取的备份并拒绝覆盖已有目标', { skip: !sidecar.isAvailable() }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-sidecar-vacuum-')); t.after(() => fs.rm(root, { recursive: true, force: true }))
  const db = path.join(root, 'src.db'); const backup = path.join(root, 'backup.db')
  await sidecar.executeSqliteBatch(db, 'CREATE TABLE t(id INTEGER); INSERT INTO t VALUES(7);')
  assert.equal((await sidecar.vacuumSqliteInto(db, backup)).backupPath, backup)
  assert.deepEqual(await sidecar.querySqlite(backup, 'SELECT id FROM t;'), [{ id: 7 }])
  await assert.rejects(sidecar.vacuumSqliteInto(db, backup), /备份目标已存在/)
})

test('Rust sidecar 能读取 WAL 模式的库，备份同样保留数据', { skip: !sidecar.isAvailable() }, async (t) => {
  // OpenCode / Hermes 这类上游库通常是 WAL 模式。只读连接打开它不能失败，
  // 否则 Windows 用户会看到"这个工具没有会话"，而真相是"读不了"。
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-sidecar-wal-')); t.after(() => fs.rm(root, { recursive: true, force: true }))
  const db = path.join(root, 'wal.db'); const backup = path.join(root, 'wal-backup.db')
  await sidecar.executeSqliteBatch(db, "CREATE TABLE t(id INTEGER, note TEXT); PRAGMA journal_mode=WAL; INSERT INTO t VALUES(1,'committed');")
  assert.equal((await sidecar.querySqlite(db, 'PRAGMA journal_mode;'))[0].journal_mode, 'wal')
  assert.deepEqual(await sidecar.querySqlite(db, 'SELECT id, note FROM t;'), [{ id: 1, note: 'committed' }])
  await sidecar.vacuumSqliteInto(db, backup)
  assert.deepEqual(await sidecar.querySqlite(backup, 'SELECT id, note FROM t;'), [{ id: 1, note: 'committed' }])
})
