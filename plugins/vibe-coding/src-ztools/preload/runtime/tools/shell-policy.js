/**
 * Shell 命令的唯一安全与超时策略，前台 Shell 工具和后台 Shell 进程共用。
 */

// 前台命令超时范围；工具目录中的 timeoutMs 参数定义和页面等待上限都从这里读取。
const SHELL_TIMEOUTS = Object.freeze({
  defaultMs: 120000,
  minMs: 1000,
  maxMs: 600000,
});
const MAX_COMMAND_LENGTH = 10000;

// 明确的破坏性或凭据读取命令；任何新增规则会同时作用于前台和后台执行。
const DANGEROUS_COMMAND_PATTERNS = Object.freeze([
  /(^|[;&|\s])rm\s+(-rf|-r|-f)\s+\/(?:$|[;&|\s])/i,
  />\s*\/dev\/sd/i,
  /\bmkfs\b/i,
  /\bdd\s+/i,
  /\bcurl\s+.*\|\s*(?:ba)?sh/i,
  /\bwget\s+.*\|\s*(?:ba)?sh/i,
  /\bchmod\s+777\b/i,
  /\bcat\s+.*(?:id_rsa|authorized_keys|\.env)/i,
]);

/**
 * 校验命令长度并拦截命中高风险规则的命令。
 * @param {string} command 已去除首尾空白的待执行命令。
 * @returns {void} 无返回值。
 * @throws {Error} 命令为空、过长或命中高风险规则时抛出。
 */
function assertShellCommandAllowed(command) {
  if (!command || command.length > MAX_COMMAND_LENGTH) throw new Error('命令为空或过长');
  if (DANGEROUS_COMMAND_PATTERNS.some((pattern) => pattern.test(command))) {
    throw new Error('命令包含高风险操作，已被安全策略阻止');
  }
}

/**
 * 将模型请求的前台超时限制在允许范围内；缺省或无效时使用默认值。
 * @param {unknown} value 模型传入的毫秒值。
 * @returns {number} 实际使用的超时毫秒数。
 */
function normalizeShellTimeoutMs(value) {
  return Math.min(Math.max(Number(value) || SHELL_TIMEOUTS.defaultMs, SHELL_TIMEOUTS.minMs), SHELL_TIMEOUTS.maxMs);
}

module.exports = {
  SHELL_TIMEOUTS,
  MAX_COMMAND_LENGTH,
  DANGEROUS_COMMAND_PATTERNS,
  assertShellCommandAllowed,
  normalizeShellTimeoutMs,
};
