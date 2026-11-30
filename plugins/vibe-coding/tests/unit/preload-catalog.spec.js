import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  TOOL_GROUPS,
  getLogicalToolNames,
  getToolCatalog,
  getToolExecutionMode,
} = require('../../src-ztools/preload/runtime/tools/catalog.js')
const { SHELL_TIMEOUTS } = require('../../src-ztools/preload/runtime/tools/shell-policy.js')

/**
 * 在工具目录中按逻辑名称查找工具条目。
 * @param {ReturnType<typeof getToolCatalog>} catalog 工具目录。
 * @param {string} name 逻辑工具名称。
 * @returns {Record<string, any>|undefined} 工具条目。
 */
function findTool(catalog, name) {
  return catalog.groups.flatMap((group) => group.tools).find((tool) => tool.name === name)
}

test('工具目录保留能力面板的分组、标签和逻辑工具顺序', () => {
  const catalog = getToolCatalog('darwin')

  assert.deepEqual(catalog.groups.map((group) => [group.id, group.label]), [
    ['files', 'File Operations'],
    ['search', 'Search'],
    ['shell', 'Shell Executor'],
    ['tasks', 'Task Manager'],
    ['web', 'Web Toolkit'],
  ])
  assert.deepEqual(
    Object.fromEntries(catalog.groups.map((group) => [group.id, group.tools.map((tool) => tool.name)])),
    {
      files: ['read', 'write', 'edit'],
      search: ['grep', 'find', 'ls'],
      shell: ['bash', 'list_background_shells', 'read_background_shell_output', 'kill_background_shell'],
      tasks: ['task_read', 'task_write'],
      web: ['builtin_web_search', 'builtin_web_fetch'],
    },
  )
  assert.deepEqual(getLogicalToolNames(), catalog.groups.flatMap((group) => group.tools.map((tool) => tool.name)))
})

test('只读工具标记为并行，有副作用或未知工具失败关闭为独占', () => {
  const catalog = getToolCatalog('darwin')
  const modes = Object.fromEntries(catalog.groups.flatMap((group) => group.tools).map((tool) => [tool.name, tool.mode]))

  assert.deepEqual(
    Object.keys(modes).filter((name) => modes[name] === 'parallel'),
    ['read', 'grep', 'find', 'ls', 'list_background_shells', 'read_background_shell_output', 'task_read', 'builtin_web_search', 'builtin_web_fetch'],
  )
  for (const name of ['write', 'edit', 'bash', 'kill_background_shell', 'task_write']) assert.equal(modes[name], 'exclusive')
  assert.equal(getToolExecutionMode('powershell'), 'exclusive')
  assert.equal(getToolExecutionMode('unknown-tool'), 'exclusive')
})

test('非 Shell 工具的逻辑说明与模型定义一致且模型名称等于逻辑名称', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    for (const tool of getToolCatalog(platform).groups.flatMap((group) => group.tools)) {
      assert.equal(tool.definition.function.name, tool.modelName)
      if (tool.name === 'bash') continue
      assert.equal(tool.modelName, tool.name)
      assert.equal(tool.description, tool.definition.function.description)
    }
  }
})

test('macOS 与 Linux 向模型装配 Bash，能力面板保留通用 Shell 说明', () => {
  const darwin = findTool(getToolCatalog('darwin'), 'bash')
  const linux = findTool(getToolCatalog('linux'), 'bash')

  assert.equal(darwin.modelName, 'bash')
  assert.match(darwin.definition.function.description, /在 macOS 中执行 Bash 命令/)
  assert.doesNotMatch(darwin.definition.function.description, /Windows|PowerShell/)
  assert.match(linux.definition.function.description, /在 Linux 中执行 Bash 命令/)
  // 逻辑说明供能力面板展示，不随平台方言变化。
  assert.match(darwin.description, /根据宿主平台将该能力装配为 Bash 或 PowerShell/)
  assert.equal(darwin.description, linux.description)
})

