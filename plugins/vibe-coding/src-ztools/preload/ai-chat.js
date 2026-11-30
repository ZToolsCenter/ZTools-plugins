/**
 * 通过 ZTools 宿主统一 AI 接口发起可中止的流式请求，并提供宿主模型列表。
 */

const { randomUUID } = require("node:crypto");
const { normalizeOptionalTemperature } = require("./ai-chat-options");
const { getAttachmentStore } = require("./attachments");
const {
  STORAGE_KEYS,
  DEFAULT_STREAM_BATCH_INTERVAL_MS,
  normalizeStreamBatchIntervalMs,
  readStorage,
} = require("./settings");

const AI_REQUEST_TIMEOUT_MS = 300000;

const DEBUG_CHAT = process.env.ZVC_DEBUG === "1";

/**
 * 在调试开关启用时输出模型请求诊断日志。
 * @param {...unknown} args 日志参数。
 * @returns {void} 无返回值。
 */
const debugChat = (...args) => {
  if (DEBUG_CHAT) console.log("[ZVC chat]", ...args);
};

/**
 * 将最近的模型请求或响应保存在窗口调试状态中。
 * @param {'request'|'response'|'error'} kind 调试记录类型。
 * @param {unknown} value 调试数据。
 * @returns {void} 无返回值。
 */
function recordChatDebug(kind, value) {
  if (!DEBUG_CHAT || typeof window === "undefined") return;
  const key =
    kind === "request"
      ? "__zvcDebugRequests"
      : kind === "error"
        ? "__zvcDebugErrors"
        : "__zvcDebugResponses";
  const next = Array.isArray(window[key]) ? window[key].slice(-7) : [];
  next.push(value);
  window[key] = next;
}

/**
 * 将 ZVC 内部图片引用解析为 OpenAI Chat Completions 的图片块。
 * @param {Array<Record<string, unknown>>} messages 含内部图片块的请求消息。
 * @returns {Promise<Array<Record<string, unknown>>>} 已临时填充 Base64 的模型消息。
 * @throws {Error} 图片附件不存在或读取失败时抛出。
 */
async function materializeImageMessages(messages) {
  /**
   * 转换单条消息中的内部图片内容块。
   * @param {unknown} content 原始消息内容。
   * @returns {Promise<unknown>} 已转换的消息内容。
   */
  const materializeContent = async (content) => {
    if (!Array.isArray(content)) return content;
    const blocks = [];
    for (const block of content) {
      if (block?.type !== "image" || !block.attachment?.attachmentId) {
        blocks.push(block);
        continue;
      }
      // Base64 只在即将发起模型请求时短暂生成，不写入会话或调试持久化。
      const image = getAttachmentStore().readImage(
        block.attachment.attachmentId,
      );
      blocks.push({
        type: "image_url",
        image_url: {
          url: `data:${image.mediaType};base64,${image.bytes.toString("base64")}`,
        },
      });
    }
    return blocks;
  };
  const result = [];
  for (const message of Array.isArray(messages) ? messages : [])
    result.push({
      ...message,
      content: await materializeContent(message.content),
    });
  return result;
}

/**
 * 将 Vue 响应式对象递归转换为 Electron IPC 可克隆的普通数据。
 * @param {unknown} value 消息、工具或生成配置中的未知值。
 * @param {WeakSet<object>} ancestors 当前递归路径中的对象集合。
 * @returns {unknown} 仅包含普通对象、数组和基础类型的等价值。
 * @throws {Error} 数据包含循环引用或不可传输类型时抛出。
 */
function toIpcCloneable(value, ancestors = new WeakSet()) {
  if (value === null || ["string", "boolean"].includes(typeof value))
    return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "undefined") return undefined;
  if (typeof value !== "object")
    throw new Error(`AI 请求包含不可传输的数据类型：${typeof value}`);
  if (ancestors.has(value))
    throw new Error("AI 请求包含循环引用，无法发送给 ZTools");

  // 只在当前递归路径保留对象，允许不同字段安全复用同一份普通数据。
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const cloned = toIpcCloneable(item, ancestors);
        return typeof cloned === "undefined" ? null : cloned;
      });
    }
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      const cloned = toIpcCloneable(item, ancestors);
      if (typeof cloned !== "undefined") result[key] = cloned;
    }
    return result;
  } finally {
    // 清理路径标记，避免共享引用被误判为循环结构。
    ancestors.delete(value);
  }
}

/**
 * 通过 ZTools 宿主管理的 AI 供应商创建一项单轮流式请求。
 * @param {Record<string, unknown>} options 模型、消息、工具和生成参数。
 * @param {(event: Record<string, unknown>) => void} onEvent 流式事件回调。
 * @returns {{id: string, promise: Promise<Record<string, unknown>>, abort: () => void}} 可中止请求句柄。
 */
