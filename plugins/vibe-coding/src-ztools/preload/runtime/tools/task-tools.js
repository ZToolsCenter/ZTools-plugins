const { normalizeConversationTasks } = require('../../storage/conversation-schema');

/**
 * 创建会话任务清单工具；任务只属于工具调用所在的会话。
 * @param {{getConversationDocument: (id: unknown) => Record<string, unknown>|null}} dependencies 会话读取函数。
 * @returns {{read: Function, write: Function}} 任务读取与覆盖接口。
 */
function createTaskTools(dependencies) {
  /**
   * 读取当前会话保存的任务清单。
   * @param {Record<string, unknown>} args 工具参数（未使用）。
   * @param {{conversationId?: string}} context 调用上下文。
   * @returns {Array<Record<string, unknown>>} 规范化后的任务清单。
   * @throws {Error} 调用缺少有效会话时抛出。
   */
  function read(args, context = {}) {
    const conversation = dependencies.getConversationDocument(context.conversationId);
    if (!conversation) throw new Error('任务清单缺少有效的所属会话');
    return normalizeConversationTasks(conversation.tasks);
  }

  /**
   * 校验并返回模型提交的完整任务清单；持久化由页面随会话状态统一提交。
   * @param {Record<string, unknown>} args 包含完整 tasks 列表的工具参数。
   * @param {{conversationId?: string}} context 调用上下文。
   * @returns {{ok: true, tasks: Array<Record<string, unknown>>}} 规范化后的任务清单。
   * @throws {Error} 调用缺少有效会话时抛出。
   */
  function write(args, context = {}) {
    if (!dependencies.getConversationDocument(context.conversationId)) throw new Error('任务清单缺少有效的所属会话');
    const tasks = normalizeConversationTasks(args.tasks);
    return { ok: true, tasks };
  }

  return { read, write };
}

module.exports = {
  createTaskTools,
};
