import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createToolHandlers, createToolRegistry } = require('../../src-ztools/preload/runtime/tools/registry.js')
const { getLogicalToolNames } = require('../../src-ztools/preload/runtime/tools/catalog.js')
const { createSkillTool } = require('../../src-ztools/preload/runtime/tools/skill-tool.js')
const { createTaskTools } = require('../../src-ztools/preload/runtime/tools/task-tools.js')

/**
 * 创建记录调用参数的假工具服务。
 * @returns {{calls: Array<unknown[]>, services: Record<string, any>}} 调用记录和服务集合。
 */
function createFakeServices() {
  const calls = []
  const services = {
    getLocalRuntime: () => ({
      execute: async (name, args, context) => {
        calls.push(['local', name, args, context])
        return `local:${name}`
      },
    }),
    getBackgroundShells: () => ({
      start: (args, workingDirectory) => {
        calls.push(['background:start', args, workingDirectory])
        return { shell_id: 'shell-1', pid: 1 }
      },
      list: () => ['background:list'],
      readOutput: (args) => ['background:read', args.shell_id],
      kill: (args) => ['background:kill', args.shell_id],
    }),
    taskTools: {
      read: (args, context) => ['task:read', context.conversationId],
      write: (args, context) => ['task:write', args.tasks, context.conversationId],
    },
    skillTool: { execute: (args, context) => ['skill', args.skill, context.enabledSkills] },
    webTools: {
      webSearch: async (args) => ['web:search', args.query],
      webFetch: async (args) => ['web:fetch', args.url],
    },
  }
  return { calls, services }
}

/**
 * 创建绑定临时目录的工具调用入口。
 * @param {string} platform 宿主平台。
 * @returns {{registry: ReturnType<typeof createToolRegistry>, calls: Array<unknown[]>, workspaceRoot: string, defaultRoot: string, workspaceLookups: string[]}} 测试夹具。
 */
function createFixture(platform = 'darwin') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zvc-registry-'))
  const workspaceRoot = path.join(root, 'workspace-a')
  const defaultRoot = path.join(root, 'default', 'workspace')
  fs.mkdirSync(workspaceRoot)
  const workspaceLookups = []
  const { calls, services } = createFakeServices()
  const registry = createToolRegistry({
    platform,
    handlers: createToolHandlers(services),
    requireWorkspace: (id) => {
      workspaceLookups.push(id)
      if (id !== 'ws-a') throw new Error('工作区不存在或已被移除')
      return { id, path: workspaceRoot }
    },
    getDefaultWorkingDirectory: () => defaultRoot,
  })
  return { registry, calls, workspaceRoot, defaultRoot, workspaceLookups }
}

test('分发表覆盖目录中的全部逻辑工具以及动态 Skill', () => {
  const { registry } = createFixture()

  assert.deepEqual(new Set(registry.toolNames()), new Set([...getLogicalToolNames(), 'Skill']))
})

test('本地工具在默认工作目录执行并收到完整调用上下文', async () => {
  const { registry, calls, defaultRoot } = createFixture()
  const onUpdate = () => {}

  const result = await registry.invoke('', 'read', { path: 'a.txt' }, { callId: 'call-1', supportsImages: true, conversationId: 'c1' }, onUpdate)

  assert.equal(result, 'local:read')
  assert.equal(fs.existsSync(defaultRoot), true)
  assert.deepEqual(calls, [['local', 'read', { path: 'a.txt' }, {
    callId: 'call-1',
    workspace: null,
    workingDirectory: defaultRoot,
    supportsImages: true,
    onUpdate,
  }]])
})

test('绑定工作区时文件、搜索和前台 Shell 在工作区根目录执行', async () => {
  const { registry, calls, workspaceRoot, workspaceLookups } = createFixture()

  for (const name of ['write', 'edit', 'grep', 'find', 'ls', 'bash']) {
    await registry.invoke('ws-a', name, { command: 'pwd' }, { callId: name })
  }

  assert.deepEqual(workspaceLookups, ['ws-a', 'ws-a', 'ws-a', 'ws-a', 'ws-a', 'ws-a'])
  assert.deepEqual(calls.map((call) => [call[1], call[3].workingDirectory, call[3].workspace.id, call[3].supportsImages]), [
    ['write', path.resolve(workspaceRoot), 'ws-a', false],
    ['edit', path.resolve(workspaceRoot), 'ws-a', false],
    ['grep', path.resolve(workspaceRoot), 'ws-a', false],
    ['find', path.resolve(workspaceRoot), 'ws-a', false],
    ['ls', path.resolve(workspaceRoot), 'ws-a', false],
    ['bash', path.resolve(workspaceRoot), 'ws-a', false],
  ])
})

