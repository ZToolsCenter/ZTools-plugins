import assert from 'node:assert/strict'
import test from 'node:test'
import { useClipboardChanges } from '../src/composables/useClipboardChanges.js'

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const host = { active: true, idle: true, searching: false, calls: [] }
  const changes = useClipboardChanges({
    isActive: () => host.active,
    canAutoRefresh: () => host.idle,
    isSearchScheduled: () => host.searching,
    refresh: async (isCurrent, mode) => {
      host.calls.push(mode)
      await host.read?.()
      return isCurrent()
    }
  })
  return { host, changes, tick: ms => t.mock.timers.tick(ms) }
}

test('连续变更立即保护写回，最后一条通知 120 毫秒后只刷新一次', async t => {
  const { host, changes, tick } = setup(t)
  for (let i = 0; i < 5; i++) {
    changes.onChange()
    assert.equal(changes.dirty.value, true)
    tick(80)
  }
  tick(39)
  assert.deepEqual(host.calls, [])
  tick(1)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(changes.dirty.value, false)
  tick(500)
  assert.deepEqual(host.calls, ['auto'])
})

test('计时期间开始操作会转为手动刷新，后续通知不抢占选区', async t => {
  const { host, changes, tick } = setup(t)
  changes.onChange()
  host.idle = false
  tick(120)
  assert.equal(changes.canRefresh.value, true)
  host.idle = true
  changes.onChange()
  tick(500)
  assert.deepEqual(host.calls, [])
  await Promise.all([changes.refreshNow(), changes.refreshNow()])
  assert.deepEqual(host.calls, ['manual'])
  assert.equal(changes.dirty.value, false)
})

test('读取中又有通知时旧响应不能解除保护，新查询或离开会取消旧计时', async t => {
  const { host, changes, tick } = setup(t)
  let finish
  host.read = () => new Promise(resolve => { finish = resolve })
  host.idle = false
  changes.onChange()
  const pending = changes.refreshNow()
  changes.onChange()
  finish()
  await pending
  assert.equal(changes.canRefresh.value, true)
  changes.reset()
  host.idle = true
  changes.onChange()
  changes.reset()
  host.searching = true
  changes.onChange()
  assert.equal(changes.dirty.value, false)
  host.searching = false
  host.active = false
  changes.onChange()
  assert.equal(changes.dirty.value, true)
  tick(500)
  assert.deepEqual(host.calls, ['manual'])
})

test('整批删除结束前不查询，合并迟到通知，无通知的清空也只同步一次', async t => {
  const { host, changes, tick } = setup(t)
  changes.onChange()
  host.idle = false
  let finish
  const deleting = changes.mutate(() => new Promise(resolve => { finish = resolve }))
  changes.onChange()
  tick(500)
  changes.onChange()
  finish()
  await deleting
  tick(100)
  changes.onChange()
  tick(100)
  assert.deepEqual(host.calls, [])
  tick(500)
  assert.deepEqual(host.calls, ['mutation'])
  await changes.mutate(async () => {})
  tick(500)
  assert.deepEqual(host.calls, ['mutation', 'mutation'])
})

test('刷新失败后保持保护，可手动重试，过期失败不污染新查询', async t => {
  const log = t.mock.method(console, 'error', () => {})
  const { host, changes } = setup(t)
  host.idle = false
  host.read = async () => { throw new Error('读取失败') }
  changes.onChange()
  await changes.refreshNow()
  assert.match(changes.notice.value, /重试/)
  assert.equal(changes.dirty.value, true)
  const retry = changes.refreshNow()
  changes.reset()
  await retry
  assert.equal(changes.dirty.value, false)
  assert.equal(log.mock.callCount(), 0)
})
