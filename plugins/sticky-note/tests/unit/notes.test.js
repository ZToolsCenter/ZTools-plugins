import assert from 'node:assert/strict'
import test from 'node:test'
import notes from '../../src-ztools/preload/notes.js'

function hostFixture(seed = []) {
  const docs = new Map(seed.map(doc => [doc._id, doc]))
  const store = new Map()
  const db = {
    allDocs(prefix) { return structuredClone([...docs.values()].filter(doc => doc._id.startsWith(prefix))) },
    get(id) { return structuredClone(docs.get(id)) },
    put(doc) {
      const previous = docs.get(doc._id)
      if (previous?._rev !== doc._rev) return { ok: false }
      const _rev = (previous?._rev ?? 0) + 1
      docs.set(doc._id, { ...structuredClone(doc), _rev })
      return { ok: true, rev: _rev }
    },
    remove(doc) { return { ok: docs.delete(doc._id) } },
  }
  return { db, dbStorage: { setItem: (key, value) => { store.set(key, value) }, getItem: key => store.get(key) } }
}

test('旧普通便签保持 ID、原时间和额外字段，更新不会重置窗口设置', async () => {
  const host = hostFixture([{ _id: 'note-doc-old', _rev: 1,
    data: { id: 'old', text: '旧正文', create: 100, update: 110, background: '#bdd7f3',
      backgroundOpacity: 0, alwaysOnTop: false, winWidth: 435, winHeight: 339, winX: -240,
      winY: 80, extra: { protected: true } } }])
  const store = notes.createNoteStore(host)
  await store.initialize()
  assert.equal((await store.list()).length, 1)
  assert.equal((await store.get('old')).type, 'normal')
  await Promise.all([
    store.update('old', { text: '修改正文' }, true),
    store.update('old', { winY: 120, background: '#f3f0bd' }),
  ])
  const updated = await store.get('old')
  assert.equal(updated.text, '修改正文')
  assert.equal(updated.create, 100)
  assert.ok(updated.update > 110)
  assert.deepEqual(updated.extra, { protected: true })
  assert.equal(updated.background, '#f3f0bd')
  assert.equal(updated.backgroundOpacity, 0)
  assert.equal(updated.alwaysOnTop, false)
  assert.equal(updated.winX, -240)
  assert.equal(updated.winY, 120)
  await store.remove('old')
  await assert.rejects(store.update('old', { text: '重新出现' }), /已被删除/)
  assert.equal((await store.list()).length, 0)
})

test('首次启动仅生成一组示例，引导只触发一次', async () => {
  const host = hostFixture()
  const store = notes.createNoteStore(host)
  assert.equal(await store.initialize(), false)
  assert.equal(await store.initialize(), false)
  assert.equal((await store.list()).length, 4)
  assert.equal(store.takeGuide(), true)
  assert.equal(store.takeGuide(), false)
  assert.equal(await store.initialize(), false)
  assert.equal(await store.initialize(), true)
})
