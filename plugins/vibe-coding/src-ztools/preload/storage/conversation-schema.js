/**
 * 会话持久化结构：规范化完整会话、非消息状态快照及其子字段。
 */

const { randomUUID } = require("node:crypto");
const { normalizeConversationMessages } = require("./conversation-messages");
const { DEFAULT_ENABLED_TOOLS } = require("../runtime/tools/catalog");

const CONVERSATION_STORAGE_VERSION = 5;

const REASONING_EFFORT_VALUES = new Set([
  'none',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

/**
 * 将会话上下文状态限制为可持久化的稳定字段。
 * @param {unknown} value 原始上下文状态。
 * @returns {Record<string, unknown>} 规范化后的上下文状态。
 */
function normalizeConversationContextState(value) {
  const source = value && typeof value === "object" ? value : {};
  return {
    version: 1,
    summary: typeof source.summary === "string" ? source.summary : "",
    compactedThroughMessageId:
      typeof source.compactedThroughMessageId === "string"
        ? source.compactedThroughMessageId
        : "",
    compactedThroughTurnId:
      typeof source.compactedThroughTurnId === "string"
        ? source.compactedThroughTurnId
        : "",
    estimatedTokens: Math.max(
      0,
      Math.round(Number(source.estimatedTokens) || 0),
    ),
    summaryTokens: Math.max(0, Math.round(Number(source.summaryTokens) || 0)),
    lastPromptTokens: Math.max(
      0,
      Math.round(Number(source.lastPromptTokens) || 0),
    ),
    sampledPromptEstimateTokens: Math.max(
      0,
      Math.round(Number(source.sampledPromptEstimateTokens) || 0),
    ),
    tokenScale: Math.min(4, Math.max(0.5, Number(source.tokenScale) || 1)),
    lastCompactedAt: Math.max(
      0,
      Math.round(Number(source.lastCompactedAt) || 0),
    ),
    modelKey: typeof source.modelKey === "string" ? source.modelKey : "",
  };
}

/**
 * 将上下文占用读数限制为可持久化的稳定数值。
 * @param {unknown} value 原始上下文占用读数。
 * @returns {{usedTokens: number, contextWindow: number, breakdown: Record<string, number>}} 规范化后的上下文占用读数。
 */
function normalizeConversationContextMeter(value) {
  const source = value && typeof value === "object" ? value : {};
  const breakdown =
    source.breakdown && typeof source.breakdown === "object"
      ? source.breakdown
      : {};
  return {
    usedTokens: Math.max(0, Math.round(Number(source.usedTokens) || 0)),
    contextWindow: Math.max(0, Math.round(Number(source.contextWindow) || 0)),
    breakdown: {
      systemTokens: Math.max(
        0,
        Math.round(Number(breakdown.systemTokens) || 0),
      ),
      toolsTokens: Math.max(0, Math.round(Number(breakdown.toolsTokens) || 0)),
      messageTokens: Math.max(
        0,
        Math.round(Number(breakdown.messageTokens) || 0),
      ),
    },
  };
}

/**
 * 将任务清单限制为可持久化的完整会话快照。
 * @param {unknown} value 原始任务清单。
 * @returns {Array<{content: string, status: 'pending'|'in_progress'|'completed'}>} 规范化后的任务列表。
 */
function normalizeConversationTasks(value) {
  return Array.isArray(value)
    ? value
        .slice(0, 30)
        .map((task) => ({
          content: String(task?.content || "")
            .trim()
            .slice(0, 200),
          status: ["pending", "in_progress", "completed"].includes(task?.status)
            ? task.status
            : "pending",
        }))
        .filter((task) => task.content)
    : [];
}

/**
 * 将会话 Inbox 限制为可持久化的排队和插话消息。
 * @param {unknown} value 原始待处理消息列表。
 * @returns {Array<Record<string, unknown>>} 已去重并移除无效内容的 Inbox。
 */
function normalizePendingMessages(value) {
  const seen = new Set();
  const messages = [];
  for (const item of Array.isArray(value) ? value : []) {
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    const text = typeof item?.text === "string" ? item.text.trim() : "";
    const attachments = Array.isArray(item?.attachments)
      ? item.attachments.filter(
          (attachment) => attachment && typeof attachment === "object",
        )
      : [];
    if (!id || seen.has(id) || (!text && !attachments.length)) continue;
    seen.add(id);
    messages.push({
      id,
      placement: item.placement === "steering" ? "steering" : "queued",
      text,
      attachments,
      createdAt: Number(item.createdAt) || Date.now(),
    });
  }
  return messages;
}

/**
 * 按 Harness 规则递增分叉会话标题末尾的半角或全角编号。
 * @param {unknown} value 源会话标题。
 * @returns {string} 分叉会话标题。
 */
function increaseForkConversationTitle(value) {
  const title = String(value || "新的对话").slice(0, 100);
  const ascii = /^(.*?)\((\d+)\)$/u.exec(title);
  if (ascii) return `${ascii[1]}(${BigInt(ascii[2]) + 1n})`.slice(0, 100);
  const fullWidth = /^(.*?)（(\d+)）$/u.exec(title);
  if (fullWidth)
    return `${fullWidth[1]}（${BigInt(fullWidth[2]) + 1n}）`.slice(0, 100);
  return `${title} (1)`.slice(0, 100);
}

/**
 * 将任意会话记录规范化为当前存储结构。
 * @param {Record<string, unknown>} item 原始会话记录。
 * @returns {Record<string, unknown>} 规范化后的会话记录。
 */
function normalizeConversation(item = {}) {
  const id = typeof item.id === "string" && item.id ? item.id : randomUUID();
  const hasMessageArray = Array.isArray(item.messages);
  // 日志中的稀疏数组会被 JSON 编码为 null，恢复时统一压缩为连续工具列表。
  const messages = hasMessageArray ? normalizeConversationMessages(item.messages) : [];
  const enabledTools = Array.isArray(item.enabledTools)
    ? item.enabledTools.filter(
        (name) => typeof name === "string" && name !== "Skill",
      )
    : DEFAULT_ENABLED_TOOLS;
  return {
    storageVersion: CONVERSATION_STORAGE_VERSION,
    id,
    title: String(item.title || "新的对话").slice(0, 100),
    modelKey:
      typeof item.modelKey === "string" ? item.modelKey.slice(0, 500) : "",
    reasoningEffort: REASONING_EFFORT_VALUES.has(item.reasoningEffort)
      ? item.reasoningEffort
      : "",
    messages,
    projectId: typeof item.projectId === "string" ? item.projectId : "",
    workspaceLocked:
      item.workspaceLocked === true ||
      (typeof item.workspaceLocked !== "boolean" &&
        messages.some(
          (message) =>
            message?.role === "user" && message?.source !== "tool-context",
        )),
    enabledTools: [...new Set(enabledTools)],
    enabledSkills: Array.isArray(item.enabledSkills)
      ? [
          ...new Set(
            item.enabledSkills.filter((name) => typeof name === "string"),
          ),
        ]
      : [],
    autoApproveTools: item.autoApproveTools !== false,
    archived: item.archived === true,
    tasks: normalizeConversationTasks(item.tasks),
    pendingMessages: normalizePendingMessages(item.pendingMessages),
    contextState: normalizeConversationContextState(item.contextState),
    contextMeter: normalizeConversationContextMeter(item.contextMeter),
    hasImages:
      typeof item.hasImages === "boolean"
        ? item.hasImages
        : messages.some(
            (message) =>
              Array.isArray(message?.parts) &&
              message.parts.some((part) => part?.type === "image"),
          ),
    messageCount: hasMessageArray
      ? messages.length
      : Math.max(0, Math.round(Number(item.messageCount) || 0)),
    createdAt: Number(item.createdAt) || Date.now(),
    updatedAt: Number(item.updatedAt) || Date.now(),
  };
}

/**
 * 从完整会话中提取不含正文的运行状态。
 * @param {Record<string, unknown>} conversation 已规范化的完整会话。
 * @returns {Record<string, unknown>} 可与历史页面组合的会话状态。
 */
function createConversationStateSnapshot(conversation) {
  return {
    storageVersion: CONVERSATION_STORAGE_VERSION,
    id: String(conversation.id || ""),
    title: String(conversation.title || "新的对话").slice(0, 100),
    modelKey:
      typeof conversation.modelKey === "string"
        ? conversation.modelKey.slice(0, 500)
        : "",
    reasoningEffort: REASONING_EFFORT_VALUES.has(conversation.reasoningEffort)
      ? conversation.reasoningEffort
      : "",
    projectId:
      typeof conversation.projectId === "string" ? conversation.projectId : "",
    workspaceLocked: conversation.workspaceLocked === true,
    enabledTools: Array.isArray(conversation.enabledTools)
      ? [
          ...new Set(
            conversation.enabledTools.filter(
              (name) => typeof name === "string" && name !== "Skill",
            ),
          ),
        ]
      : [],
    enabledSkills: Array.isArray(conversation.enabledSkills)
      ? [
          ...new Set(
            conversation.enabledSkills.filter(
              (name) => typeof name === "string",
            ),
          ),
        ]
      : [],
    autoApproveTools: conversation.autoApproveTools !== false,
    archived: conversation.archived === true,
    tasks: normalizeConversationTasks(conversation.tasks),
    pendingMessages: normalizePendingMessages(conversation.pendingMessages),
    contextState: normalizeConversationContextState(conversation.contextState),
    contextMeter: normalizeConversationContextMeter(conversation.contextMeter),
    hasImages: conversation.hasImages === true,
    messageCount: Math.max(
      0,
      Math.round(Number(conversation.messageCount) || 0),
    ),
    createdAt: Number(conversation.createdAt) || Date.now(),
    updatedAt: Number(conversation.updatedAt) || Date.now(),
  };
}

module.exports = {
  CONVERSATION_STORAGE_VERSION,
  REASONING_EFFORT_VALUES,
  normalizeConversationContextState,
  normalizeConversationContextMeter,
  normalizeConversationTasks,
  normalizePendingMessages,
  increaseForkConversationTitle,
  normalizeConversation,
  createConversationStateSnapshot,
};
