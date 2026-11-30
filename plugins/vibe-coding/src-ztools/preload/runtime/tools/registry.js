const fs = require('node:fs');
const path = require('node:path');
const { resolveRuntimeToolName } = require('./shell-tool-name');

// 由本地工具运行时执行的文件与搜索工具；bash 需要按前台或后台单独分流。
const LOCAL_RUNTIME_TOOL_NAMES = Object.freeze(['read', 'write', 'edit', 'grep', 'find', 'ls']);

/**
 * 创建运行时工具名到执行函数的唯一分发表。
 * @param {{getLocalRuntime: () => {execute: Function}, getBackgroundShells: () => Record<string, Function>, taskTools: {read: Function, write: Function}, skillTool: {execute: Function}, webTools: {webSearch: Function, webFetch: Function}}} services 各类工具的执行服务。
 * @returns {Map<string, (args: Record<string, unknown>, context: Record<string, unknown>) => unknown>} 分发表。
 */
function createToolHandlers(services) {
  /**
   * 在本地工具运行时中执行文件、搜索或前台 Shell 工具。
   * @param {string} name 运行时工具名称。
   * @param {Record<string, unknown>} args 工具参数。
   * @param {Record<string, unknown>} context 分发上下文。
   * @returns {Promise<unknown>} 工具结果。
   */
  const runLocal = (name, args, context) => services.getLocalRuntime().execute(name, args, {
    callId: context.callId,
    workspace: context.workspace,
    workingDirectory: context.workingDirectory,
    supportsImages: context.supportsImages === true,
    onUpdate: context.onUpdate,
  });

  const handlers = new Map();
  for (const name of LOCAL_RUNTIME_TOOL_NAMES) handlers.set(name, (args, context) => runLocal(name, args, context));
  // 开发服务器等长任务使用后台进程表，立即返回标识且不应用前台超时。
  handlers.set('bash', (args, context) => (args.background
    ? services.getBackgroundShells().start(args, context.workingDirectory)
    : runLocal('bash', args, context)));
  handlers.set('list_background_shells', () => services.getBackgroundShells().list());
  handlers.set('read_background_shell_output', (args) => services.getBackgroundShells().readOutput(args));
  handlers.set('kill_background_shell', (args) => services.getBackgroundShells().kill(args));
  handlers.set('task_read', (args, context) => services.taskTools.read(args, context));
  handlers.set('task_write', (args, context) => services.taskTools.write(args, context));
  handlers.set('builtin_web_search', (args) => services.webTools.webSearch(args));
  handlers.set('builtin_web_fetch', (args) => services.webTools.webFetch(args));
  handlers.set('Skill', (args, context) => services.skillTool.execute(args, context));
  return handlers;
}

/**
 * 创建工具调用入口：校验平台 Shell 方言，解析工作目录，再交给分发表执行。
 * @param {{handlers: Map<string, Function>, requireWorkspace: (id: string) => Record<string, unknown>, getDefaultWorkingDirectory: () => string, platform?: string}} dependencies 分发表与工作区依赖。
 * @returns {{invoke: Function, toolNames: () => string[]}} 工具调用接口。
 */
function createToolRegistry(dependencies) {
  const handlers = dependencies.handlers;
  const platformName = dependencies.platform || process.platform;

  /**
   * 在绑定工作区或默认工作区根目录中执行一项已允许的内置工具。
   * @param {string} projectId 当前工作区标识。
   * @param {string} toolName 模型侧工具名称。
   * @param {Record<string, unknown>} args 工具参数。
   * @param {{enabledSkills?: string[], conversationId?: string, callId?: string, supportsImages?: boolean}} context 当前会话能力上下文。
   * @param {(update: Record<string, unknown>) => void} onUpdate 工具过程更新回调。
   * @returns {Promise<unknown>} 可序列化工具结果。
   * @throws {Error} 参数无效、路径不安全、工具未知或执行失败时抛出。
   */
  async function invoke(projectId, toolName, args = {}, context = {}, onUpdate = null) {
    // 模型侧工具名必须先通过宿主平台校验，再进入内部统一的 Shell 能力名称。
    const runtimeToolName = resolveRuntimeToolName(toolName, platformName);
    const workspace = projectId ? dependencies.requireWorkspace(projectId) : null;
    const root = workspace ? path.resolve(workspace.path) : '';
    const workingDirectory = root || dependencies.getDefaultWorkingDirectory();
    // 未绑定会话首次调用本地工具时准备默认目录，避免子进程因 cwd 不存在而失败。
    if (!workspace) fs.mkdirSync(workingDirectory, { recursive: true });
    const handler = handlers.get(runtimeToolName);
    if (!handler) throw new Error(`未知工具：${toolName}`);
    return handler(args, { ...context, workspace, workingDirectory, onUpdate });
  }

  /**
   * 列出分发表支持的全部运行时工具名称。
   * @returns {string[]} 运行时工具名称。
   */
  function toolNames() {
    return [...handlers.keys()];
  }

  return { invoke, toolNames };
}

module.exports = {
  LOCAL_RUNTIME_TOOL_NAMES,
  createToolHandlers,
  createToolRegistry,
};
