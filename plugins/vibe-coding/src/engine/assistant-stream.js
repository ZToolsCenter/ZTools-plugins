// @ts-check
import { updateTurnOutputTokenEstimate } from './turn-token-stats.js'

/**
 * 根据累计流内容长度计算界面批量刷新间隔。
 * @param {number} totalLength 思考与正文的累计字符数。
 * @returns {number} 刷新间隔，单位为毫秒。
 */
export function getStreamFlushDelay(totalLength) {
  if (totalLength > 8000) return 400
  if (totalLength > 4000) return 250
  if (totalLength > 1500) return 160
  return 100
}

/**
 * 创建助手消息流式缓冲：模型分片先进入缓冲，再按内容长度节流写入响应式消息。
 * @param {{markRaw: <T>(value: T) => T, onContentFlushed?: (runtime: Record<string, any>) => void, onFinished?: (metrics: Record<string, unknown>) => void}} deps 非响应式标记、界面刷新钩子和指标记录钩子。
 * @returns {{start: Function, flush: Function, append: Function, finish: Function}} 流缓冲接口。
 */
export function createAssistantStreams(deps) {
  const { markRaw } = deps

  /**
   * 为一条助手消息创建独立的流式内容缓冲区。
   * @param {Record<string, any>} runtime 消息所属会话运行时。
   * @param {Record<string, any>} assistant 当前助手消息对象。
   * @returns {Record<string, any>} 本轮响应的流缓冲状态。
   */
  function start(runtime, assistant) {
    // 每轮响应使用独立缓冲，避免前一轮计时器写入新的助手消息。
    const stream = markRaw({
      runtime,
      assistant,
      content: assistant.content || '',
      reasoning: assistant.reasoning || '',
      lastFlushAt: 0,
      flushTimer: null,
      receivedChunks: 0,
      flushes: 0,
    })
    runtime.activeAssistantStream = stream
    return stream
  }

  /**
   * 将缓冲中的思考和正文批量同步到响应式消息对象。
   * @param {Record<string, any>|null|undefined} stream 要刷新的流缓冲状态。
   * @returns {boolean} 是否向界面写入了新内容。
   */
  function flush(stream) {
    if (!stream) return false
    // 清除待执行计时器，避免同一批内容被重复刷新。
    if (stream.flushTimer) {
      clearTimeout(stream.flushTimer)
      stream.flushTimer = null
    }
    const contentChanged = stream.assistant.content !== stream.content
    const reasoningChanged = stream.assistant.reasoning !== stream.reasoning
    if (contentChanged) stream.assistant.content = stream.content
    if (reasoningChanged) stream.assistant.reasoning = stream.reasoning
    if (contentChanged || reasoningChanged) updateTurnOutputTokenEstimate(stream.runtime, stream.reasoning, stream.content)
    stream.lastFlushAt = Date.now()
    if (contentChanged || reasoningChanged) {
      stream.flushes += 1
      deps.onContentFlushed?.(stream.runtime)
    }
    return contentChanged || reasoningChanged
  }

  /**
   * 按累计内容长度调度下一次流式界面刷新。
   * @param {Record<string, any>} stream 当前流缓冲状态。
   * @returns {void} 无返回值。
   */
  function schedule(stream) {
    if (stream.runtime.activeAssistantStream !== stream) return
    const delay = getStreamFlushDelay(stream.content.length + stream.reasoning.length)
    const remaining = delay - (Date.now() - stream.lastFlushAt)
    if (remaining <= 0) {
      flush(stream)
      return
    }
    if (!stream.flushTimer) {
      stream.flushTimer = setTimeout(() => {
        if (stream.runtime.activeAssistantStream === stream) flush(stream)
      }, remaining)
    }
  }

  /**
   * 将模型分片追加到正文或思考缓冲，并触发节流刷新。
   * @param {Record<string, any>} stream 当前流缓冲状态。
   * @param {'content'|'reasoning'} type 分片类型。
   * @param {string} delta 本次收到的文本分片。
   * @returns {void} 无返回值。
   */
  function append(stream, type, delta) {
    if (stream.runtime.activeAssistantStream !== stream || !delta) return
    if (type === 'content') stream.content += delta
    else if (type === 'reasoning') stream.reasoning += delta
    else return
    stream.receivedChunks += 1
    schedule(stream)
  }

  /**
   * 结束当前流并强制发布尚未显示的尾部内容。
   * @param {Record<string, any>|null|undefined} stream 要结束的流缓冲状态。
   * @returns {void} 无返回值。
   */
  function finish(stream) {
    if (!stream) return
    // 正常结束、异常和用户停止都必须强制发布尾部，避免节流导致丢字。
    flush(stream)
    // 异常、中止及不含正文的响应也必须关闭思考状态，避免面板永久显示运行中。
    if (stream.assistant.reasoningStatus === 'streaming') stream.assistant.reasoningStatus = 'completed'
    deps.onFinished?.({
      conversationId: stream.runtime.id,
      receivedChunks: stream.receivedChunks,
      flushes: stream.flushes,
      contentLength: stream.content.length,
      reasoningLength: stream.reasoning.length,
    })
    if (stream.runtime.activeAssistantStream === stream) stream.runtime.activeAssistantStream = null
  }

  return { start, flush, append, finish }
}
