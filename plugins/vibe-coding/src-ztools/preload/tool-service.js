/**
 * 工具服务：组装工具目录、分发表、本地工具运行时与后台 Shell，并负责取消和退出清理。
 * 本地运行时、后台进程表和分发表都在首次使用时创建，空会话启动不加载执行能力。
 */
const { getToolCatalog: buildToolCatalog } = require("./runtime/tools/catalog");
const { createToolHandlers, createToolRegistry } = require("./runtime/tools/registry");
const { getPluginDataPaths } = require("./plugin-data");
const { getAttachmentStore } = require("./attachments");
const { requireWorkspace } = require("./workspaces");
const { getConversationDocument } = require("./conversations");
const { getSkills, resolveSkillInvocation } = require("./skills");
const { getCommandEnvironment, getOptionalFileDownloadToken } = require("./env");

let toolRegistry = null;
let localToolRuntime = null;
let backgroundShells = null;

/**
 * 首次执行文件、搜索或 Bash 工具时创建本地工具运行时。
 * @returns {ReturnType<import('./runtime/tools').createLocalToolRuntime>} 本地工具运行时单例。
 */
function getLocalToolRuntime() {
  if (!localToolRuntime) {
    const { createLocalToolRuntime } = require("./runtime/tools");
    const { createToolPathResolver } = require("./runtime/tools/tool-paths");
    const presentation = require("./runtime/tools/file-presentation");
    const dataPaths = getPluginDataPaths();
    localToolRuntime = createLocalToolRuntime({
      resolvePath: createToolPathResolver(() => getPluginDataPaths().workspaceRoot),
      getAttachmentStore,
      createPresentedResult: presentation.createPresentedToolResult,
      computeDiffs: presentation.computeFileDiffs,
      resolveLanguage: presentation.resolveFileLanguage,
      createLines: presentation.createFileLines,
      getEnvironment: getCommandEnvironment,
      getDownloadToken: getOptionalFileDownloadToken,
      toolRoot: dataPaths.toolBinaryRoot,
      outputRoot: dataPaths.toolOutputRoot,
    });
  }
  return localToolRuntime;
}

/**
 * 首次启动或查询后台 Shell 时创建插件实例内的后台进程表。
 * @returns {ReturnType<import('./runtime/tools/background-shells').createBackgroundShells>} 后台进程表单例。
 */
function getBackgroundShells() {
  if (!backgroundShells) {
    const { createBackgroundShells } = require("./runtime/tools/background-shells");
    backgroundShells = createBackgroundShells({ getEnvironment: getCommandEnvironment });
  }
  return backgroundShells;
}

/**
 * 首次调用工具时创建分发表，各工具服务共享同一组宿主依赖。
 * @returns {ReturnType<typeof createToolRegistry>} 工具调用入口单例。
 */
function getToolRegistry() {
  if (!toolRegistry) {
    const webTools = require("./runtime/tools/web-tools");
    const { createTaskTools } = require("./runtime/tools/task-tools");
    const { createSkillTool } = require("./runtime/tools/skill-tool");
    toolRegistry = createToolRegistry({
      requireWorkspace,
      getDefaultWorkingDirectory: () => getPluginDataPaths().workspaceRoot,
      handlers: createToolHandlers({
        getLocalRuntime: getLocalToolRuntime,
        getBackgroundShells,
        taskTools: createTaskTools({ getConversationDocument }),
        skillTool: createSkillTool({ getSkills, resolveSkillInvocation }),
        webTools,
      }),
    });
  }
  return toolRegistry;
}

/**
 * 在绑定工作区或默认工作区根目录中执行一项已允许的内置工具。
 * @param {string} projectId 当前工作区标识。
 * @param {string} toolName 模型侧工具名称。
 * @param {Record<string, unknown>} args 工具参数。
 * @param {{enabledSkills?: string[], conversationId?: string, callId?: string, supportsImages?: boolean}} context 当前会话能力上下文。
 * @param {(update: Record<string, unknown>) => void} onUpdate 工具过程更新回调。
 * @returns {Promise<unknown>} 可序列化工具结果。
 * @throws {Error} 参数无效、路径不安全或执行失败时抛出。
 */
async function invokeTool(
  projectId,
  toolName,
  args = {},
  context = {},
  onUpdate = null,
) {
  return getToolRegistry().invoke(projectId, toolName, args, context, onUpdate);
}

/**
 * 取消指定本地工具调用及其关联进程树。
 * @param {string} callId 工具调用标识。
 * @returns {boolean} 是否找到活动调用。
 */
function cancelTool(callId) {
  return localToolRuntime?.cancel(callId) || false;
}

/**
 * 插件退出时释放前台工具调用和全部后台进程。
 * @returns {void} 无返回值。
 */
function shutdownTools() {
  localToolRuntime?.cancelAll();
  backgroundShells?.cleanup();
}

/**
 * 返回当前宿主平台的工具目录。
 * @returns {ReturnType<typeof buildToolCatalog>} 可直接交给页面的工具目录。
 */
function getToolCatalog() {
  return buildToolCatalog(process.platform);
}

module.exports = {
  getToolCatalog,
  invokeTool,
  cancelTool,
  shutdownTools,
};
