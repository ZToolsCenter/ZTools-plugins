import assert from 'node:assert/strict'
import test from 'node:test'
import actionPreferences from '../src-ztools/preload/action-preferences.js'
import viewPreferences from '../src-ztools/preload/view-preferences.js'
import { useViewPreferences } from '../src/composables/useViewPreferences.js'

const { createViewPreferences } = viewPreferences
const key = 'clipbook-view-preferences'

test('缺失或非法布局回退紧凑列表，非法选择不写入', () => {
  for (const value of [null, undefined, 'split', {}, { layout: 'other' }]) {
    const preferences = createViewPreferences({ getItem: () => value, setItem: assert.fail })
    assert.deepEqual(preferences.read(), { layout: 'compact', hoverPreview: false, splitPercent: 40 })
    assert.throws(() => preferences.save('other'), TypeError)
  }
})

test('布局独立持久化，重开与外部改动不影响双击和回车', () => {
  const records = new Map()
  const storage = {
    getItem: k => records.get(k),
    setItem: (k, value) => records.set(k, value)
  }
  const actions = actionPreferences.createActionPreferences(storage)
  actions.save('enter', 'copy')
  const view = useViewPreferences(createViewPreferences(storage))
  view.chooseLayout('split')
  assert.deepEqual(records.get(key), { layout: 'split', hoverPreview: false, splitPercent: 40 })
  assert.deepEqual(actions.read(), { doubleClick: 'paste', enter: 'copy' })
  actions.save('doubleClick', 'copy')
  const reopened = useViewPreferences(createViewPreferences(storage))
  reopened.loadLayout()
  assert.equal(reopened.split.value, true)
  view.chooseLayout('compact')
  reopened.loadLayout({ keepUnsaved: true })
  assert.equal(reopened.layout.value, 'compact')
  assert.deepEqual(actions.read(), { doubleClick: 'copy', enter: 'copy' })
})

test('低于 720 px 只改变实际布局，恢复、重读和重复选择均不写入', () => {
  const writes = []
  const view = useViewPreferences(createViewPreferences({
    getItem: () => ({ layout: 'split' }),
    setItem: (k, value) => writes.push([k, value])
  }))
  view.loadLayout()
  for (const width of [800, 719, 360, 720, 0, 900]) {
    view.resize(width)
    assert.equal(view.layout.value, 'split')
    assert.equal(view.split.value, width >= 720)
    view.chooseLayout('split')
  }
  assert.deepEqual(writes, [])
  view.resize(390)
  view.chooseLayout('compact')
  view.resize(800)
  assert.equal(view.split.value, false)
  assert.deepEqual(writes, [[key, { layout: 'compact', hoverPreview: false, splitPercent: 40 }]])
})

test('旧布局默认关闭悬停预览，切换布局和重开保留显式选择，拒绝非布尔值', () => {
  let stored = { layout: 'split' }
  const prefs = createViewPreferences({ getItem: () => stored, setItem: (_, value) => { stored = value } })
  const view = useViewPreferences(prefs)
  view.loadLayout()
  assert.equal(view.hoverPreview.value, false)
  view.chooseHoverPreview(true)
  view.chooseLayout('compact')
  assert.deepEqual(stored, { layout: 'compact', hoverPreview: true, splitPercent: 40 })
  prefs.save('split')
  const reopened = useViewPreferences(prefs)
  reopened.loadLayout()
  assert.equal(reopened.hoverPreview.value, true)
  reopened.chooseHoverPreview(false)
  view.loadLayout({ keepUnsaved: true })
  assert.equal(view.hoverPreview.value, false)
  assert.throws(() => prefs.save('split', 'true'), TypeError)
  stored.hoverPreview = 'true'
  assert.equal(prefs.read().hoverPreview, false)
})

test('分栏默认 40:60，无效比例不写入，旧接口切换布局、窄窗和重开保留比例', () => {
  let stored = { layout: 'split', hoverPreview: true }
  const prefs = createViewPreferences({ getItem: () => stored, setItem: (_, value) => { stored = value } })
  const view = useViewPreferences(prefs)
  view.loadLayout()
  assert.equal(view.splitPercent.value, 40)
  for (const invalid of ['55', null, NaN, 29.9, 65.1]) {
    stored.splitPercent = invalid
    assert.equal(prefs.read().splitPercent, 40)
    assert.throws(() => prefs.save('split', true, invalid), TypeError)
    view.chooseSplitPercent(invalid)
    assert.equal(view.splitPercent.value, 40)
  }
  for (const percent of [30, 65, 48.5]) {
    view.chooseSplitPercent(percent)
    assert.deepEqual(stored, { layout: 'split', hoverPreview: true, splitPercent: percent })
  }
  view.resize(360)
  prefs.save('compact', false)
  const reopened = useViewPreferences(prefs)
  reopened.loadLayout()
  reopened.chooseLayout('split')
  assert.equal(reopened.splitPercent.value, 48.5)
  assert.equal(stored.splitPercent, 48.5)
})

test('分栏比例保存失败仍可调整，打开设置保留本次调整', t => {
  t.mock.method(console, 'error', () => {})
  const view = useViewPreferences(createViewPreferences({ getItem: () => ({ layout: 'split' }), setItem: () => false }))
  view.loadLayout()
  view.chooseSplitPercent(50)
  view.loadLayout({ keepUnsaved: true })
  assert.match(view.layoutError.value, /分栏比例未保存/)
  assert.equal(view.splitPercent.value, 50)
  view.loadLayout()
  assert.equal(view.splitPercent.value, 40)
})

test('悬停预览保存失败时只在本次生效', t => {
  t.mock.method(console, 'error', () => {})
  const view = useViewPreferences(createViewPreferences({ getItem: () => ({ layout: 'split' }), setItem: () => false }))
  view.loadLayout()
  view.chooseHoverPreview(true)
  view.loadLayout({ keepUnsaved: true })
  assert.match(view.layoutError.value, /悬停预览未保存/)
  assert.equal(view.hoverPreview.value, true)
  view.loadLayout()
  assert.equal(view.hoverPreview.value, false)
  assert.equal(view.layoutError.value, '')
})

test('存储拒绝写入或抛错时保留本次选择，读取异常不丢失已有布局', t => {
  t.mock.method(console, 'error', () => {})
  for (const result of [false, { ok: false }, { error: '失败' }, new Error('存储不可用')]) {
    const storage = {
      getItem: () => ({ layout: 'compact' }),
      setItem: () => {
        if (result instanceof Error) throw result
        return result
      }
    }
    const view = useViewPreferences(createViewPreferences(storage))
    view.chooseLayout('split')
    assert.match(view.layoutError.value, /布局未保存/)
    view.loadLayout({ keepUnsaved: true })
    assert.equal(view.split.value, true)
    storage.getItem = () => { throw new Error('读取失败') }
    view.loadLayout()
    assert.equal(view.layout.value, 'split')
    storage.getItem = () => null
    view.loadLayout()
    assert.equal(view.layout.value, 'compact')
    assert.equal(view.layoutError.value, '')
  }
})
