'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createUsageImportManager } = require('../preload/usageImportManager')

async function fixture(t, count) {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-pages-'))
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }))
  const dbDir = path.join(homeDir, 'opencode')
  await fs.mkdir(dbDir)
  await fs.writeFile(path.join(dbDir, 'opencode.db'), '')
  const data = JSON.stringify({ role: 'assistant', modelID: 'm', time: { created: 1, completed: 3 }, tokens: { input: 1, output: 2 } })
  const sidecar = {
    isAvailable: () => true,
    querySqlite: async (_, sql, options) => {
      const match = /ORDER BY time_created, id LIMIT (\d+) OFFSET (\d+)/i.exec(sql)
      assert.ok(match, 'stable ordering and bounded page')
      const limit = Number(match[1])
      const offset = Number(match[2])
      assert.ok(limit <= options.maxRows)
      return Array.from({ length: Math.min(limit, Math.max(0, count - offset)) }, (_, i) => ({ id: 'm' + (offset + i), session_id: 's', data }))
    }
  }
  const activityStore = {
    async importMany(items) {
      for (const [index, row] of items.entries()) assert.equal(row.id, 'opencode_session:m' + index)
      return { imported: items.length }
    }
  }
  return createUsageImportManager({ homeDir, xdgDataHome: homeDir, dataDir: path.join(homeDir, 'data'), activityStore, sidecar })
}

for (const count of [2001, 200000]) {
  test('imports all ' + count + ' messages in order without exceeding the JS argument limit', async t => {
    const manager = await fixture(t, count)
    const result = await manager.sync()
    assert.deepEqual(result.errors, [])
    assert.equal(result.imported, count)
    assert.equal((await manager.sync()).filesChanged, 0)
  })
}

test('a 200001st row aborts the whole database import and does not advance the cursor', async t => {
  const manager = await fixture(t, 200001)
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await manager.sync()
    assert.match(result.errors.join(' '), /超过 200000 行/)
    assert.equal(result.imported, 0)
  }
})
