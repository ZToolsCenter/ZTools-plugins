import assert from 'node:assert/strict'
import test from 'node:test'
import viewPreferences from '../src-ztools/preload/view-preferences.js'
import { useAppearance, themes } from '../src/composables/useAppearance.js'

function setup() {
  const data = new Map()
  const prefs = viewPreferences.createViewPreferences({
    getItem: k => data.get(k),
    setItem: (k, v) => data.set(k, v)
  })
  return { prefs, data }
}

test('标签顺序与主题分开持久化，忽略已删除分类并补上新增分类', () => {
  const { prefs } = setup()
  const first = useAppearance(prefs)
  first.reorder(['favorite', 'legacy', 'image'])
  first.chooseTheme('#155D98')
  prefs.save('split', true, 35)
  const next = useAppearance(prefs)
  next.loadAppearance()
  assert.deepEqual(next.tabs.value.map(tab => tab.key), ['favorite','image','all','text','code','link','file'])
  assert.equal(next.theme.value, '#155d98')
  assert.equal(next.colors.value['--theme-dark'], '#89c6ff')
  next.reorder([])
  assert.equal(next.tabs.value[0].key, 'all')
  assert.equal(prefs.readTheme(), '#155d98')
  assert.equal(prefs.read().splitPercent, 35)
})

test('非法颜色和重复键不可写入，损坏的存储回退默认，写失败保留当前选择', () => {
  const { prefs, data } = setup()
  for (const color of [null, 5, ['#123456'], 'red', '#ffffff00']) assert.throws(() => prefs.saveTheme(color), TypeError)
  for (const keys of [null, ['text','text'], [42], ['']]) assert.throws(() => prefs.saveOrder(keys), TypeError)
  data.set('clipbook-theme-color', 'red')
  data.set('clipbook-tab-order', ['text', 'text'])
  const view = useAppearance(prefs)
  view.loadAppearance()
  assert.equal(view.theme.value, themes[0].color)
  assert.deepEqual(view.tabs.value.map(tab => tab.key), ['all','text','code','link','image','file','favorite'])
  const broken = useAppearance(viewPreferences.createViewPreferences({ setItem: () => ({ success:false }) }))
  broken.chooseTheme('#ff1133')
  assert.match(broken.error.value, /主题/)
  assert.equal(broken.theme.value, themes[0].color)
  broken.reorder(['image'])
  assert.match(broken.error.value, /顺序/)
  assert.equal(broken.tabs.value[0].key, 'all')
})

test('自选极亮和极暗主题适配浅色与深色背景', () => {
  const view = useAppearance(setup().prefs)
  for (const color of ['#ffffff', '#000000']) {
    view.chooseTheme(color)
    assert.equal(view.theme.value, color)
    const channel = key => Number(view.colors.value[key].match(/\d+/)[0])
    assert.ok(channel('--theme-light') < 110)
    assert.ok(channel('--theme-dark') > 180)
  }
})
