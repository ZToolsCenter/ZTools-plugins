/**
 * 会话服务：JSONL 会话存储的延迟单例，以及创建、切换、分叉、更新和原子提交等会话操作。
 */

const { randomUUID } = require("node:crypto");
const { createConversationStore } = require("./storage/conversation-store");
const {
  normalizeConversation,
  normalizeConversationContextState,
  increaseForkConversationTitle,
  createConversationStateSnapshot,
} = require("./storage/conversation-schema");
const { getPluginDataPaths } = require("./plugin-data");
const { STORAGE_KEYS, readStorage, writeStorage } = require("./settings");
const { requireWorkspace } = require("./workspaces");

const CONVERSATION_DB_PREFIX = "zvc/conversations/";

let conversationStore = null;

/**
 * 为 Renderer 创建仅包含尾部历史窗口的会话快照。
 * @param {string} id 会话标识。
 * @param {{before?: number, limit?: number}} page 历史分页参数。
 * @returns {Record<string, unknown>|null} 会话状态和历史窗口；会话不存在时返回空值。
 */
function createConversationView(id, page = {}) {
  const state = getConversationStore().getState(id);
  if (!state) return null;
  const history = getConversationStore().getPage(id, page);
  if (!history) return null;
  return { ...state, messages: history.messages, history };
}

/**
 * 获取 ZTools 结构化数据库并校验会话存储所需的方法。
 * @returns {{get: Function, put: Function, allDocs: Function, remove: Function}} 会话数据库接口。
 * @throws {Error} 宿主未提供完整结构化数据库接口时抛出。
 */
function getConversationDb() {
  const db = window.ztools?.db;
  if (
    !db ||
    typeof db.get !== "function" ||
    typeof db.put !== "function" ||
    typeof db.allDocs !== "function" ||
    typeof db.remove !== "function"
  ) {
    throw new Error("ZTools 结构化数据库不可用，无法保存会话");
  }
  return db;
}

/**
 * 获取当前 ZTools 数据隔离域中的会话日志根目录。
 * @returns {string} 会话 JSONL 日志根目录。
 * @throws {Error} 宿主未提供用户数据目录时抛出。
 */
function getConversationSessionRoot() {
  return getPluginDataPaths().sessionRoot;
}

/**
 * 延迟创建会话存储，确保宿主 API 已完成注入。
 * @returns {ReturnType<typeof createConversationStore>} 会话 JSONL 存储实例。
 */
function getConversationStore() {
  if (!conversationStore) {
    conversationStore = createConversationStore({
      getDb: getConversationDb,
      getRootDirectory: getConversationSessionRoot,
      normalizeConversation,
      documentPrefix: CONVERSATION_DB_PREFIX,
    });
  }
  return conversationStore;
}

/**
 * 读取单个会话索引并重放其 JSONL 事件日志。
 * @param {unknown} id 会话标识。
 * @returns {Record<string, unknown>|null} 完整会话；索引不存在时返回空值。
 */
function getConversationDocument(id) {
  return getConversationStore().get(id);
}

/**
 * 创建单个会话的 JSONL 日志和轻量数据库索引。
 * @param {Record<string, unknown>} conversation 会话记录。
 * @returns {Record<string, unknown>} 已规范化并保存的会话。
 * @throws {Error} 会话日志或索引创建失败时抛出。
 */
function createConversationDocument(conversation) {
  return getConversationStore().create(conversation);
}

/**
 * 读取并按更新时间排序所有轻量会话索引。
 * @returns {Array<Record<string, unknown>>} 不含消息正文的会话列表。
 */
function getConversations() {
  return getConversationStore().list();
}

/**
 * 创建并激活一个新会话。
 * @param {Record<string, unknown>} input 会话初始设置。
 * @returns {Record<string, unknown>} 新会话记录。
 */
function createConversation(input = {}) {
  // 创建时分配全新标识和时间戳，确保日志目录不会覆盖已有会话。
  const now = Date.now();
  const conversation = normalizeConversation({
    ...input,
    id: randomUUID(),
    createdAt: now,
    updatedAt: now,
  });
  // 先发布 JSONL 日志和轻量索引，再更新活动会话指针。
  createConversationDocument(conversation);
  writeStorage(STORAGE_KEYS.activeConversation, conversation.id);
  return createConversationView(conversation.id, { limit: 50 });
}

/**
 * 按完整 Turn 读取指定会话的一页历史消息。
 * @param {string} id 会话标识。
 * @param {{before?: number, limit?: number}} page 分页游标和目标条数。
 * @returns {Record<string, unknown>|null} 历史窗口；会话不存在时返回 null。
 */
function getConversationHistoryPage(id, page = {}) {
  return getConversationStore().getPage(id, page);
}

/**
 * 释放指定会话在 preload 存储层中的完整快照缓存。
 * @param {string} id 会话标识。
 * @returns {boolean} 是否移除了缓存。
 */
function releaseConversation(id) {
  return getConversationStore().release(id);
}

