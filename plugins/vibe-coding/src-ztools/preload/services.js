/**
 * ZVC preload 入口：组装各业务模块，向页面暴露 window.zvcBridge，并在插件退出时释放资源。
 *
 * 模块分工（均为可读 CommonJS，不经打包）：
 * - settings.js        存储键、设置默认值、可选项与规范化
 * - workspaces.js      工作区索引与侧边栏折叠状态
 * - conversations.js   会话存储与会话操作（schema 位于 storage/conversation-schema.js）
 * - skills.js          用户 Skill 库与内置 Skill 同步
 * - ai-chat.js         宿主 AI 请求、中止与模型列表
 * - tool-service.js    工具目录、分发表、本地运行时与后台 Shell（runtime/tools/）
 * - attachments.js     图片附件
 * - desktop.js         打开本机路径与定位工作区
 * - bridge.js          window.zvcBridge 接口面
 */
const settings = require("./settings");
const workspaces = require("./workspaces");
const conversations = require("./conversations");
const skills = require("./skills");
const aiChat = require("./ai-chat");
const tools = require("./tool-service");
const attachments = require("./attachments");
const desktop = require("./desktop");
const { getPluginDataPaths } = require("./plugin-data");
const { createBridge } = require("./bridge");

window.zvcBridge = createBridge({
  settings,
  workspaces,
  conversations,
  skills,
  aiChat,
  tools,
  attachments,
  desktop,
  getPluginDataPaths,
  platform: process.platform,
});

window.ztools?.onPluginOut?.(() => {
  // 退出插件时先中止网络请求，再释放前台和后台进程。
  aiChat.abortAllChats();
  tools.shutdownTools();
});
