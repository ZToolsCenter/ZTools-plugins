const { platform } = require('node:os');
const { createShellInvocation } = require('./shell-command');
const { SHELL_TIMEOUTS, assertShellCommandAllowed, normalizeShellTimeoutMs } = require('./shell-policy');

const DEFAULT_TIMEOUT_MS = SHELL_TIMEOUTS.defaultMs;
const MAX_TIMEOUT_MS = SHELL_TIMEOUTS.maxMs;

/**
 * 创建支持实时输出与进程树取消的 Bash 工具。
 * @param {{processManager: Record<string, Function>, getEnvironment: Function}} dependencies Shell 工具依赖。
 * @returns {{execute: Function}} Bash 工具执行接口。
 */
function createShellTool(dependencies) {
  /**
   * 执行前台 Bash 命令，并按 100ms 节流发布过程输出。
   * @param {Record<string, unknown>} args Bash 参数。
   * @param {string} workingDirectory 当前工作目录。
   * @param {{callId: string, signal?: AbortSignal, onUpdate?: Function}} context 调用上下文。
   * @returns {Promise<Record<string, unknown>>} 退出码、输出和截断信息。
   * @throws {Error} 命令无效、启动失败、超时或被取消时抛出。
   */
  async function execute(args, workingDirectory, context) {
    const command = String(args.command || '').trim();
    // 前台与后台 Shell 共用同一份安全策略和超时范围。
    assertShellCommandAllowed(command);
    const timeoutMs = normalizeShellTimeoutMs(args.timeoutMs);
    const windows = platform() === 'win32';
    const environment = dependencies.getEnvironment();
    const invocation = createShellInvocation(command, environment, windows ? 'win32' : platform());
    const result = await dependencies.processManager.run(invocation.command, invocation.args, {
      callId: context.callId,
      cwd: workingDirectory,
      env: environment,
      timeoutMs,
      signal: context.signal,
      onUpdate: (update) => context.onUpdate?.({ kind: 'shell', command, ...update }),
    });
    return {
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      output: result.output,
      truncated: result.truncated,
      fullOutputPath: result.fullOutputPath,
      elapsedMs: result.elapsedMs,
    };
  }

  return { execute };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  createShellTool,
};
