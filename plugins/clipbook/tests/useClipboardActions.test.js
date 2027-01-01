import assert from 'node:assert/strict'
import test from 'node:test'
import { useClipboardActions } from '../src/composables/useClipboardActions.js'

const first = { id: 1, type: 'text', content: '仅供测试的正文甲' }
const second = { id: 2, type: 'text', content: '仅供测试的正文乙' }
const copy = { shouldPaste: false }
const paste = { shouldPaste: true }

function setup(t, respond) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const record = name => (...args) => {
    calls.push([name, ...args])
    return respond(...args)
  }
  const actions = useClipboardActions({
    write: record('write'), writeContent: record('writeContent'), delete: record('delete')
  })
  return { ...actions, calls }
}

test('按 ID 删除整批记录，兼容两种成功确认，完成后无成功提示或自动重试', async t => {
  const { deleteHistory, actionError, calls } = setup(t, id => id === 1 ? true : { success: true })
  await deleteHistory([second, first])
  assert.equal(actionError.value, '')
  t.mock.timers.tick(5000)
  assert.deepEqual(calls, [['delete', 2], ['delete', 1]])
})

test('整批删除等待最后一项，汇总同步抛错、拒绝和失败返回，不记录正文', async t => {
  const logs = ['error', 'warn', 'log', 'info', 'debug'].map(name => t.mock.method(console, name, () => {}))
  let finish
  const { deleteHistory, actionError, calls } = setup(t, id => {
    if (id === 0) throw new Error(first.content)
    if (id === 1) return new Promise(resolve => { finish = resolve })
    if (id === 2) return Promise.reject({ payload: second.content })
    if (id === 3) return false
    return { success: true }
  })
  const items = Array.from({ length: 5 }, (_, id) => ({ ...first, id }))
  const pending = deleteHistory(items)
  assert.equal(actionError.value, '')
  assert.deepEqual(calls, items.map(item => ['delete', item.id]))
  finish({ success: false, error: second.content })
  await pending
  assert.equal(actionError.value, '有 4 条记录删除失败。')
  t.mock.timers.tick(4000)
  assert.equal(actionError.value, '')
  assert.equal(calls.length, 5)
  for (const log of logs) assert.equal(log.mock.callCount(), 0)
})

test('缺少删除成功确认或存在冲突标记时都计入失败，下一批成功清除提示', async t => {
  const failures = [null, undefined, {}, { ok: true }, { success: 1 },
    { success: true, ok: false }, { success: true, error: first.content }]
  const { deleteHistory, actionError } = setup(t, id => id === 'retry' ? true : failures[id])
  await deleteHistory(failures.map((_, id) => ({ id })))
  assert.equal(actionError.value, `有 ${failures.length} 条记录删除失败。`)
  await deleteHistory([{ id: 'retry' }])
  assert.equal(actionError.value, '')
})

test('删除与写回共享提示，旧操作晚到或离开后不覆盖当前提示', async t => {
  let finish
  const { write, deleteHistory, actionError, resetActionNotice } = setup(t, id =>
    id === first.id ? new Promise(resolve => { finish = resolve }) : false
  )
  const writing = write([first], copy)
  await deleteHistory([second])
  finish(false)
  await writing
  assert.equal(actionError.value, '有 1 条记录删除失败。')
  const deleting = deleteHistory([first])
  resetActionNotice()
  finish(false)
  await deleting
  assert.equal(actionError.value, '')
})

test('单条历史按 ID、收藏和多选按原文各写一次，两种成功确认均不提示', async t => {
  const results = [true, { success: true }, { success: true, error: null }]
  const { write, actionError, calls } = setup(t, () => results.shift())
  await write([first], paste)
  assert.equal(actionError.value, '')
  await write([first], { ...copy, fromFavorites: true })
  assert.equal(actionError.value, '')
  await write([second, first], paste)
  assert.equal(actionError.value, '')
  assert.deepEqual(calls, [
    ['write', first.id, true],
    ['writeContent', { type: 'text', content: first.content }, false],
    ['writeContent', { type: 'text', content: `${second.content}\n${first.content}` }, true]
  ])
})

test('缺少成功确认或有明确失败标记时显示固定文案，提示消失也不重放粘贴', async t => {
  const failures = [
    false, null, undefined, {}, { ok: true }, { success: 1 }, { success: false, message: first.content },
    { success: true, error: first.content }, { success: true, ok: false }
  ]
  let result
  const { write, actionError, calls } = setup(t, () => result)
  for (result of failures) {
    await write([first], paste)
    assert.equal(actionError.value, '粘贴失败，请先检查目标窗口。')
    t.mock.timers.tick(3999)
    assert.ok(actionError.value)
    t.mock.timers.tick(1)
    assert.equal(actionError.value, '')
  }
  assert.deepEqual(calls, failures.map(() => ['write', first.id, true]))
})

test('两个写入接口均捕获同步异常和异步拒绝，不输出异常、结果或正文', async t => {
  const logs = ['error', 'warn', 'log', 'info', 'debug'].map(name => t.mock.method(console, name, () => {}))
  const { write, actionError, calls } = setup(t, () => {
    if (calls.length <= 2) throw new Error(first.content)
    if (calls.length <= 4) return Promise.reject({ payload: second.content })
    return { success: false, error: second.content }
  })
  for (let i = 0; i < 3; i++) {
    await write([first], copy)
    assert.equal(actionError.value, '复制失败，请重试。')
    await write([second, first], paste)
    assert.equal(actionError.value, '粘贴失败，请先检查目标窗口。')
  }
  assert.equal(calls.length, 6)
  for (const log of logs) assert.equal(log.mock.callCount(), 0)
})

test('不可合并的内容在本地提示，不回退到粘贴第一条或摘要', async t => {
  const { write, actionError, calls } = setup(t, () => true)
  const summary = { id: 3, type: 'text', preview: first.content }
  await write([first, summary], paste)
  assert.equal(actionError.value, '部分记录只有摘要，请单独复制原记录。')
  await write([{ type: 'file', files: [] }], { ...copy, fromFavorites: true })
  assert.equal(actionError.value, '无法写入所选内容，请重新选择。')
  assert.deepEqual(calls, [])
})

test('显式重试清除旧提示，旧请求晚到及离开页面后都不再显示错误', async t => {
  let result = false
  const { write, actionError, calls, resetActionNotice } = setup(t, () => result)
  await write([first], paste)
  assert.ok(actionError.value)
  let fail
  result = new Promise((resolve, reject) => { fail = reject })
  const delayed = write([first], paste)
  assert.equal(actionError.value, '')
  result = true
  await write([second], copy)
  fail(new Error(first.content))
  await delayed
  assert.equal(actionError.value, '')

  result = false
  const last = write([first], copy)
  resetActionNotice()
  await last
  t.mock.timers.tick(10000)
  assert.equal(actionError.value, '')
  assert.equal(calls.length, 4)
})
