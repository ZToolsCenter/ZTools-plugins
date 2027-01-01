import assert from 'node:assert/strict'
import test from 'node:test'
import { useFavorites } from '../src/composables/useFavorites.js'
import { useFavoriteDialog } from '../src/composables/useFavoriteDialog.js'
import { sameFavorite } from '../src/utils/favoriteIdentity.js'

const item = { id: 1, type: 'text', content: '测试正文' }
const remarks = list => list.map(entry => entry.remark)

async function setup(t, initial = []) {
  const previous = globalThis.window
  let stored = initial.length ? { _rev: 'r1', favorites: structuredClone(initial) } : null
  const db = {
    get: async () => structuredClone(stored),
    put: async doc => { stored = structuredClone(doc); return { ok: true } },
    save: doc => { stored = structuredClone(doc) }
  }
  globalThis.window = { ztools: { db: { promises: db } } }
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  const store = useFavorites()
  await store.loadFavorites()
  return { ...store, db, list: store.favorites.value }
}

test('新增只接受明确的保存成功结果，失败原位回滚并保留同一历史的已有收藏', async t => {
  const { db, list, favorites, addFavorite } = await setup(t, [{ ...item, remark: '原备注' }])
  const original = list[0]
  for (const result of [false, { ok: false }, { success: false }, { error: 'conflict' },
    { ok: true, error: true }, null, undefined, {}]) {
    db.put = async () => result
    assert.equal(await addFavorite({ ...item, content: '新内容' }, '新备注'), false)
    assert.equal(favorites.value, list)
    assert.equal(list.length, 1)
    assert.equal(list[0], original)
  }
  for (const [index, result] of [true, { ok: true }, { success: true }].entries()) {
    db.put = async doc => { db.save(doc); return result }
    assert.equal(await addFavorite({ ...item, content: `新内容${index}` }, '新备注'), true)
  }
  assert.deepEqual(remarks(list), ['新备注', '新备注', '新备注', '原备注'])
})

test('读取、写入和序列化异常不打断队列，读取失败不覆盖数据库，日志不含原文', async t => {
  const { db, list, addFavorite } = await setup(t)
  const log = t.mock.method(console, 'error', () => {})
  const writes = []
  db.put = async doc => {
    writes.push(doc)
    if (writes.length === 1) throw new Error(item.content)
    return { ok: true }
  }
  db.get = async () => { throw new Error(item.content) }
  assert.equal(await addFavorite(item, '读取异常'), false)
  db.get = async () => ({ error: '读失败' })
  assert.equal(await addFavorite(item, '读取失败'), false)
  db.get = async () => null
  assert.equal(await addFavorite({ ...item, invalid: 1n }, '无法序列化'), false)
  assert.equal(writes.length, 0)
  assert.equal(await addFavorite(item, '写入异常'), false)
  assert.deepEqual(list, [])
  assert.equal(await addFavorite(item, '重试'), true)
  assert.deepEqual(remarks(list), ['重试'])
  assert.equal(writes[1]._id, 'clipbook_favorites')
  assert.equal(writes[1]._rev, undefined)
  assert.ok(writes[1].favorites[0].favoriteTime > 0)
  assert.deepEqual(writes[1].favorites, list)
  assert.doesNotMatch(log.mock.calls.flatMap(call => call.arguments).join(' '), /测试正文|写入异常/)
})

test('连续收藏按顺序读取最新版本，前一次失败不会混入之后的写入，末次失败不撤销已保存项', async t => {
  const { db, list, addFavorite } = await setup(t, [{ ...item, remark: '原有' }])
  const writes = []
  let revision = 1
  let finish
  let stored = [{ ...item, remark: '原有' }]
  db.get = async () => ({ _rev: `r${revision}`, favorites: structuredClone(stored) })
  db.put = async doc => {
    writes.push(doc)
    if (writes.length === 1) return new Promise(resolve => { finish = resolve })
    if (writes.length === 4) return false
    stored = structuredClone(doc.favorites)
    return { ok: true, rev: `r${++revision}` }
  }
  const first = addFavorite({ ...item, content: '失败' }, '失败')
  const second = addFavorite({ ...item, content: '甲' }, '甲')
  const added = list[0]
  const third = addFavorite({ ...item, content: '乙' }, '乙')
  const fourth = addFavorite({ ...item, content: '再失败' }, '再失败')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(writes.length, 1)
  assert.deepEqual(remarks(list), ['再失败', '乙', '甲', '失败', '原有'])
  finish({ ok: false })
  assert.deepEqual(await Promise.all([first, second, third, fourth]), [false, true, true, false])
  assert.deepEqual(writes.map(doc => [doc._rev, ...remarks(doc.favorites)]), [
    ['r1', '失败', '原有'], ['r1', '甲', '原有'], ['r2', '乙', '甲', '原有'], ['r3', '再失败', '乙', '甲', '原有']
  ])
  assert.deepEqual(remarks(list), ['乙', '甲', '原有'])
  assert.equal(list[1], added)
})

