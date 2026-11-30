import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const settings = require('../../src-ztools/preload/settings.js')

/**
 * 安装内存版 ZTools 插件存储，并返回底层数据表。
 * @returns {Map<string, unknown>} 存储数据。
 */
function installMemoryStorage() {
  const values = new Map()
  globalThis.window = {
    ztools: {
      dbStorage: {
        getItem: (key) => (values.has(key) ? values.get(key) : null),
        setItem: (key, value) => values.set(key, value),
      },
    },
  }
  return values
}

test('未保存设置时返回统一默认值', () => {
  installMemoryStorage()

  assert.deepEqual(settings.readSettings(), {
    autoApproveTools: true,
    streamBatchIntervalMs: 50,
    autoCompactionThresholdPercent: 70,
    toolConcurrencyLimit: 10,
  })
  assert.equal(settings.readSelectedModel(), '')
})

test('设置规范化统一默认值和上下限', () => {
  assert.equal(settings.normalizeStreamBatchIntervalMs(-1), 50)
  assert.equal(settings.normalizeStreamBatchIntervalMs('abc'), 50)
  assert.equal(settings.normalizeStreamBatchIntervalMs(0), 0)
  assert.equal(settings.normalizeStreamBatchIntervalMs(33.6), 34)
  assert.equal(settings.normalizeStreamBatchIntervalMs(1500), 1000)
  assert.equal(settings.normalizeAutoCompactionThresholdPercent(10), 50)
  assert.equal(settings.normalizeAutoCompactionThresholdPercent(99), 95)
  assert.equal(settings.normalizeAutoCompactionThresholdPercent(Number.NaN), 70)
  assert.equal(settings.normalizeAutoCompactionThresholdPercent(72.4), 72)
  assert.equal(settings.normalizeToolConcurrencyLimit(0), 1)
  assert.equal(settings.normalizeToolConcurrencyLimit(99), 50)
  assert.equal(settings.normalizeToolConcurrencyLimit('x'), 10)
  assert.equal(settings.normalizeToolConcurrencyLimit(3.5), 4)
})

test('设置可选值随初始状态下发且都满足规范化范围', () => {
  const options = settings.getSettingOptions()

  assert.deepEqual(options, {
    streamBatchIntervalMs: [0, 20, 30, 50, 100, 200],
    autoCompactionThresholdPercent: [50, 60, 70, 75, 80, 85, 90, 95],
    toolConcurrencyLimit: [1, 2, 3, 5, 10, 15, 20],
  })
  for (const value of options.streamBatchIntervalMs) assert.equal(settings.normalizeStreamBatchIntervalMs(value), value)
  for (const value of options.autoCompactionThresholdPercent) assert.equal(settings.normalizeAutoCompactionThresholdPercent(value), value)
  for (const value of options.toolConcurrencyLimit) assert.equal(settings.normalizeToolConcurrencyLimit(value), value)
  // 返回副本，页面修改不会污染下一次读取。
  options.toolConcurrencyLimit.push(99)
  assert.deepEqual(settings.getSettingOptions().toolConcurrencyLimit, [1, 2, 3, 5, 10, 15, 20])
})

test('保存设置返回并持久化实际写入的规范化值', () => {
  const values = installMemoryStorage()
  const { STORAGE_KEYS } = settings

  assert.equal(settings.saveStreamBatchIntervalMs(5000), 1000)
  assert.equal(settings.saveAutoCompactionThresholdPercent(100), 95)
  assert.equal(settings.saveToolConcurrencyLimit(0), 1)
  assert.equal(settings.saveAutoApproveTools(0), false)
  assert.equal(values.get(STORAGE_KEYS.streamBatchIntervalMs), 1000)
  assert.equal(values.get(STORAGE_KEYS.autoCompactionThresholdPercent), 95)
  assert.equal(values.get(STORAGE_KEYS.toolConcurrencyLimit), 1)
  assert.equal(values.get(STORAGE_KEYS.autoApproveTools), false)
  assert.deepEqual(settings.readSettings(), {
    autoApproveTools: false,
    streamBatchIntervalMs: 1000,
    autoCompactionThresholdPercent: 95,
    toolConcurrencyLimit: 1,
  })

  assert.equal(settings.saveAutoApproveTools('yes'), true)
  assert.equal(values.get(STORAGE_KEYS.autoApproveTools), true)
  assert.equal(settings.saveSelectedModel(42), true)
  assert.equal(settings.readSelectedModel(), '42')
})

test('存储读取失败时回退默认值，写入只保存可序列化的普通数据', () => {
  globalThis.window = {
    ztools: {
      dbStorage: {
        getItem: () => { throw new Error('db locked') },
        setItem: () => {},
      },
    },
  }
  assert.equal(settings.readStorage('any', 'fallback'), 'fallback')
  assert.equal(settings.readSettings().toolConcurrencyLimit, 10)

  const values = installMemoryStorage()
  settings.writeStorage('plain', { nested: { list: [1, 2] }, skip: undefined })
  assert.deepEqual(values.get('plain'), { nested: { list: [1, 2] } })
  settings.writeStorage('bigint', { value: 1n })
  assert.equal(values.get('bigint'), null)
})
