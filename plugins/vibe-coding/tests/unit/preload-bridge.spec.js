import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const pluginDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zvc-bridge-'))
const storage = new Map()
const documents = new Map()
const pluginOutHandlers = []
const hostChats = []

// preload 在真实宿主中读取 window.ztools；测试用内存实现替代数据库、存储和 AI 接口。
globalThis.window = {
  ztools: {
    dbStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, value),
    },
    db: {
      get: (id) => documents.get(id) || null,
      put: (document) => {
        const rev = `${Number(document._rev?.split('-')[0] || 0) + 1}-test`
        documents.set(document._id, { ...structuredClone(document), _rev: rev })
        return { ok: true, id: document._id, rev }
      },
      allDocs: (prefix) => [...documents.values()].filter((document) => document._id.startsWith(prefix)),
      remove: (document) => {
        documents.delete(document._id)
        return { ok: true, id: document._id }
      },
    },
    getPath: (name) => (name === 'pluginData' ? pluginDataRoot : ''),
    onPluginOut: (handler) => pluginOutHandlers.push(handler),
    allAiModels: async () => [{ value: 'model-a', modelId: 'a' }],
    aiChat: (options, onEvent) => {
      hostChats.push(options)
      onEvent({ type: 'content', delta: 'hi' })
      const request = Promise.resolve({ content: 'hi', tool_calls: [] })
      request.abort = () => {}
      return request
    },
  },
}
for (const key of ['ZVC_WORKSPACE_ROOT', 'ZVC_SKILL_ROOT', 'ZVC_TOOL_BINARY_ROOT', 'ZVC_TOOL_OUTPUT_ROOT']) delete process.env[key]
process.env.ZVC_DEBUG = '1'
require('../../src-ztools/preload/services.js')
const bridge = globalThis.window.zvcBridge

const EXPECTED_METHODS = [
  'getInitialState',
  'createWorkspace',
  'importWorkspace',
  'saveCollapsedWorkspaces',
  'createConversation',
  'getConversationHistoryPage',
  'releaseConversation',
  'setConversationWorkspace',
  'archiveConversation',
  'forkConversation',
  'updateConversation',
  'setActiveConversation',
  'setActiveConversationPointer',
  'getConversationById',
  'getConversationExecutionMessages',
  'getConversationStorageInfo',
  'saveConversationState',
  'commitConversationChanges',
  'getSkills',
  'getSkillToolDefinition',
  'saveSelectedModel',
  'saveAutoApproveTools',
  'saveStreamBatchIntervalMs',
  'saveAutoCompactionThresholdPercent',
  'saveToolConcurrencyLimit',
  'getHostModels',
  'chat',
  'summarizeContext',
  'abortChat',
  'getToolCatalog',
  'invokeTool',
  'cancelTool',
  'saveImageAttachment',
  'readImageAttachment',
  'openPath',
  'openWorkspace',
]

test('preload 入口暴露完整的桥接方法集合并注册退出清理', () => {
  assert.deepEqual(Object.keys(bridge).sort(), [...EXPECTED_METHODS].sort())
  for (const name of EXPECTED_METHODS) assert.equal(typeof bridge[name], 'function', name)
  assert.equal(pluginOutHandlers.length, 1)
})

test('初始状态保留原有字段并追加设置可选值', () => {
  const initial = bridge.getInitialState()

  assert.deepEqual(Object.keys(initial), [
    'workspaces',
    'conversations',
    'runtimePlatform',
    'selectedModel',
    'autoApproveTools',
    'streamBatchIntervalMs',
    'autoCompactionThresholdPercent',
    'toolConcurrencyLimit',
    'activeConversationId',
    'workspacePath',
    'collapsedWorkspaceIds',
    'skillRoot',
    'skills',
    'settingOptions',
  ])
  assert.equal(initial.runtimePlatform, process.platform)
  assert.equal(initial.workspacePath, path.join(pluginDataRoot, 'workspace'))
  assert.equal(initial.skillRoot, path.join(pluginDataRoot, 'skill'))
  assert.equal(initial.autoApproveTools, true)
  assert.equal(initial.streamBatchIntervalMs, 50)
  assert.equal(initial.autoCompactionThresholdPercent, 70)
  assert.equal(initial.toolConcurrencyLimit, 10)
  assert.deepEqual(initial.settingOptions.toolConcurrencyLimit, [1, 2, 3, 5, 10, 15, 20])
})

test('设置保存方法返回规范化值并反映到初始状态', () => {
  assert.equal(bridge.saveStreamBatchIntervalMs(5000), 1000)
  assert.equal(bridge.saveAutoCompactionThresholdPercent(10), 50)
  assert.equal(bridge.saveToolConcurrencyLimit(3), 3)
  assert.equal(bridge.saveAutoApproveTools(0), false)
  assert.equal(bridge.saveSelectedModel('model-a'), true)

  const initial = bridge.getInitialState()
  assert.equal(initial.streamBatchIntervalMs, 1000)
  assert.equal(initial.autoCompactionThresholdPercent, 50)
  assert.equal(initial.toolConcurrencyLimit, 3)
  assert.equal(initial.autoApproveTools, false)
  assert.equal(initial.selectedModel, 'model-a')
})