test('新增失败后仍按收藏对象执行排队的排序和删除，连续失败不会恢复已撤销的新增', async t => {
  const initial = ['甲', '乙', '丙'].map(remark => ({ ...item, remark }))
  const { db, list, addFavorite, moveFavorite, deleteFavorite } = await setup(t, initial)
  const writes = []
  db.put = async doc => {
    writes.push(remarks(doc.favorites))
    const ok = [2, 3].includes(writes.length)
    if (ok) db.save(doc)
    return { ok }
  }
  const results = await Promise.all([
    addFavorite({ ...item, content: '失败' }, '失败'), moveFavorite(3, 1), deleteFavorite(2),
    addFavorite({ ...item, content: '再失败' }, '再失败'), deleteFavorite(1), moveFavorite(1, 0)
  ])
  assert.deepEqual(results, [false, true, true, false, false, false])
  assert.deepEqual(writes[1], ['丙', '甲', '乙'])
  assert.deepEqual(writes[2], ['丙', '乙'])
  assert.deepEqual(remarks(list), ['丙', '乙'])
})

test('首次读取失败时不写入，恢复后先重新读取并保留原有收藏', async t => {
  const previous = globalThis.window
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous })
  t.mock.method(console, 'error', () => {})
  let available = false
  let stored = { _rev: '1', favorites: [{ ...item, remark: '已有收藏' }] }
  let writes = 0
  globalThis.window = { ztools: { db: { promises: {
    get: async () => { if (!available) throw new Error('读取失败'); return structuredClone(stored) },
    put: async doc => { writes++; stored = structuredClone(doc); return { ok: true } }
  } } } }
  const store = useFavorites()
  assert.equal(await store.loadFavorites(), false)
  assert.equal(await store.addFavorite(item, '暂不可用'), false)
  assert.equal(writes, 0)
  available = true
  assert.equal(await store.addFavorite({ ...item, content: '恢复后' }, '恢复后'), true)
  assert.deepEqual(remarks(stored.favorites), ['恢复后', '已有收藏'])
  assert.deepEqual(remarks(store.favorites.value), ['恢复后', '已有收藏'])
})

test('两个窗口写入时合并最新收藏，版本冲突后重新读取并重试', async t => {
  const previous = globalThis.window
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous })
  let revision = 1
  let stored = { _rev: '1', favorites: [{ ...item, remark: '已有' }] }
  let reads = 0
  let unblock
  const barrier = new Promise(resolve => { unblock = resolve })
  let conflicts = 0
  const db = {
    get: async () => {
      const snapshot = structuredClone(stored)
      if (++reads === 3) await barrier
      return snapshot
    },
    put: async doc => {
      if (doc._rev !== stored._rev) { conflicts++; return { error: 'conflict', status: 409 } }
      stored = { ...structuredClone(doc), _rev: String(++revision) }
      return { ok: true, rev: stored._rev }
    }
  }
  globalThis.window = { ztools: { db: { promises: db } } }
  const a = useFavorites(), b = useFavorites()
  await a.loadFavorites()
  await b.loadFavorites()
  const first = a.addFavorite({ ...item, content: '窗口甲' }, '窗口甲')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(await b.addFavorite({ ...item, content: '窗口乙' }, '窗口乙'), true)
  unblock()
  assert.equal(await first, true)
  assert.equal(conflicts, 1)
  assert.deepEqual(remarks(stored.favorites), ['窗口甲', '窗口乙', '已有'])
  assert.deepEqual(remarks(a.favorites.value), ['窗口甲', '窗口乙', '已有'])
  // 旧窗口删除原有收藏时，也保留另一窗口后来新增的记录。
  assert.equal(await b.deleteFavorite(1), true)
  assert.deepEqual(remarks(stored.favorites), ['窗口甲', '窗口乙'])
})

test('文本按完整内容去重，保留已有重复收藏并提示弹窗', async t => {
  const existing = [{ ...item, remark: '旧一' }, { ...item, id: 2, remark: '旧二' }]
  const { db, list, addFavorite } = await setup(t, existing)
  let writes = 0
  db.put = async () => { writes++; return { ok: true } }
  const dialog = useFavoriteDialog()
  dialog.openFavoriteDialog({ ...item, id: 99 })
  assert.equal(await dialog.confirmFavorite(addFavorite, '新备注'), false)
  assert.match(dialog.favoriteDialog.value.saveError, /已收藏/)
  assert.equal(writes, 0)
  assert.deepEqual(remarks(list), ['旧一', '旧二'])
  assert.equal(await sameFavorite(item, { ...item, content: item.content + '尾' }), false)
})

