const { mkdirSync } = require('node:fs')
const path = require('node:path')
let current

function loadBuiltinSQLite() {
  try {
    const { DatabaseSync, StatementSync } = require('node:sqlite')
    if (typeof StatementSync?.prototype.setAllowUnknownNamedParameters === 'function') return DatabaseSync
  } catch (error) {
    if (!['ERR_UNKNOWN_BUILTIN_MODULE', 'ERR_NO_SQLITE'].includes(error.code)) throw error
  }
}

/** Older ZTools runtimes use the bundled Node-API driver with the same SQLite file. */
function openDatabase(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
  const DatabaseSync = loadBuiltinSQLite()
  const Driver = DatabaseSync || require('libsql')
  const connection = new Driver(file)
  let depth = 0
  const normalize = value => value === undefined ? null : typeof value === 'boolean' ? Number(value) : value
  const isNamed = arg => arg && Object.getPrototypeOf(arg) === Object.prototype
  const parameters = args => {
    const values = args.map(arg => isNamed(arg)
      ? Object.fromEntries(Object.entries(arg).map(([key, value]) => [key, normalize(value)])) : normalize(arg))
    // libSQL accepts a single binding object or an array of positional values.
    return DatabaseSync || isNamed(args[0]) ? values : [values]
  }
  const db = {
    exec(sql) { connection.exec(sql) },
    pragma(sql) { return db.prepare(`PRAGMA ${sql}`).all() },
    prepare(sql) {
      const statement = connection.prepare(sql)
      if (DatabaseSync) statement.setAllowUnknownNamedParameters(true)
      return {
        run(...args) {
          const { changes, lastInsertRowid } = statement.run(...parameters(args))
          return { changes, lastInsertRowid }
        },
        get(...args) {
          const row = statement.get(...parameters(args))
          if (!row) return undefined
          // libSQL also returns query timing under _metadata.
          if (!DatabaseSync) delete row._metadata
          return { ...row }
        },
        all(...args) { return statement.all(...parameters(args)).map(row => ({ ...row })) },
      }
    },
    transaction(fn) {
      return (...args) => {
        const savepoint = `lx_${depth}`
        connection.exec(`SAVEPOINT ${savepoint}`)
        depth++
        try {
          const result = fn(...args)
          if (result && typeof result.then === 'function') throw new TypeError('SQL transaction callbacks must be synchronous')
          connection.exec(`RELEASE SAVEPOINT ${savepoint}`)
          return result
        } catch (error) {
          connection.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`)
          throw error
        } finally { depth-- }
      }
    },
    close() { connection.close() },
  }
  return db
}

/** Initialize only plugin-local data; never open an existing desktop LX database. */
function init(directory) {
  const schema = require('../upstream/main/worker/dbService/tables.cjs')
  const file = path.join(directory, 'lx-ztools.data.sqlite')
  current = openDatabase(file)
  current.pragma('journal_mode=WAL')
  const exists = current.prepare("SELECT name FROM sqlite_master WHERE name='db_info'").get()
  if (!exists) current.transaction(() => {
    current.exec([...schema.default.values()].join('\n'))
    current.prepare('INSERT INTO db_info (field_name,field_value) VALUES (?,?)').run('version', schema.DB_VERSION)
  })()
  current.exec('CREATE TABLE IF NOT EXISTS plugin_kv(namespace TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(namespace,key))')
  if (exists) require('../upstream/main/worker/dbService/migrate.cjs').default(current)
  return Boolean(exists)
}
module.exports = { openDatabase, init, getDB: () => {
  if (!current) throw new Error('Plugin database is not initialized')
  return current
}, close: () => { current?.close(); current = undefined } }
