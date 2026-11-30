// @ts-check
const messageTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

/**
 * 将消息时间戳格式化为悬停时显示的本地时分。
 * @param {unknown} timestamp 消息时间戳。
 * @returns {string} `HH:mm` 格式的本地时间；时间戳无效时返回空字符串。
 */
export function formatMessageTime(timestamp) {
  const value = Number(timestamp)
  if (!Number.isFinite(value) || value <= 0) return ''
  return messageTimeFormatter.format(new Date(value))
}

/**
 * 按 Harness 的时间分桶规则生成会话列表中的紧凑相对时间。
 * @param {unknown} updatedAt 会话最后更新时间。
 * @param {number} now 当前时间。
 * @returns {string} `刚刚`、分钟、小时、天、月或年格式的相对时间。
 */
export function formatConversationRelativeTime(updatedAt, now) {
  const value = Number(updatedAt)
  if (!Number.isFinite(value) || value <= 0) return ''
  const minute = 60_000
  const hour = 3_600_000
  const day = 86_400_000
  const difference = Math.max(0, now - value)
  if (difference < minute) return '刚刚'
  if (difference < hour) return `${Math.floor(difference / minute)}分钟`
  if (difference < day) return `${Math.floor(difference / hour)}小时`
  if (difference < 30 * day) return `${Math.floor(difference / day)}天`
  if (difference < 365 * day) return `${Math.floor(difference / (30 * day))}个月`
  return `${Math.floor(difference / (365 * day))}年`
}

/**
 * 移除紧凑 token 数中的无意义尾随零。
 * @param {number} value 已换算单位后的数字。
 * @returns {string} 最多保留一位小数的数字文本。
 */
function trimCompactDecimal(value) {
  return value.toFixed(1).replace(/\.0$/, '')
}

/**
 * 将 token 数量格式化为紧凑的 Pi 风格读数。
 * @param {unknown} value 待格式化的 token 数量。
 * @returns {string} 使用 k 或 m 单位的紧凑数字。
 */
export function formatCompactTokens(value) {
  const tokens = Math.max(0, Math.round(Number(value) || 0))
  if (tokens >= 1000000) return `${trimCompactDecimal(tokens / 1000000)}m`
  if (tokens >= 1000) return `${trimCompactDecimal(tokens / 1000)}k`
  return String(tokens)
}

/**
 * 生成 Turn 的输入输出 token 展示文案。
 * @param {Record<string, any>|null|undefined} stats Turn token 统计。
 * @returns {string} 使用上箭头和下箭头区分输入、输出的文案。
 */
export function formatTurnTokenStats(stats) {
  const value = stats || {}
  return `↑${formatCompactTokens(value.inputTokens)} ↓${formatCompactTokens(value.outputTokens)}`
}

/**
 * 生成 Turn token 统计的完整无障碍说明。
 * @param {Record<string, any>|null|undefined} stats Turn token 统计。
 * @returns {string} 包含完整 token 数量和估算状态的说明文本。
 */
export function describeTurnTokenStats(stats) {
  const value = stats || {}
  const suffix = value.exact ? '，来自模型 usage' : '，当前为估算值'
  return `输入 ${Number(value.inputTokens) || 0} tokens，输出 ${Number(value.outputTokens) || 0} tokens${suffix}`
}

/**
 * 将会话运行秒数格式化为紧凑的中文时长。
 * @param {number} elapsedSeconds 已运行秒数。
 * @returns {string} `N秒` 或 `N分N秒` 格式时长。
 */
export function formatActiveTurnDuration(elapsedSeconds) {
  const seconds = Math.max(0, Math.floor(Number(elapsedSeconds) || 0))
  const minutes = Math.floor(seconds / 60)
  return minutes ? `${minutes}分${String(seconds % 60).padStart(2, '0')}秒` : `${seconds}秒`
}

/**
 * 将内部工具名称转换为用户可读名称。
 * @param {string} name 工具名称。
 * @returns {string} 去除内部前缀后的名称。
 */
export function formatToolName(name) {
  return name.startsWith('builtin_') ? name.slice('builtin_'.length) : name
}
