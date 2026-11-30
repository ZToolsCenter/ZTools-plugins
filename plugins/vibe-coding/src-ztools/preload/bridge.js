/**
 * 页面可调用的 window.zvcBridge 接口面：只做参数整形和委托，业务规则位于各服务模块。
 * 方法名、参数、同步/异步形态与返回结构是页面和 E2E 共同依赖的契约，调整时需同步两端。
 */

/**
 * 根据已组装的服务创建桥接对象。
 * @param {{settings: typeof import('./settings'), workspaces: typeof import('./workspaces'), conversations: typeof import('./conversations'), skills: typeof import('./skills'), aiChat: typeof import('./ai-chat'), tools: typeof import('./tool-service'), attachments: typeof import('./attachments'), desktop: typeof import('./desktop'), getPluginDataPaths: Function, platform: string}} services preload 服务集合。
 * @returns {Record<string, Function>} 暴露给页面的桥接对象。
 */
function createBridge(services) {
  const {
    settings,
    workspaces,
    conversations,
    skills,
    aiChat,
    tools,
    attachments,
    desktop,
    getPluginDataPaths,
    platform,
  } = services;

  return {
    /**
     * 获取插件启动所需的全部本地状态。
     * @returns {Record<string, unknown>} 工作区、会话、模型、能力、设置可选值和宿主平台初始状态。
     */
    getInitialState() {
      const conversationList = conversations.getConversations();
      const workspaceList = workspaces.getWorkspaces();
      const values = settings.readSettings();
      return {
        workspaces: workspaceList,
        conversations: conversationList,
        runtimePlatform: platform,
        selectedModel: settings.readSelectedModel(),
        autoApproveTools: values.autoApproveTools,
        streamBatchIntervalMs: values.streamBatchIntervalMs,
        autoCompactionThresholdPercent: values.autoCompactionThresholdPercent,
        toolConcurrencyLimit: values.toolConcurrencyLimit,
        activeConversationId: conversations.readActiveConversationId(conversationList),
        workspacePath: getPluginDataPaths().workspaceRoot,
        collapsedWorkspaceIds: workspaces.readCollapsedWorkspaceIds(),
        skillRoot: getPluginDataPaths().skillRoot,
        skills: [],
        settingOptions: settings.getSettingOptions(),
      };
    },

    // 工作区
    createWorkspace: workspaces.createWorkspace,
    importWorkspace: workspaces.importWorkspace,
    saveCollapsedWorkspaces: workspaces.saveCollapsedWorkspaces,

    // 会话
    createConversation: conversations.createConversation,
    getConversationHistoryPage: conversations.getConversationHistoryPage,
    releaseConversation: conversations.releaseConversation,
    setConversationWorkspace: conversations.setConversationWorkspace,
    archiveConversation: conversations.archiveConversation,
    forkConversation: conversations.forkConversation,
    updateConversation: conversations.updateConversation,
    setActiveConversation: conversations.setActiveConversation,
    setActiveConversationPointer: conversations.setActiveConversationPointer,
    getConversationById: (id) => conversations.getConversationDocument(id),
    getConversationExecutionMessages: conversations.getConversationExecutionMessages,
    getConversationStorageInfo: conversations.getConversationStorageInfo,
    saveConversationState: conversations.saveConversationState,
    commitConversationChanges: conversations.commitConversationChanges,

    // Skill
    getSkills: () => skills.getSkills(),
    getSkillToolDefinition: (enabledSkillNames = []) => skills.getSkillToolDefinition(enabledSkillNames),

    // 设置；保存方法返回实际写入的规范化值
    saveSelectedModel: settings.saveSelectedModel,
    saveAutoApproveTools: settings.saveAutoApproveTools,
    saveStreamBatchIntervalMs: settings.saveStreamBatchIntervalMs,
    saveAutoCompactionThresholdPercent: settings.saveAutoCompactionThresholdPercent,
    saveToolConcurrencyLimit: settings.saveToolConcurrencyLimit,

    // 模型请求
    getHostModels: aiChat.getHostModels,
    chat: aiChat.chat,
    summarizeContext: aiChat.summarizeContext,
    abortChat: aiChat.abortChat,

    // 工具
    getToolCatalog: tools.getToolCatalog,
    invokeTool: tools.invokeTool,
    cancelTool: tools.cancelTool,

    // 图片附件
    saveImageAttachment: attachments.saveImageAttachment,
    readImageAttachment: attachments.readImageAttachment,

    // 桌面
    openPath: desktop.openPath,
    openWorkspace: desktop.openWorkspace,
  };
}

module.exports = {
  createBridge,
};
