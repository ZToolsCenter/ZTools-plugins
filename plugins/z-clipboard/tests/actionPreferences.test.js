import assert from 'node:assert/strict'
import test from 'node:test'
import actionPreferences from '../src-ztools/preload/action-preferences.js'

const { createActionPreferences } = actionPreferences

test('defaults missing or invalid clipboard actions to paste', () => {
  for (const stored of [null, 'bad-value', { doubleClick: 'unknown', enter: false }]) {
    const preferences = createActionPreferences({ getItem: () => stored })
    assert.deepEqual(preferences.read(), { doubleClick: 'paste', enter: 'paste' })
  }
})

test('saves both preferences independently and reads them from a new instance', () => {
  let value = null
  const storage = {
    getItem: () => value,
    setItem: (_key, next) => { value = next }
  }
  const preferences = createActionPreferences(storage)
  assert.deepEqual(preferences.save('doubleClick', 'copy'), { doubleClick: 'copy', enter: 'paste' })
  assert.deepEqual(preferences.save('enter', 'copy'), { doubleClick: 'copy', enter: 'copy' })
  assert.deepEqual(createActionPreferences(storage).read(), { doubleClick: 'copy', enter: 'copy' })
  assert.deepEqual(preferences.save('doubleClick', 'paste'), { doubleClick: 'paste', enter: 'copy' })
})

test('rejects unknown settings and reports rejected writes', () => {
  const preferences = createActionPreferences({
    getItem: () => null,
    setItem: () => ({ ok: false })
  })
  assert.throws(() => preferences.save('enter', 'unknown'), TypeError)
  assert.throws(() => preferences.save('somethingElse', 'copy'), TypeError)
  assert.throws(() => preferences.save('enter', 'copy'), /保存失败/)
})
