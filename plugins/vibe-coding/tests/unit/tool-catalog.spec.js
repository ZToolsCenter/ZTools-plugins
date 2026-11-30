import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createToolCatalog } from '../../src/engine/tool-catalog.js'

const require = createRequire(import.meta.url)
const { getToolCatalog } = require('../../src-ztools/preload/runtime/tools/catalog.js')

/**
 * 用 preload 的真实目录数据创建前端视图，验证两层之间的契约。
 * @param {string} platform 宿主平台。
 * @returns {ReturnType<typeof createToolCatalog>} 前端工具目录。
 */
function catalogFor(platform) {
  return createToolCatalog(getToolCatalog(platform))
}

test('macOS 只向模型装配 Bash 工具，并保持目录顺序', () => {
  const catalog = catalogFor('darwin')
  const tools = catalog.getModelTools(['bash', 'read'])

  assert.deepEqual(tools.map((tool) => tool.function.name), ['read', 'bash'])
  assert.match(tools[1].function.description, /在 macOS 中执行 Bash 命令/)
})

test('任一平台的 Shell 方言都被识别为 Shell 调用，便于展示跨平台历史会话', () => {
  for (const platform of ['darwin', 'win32', 'unknown']) {
    const catalog = catalogFor(platform)
    assert.equal(catalog.isShellTool('bash'), true)
    assert.equal(catalog.isShellTool('powershell'), true)
    assert.equal(catalog.isShellTool('read'), false)
    assert.equal(catalog.isShellTool('list_background_shells'), false)
  }
})

test('Windows 只向模型装配 PowerShell 工具，能力面板仍使用逻辑名 bash', () => {
  const catalog = catalogFor('win32')
  const tools = catalog.getModelTools(['bash', 'read'])
  const shell = catalog.tools.find((tool) => tool.name === 'bash')

  assert.deepEqual(tools.map((tool) => tool.function.name), ['read', 'powershell'])
  assert.equal(shell.modelName, 'powershell')
  assert.match(shell.description, /根据宿主平台将该能力装配为 Bash 或 PowerShell/)
})

test('平台未知时不向模型暴露 Shell 工具', () => {
  assert.deepEqual(
    catalogFor('unknown').getModelTools(['read', 'bash', 'list_background_shells']).map((tool) => tool.function.name),
    ['read', 'list_background_shells'],
  )
})

test('并发模式按模型侧工具名查找，未知工具失败关闭为独占', () => {
  const catalog = catalogFor('win32')

  for (const name of ['read', 'grep', 'builtin_web_search', 'task_read']) assert.equal(catalog.getExecutionMode(name), 'parallel')
  for (const name of ['write', 'edit', 'powershell', 'unknown-tool']) assert.equal(catalog.getExecutionMode(name), 'exclusive')
})

test('前端等待超时为 Shell 超时加收尾时间，后台命令和其他工具使用默认值', () => {
  const catalog = catalogFor('darwin')

  assert.equal(catalog.getExecutionTimeoutMs({ name: 'bash', args: {} }), 130000)
  assert.equal(catalog.getExecutionTimeoutMs({ name: 'bash', args: { timeoutMs: 500 } }), 11000)
  assert.equal(catalog.getExecutionTimeoutMs({ name: 'bash', args: { timeoutMs: 9_999_999 } }), 610000)
  assert.equal(catalog.getExecutionTimeoutMs({ name: 'bash', args: { background: true } }), 130000)
  assert.equal(catalog.getExecutionTimeoutMs({ name: 'read', args: {} }), 130000)
})

test('插件开发能力集合覆盖目录声明的全部分组', () => {
  const catalog = catalogFor('darwin')

  assert.deepEqual([...catalog.pluginDevelopmentGroups], ['files', 'search', 'shell', 'tasks', 'web'])
  assert.deepEqual(
    catalog.pluginDevelopmentToolNames,
    catalog.groups.flatMap((group) => group.tools.map((tool) => tool.name)),
  )
  assert.deepEqual(catalog.defaultEnabledTools, [])
})

test('preload 不可用时得到可安全使用的空目录', () => {
  const catalog = createToolCatalog(null)

  assert.deepEqual(catalog.groups, [])
  assert.deepEqual(catalog.getModelTools(['read']), [])
  assert.equal(catalog.getExecutionMode('read'), 'exclusive')
  assert.equal(catalog.getExecutionTimeoutMs({ name: 'bash', args: {} }), 130000)
})