test('后台 Shell、任务、网页和 Skill 分别交给对应服务', async () => {
  const { registry, calls, workspaceRoot } = createFixture()

  assert.deepEqual(await registry.invoke('ws-a', 'bash', { command: 'npm run dev', background: true }), { shell_id: 'shell-1', pid: 1 })
  assert.deepEqual(calls, [['background:start', { command: 'npm run dev', background: true }, path.resolve(workspaceRoot)]])
  assert.deepEqual(await registry.invoke('', 'list_background_shells'), ['background:list'])
  assert.deepEqual(await registry.invoke('', 'read_background_shell_output', { shell_id: 's' }), ['background:read', 's'])
  assert.deepEqual(await registry.invoke('', 'kill_background_shell', { shell_id: 's' }), ['background:kill', 's'])
  assert.deepEqual(await registry.invoke('', 'task_read', {}, { conversationId: 'c1' }), ['task:read', 'c1'])
  assert.deepEqual(await registry.invoke('', 'task_write', { tasks: [] }, { conversationId: 'c1' }), ['task:write', [], 'c1'])
  assert.deepEqual(await registry.invoke('', 'builtin_web_search', { query: 'q' }), ['web:search', 'q'])
  assert.deepEqual(await registry.invoke('', 'builtin_web_fetch', { url: 'https://a.test' }), ['web:fetch', 'https://a.test'])
  assert.deepEqual(await registry.invoke('', 'Skill', { skill: 'demo' }, { enabledSkills: ['demo'] }), ['skill', 'demo', ['demo']])
})

test('模型侧 Shell 名称必须匹配宿主平台方言', async () => {
  const mac = createFixture('darwin')
  await assert.rejects(mac.registry.invoke('', 'powershell', { command: 'dir' }), /powershell 工具只在 Windows 中可用/)

  const windows = createFixture('win32')
  await assert.rejects(windows.registry.invoke('', 'bash', { command: 'ls' }), /Windows 中请使用 powershell 工具执行命令/)
  assert.equal(await windows.registry.invoke('', 'powershell', { command: 'dir' }, { callId: 'w' }), 'local:bash')
  assert.equal(windows.calls[0][1], 'bash')
})

test('未知工具与失效工作区都返回可读错误', async () => {
  const { registry, calls } = createFixture()

  await assert.rejects(registry.invoke('', 'rm_everything', {}), { message: '未知工具：rm_everything' })
  await assert.rejects(registry.invoke('missing', 'read', { path: 'a' }), { message: '工作区不存在或已被移除' })
  assert.deepEqual(calls, [])
})

test('Skill 只加载当前会话启用且未禁用的 Skill', () => {
  const skills = [
    { id: 'develop-ztools-plugin', name: '开发 ZTools 插件', disabled: false },
    { id: 'disabled-skill', name: 'Disabled', disabled: true },
  ]
  const loaded = []
  const tool = createSkillTool({
    getSkills: () => skills,
    resolveSkillInvocation: (name, args) => {
      loaded.push([name, args.task])
      return { skill: name }
    },
  })

  assert.deepEqual(tool.execute({ skill: 'develop-ztools-plugin', task: 't' }, { enabledSkills: ['develop-ztools-plugin'] }), { skill: 'develop-ztools-plugin' })
  // 允许使用显示名称匹配已启用的 Skill。
  assert.deepEqual(tool.execute({ skill: '开发 ZTools 插件' }, { enabledSkills: ['开发 ZTools 插件'] }), { skill: '开发 ZTools 插件' })
  assert.throws(() => tool.execute({ skill: 'develop-ztools-plugin' }, { enabledSkills: [] }), { message: 'Skill "develop-ztools-plugin" 未在当前会话中启用' })
  assert.throws(() => tool.execute({ skill: 'disabled-skill' }, { enabledSkills: ['disabled-skill'] }), /未在当前会话中启用/)
  assert.throws(() => tool.execute({ skill: 'missing' }, { enabledSkills: ['missing'] }), /未在当前会话中启用/)
  assert.deepEqual(loaded, [['develop-ztools-plugin', 't'], ['开发 ZTools 插件', undefined]])
})

test('任务工具要求有效所属会话并规范化完整清单', () => {
  const documents = new Map([['c1', { id: 'c1', tasks: [{ content: ' 已保存 ', status: 'completed' }, { content: '', status: 'pending' }] }]])
  const tools = createTaskTools({ getConversationDocument: (id) => documents.get(id) || null })

  assert.deepEqual(tools.read({}, { conversationId: 'c1' }), [{ content: '已保存', status: 'completed' }])
  assert.deepEqual(tools.write({ tasks: [{ content: '写测试', status: 'doing' }] }, { conversationId: 'c1' }), {
    ok: true,
    tasks: [{ content: '写测试', status: 'pending' }],
  })
  assert.throws(() => tools.read({}, { conversationId: 'missing' }), { message: '任务清单缺少有效的所属会话' })
  assert.throws(() => tools.write({ tasks: [] }, {}), { message: '任务清单缺少有效的所属会话' })
})
