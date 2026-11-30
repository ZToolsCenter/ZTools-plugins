import assert from 'node:assert/strict'
import test from 'node:test'
import { createModelOptions, normalizeHostReasoningConfig, resolveHostModelKey } from '../../src/engine/model-options.js'

const options = createModelOptions([
  { value: 'host-1', modelId: 'gpt-x', label: 'GPT X', contextWindow: 128000 },
  { value: 'host-2', modelId: 'shared', label: 'Shared A' },
  { value: 'host-3', modelId: 'shared', label: 'Shared B' },
  { value: '', modelId: 'missing-value' },
])

test('宿主模型条目缺少稳定标识时被过滤', () => {
  assert.deepEqual(options.map((option) => option.value), ['host-1', 'host-2', 'host-3'])
  assert.deepEqual(options[0].inputModalities, ['text'])
  assert.equal(options[0].contextWindow, 128000)
})

test('旧模型键只在模型 ID 唯一时迁移到宿主标识', () => {
  assert.equal(resolveHostModelKey(options, 'host-1'), 'host-1')
  assert.equal(resolveHostModelKey(options, 'provider::gpt-x'), 'host-1')
  assert.equal(resolveHostModelKey(options, 'gpt-x'), 'host-1')
  // 同名模型来自不同供应商时不静默绑定。
  assert.equal(resolveHostModelKey(options, 'provider::shared'), '')
  assert.equal(resolveHostModelKey(options, ''), '')
})

test('推理配置把 none 规范为 off，并丢弃未知或重复的强度', () => {
  assert.deepEqual(
    normalizeHostReasoningConfig({ efforts: ['none', 'high', 'high', 'turbo', { id: 'low', label: '省' }], defaultEffort: 'none' }),
    {
      efforts: [{ id: 'off', label: '关闭' }, { id: 'high', label: '高' }, { id: 'low', label: '省' }],
      defaultEffort: 'off',
    },
  )
  assert.equal(normalizeHostReasoningConfig({ efforts: ['turbo'] }), null)
  assert.equal(normalizeHostReasoningConfig(null), null)
})
