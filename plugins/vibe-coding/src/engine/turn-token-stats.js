// @ts-check
import { estimateTextTokens } from '../services/context-compaction.js'

/**
 * 创建一个新 Turn 的空 token 统计。
 * @returns {Record<string, unknown>} 输入输出累计值、当前 step 临时值和精确度标记。
 */
export function createEmptyTurnTokenStats() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    exact: false,
    committedInputTokens: 0,
    committedOutputTokens: 0,
    stepInputTokens: 0,
    stepOutputTokens: 0,
    stepUsage: null,
    allStepsExact: true,
  }
}

/**
 * 规范化兼容 OpenAI usage 与 Pi usage 命名的 token 统计。
 * @param {unknown} usage 模型或宿主返回的 usage 对象。
 * @returns {{inputTokens: number, outputTokens: number}|null} 可用统计；没有有效字段时返回 null。
 */
export function normalizeTurnTokenUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  const source = /** @type {Record<string, unknown>} */ (usage)
  const inputValue = Number(source.prompt_tokens ?? source.input_tokens)
  const outputValue = Number(source.completion_tokens ?? source.output_tokens)
  if (!Number.isFinite(inputValue) && !Number.isFinite(outputValue)) return null
  return {
    inputTokens: Number.isFinite(inputValue) ? Math.max(0, Math.round(inputValue)) : 0,
    outputTokens: Number.isFinite(outputValue) ? Math.max(0, Math.round(outputValue)) : 0,
  }
}

/**
 * 清空一个新 Turn 的累计 token 统计。
 * @param {Record<string, any>} runtime 当前会话运行时。
 * @returns {void} 无返回值。
 */
export function resetTurnTokenStats(runtime) {
  // 新 Turn 开始时释放上一轮的累计值和 step usage 替换基线。
  runtime.turnTokenStats = createEmptyTurnTokenStats()
}

/**
 * 开始 Turn 内的一个模型 step 并保留之前 step 的累计值。
 * @param {Record<string, any>} runtime 当前会话运行时。
 * @param {number} inputTokens 当前模型请求的输入 token 估算。
 * @returns {void} 无返回值。
 */
export function startTurnTokenStep(runtime, inputTokens) {
  const stats = runtime.turnTokenStats || {}
  const estimate = Math.max(0, Math.round(Number(inputTokens) || 0))
  // 新 step 只重置本步临时值，不能清除同一 Turn 前面模型步骤的累计值。
  stats.stepInputTokens = estimate
  stats.stepOutputTokens = 0
  stats.stepUsage = null
  stats.exact = false
  stats.inputTokens = Math.max(0, Math.round(Number(stats.committedInputTokens) || 0)) + estimate
  stats.outputTokens = Math.max(0, Math.round(Number(stats.committedOutputTokens) || 0))
  runtime.turnTokenStats = stats
}

/**
 * 根据当前流缓冲内容更新输出 token 估算。
 * @param {Record<string, any>} runtime 当前会话运行时。
 * @param {string} reasoning 思考文本缓冲。
 * @param {string} content 正文文本缓冲。
 * @returns {void} 无返回值。
 */
export function updateTurnOutputTokenEstimate(runtime, reasoning, content) {
  const stats = runtime.turnTokenStats || { inputTokens: 0, outputTokens: 0, exact: false }
  const estimate = estimateTextTokens(`${reasoning || ''}\n${content || ''}`)
  // 当前 step 的估算输出叠加到已完成 step，避免工具循环时回到零。
  stats.stepOutputTokens = estimate
  stats.outputTokens = Math.max(0, Math.round(Number(stats.committedOutputTokens) || 0)) + estimate
  runtime.turnTokenStats = stats
}

/**
 * 用模型最终 usage 覆盖当前 Turn 的 token 估算。
 * @param {Record<string, any>} runtime 当前会话运行时。
 * @param {unknown} usage 模型或宿主返回的 usage 对象。
 * @returns {boolean} 成功应用有效 usage 时返回 true。
 */
export function applyTurnTokenUsage(runtime, usage) {
  const normalized = normalizeTurnTokenUsage(usage)
  if (!normalized) return false
  const previous = runtime.turnTokenStats || {}
  // 同一 step 的流 usage 和最终 usage 采用后到值替换，禁止重复累加。
  previous.stepUsage = normalized
  previous.stepInputTokens = normalized.inputTokens
  previous.stepOutputTokens = normalized.outputTokens
  previous.inputTokens = Math.max(0, Math.round(Number(previous.committedInputTokens) || 0)) + normalized.inputTokens
  previous.outputTokens = Math.max(0, Math.round(Number(previous.committedOutputTokens) || 0)) + normalized.outputTokens
  previous.exact = previous.allStepsExact !== false
  runtime.turnTokenStats = previous
  return true
}

/**
 * 提交当前 step 的 token 统计，供 Turn 内下一个 step 继续累计。
 * @param {Record<string, any>} runtime 当前会话运行时。
 * @param {boolean} commitEstimate 没有 provider usage 时是否提交当前估算。
 * @returns {void} 无返回值。
 */
export function settleTurnTokenStep(runtime, commitEstimate = true) {
  const stats = runtime.turnTokenStats || {}
  const usage = stats.stepUsage
  const hasUsage = usage && typeof usage === 'object'
  if (!hasUsage && !commitEstimate) return
  const input = hasUsage ? Number(usage.inputTokens) : Number(stats.stepInputTokens)
  const output = hasUsage ? Number(usage.outputTokens) : Number(stats.stepOutputTokens)
  // 将本步权威值或估算值转移到 Turn 累计基线，并记录是否仍含估算。
  stats.committedInputTokens = Math.max(0, Math.round(Number(stats.committedInputTokens) || 0)) + Math.max(0, Math.round(input) || 0)
  stats.committedOutputTokens = Math.max(0, Math.round(Number(stats.committedOutputTokens) || 0)) + Math.max(0, Math.round(output) || 0)
  stats.allStepsExact = stats.allStepsExact !== false && Boolean(hasUsage)
  stats.inputTokens = stats.committedInputTokens
  stats.outputTokens = stats.committedOutputTokens
  stats.exact = stats.allStepsExact
  stats.stepInputTokens = 0
  stats.stepOutputTokens = 0
  stats.stepUsage = null
  runtime.turnTokenStats = stats
}
