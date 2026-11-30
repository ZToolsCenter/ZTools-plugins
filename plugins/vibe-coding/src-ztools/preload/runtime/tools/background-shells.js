const { randomUUID } = require('node:crypto');
const { createShellInvocation } = require('./shell-command');
const { assertShellCommandAllowed } = require('./shell-policy');

const MAX_OUTPUT_CHARS = 120000;
const MAX_READ_CHARS = 128000;

/**
 * 创建插件实例内的后台 Shell 进程表，供开发服务器等长任务使用。
 * @param {{getEnvironment: () => NodeJS.ProcessEnv, spawn?: Function, platform?: string}} dependencies 命令环境、可替换的进程启动函数与平台标识。
 * @returns {{start: Function, list: Function, readOutput: Function, kill: Function, cleanup: Function}} 后台进程管理接口。
 */
function createBackgroundShells(dependencies) {
  const processes = new Map();
  const platformName = dependencies.platform || process.platform;
  let childProcessModule = null;

  /**
   * 延迟加载 Node 子进程模块，避免空会话启动解析未使用的执行能力。
   * @returns {Function} 子进程启动函数。
   */
  function getSpawn() {
    if (typeof dependencies.spawn === 'function') return dependencies.spawn;
    if (!childProcessModule) childProcessModule = require('node:child_process');
    return childProcessModule.spawn;
  }

  /**
   * 在后台启动命令并立即返回进程标识，不应用前台超时。
   * @param {Record<string, unknown>} args Shell 参数。
   * @param {string} workingDirectory 命令工作目录。
   * @returns {{shell_id: string, pid: number|undefined}} 后台进程标识。
   * @throws {Error} 命令为空、过长或命中高风险规则时抛出。
   */
  function start(args, workingDirectory) {
    const command = String(args.command || '').trim();
    assertShellCommandAllowed(command);
    const environment = dependencies.getEnvironment();
    const invocation = createShellInvocation(command, environment);
    const id = randomUUID();
    const spawn = getSpawn();
    const child = spawn(invocation.command, invocation.args, {
      cwd: workingDirectory,
      windowsHide: true,
      detached: platformName !== 'win32',
      env: environment,
    });
    // 后台输出同样使用 UTF-8 流，避免与前台 Shell 产生不同的编码结果。
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    const record = {
      id,
      command,
      pid: child.pid,
      active: true,
      output: '',
      startedAt: Date.now(),
      child,
    };

    /**
     * 累加后台进程输出，并限制保留的最大字符数。
     * @param {unknown} chunk 标准输出或错误输出分片。
     * @returns {void} 无返回值。
     */
    const append = (chunk) => {
      record.output = `${record.output}${String(chunk)}`.slice(-MAX_OUTPUT_CHARS);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    child.on('exit', (code) => {
      record.active = false;
      record.code = code;
    });
    processes.set(id, record);
    return { shell_id: id, pid: child.pid };
  }

  /**
   * 列出由插件启动的后台进程，不包含子进程句柄和完整输出。
   * @returns {Array<Record<string, unknown>>} 后台进程摘要。
   */
  function list() {
    return [...processes.values()].map(({ child, output, ...item }) => ({ ...item, outputChars: output.length }));
  }

  /**
   * 按字符偏移读取后台进程输出。
   * @param {Record<string, unknown>} args 进程标识和读取偏移。
   * @returns {{active: boolean, code: number|null, output: string, totalChars: number}} 输出片段与进程状态。
   * @throws {Error} 后台进程不存在时抛出。
   */
  function readOutput(args = {}) {
    const record = processes.get(String(args.shell_id || ''));
    if (!record) throw new Error('后台进程不存在');
    const offset = Math.max(0, Number(args.offset) || 0);
    return {
      active: record.active,
      code: record.code ?? null,
      output: record.output.slice(offset, offset + MAX_READ_CHARS),
      totalChars: record.output.length,
    };
  }

  /**
   * 终止一个后台进程及其进程组。
   * @param {Record<string, unknown>} args 进程标识。
   * @returns {{ok: true}} 终止结果。
   * @throws {Error} 后台进程不存在时抛出。
   */
  function kill(args = {}) {
    const record = processes.get(String(args.shell_id || ''));
    if (!record) throw new Error('后台进程不存在');
    if (record.active) {
      if (platformName !== 'win32') {
        try {
          process.kill(-record.pid, 'SIGTERM');
        } catch {
          record.child.kill('SIGTERM');
        }
      } else record.child.kill();
      record.active = false;
    }
    return { ok: true };
  }

  /**
   * 停止由插件启动的所有后台进程并清空进程表。
   * @returns {void} 无返回值。
   */
  function cleanup() {
    for (const record of processes.values()) {
      if (!record.active) continue;
      try {
        if (platformName !== 'win32') process.kill(-record.pid, 'SIGTERM');
        else record.child.kill();
      } catch {
        // 清理阶段允许进程已经退出，避免重复终止阻断后续资源释放。
      }
    }
    processes.clear();
  }

  return { start, list, readOutput, kill, cleanup };
}

module.exports = {
  MAX_OUTPUT_CHARS,
  MAX_READ_CHARS,
  createBackgroundShells,
};