/**
 * 在首条用户消息发送前绑定或清除会话工作区。
 * @param {string} id 会话标识。
 * @param {string} workspaceId 工作区标识；空字符串表示不绑定。
 * @returns {Record<string, unknown>} 更新后的会话。
 * @throws {Error} 会话不存在、工作区无效或会话已经锁定时抛出。
 */
function setConversationWorkspace(id, workspaceId = "") {
  const current = getConversationStore().getState(id);
  if (!current) throw new Error("会话不存在");
  if (current.workspaceLocked)
    throw new Error("该会话已经开始，工作区不可更改");
  const normalizedWorkspaceId = String(workspaceId || "").trim();
  if (normalizedWorkspaceId) requireWorkspace(normalizedWorkspaceId);
  const next = normalizeConversation({
    ...current,
    projectId: normalizedWorkspaceId,
    updatedAt: Date.now(),
  });
  return getConversationStore().commit(id, {
    state: createConversationStateSnapshot(next),
  });
}

/**
 * 归档指定会话但保留其日志和数据库索引。
 * @param {string} id 会话标识。
 * @returns {Record<string, unknown>|null} 归档后的会话；目标不存在时返回 null。
 */
function archiveConversation(id) {
  // 归档只切换轻量元数据，不删除消息正文，确保本地记录可恢复。
  return updateConversation(id, { archived: true });
}

/**
 * 从指定 Turn 或会话最后一个完整 Turn 创建分叉会话。
 * @param {string} id 源会话标识。
 * @param {string} turnId 可选的目标 Turn 标识；为空时使用最后一个完整 Turn。
 * @returns {Record<string, unknown>} 新建的分叉会话。
 * @throws {Error} 源会话不存在、目标 Turn 不完整或分叉日志创建失败时抛出。
 */
function forkConversation(id, turnId = "") {
  const source = getConversationDocument(id);
  if (!source) throw new Error("会话不存在");
  const sourceMessages = Array.isArray(source.messages)
    ? source.messages
    : [];
  const targetTurnId = String(turnId || "").trim();
  let completedIndex = -1;
  // 从尾部定位目标 Turn 的最终完整回答，正在生成或已停止的半截消息不能作为分叉边界。
  for (let index = sourceMessages.length - 1; index >= 0; index -= 1) {
    const message = sourceMessages[index];
    if (
      message?.role === "assistant" &&
      message.status === "completed" &&
      (!Array.isArray(message.tool_calls) ||
        message.tool_calls.length === 0) &&
      (!targetTurnId || message.turnId === targetTurnId)
    ) {
      completedIndex = index;
      break;
    }
  }
  if (targetTurnId && completedIndex < 0)
    throw new Error("目标 Turn 尚未完整结束，无法分叉");
  const messages =
    completedIndex >= 0 ? sourceMessages.slice(0, completedIndex + 1) : [];
  const title = increaseForkConversationTitle(source.title);
  const now = Date.now();
  // 新会话复制能力和工作区绑定，但清空任务与派生摘要，避免目标 Turn 之后的状态泄漏到分叉。
  const forked = normalizeConversation({
    ...source,
    id: randomUUID(),
    title,
    messages,
    tasks: [],
    pendingMessages: [],
    contextState: normalizeConversationContextState({}),
    archived: false,
    createdAt: now,
    updatedAt: now,
  });
  // 先创建独立日志，再由前端切换活动指针，避免出现半成品会话。
  createConversationDocument(forked);
  return createConversationView(forked.id, { limit: 50 });
}

/**
 * 合并并保存指定会话字段。
 * @param {string} id 会话标识。
 * @param {Record<string, unknown>} patch 会话更新字段。
 * @param {{preserveUpdatedAt?: boolean}} options 更新时间选项；恢复性保存可保留原时间。
 * @returns {Record<string, unknown>|null} 更新后的会话。
 */
function updateConversation(id, patch = {}, options = {}) {
  // 状态更新只读取非消息快照，不为改标题或能力设置复制完整历史。
  const current = getConversationStore().getState(id);
  if (!current) return null;
  const changesWorkspace =
    Object.prototype.hasOwnProperty.call(patch, "projectId") &&
    String(patch.projectId || "") !== current.projectId;
  if (changesWorkspace && current.workspaceLocked)
    throw new Error("该会话已经开始，工作区不可更改");
  if (current.workspaceLocked && patch.workspaceLocked === false)
    throw new Error("会话工作区锁定状态不可撤销");
  // 普通交互更新时间；仅打开会话触发的恢复性整理沿用原活动时间。
  const updatedAt =
    options.preserveUpdatedAt === true ? current.updatedAt : Date.now();
  const next = normalizeConversation({ ...current, ...patch, id, updatedAt });
  // 普通状态更新不再重新比较消息数组，只提交规范化后的非消息状态。
  return getConversationStore().commit(id, {
    state: createConversationStateSnapshot(next),
  });
}

