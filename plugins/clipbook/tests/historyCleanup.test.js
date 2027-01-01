import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import historyPreferences from '../src-ztools/preload/history-preferences.js'
import { readCandidates, readProtection, retentionTargets, timeRange } from '../src/utils/historyCleanup.js'
import { useHistoryCleanup } from '../src/composables/useHistoryCleanup.js'

const DAY = 86400000
const now = Date.now()
const rows = n => Array.from({ length: n }, (_, id) => ({ id, timestamp: now - id * DAY, content: `文本${id}` }))

function setup() {
  const storage = new Map()
  const preferences = historyPreferences.createHistoryPreferences({
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
  })
  const state = { items: rows(8), reads: [], deleted: [], mutations: 0, saved: null }
  const host = {
    db: { promises: { get: async () => state.saved } },
    clipboard: {
      getHistory(page, size, keyword) {
        state.reads.push([page, size, keyword])
        return { items: state.items.slice((page - 1) * size, page * size), total: state.items.length }
      },
      delete(id) {
        state.deleted.push(id)
        state.items = state.items.filter(item => item.id !== id)
        return { success: true }
      }
    }
  }
  const args = {
    host, preferences, favorites: ref([]), pins: ref(new Set()), paused: () => false,
    changes: { mutate: async action => { state.mutations++; await action() } }
  }
  return { state, storage, ...args, cleanup: useHistoryCleanup(args) }
}

test('置顶、动画、清理规则独立存储，缺省不删除，非法值和存储失败拒绝保存', () => {
  const { preferences: prefs, storage } = setup()
  assert.deepEqual(prefs.readRules(), { days: 0, limit: 0 })
  assert.equal(prefs.readMotion(), 'system')
  prefs.saveMotion('standard')
  assert.equal(prefs.readMotion(), 'standard')
  prefs.saveMotion('system')
  assert.equal(prefs.readMotion(), 'system')
  prefs.saveRules({ days: 7, limit: 50 })
  prefs.saveMotion('off')
  prefs.togglePin(0)
  prefs.togglePin('abc')
  assert.deepEqual(prefs.readPins(), ['abc', 0])
  assert.deepEqual(prefs.togglePin('abc'), [0])
  for (const value of ['1', -1, NaN, 1.5, Infinity, 100001, null]) {
    assert.throws(() => prefs.saveRules({ days: 1, limit: value }))
    assert.throws(() => prefs.saveRules({ days: value, limit: 1 }))
  }
  assert.throws(() => prefs.saveMotion('invalid'))
  assert.deepEqual(prefs.readRules(), { days: 7, limit: 50 })
  assert.equal(prefs.readMotion(), 'off')
  storage.set('clipbook-pinned-ids', { error: true })
  assert.throws(() => prefs.readPins())
  for (const result of [false, { ok: false }, { success: false }, { error: '失败' }]) {
    const store = historyPreferences.createHistoryPreferences({ setItem: () => result })
    assert.throws(() => store.saveRules({ days: 3, limit: 0 }))
  }
})

test('自定义日期包含首尾自然日，过去 N 天和 N 天前互补，不接受空日期或倒序', () => {
  const from = new Date(2026, 1, 28)
  assert.deepEqual(timeRange('custom', '2026-02-28', '2026-03-01'), [+from, +new Date(2026, 2, 2)])
  assert.equal(timeRange('custom', '', ''), null)
  assert.equal(timeRange('custom', '2026-03-01', '2026-02-28'), null)
  assert.equal(timeRange('other'), null)
  const range = key => timeRange(key, '', '', now)
  assert.equal(range('week')[0], range('olderWeek')[1])
  assert.equal(range('today')[0], new Date(now).setHours(0, 0, 0, 0))
  assert.equal(range('day')[0], now - DAY)
  assert.equal(range('hour')[0], now - 3600000)
  assert.equal(range('olderMonth')[1], now - 30 * DAY)
})

test('按时间排序、界限当天不过期，规则可单独或同时启用', () => {
  const items = rows(5).reverse()
  const targets = (days, limit) => retentionTargets(items, { days, limit }, now).map(item => item.id)
  assert.deepEqual(targets(0, 0), [])
  assert.deepEqual(targets(2, 0), [3, 4])
  assert.deepEqual(targets(0, 2), [2, 3, 4])
  assert.deepEqual(targets(2, 1), [1, 2, 3, 4])
  assert.deepEqual(targets(1, 3), [2, 3, 4])
})

