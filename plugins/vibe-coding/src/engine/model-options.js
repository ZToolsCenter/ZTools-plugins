// @ts-check
import { normalizeContextWindow } from '../services/context-compaction.js'

export const REASONING_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
export const REASONING_EFFORT_LABELS = {
  off: '关闭',
  minimal: '最小',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
}

/**
 * 将宿主返回的推理配置整理为 ZVC 可安全选择的完整结构。
 * @param {unknown} value 宿主模型的推理配置。
 * @returns {{efforts: Array<{id: string, label: string}>, defaultEffort: string}|null} 规范化后的推理能力；模型未公开能力时返回 null。
 */
export function normalizeHostReasoningConfig(value) {
  if (!value || typeof value !== 'object') return null
  const source = /** @type {Record<string, any>} */ (value)
  const normalized = []
  const seen = new Set()
  const candidates = Array.isArray(source.efforts)
    ? source.efforts
    : Array.isArray(source.supportedEfforts)
      ? source.supportedEfforts
      : []
  for (const candidate of candidates) {
    const rawId = typeof candidate === 'string' ? candidate : candidate?.id
    const id = rawId === 'none' ? 'off' : rawId
    if (!REASONING_EFFORTS.includes(id) || seen.has(id)) continue
    seen.add(id)
    normalized.push({
      id,
      label:
        (candidate && typeof candidate === 'object' && String(candidate.label || '')) ||
        REASONING_EFFORT_LABELS[id] ||
        id,
    })
  }
  if (!normalized.length) return null
  const rawDefault = source.defaultEffort ?? source.effort
  const defaultEffort = rawDefault === 'none' ? 'off' : rawDefault
  return {
    efforts: normalized,
    defaultEffort: seen.has(defaultEffort) ? defaultEffort : '',
  }
}

/**
 * 将单个宿主模型转换为 ZVC 的选择器条目。
 * @param {Record<string, any>} model 宿主 allAiModels 返回的模型。
 * @returns {{value: string, label: string, model: string, reasoning: ReturnType<typeof normalizeHostReasoningConfig>, inputModalities: string[], contextWindow: number}} 统一后的模型选择条目。
 */
export function normalizeHostModelOption(model) {
  return {
    value: String(model.value || model.id || ''),
    label: String(model.label || model.modelId || model.id || '未命名模型'),
    model: String(model.modelId || model.id || ''),
    reasoning: normalizeHostReasoningConfig(model.reasoning),
    inputModalities: Array.isArray(model.inputModalities) ? model.inputModalities : ['text'],
    contextWindow: normalizeContextWindow(model.contextWindow),
  }
}

/**
 * 将宿主模型列表转换为可选择且字段完整的模型条目。
 * @param {unknown} hostModels 宿主返回的模型列表。
 * @returns {Array<ReturnType<typeof normalizeHostModelOption>>} 模型选择条目。
 */
export function createModelOptions(hostModels) {
  return (Array.isArray(hostModels) ? hostModels : [])
    .map(normalizeHostModelOption)
    .filter((model) => model.value && model.model)
}

/**
 * 将旧 ZVC 模型键或宿主公开 ID 解析为宿主稳定模型标识。
 * @param {Array<{value: string, model: string}>} options 当前模型选择条目。
 * @param {unknown} modelKey 会话或全局设置保存的模型键。
 * @returns {string} 唯一匹配的宿主模型标识；无法确定时返回空字符串。
 */
export function resolveHostModelKey(options, modelKey) {
  const requested = String(modelKey || '')
  if (!requested) return ''
  const exact = options.find((option) => option.value === requested)
  if (exact) return exact.value
  const legacyModelId = requested.includes('::')
    ? requested.slice(requested.lastIndexOf('::') + 2)
    : requested
  const matches = options.filter((option) => option.model === legacyModelId)
  return matches.length === 1 ? matches[0].value : ''
}
