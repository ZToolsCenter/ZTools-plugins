// @ts-check
/**
 * `window.zvcBridge` 是 preload（src-ztools/preload/services.js）注入的唯一本地能力入口。
 * 页面只通过 {@link getBridge} 取得它，下列类型描述页面依赖的契约；方法均为同进程直接调用。
 *
 * @typedef {object} ZvcBridge
 * @property {() => Record<string, any>} getInitialState 启动状态：工作区、会话列表、设置值与 settingOptions、活动会话等。
 * @property {() => import('../engine/tool-catalog.js').ToolCatalogData} getToolCatalog 当前平台的工具目录。
 * @property {() => Promise<Array<Record<string, any>>>} getHostModels 宿主统一管理的模型。
 * @property {() => Array<Record<string, any>>|Promise<Array<Record<string, any>>>} getSkills 动态 Skill 列表。
 * @property {(enabledSkills: string[]) => Promise<Record<string, any>|null>} getSkillToolDefinition 当前会话的 Skill 工具定义。
 * @property {(input: Record<string, any>) => Record<string, any>|null} createConversation 创建并激活会话。
 * @property {(id: string) => Promise<Record<string, any>|null>|Record<string, any>|null} setActiveConversation 切换活动会话并返回首屏视图。
 * @property {(id: string) => Promise<Record<string, any>|null>|Record<string, any>|null} [setActiveConversationPointer] 只更新活动会话指针。
 * @property {(id: string, page: {before?: number, limit?: number}) => Record<string, any>|null} [getConversationHistoryPage] 按完整 Turn 分页读取历史。
 * @property {(id: string) => Promise<Array<Record<string, any>>>|Array<Record<string, any>>} [getConversationExecutionMessages] 完整执行历史。
 * @property {(id: string) => boolean} [releaseConversation] 释放 preload 侧会话缓存。
 * @property {(id: string, changes: {state: Record<string, any>, upserts: Array<Record<string, any>>}, options?: {preserveUpdatedAt?: boolean}) => Promise<Record<string, any>|null>|Record<string, any>|null} commitConversationChanges 原子提交会话状态和消息变化。
 * @property {(id: string, patch: Record<string, any>) => Promise<Record<string, any>|null>|Record<string, any>|null} updateConversation 更新标题等元数据。
 * @property {(id: string, turnId?: string) => Promise<Record<string, any>|null>|Record<string, any>|null} forkConversation 从指定 Turn 分叉。
 * @property {(id: string) => Promise<Record<string, any>|null>|Record<string, any>|null} archiveConversation 归档会话。
 * @property {(id: string, workspaceId: string) => Promise<Record<string, any>|null>|Record<string, any>|null} setConversationWorkspace 绑定或清除会话工作区。
 * @property {(input: {name: string}) => Promise<Record<string, any>>|Record<string, any>} createWorkspace 创建托管工作区。
 * @property {() => Promise<Record<string, any>|null>|Record<string, any>|null} importWorkspace 登记本地文件夹。
 * @property {(workspaceId: string) => void} openWorkspace 在系统中打开工作区。
 * @property {(workspaceIds: string[]) => unknown} saveCollapsedWorkspaces 保存侧栏折叠状态。
 * @property {(modelKey: string) => unknown} saveSelectedModel 保存全局默认模型。
 * @property {(value: boolean) => boolean} saveAutoApproveTools 保存自动执行开关并返回持久化值。
 * @property {(value: number) => number} saveStreamBatchIntervalMs 保存流事件合并间隔并返回持久化值。
 * @property {(value: number) => number} saveAutoCompactionThresholdPercent 保存自动压缩阈值并返回持久化值。
 * @property {(value: number) => number} saveToolConcurrencyLimit 保存工具并发上限并返回持久化值。
 * @property {(options: Record<string, any>, onEvent: (event: Record<string, any>) => void) => Promise<Record<string, any>>} chat 发起一次流式模型请求。
 * @property {(options: Record<string, any>, onEvent: (event: Record<string, any>) => void) => Promise<Record<string, any>>} summarizeContext 生成上下文摘要。
 * @property {(requestId: string) => boolean} abortChat 中止模型请求。
 * @property {(projectId: string, toolName: string, args: Record<string, any>, context: Record<string, any>, onUpdate: (update: Record<string, any>) => void) => Promise<unknown>} invokeTool 执行工具。
 * @property {(callId: string) => unknown} cancelTool 取消运行中的工具。
 * @property {(input: {bytes: Uint8Array, mediaType: string, name: string}) => Promise<Record<string, any>>|Record<string, any>} saveImageAttachment 保存图片附件并返回引用。
 * @property {(attachmentId: string) => Record<string, any>} [readImageAttachment] 读取图片附件。
 */

/**
 * 获取 preload 注入的桥接对象；在 ZTools 之外（例如单元测试）返回 null。
 * @returns {ZvcBridge|null} 桥接对象。
 */
export function getBridge() {
  return /** @type {ZvcBridge|null} */ (globalThis.window?.zvcBridge || null)
}