function createChatRequest(options, onEvent) {
  const id = randomUUID();
  let hostRequest = null;
  let aborted = false;
  const promise = new Promise((resolve, reject) => {
    (async () => {
      try {
        debugChat("request start", {
          model: options.model,
          messages: options.messages?.length,
          tools: options.tools?.length,
        });
        if (typeof window.ztools?.aiChat !== "function") {
          const unavailable = new Error(
            "当前 ZTools 版本不支持统一 AI 接口，请升级 ZTools 后重试",
          );
          unavailable.code = "HOST_AI_UNAVAILABLE";
          throw unavailable;
        }
        const internalMessages = Array.isArray(options.messages)
          ? options.messages.map((message) => {
              if (message?.role !== "assistant" || !message.reasoning_content)
                return message;
              return {
                ...message,
                reasoning_content: String(message.reasoning_content),
              };
            })
          : [];
        const requestMessages =
          await materializeImageMessages(internalMessages);
        const requestTools =
          Array.isArray(options.tools) && options.tools.length
            ? options.tools
            : undefined;
        const toolChoice = requestTools
          ? options.toolChoice || "auto"
          : undefined;
        // 未显式配置时交由宿主和模型采用默认采样策略，兼容不支持 temperature 的推理模型。
        const temperature = normalizeOptionalTemperature(options.temperature);
        const streamBatchIntervalMs = normalizeStreamBatchIntervalMs(
          options.streamBatchIntervalMs ??
            readStorage(
              STORAGE_KEYS.streamBatchIntervalMs,
              DEFAULT_STREAM_BATCH_INTERVAL_MS,
            ),
        );
        recordChatDebug("request", {
          model: String(options.model || ""),
          messages: requestMessages,
          tools: requestTools || [],
          stream: true,
          tool_choice: toolChoice,
          ...(temperature === undefined ? {} : { temperature }),
          streamBatchIntervalMs,
        });
        const hostOptions = toIpcCloneable({
          model: String(options.model || ""),
          messages: requestMessages,
          tools: requestTools,
          toolChoice,
          ...(temperature === undefined ? {} : { temperature }),
          reasoningEffort: options.reasoningEffort,
          maxTokens:
            Number(options.maxTokens) > 0
              ? Math.min(Number(options.maxTokens), 32768)
              : undefined,
          timeout: AI_REQUEST_TIMEOUT_MS,
          streamBatchIntervalMs,
        });
        hostRequest = window.ztools.aiChat(hostOptions, (event) => {
          // 对外继续使用 ZVC 本地请求 ID，确保现有多会话停止映射保持稳定。
          if (event?.type !== "request") onEvent?.(event);
        });
        if (aborted) hostRequest.abort();
        const response = await hostRequest;
        debugChat("request complete", {
          contentChars: String(response?.content || "").length,
          reasoningChars: String(response?.reasoning_content || "").length,
          toolCalls: response?.tool_calls?.length || 0,
        });
        recordChatDebug("response", response);
        resolve(response);
      } catch (error) {
        // 调试记录只保留提供商诊断，不记录请求消息或密钥。
        recordChatDebug("error", {
          name: error?.name,
          code: error?.code,
          providerCode: error?.providerCode,
          status: error?.status,
          requestId: error?.requestId,
          message: error?.message,
        });
        debugChat(
          "request error",
          error?.code,
          error?.status,
          error?.requestId,
          error?.message,
        );
        reject(error);
      }
    })();
  });
  return {
    id,
    promise,
    abort: () => {
      aborted = true;
      hostRequest?.abort?.();
    },
  };
}

const activeChatRequests = new Map();

/**
 * 启动聊天请求并在结束后释放活动请求记录。
 * @param {Record<string, unknown>} options 请求参数。
 * @param {(event: Record<string, unknown>) => void} onEvent 流式事件回调。
 * @returns {Promise<Record<string, unknown>>} 最终助手消息。
 * @throws {Error} 模型请求失败或被中止时抛出。
 */
async function chat(options, onEvent) {
  const handle = createChatRequest(options, onEvent);
  // 先登记句柄再通知界面，确保用户立即停止时能够找到请求。
  activeChatRequests.set(handle.id, handle);
  onEvent?.({ type: "request", requestId: handle.id });
  try {
    return await handle.promise;
  } finally {
    activeChatRequests.delete(handle.id);
  }
}

/**
 * 使用当前兼容模型生成上下文摘要，并禁止摘要过程实际调用工具。
 * @param {Record<string, unknown>} options 提供商、消息、工具定义和摘要上限。
 * @param {(event: Record<string, unknown>) => void} onEvent 请求标识回调。
 * @returns {Promise<Record<string, unknown>>} 完整摘要响应。
 * @throws {Error} 模型请求失败或被中止时抛出。
 */
async function summarizeContext(options, onEvent) {
  return chat(
    {
      ...options,
      tools: Array.isArray(options.tools) ? options.tools : [],
      toolChoice: "none",
      // 摘要同样沿用模型默认采样策略，避免推理模型拒绝 temperature 参数。
      maxTokens: Math.min(
        Math.max(Number(options.maxTokens) || 4096, 256),
        8192,
      ),
    },
    onEvent,
  );
}

/**
 * 中止一项正在运行的模型请求。
 * @param {unknown} requestId 活动请求标识。
 * @returns {boolean} 是否找到并中止了请求。
 */
function abortChat(requestId) {
  const handle = activeChatRequests.get(String(requestId || ""));
  if (!handle) return false;
  handle.abort();
  return true;
}

/**
 * 中止全部仍在进行的模型请求，供插件退出时释放网络连接。
 * @returns {void} 无返回值。
 */
function abortAllChats() {
  for (const handle of activeChatRequests.values()) handle.abort();
}

/**
 * 获取宿主管理的 AI 模型列表。
 * @returns {Promise<Array<unknown>>} 模型列表；读取失败时返回空数组。
 */
async function getHostModels() {
  try {
    return (await window.ztools?.allAiModels?.()) || [];
  } catch {
    return [];
  }
}

module.exports = {
  AI_REQUEST_TIMEOUT_MS,
  toIpcCloneable,
  materializeImageMessages,
  createChatRequest,
  chat,
  summarizeContext,
  abortChat,
  abortAllChats,
  getHostModels,
};