test('文件以完整路径列表比较，不使用预览或历史 ID', async () => {
  const record = { type: 'file', files: [{ path: '/a' }, { path: '/b' }] }
  assert.equal(await sameFavorite(record, { ...record, id: 2, preview: '其他' }), true)
  assert.equal(await sameFavorite(record, { type: 'file', files: [{ path: '/a' }] }), false)
  assert.equal(await sameFavorite(record, { type: 'file', files: [{ path: '/a' }, { path: '/c' }] }), false)
  assert.equal(await sameFavorite({ type: 'file', filePath: '/a' }, { type: 'file', files: [{ path: '/a' }] }), true)
  assert.equal(await sameFavorite(record, { type: 'file', files: [{}] }), null)
})

test('图片比较结果控制去重，无法读取时不写入', async t => {
  const old = { id: 1, type: 'image', imagePath: '/old.png' }
  const { db, list, addFavorite } = await setup(t, [old])
  let writes = 0
  db.put = async () => { writes++; return { ok: true } }
  window.clipbookCompareImages = async () => true
  assert.equal(await addFavorite({ ...old, id: 2, imagePath: '/copy.png' }, ''), 'duplicate')
  window.clipbookCompareImages = async () => null
  assert.equal(await addFavorite({ ...old, id: 3, imagePath: '/missing.png' }, ''), 'unavailable')
  assert.equal(writes, 0)
  assert.equal(list.length, 1)
})

test('另一个窗口先保存相同内容时，版本冲突重试阻止重复', async t => {
  const { db, addFavorite, list } = await setup(t)
  let attempts = 0
  db.put = async doc => {
    attempts++
    db.save({ _rev: 'external', favorites: [{ ...item, id: 8, remark: '其他窗口' }] })
    return { error: 'conflict', status: 409 }
  }
  assert.equal(await addFavorite(item, '本窗口'), 'duplicate')
  assert.equal(attempts, 1)
  assert.deepEqual(remarks(list), ['其他窗口'])
})

test('备注在失败和异常后原样保留，可编辑后重试，只有成功或主动取消才清空', async () => {
  const { favoriteDialog, openFavoriteDialog, confirmFavorite, cancelFavoriteDialog } = useFavoriteDialog()
  openFavoriteDialog(item)
  const dialog = favoriteDialog.value
  const submitted = []
  const save = async (record, remark) => {
    submitted.push([record.id, remark])
    if (submitted.length === 1) throw new Error('模拟异常')
    return submitted.length === 3
  }
  assert.equal(await confirmFavorite(save, '  备注  '), false)
  assert.equal(dialog.remark, '  备注  ')
  assert.equal(dialog.saveFailed, true)
  assert.equal(await confirmFavorite(save), false)
  assert.equal(favoriteDialog.value, dialog)
  assert.equal(dialog.show, true)
  dialog.remark = '  新备注 '
  assert.equal(await confirmFavorite(save), true)
  assert.deepEqual(submitted, [[1, '备注'], [1, '备注'], [1, '新备注']])
  assert.equal(favoriteDialog.value.show, false)
  assert.equal(favoriteDialog.value.remark, '')
  openFavoriteDialog(item)
  assert.equal(await confirmFavorite(async () => undefined, '取消'), false)
  cancelFavoriteDialog()
  assert.equal(favoriteDialog.value.item, null)
  assert.equal(favoriteDialog.value.remark, '')
})

test('保存中忽略重复确认和误关，旧请求不能关闭新弹窗或改写新备注', async () => {
  const { favoriteDialog, openFavoriteDialog, confirmFavorite, cancelFavoriteDialog } = useFavoriteDialog()
  for (const saved of [false, true]) {
    openFavoriteDialog(item)
    let finish
    const request = confirmFavorite(() => new Promise(resolve => { finish = resolve }), '旧备注')
    cancelFavoriteDialog()
    assert.equal(favoriteDialog.value.show, true)
    assert.equal(favoriteDialog.value.saving, true)
    assert.equal(await confirmFavorite(async () => true, '重复'), false)
    assert.equal(favoriteDialog.value.remark, '旧备注')
    openFavoriteDialog(item)
    favoriteDialog.value.remark = '新备注'
    finish(saved)
    assert.equal(await request, saved)
    assert.equal(favoriteDialog.value.show, true)
    assert.equal(favoriteDialog.value.remark, '新备注')
    assert.equal(favoriteDialog.value.saveFailed, false)
  }
})
