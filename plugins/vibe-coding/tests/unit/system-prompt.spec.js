import assert from 'node:assert/strict'
import test from 'node:test'
import { BASE_SYSTEM_PROMPT, buildSystemPrompt } from '../../src/engine/system-prompt.js'

test('系统提示词不重复工具定义已经提供的平台信息', () => {
  const prompt = buildSystemPrompt()

  assert.doesNotMatch(prompt, /运行环境|darwin|win32|Linux|Shell 工具/)
})

test('基础系统提示词只保留身份和跨工具行为约束', () => {
  assert.ok(BASE_SYSTEM_PROMPT.length < 100)
  assert.match(BASE_SYSTEM_PROMPT, /直接帮助用户完成任务/)
  assert.match(BASE_SYSTEM_PROMPT, /绑定工作区不代表要开发插件/)
  assert.doesNotMatch(BASE_SYSTEM_PROMPT, /工作规则|当前会话明确启用|工具确认状态/)
})

test('绑定工作区时提示词给出相对路径基准', () => {
  const prompt = buildSystemPrompt({ project: { name: '网站', path: '/tmp/site' } })

  assert.match(prompt, /工作区：网站（\/tmp\/site）/)
  assert.match(buildSystemPrompt(), /未绑定工作区/)
})