/**
 * 激活指定会话并返回尾部历史窗口。
 * @param {string} id 会话标识。
 * @returns {Record<string, unknown>} 会话状态和尾部历史窗口。
 * @throws {Error} 会话不存在时抛出。
 */
function setActiveConversation(id) {
  // 激活前只向 Renderer 发布尾部窗口，完整历史保留在 preload 存储缓存中。
  const item = createConversationView(id, { limit: 50 });
  if (!item) throw new Error("会话不存在");
  // 仅保存轻量活动指针，不改写会话正文。
  writeStorage(STORAGE_KEYS.activeConversation, id);
  return item;
}

/**
 * 仅激活已在前端驻留的会话，不读取或克隆完整消息历史。
 * @param {string} id 会话标识。
 * @returns {Record<string, unknown>} 会话轻量元数据。
 * @throws {Error} 会话索引不存在时抛出。
 */
function setActiveConversationPointer(id) {
  // 仅校验同步索引，完整历史继续由前端驻留运行时持有。
  const item = getConversationStore().getMetadata(id);
  if (!item) throw new Error("会话不存在");
  writeStorage(STORAGE_KEYS.activeConversation, id);
  return item;
}

/**
 * 按需读取模型循环使用的完整消息历史，不参与会话切换和页面渲染。
 * @param {string} id 会话标识。
 * @returns {Array<Record<string, unknown>>} 完整消息时间线。
 * @throws {Error} 会话不存在时抛出。
 */
function getConversationExecutionMessages(id) {
  const conversation = getConversationDocument(id);
  if (!conversation) throw new Error("会话不存在");
  return conversation.messages;
}

/**
 * 返回会话日志位置，供诊断和存储状态展示使用。
 * @param {string} id 会话标识。
 * @returns {{root: string, logPath: string}} 当前设备上的 JSONL 存储位置。
 */
function getConversationStorageInfo(id) {
  return {
    root: getConversationSessionRoot(),
    logPath: getConversationStore().getLogPath(id),
  };
}

/**
 * 保存当前会话的非消息状态。
 * @param {string} id 会话标识。
 * @param {Record<string, unknown>} patch 会话状态字段。
 * @param {{preserveUpdatedAt?: boolean}} options 更新时间选项；恢复性保存可保留原时间。
 * @returns {Record<string, unknown>|null} 保存后的会话。
 */
function saveConversationState(id, patch = {}, options = {}) {
  return updateConversation(id, patch, options);
}

/**
 * 原子提交已变更消息和非消息状态，避免对完整历史执行序列化差异比较。
 * @param {string} id 会话标识。
 * @param {{state?: Record<string, unknown>, upserts?: Array<Record<string, unknown>>, removedIds?: string[]}} changes 本次原子变化。
 * @param {{preserveUpdatedAt?: boolean}} options 更新时间选项。
 * @returns {Record<string, unknown>} 提交后的轻量会话元数据。
 * @throws {Error} 会话不存在、工作区状态非法或日志提交失败时抛出。
 */
function commitConversationChanges(id, changes = {}, options = {}) {
  const current = getConversationStore().getState(id);
  if (!current) throw new Error("会话不存在");
  const patch =
    changes.state && typeof changes.state === "object" ? changes.state : {};
  const changesWorkspace =
    Object.prototype.hasOwnProperty.call(patch, "projectId") &&
    String(patch.projectId || "") !== current.projectId;
  if (changesWorkspace && current.workspaceLocked)
    throw new Error("该会话已经开始，工作区不可更改");
  if (current.workspaceLocked && patch.workspaceLocked === false)
    throw new Error("会话工作区锁定状态不可撤销");
  const updatedAt =
    options.preserveUpdatedAt === true ? current.updatedAt : Date.now();
  const next = normalizeConversation({ ...current, ...patch, id, updatedAt });
  return getConversationStore().commit(id, {
    state: createConversationStateSnapshot(next),
    upserts: Array.isArray(changes.upserts) ? changes.upserts : [],
    removedIds: Array.isArray(changes.removedIds) ? changes.removedIds : [],
  });
}

/**
 * 读取上次激活的会话标识；记录缺失时回退到最近更新的会话。
 * @param {Array<Record<string, unknown>>} conversations 已排序的会话列表。
 * @returns {string} 活动会话标识；没有会话时为空字符串。
 */
function readActiveConversationId(conversations) {
  return (
    readStorage(STORAGE_KEYS.activeConversation, "") ||
    conversations[0]?.id ||
    ""
  );
}

module.exports = {
  getConversationStore,
  getConversationDocument,
  getConversations,
  createConversationView,
  readActiveConversationId,
  createConversation,
  getConversationHistoryPage,
  releaseConversation,
  setConversationWorkspace,
  archiveConversation,
  forkConversation,
  updateConversation,
  setActiveConversation,
  setActiveConversationPointer,
  getConversationExecutionMessages,
  getConversationStorageInfo,
  saveConversationState,
  commitConversationChanges,
};
