// @ts-check
import { normalizeToolCalls } from '../services/tool-call-stream.js'

/**
 * 从消息有序内容块中提取图片引用，供用户消息和工具上下文展示。
 * @param {Record<string, any>|null|undefined} message 展示消息。
 * @returns {Array<Record<string, any>>} 图片附件引用列表。
 */
export function getMessageImages(message) {
  return Array.isArray(message?.parts)
    ? message.parts.filter((part) => part?.type === 'image' && part.attachment).map((part) => part.attachment)
    : []
}

/**
 * 返回模板和交互逻辑可安全遍历的连续工具调用列表。
 * @param {Record<string, any>|null|undefined} message 当前展示消息。
 * @returns {Array<Record<string, any>>} 不含稀疏空位或空值的工具调用列表。
 */
export function getMessageToolCalls(message) {
  return normalizeToolCalls(message?.tool_calls)
}

/**
 * 获取消息在界面尾部显示的时间戳。
 * @param {Record<string, any>|null|undefined} message 待渲染的消息。
 * @returns {unknown} 用户发送时间或助手整轮完成时间；其他消息返回空值。
 */
export function getMessageTime(message) {
  if (message?.role === 'user') return message.timestamp
  if (message?.role === 'assistant') return message.completedAt
  return null
}

/**
 * 判断会话历史是否包含用户上传或工具读取的图片。
 * @param {Record<string, any>|null|undefined} runtime 会话运行时。
 * @returns {boolean} 会话是否包含图片内容块。
 */
export function conversationHasImages(runtime) {
  const inboxHasImages = Array.isArray(runtime?.pendingMessages) &&
    runtime.pendingMessages.some((message) => message.attachments?.length > 0)
  return runtime?.hasImages === true || inboxHasImages
}

/**
 * 判断会话是否正在执行模型请求、上下文压缩或工具循环。
 * @param {Record<string, any>|null|undefined} runtime 会话运行时。
 * @returns {boolean} 会话是否仍在运行。
 */
export function runtimeIsRunning(runtime) {
  return Boolean(runtime?.busy || runtime?.compacting || runtime?.operationPromise)
}

/**
 * 判断助手消息是否为一个完整 Turn 的最终输出。
 * @param {Array<Record<string, any>>} messages 当前会话可见时间线。
 * @param {Record<string, any>} message 当前消息。
 * @param {number} index 消息在当前会话时间线中的位置。
 * @returns {boolean} 是否应在消息下方显示 Turn 分叉操作。
 */
export function isCompletedTurnTail(messages, message, index) {
  if (message?.role !== 'assistant' || message.status !== 'completed' || !message.turnId || !message.completedAt) return false
  // 带工具调用的助手消息属于模型与工具循环的中间步骤，不能作为完整 Turn 的分叉边界。
  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) return false
  const fullIndex = messages.findIndex((item) => item?.id === message.id)
  const tailStart = fullIndex >= 0 ? fullIndex + 1 : index + 1
  return !messages
    .slice(tailStart)
    .some((item) => item?.role === 'assistant' && item.turnId === message.turnId)
}