test('Windows 向模型装配 PowerShell 且其他工具定义不变', () => {
  const windows = getToolCatalog('win32')
  const shell = findTool(windows, 'bash')

  assert.equal(windows.platform, 'win32')
  assert.equal(shell.name, 'bash')
  assert.equal(shell.modelName, 'powershell')
  assert.equal(shell.definition.function.name, 'powershell')
  assert.match(shell.definition.function.description, /在 Windows 中执行 PowerShell 命令/)
  assert.match(shell.definition.function.description, /不要再次嵌套 powershell -Command/)
  assert.doesNotMatch(shell.definition.function.description, /macOS|Linux|POSIX/)
  assert.deepEqual(shell.definition.function.parameters, findTool(getToolCatalog('darwin'), 'bash').definition.function.parameters)
  assert.deepEqual(findTool(windows, 'read'), findTool(getToolCatalog('darwin'), 'read'))
})

test('平台未知时不暴露可能使用错误方言的 Shell 工具', () => {
  for (const platform of ['unknown', '', 'freebsd', undefined]) {
    const catalog = getToolCatalog(platform ?? 'unknown')
    assert.equal(catalog.platform, 'unknown')
    assert.equal(findTool(catalog, 'bash'), undefined)
    assert.deepEqual(
      catalog.groups.find((group) => group.id === 'shell').tools.map((tool) => tool.name),
      ['list_background_shells', 'read_background_shell_output', 'kill_background_shell'],
    )
  }
})

test('Shell 超时参数和页面等待上限来自同一份策略常量', () => {
  const catalog = getToolCatalog('darwin')
  const properties = findTool(catalog, 'bash').definition.function.parameters.properties

  assert.equal(properties.timeout, undefined)
  assert.deepEqual(properties.timeoutMs, {
    type: 'integer',
    description: '前台命令超时时间，单位毫秒。默认 120000（120 秒），最大 600000（10 分钟）。不要传入秒数。',
    minimum: 1000,
    maximum: 600000,
    default: 120000,
  })
  assert.deepEqual(catalog.timeouts, {
    defaultMs: 130000,
    graceMs: 10000,
    shell: { defaultMs: 120000, minMs: 1000, maxMs: 600000 },
  })
  assert.deepEqual(catalog.timeouts.shell, { ...SHELL_TIMEOUTS })
  // 参数说明中的数字必须与策略常量同步，避免模型读到过期范围。
  assert.ok(properties.timeoutMs.description.includes(String(SHELL_TIMEOUTS.defaultMs)))
  assert.ok(properties.timeoutMs.description.includes(String(SHELL_TIMEOUTS.maxMs)))
})

test('默认启用工具与插件开发分组随目录下发', () => {
  const catalog = getToolCatalog('darwin')

  assert.deepEqual(catalog.defaultEnabledTools, [])
  assert.deepEqual(catalog.pluginDevelopmentGroups, ['files', 'search', 'shell', 'tasks', 'web'])
})

test('Python 与当前时间统一通过 Shell 提供而不是独立工具', () => {
  const catalog = getToolCatalog('darwin')
  const names = catalog.groups.flatMap((group) => group.tools.map((tool) => tool.name))

  assert.equal(catalog.groups.some((group) => ['python', 'time'].includes(group.id)), false)
  assert.equal(names.some((name) => name.includes('python')), false)
  assert.equal(names.includes('get_current_time'), false)
})

test('工具目录是可直接交给页面的普通数据且修改副本不影响后续读取', () => {
  const catalog = getToolCatalog('darwin')
  assert.deepEqual(JSON.parse(JSON.stringify(catalog)), catalog)

  const before = JSON.stringify(TOOL_GROUPS)
  catalog.groups[0].tools[0].definition.function.description = 'changed'
  catalog.groups[0].tools[0].definition.function.parameters.properties.path.type = 'number'
  catalog.defaultEnabledTools.push('read')
  catalog.timeouts.shell.maxMs = 1

  const next = getToolCatalog('darwin')
  assert.notEqual(next.groups[0].tools[0].definition.function.description, 'changed')
  assert.equal(next.groups[0].tools[0].definition.function.parameters.properties.path.type, 'string')
  assert.deepEqual(next.defaultEnabledTools, [])
  assert.equal(next.timeouts.shell.maxMs, 600000)
  assert.equal(JSON.stringify(TOOL_GROUPS), before)
})