test('跨页扫描不携带搜索词、仅保留元数据，排除持久或待保存的保护记录与共用图片', async () => {
  const { host, preferences, favorites, pins, state } = setup()
  state.items = rows(405)
  state.saved = { favorites: [{ id: 0, imagePath: '共享图片' }, { id: 0 }] }
  favorites.value.push({ id: 1 })
  pins.value.add(2)
  preferences.togglePin(3)
  state.items[4].isPinned = true
  state.items[5].favorite = true
  state.items[6].timestamp = null
  state.items[404].imagePath = '共享图片'
  const { items, skipped } = await readCandidates(host.clipboard, await readProtection(host, preferences, favorites, pins))
  assert.equal(skipped, 8)
  assert.equal(items.length, 397)
  assert.deepEqual(state.reads, [1, 2, 3].map(page => [page, 200, undefined]))
  assert.ok(!items.some(item => 'content' in item))
  assert.deepEqual(retentionTargets(items, { days: 0, limit: 395 }).map(item => item.id), [402, 403])
})

test('无法完整读取收藏、置顶或历史时不允许删除，包括后页失败和重复 ID', async () => {
  const { state, host, storage, cleanup } = setup()
  for (state.saved of [undefined, false, { error: true }, { favorites: [{}] }, { favorites: null }]) {
    await cleanup.present()
    assert.equal(cleanup.snapshot.value, null)
    assert.match(cleanup.error.value, /重试/)
  }
  state.saved = null
  storage.set('clipbook-pinned-ids', [null])
  await cleanup.present()
  assert.equal(cleanup.snapshot.value, null)
  storage.clear()
  for (const result of [{ items: [], total: 0 }, { items: [{ id: 1 }], total: 201 }, { error: true }, null]) {
    host.clipboard.getHistory = page => page === 1 ? { items: rows(200), total: 201 } : result
    await cleanup.present()
    assert.equal(cleanup.snapshot.value, null)
    assert.match(cleanup.error.value, /重试/)
  }
  assert.deepEqual(state.deleted, [])
})

test('确认不会扩大预览范围，重新检查新增、替换、临时收藏和置顶，整批只刷新一次', async () => {
  const { cleanup, state, preferences, favorites } = setup()
  await cleanup.present()
  const targets = cleanup.snapshot.value.items.slice(1)
  state.items[1].timestamp++
  state.items.push({ id: 'new', timestamp: now })
  preferences.togglePin(2)
  favorites.value.push({ id: 3 })
  state.saved = { favorites: [{ id: 4 }] }
  await Promise.all([cleanup.confirm(targets), cleanup.confirm(targets)])
  assert.deepEqual(state.deleted, [5, 6, 7])
  assert.equal(state.mutations, 1)
  assert.equal(cleanup.request.value, null)
})

test('分批期间仍会核对收藏，失败展示数量且不回传正文', async () => {
  const { cleanup, state, host } = setup()
  state.items = rows(23)
  host.clipboard.delete = id => {
    state.deleted.push(id)
    if (id === 19) state.saved = { favorites: [{ id: 20 }] }
    if (id === 8) throw new Error('正文')
    return id === 21 ? false : true
  }
  await cleanup.present()
  await cleanup.confirm(cleanup.snapshot.value.items)
  assert.equal(state.deleted.length, 22)
  assert.ok(!state.deleted.includes(20))
  assert.match(cleanup.error.value, /2 条/)
  assert.ok(!cleanup.error.value.includes('正文'))
})

test('默认不扫描，规则需确认，合并通知、周期执行，关闭和卸载后不再删除', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const tick = async ms => {
    t.mock.timers.tick(ms)
    await new Promise(resolve => setImmediate(resolve))
  }
  const { cleanup, preferences, state } = setup()
  cleanup.start()
  await tick(900000)
  assert.equal(state.reads.length, 0)
  preferences.togglePin(1)
  state.saved = { favorites: [{ id: 2 }] }
  await cleanup.present({ days: 0, limit: 2 })
  assert.equal(preferences.readRules().limit, 0)
  await cleanup.confirm([])
  for (let i = 0; i < 5; i++) cleanup.schedule()
  await tick(1499)
  assert.deepEqual(state.deleted, [])
  await tick(1)
  assert.deepEqual(state.deleted, [4, 5, 6, 7])
  assert.equal(state.mutations, 1)
  state.items.push({ id: 8, timestamp: now - 8 * DAY })
  await tick(900000)
  assert.equal(state.deleted.at(-1), 8)
  await cleanup.present({ days: 0, limit: 0 })
  state.items.push({ id: 9, timestamp: now - 9 * DAY })
  await tick(900000)
  cleanup.stop()
  preferences.saveRules({ days: 1, limit: 0 })
  await tick(900000)
  assert.equal(state.deleted.length, 5)
})
