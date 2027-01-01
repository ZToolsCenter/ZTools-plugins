import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { ref } from 'vue'
import { useSearchInput } from '../src/composables/useSearchInput.js'

function setup(overrides = {}) {
  const searchText = ref('')
  const host = {
    active: true, modal: false, inputs: [], focuses: 0,
    setSubInput(callback, placeholder, autoFocus) {
      this.inputs.push(callback)
      if (autoFocus) this.focuses++
    },
    subInputFocus() { this.focuses++ },
    ...overrides
  }
  return { host, searchText, ...useSearchInput(host, searchText, {
    isActive: () => host.active,
    isModalOpen: () => host.modal
  }) }
}

test('挂载、进入回放和快捷键共用注册；没有进入事件时只补一次聚焦', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const replay of [true, false]) {
    const { host, focusSearchInput } = setup()
    await focusSearchInput({ waitForEnter: true })
    assert.equal(host.focuses, 0)
    if (replay) await focusSearchInput()
    t.mock.timers.tick(500)
    await setImmediate()
    assert.equal(host.focuses, 1)
    await focusSearchInput()
    assert.equal(host.focuses, 2)
    assert.equal(host.inputs.length, 1)
  }
})

test('退出取消兜底，注册期间退出重进也只处理当前焦点和输入', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finish
  const { host, searchText, focusSearchInput, cancelFocus } = setup({
    setSubInput(callback) {
      this.inputs.push(callback)
      return new Promise(resolve => { finish = resolve })
    }
  })
  const mounting = focusSearchInput({ waitForEnter: true })
  host.active = false
  cancelFocus()
  host.inputs[0]({ text: '退出后' })
  assert.equal(searchText.value, '')
  host.active = true
  const entering = focusSearchInput()
  finish(true)
  await Promise.all([mounting, entering])
  assert.equal(host.inputs.length, 1)
  assert.equal(host.focuses, 1)
  host.inputs[0]({ text: '新关键词' })
  host.inputs[0](null)
  assert.equal(searchText.value, '新关键词')
  await focusSearchInput({ waitForEnter: true })
  cancelFocus()
  t.mock.timers.tick(500)
  await setImmediate()
  assert.equal(host.focuses, 1)
})

test('清空回送的空值不会取消聚焦，宿主已经接管焦点时不再请求', async () => {
  for (const success of [true, undefined]) {
    const { host, focusSearchInput } = setup({
      setSubInputValue(text) {
        this.inputs[0]({ text })
        if (success) this.focuses++
        return success
      }
    })
    await focusSearchInput({ clear: true })
    assert.equal(host.focuses, 1)
  }
})

test('延迟清空在退出、再次进入、打开弹窗或新输入后不能抢焦点', async () => {
  for (const scenario of ['out', 'enter', 'modal', 'input']) {
    let finish
    const { host, focusSearchInput, cancelFocus } = setup({
      setSubInputValue: () => new Promise(resolve => { finish = resolve })
    })
    const pending = focusSearchInput({ clear: true })
    await setImmediate()
    if (scenario === 'out') { host.active = false; cancelFocus() }
    if (scenario === 'enter') { cancelFocus(); await focusSearchInput() }
    if (scenario === 'modal') host.modal = true
    if (scenario === 'input') host.inputs[0]({ text: '连续输入' })
    finish()
    await pending
    assert.equal(host.focuses, scenario === 'enter' ? 1 : 0, scenario)
  }
})

test('设置、清空、聚焦的同步和异步异常只记录固定文案', async t => {
  const log = t.mock.method(console, 'error', () => {})
  const error = new Error('私密正文 /私密路径 私密关键词')
  for (const fail of [() => { throw error }, () => Promise.reject(error), () => false]) {
    const { focusSearchInput } = setup({ setSubInput: fail, setSubInputValue: fail, subInputFocus: fail })
    await focusSearchInput({ clear: true })
    assert.deepEqual(log.mock.calls.map(call => call.arguments), [
      ['设置搜索框失败'], ['清空搜索框失败'], ['聚焦搜索框失败']
    ])
    log.mock.resetCalls()
  }
})