test('工具目录按当前宿主平台下发', () => {
  const catalog = bridge.getToolCatalog()
  const expectedPlatform = ['darwin', 'linux', 'win32'].includes(process.platform) ? process.platform : 'unknown'

  assert.equal(catalog.platform, expectedPlatform)
  assert.deepEqual(catalog.groups.map((group) => group.id), ['files', 'search', 'shell', 'tasks', 'web'])
  for (const tool of catalog.groups.flatMap((group) => group.tools)) {
    assert.deepEqual(Object.keys(tool), ['name', 'modelName', 'mode', 'description', 'definition'])
  }
})

test('会话方法在解构调用时仍可工作并保持原有返回结构', async () => {
  const created = bridge.createConversation({ title: '桥接测试' })
  assert.equal(created.title, '桥接测试')
  assert.deepEqual(created.messages, [])
  assert.equal(bridge.getInitialState().activeConversationId, created.id)

  const { archiveConversation, saveConversationState, getConversationById } = bridge
  assert.equal(saveConversationState(created.id, { title: '已改名' }).title, '已改名')
  assert.equal(archiveConversation(created.id).archived, true)
  assert.equal(getConversationById(created.id).archived, true)

  const message = { id: 'm1', turnId: 't1', role: 'user', content: '你好' }
  bridge.commitConversationChanges(created.id, { state: { tasks: [{ content: '任务', status: 'pending' }] }, upserts: [message] })
  assert.deepEqual(bridge.getConversationExecutionMessages(created.id).map((item) => item.id), ['m1'])
  assert.deepEqual(bridge.getConversationById(created.id).tasks, [{ content: '任务', status: 'pending' }])
  assert.equal(bridge.getConversationStorageInfo(created.id).root, path.join(pluginDataRoot, 'sessions'))
  assert.equal(bridge.setActiveConversationPointer(created.id).id, created.id)
  // 归档会话保留日志，但不再出现在侧边栏列表中。
  assert.equal(bridge.getInitialState().conversations.some((item) => item.id === created.id), false)
  const visible = bridge.createConversation({})
  assert.equal(bridge.getInitialState().conversations.some((item) => item.id === visible.id), true)
})

test('工具调用经由统一分发表执行并保留错误语义', async () => {
  const { id } = bridge.createConversation({})

  assert.deepEqual(await bridge.invokeTool('', 'task_write', { tasks: [{ content: '写代码', status: 'in_progress' }] }, { conversationId: id }), {
    ok: true,
    tasks: [{ content: '写代码', status: 'in_progress' }],
  })
  await assert.rejects(bridge.invokeTool('', 'no_such_tool', {}), { message: '未知工具：no_such_tool' })
  await assert.rejects(bridge.invokeTool('missing-workspace', 'read', { path: 'a' }), { message: '工作区不存在或已被移除' })
  assert.equal(bridge.cancelTool('unknown-call'), false)
})

test('随包内置 Skill 从插件根目录同步并可通过 Skill 工具加载', async () => {
  const skills = bridge.getSkills()
  const bundled = skills.find((skill) => skill.id === 'develop-ztools-plugin')

  assert.ok(bundled)
  assert.equal(bundled.path, path.join(pluginDataRoot, 'skill', 'develop-ztools-plugin'))
  assert.equal(bridge.getSkillToolDefinition(['develop-ztools-plugin']).function.name, 'Skill')
  const loaded = await bridge.invokeTool('', 'Skill', { skill: 'develop-ztools-plugin' }, { enabledSkills: ['develop-ztools-plugin'] })
  assert.equal(loaded.skill, 'develop-ztools-plugin')
  assert.match(loaded.instructions, /### Skill Directory/)
  await assert.rejects(bridge.invokeTool('', 'Skill', { skill: 'develop-ztools-plugin' }, { enabledSkills: [] }), /未在当前会话中启用/)
})

test('模型请求通过宿主 AI 接口发出并保留调试窗口全局变量', async () => {
  const events = []
  const response = await bridge.chat({ model: 'model-a', messages: [{ role: 'user', content: 'x' }] }, (event) => events.push(event))

  assert.deepEqual(response, { content: 'hi', tool_calls: [] })
  assert.equal(events[0].type, 'request')
  assert.deepEqual(events[1], { type: 'content', delta: 'hi' })
  assert.equal(hostChats.at(-1).streamBatchIntervalMs, 1000)
  assert.equal(Array.isArray(globalThis.window.__zvcDebugRequests), true)
  assert.equal(Array.isArray(globalThis.window.__zvcDebugResponses), true)
  assert.equal(bridge.abortChat(events[0].requestId), false)
  assert.deepEqual(await bridge.getHostModels(), [{ value: 'model-a', modelId: 'a' }])
})

test('插件退出清理可以安全执行', () => {
  assert.doesNotThrow(() => pluginOutHandlers[0]())
})
