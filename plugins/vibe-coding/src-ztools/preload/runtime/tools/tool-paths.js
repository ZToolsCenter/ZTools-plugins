/**
 * 本地工具的路径解析与敏感路径拦截。
 */

const os = require("node:os");
const path = require("node:path");

/**
 * 判断路径是否避开常见凭据和系统敏感位置。
 * @param {string} targetPath 待检查的绝对路径。
 * @returns {boolean} 本地工具是否可以使用该路径。
 */
function isToolPathSafe(targetPath) {
  const normalized = path.normalize(targetPath);
  const forbidden = [
    /[\\/]\.ssh(?:[\\/]|$)/i,
    /[\\/]\.aws(?:[\\/]|$)/i,
    /[\\/]\.env(?:\.|$)/i,
    /[\\/]\.gitconfig$/i,
    /[\\/]id_rsa(?:\.|$)/i,
    /[\\/]authorized_keys$/i,
    /[\\/]etc[\\/]shadow$/i,
    /[\\/]etc[\\/]passwd$/i,
    /[\\/]Windows[\\/]System32[\\/]config[\\/]/i,
  ];
  return !forbidden.some((pattern) => pattern.test(normalized));
}

/**
 * 创建本地工具路径解析器；相对路径优先基于绑定工作区，否则基于默认工作区根目录。
 * @param {() => string} getDefaultRoot 未绑定工作区时使用的根目录。
 * @returns {(workspace: Record<string, unknown>|null, input: unknown, options?: {allowRoot?: boolean}) => string} 路径解析函数。
 */
function createToolPathResolver(getDefaultRoot) {
  /**
   * 使用绑定工作区或默认工作区根目录解析本地工具路径。
   * 与 Anywhere 一样支持绝对路径；相对路径优先基于绑定工作区。
   * @param {Record<string, unknown>|null} workspace 当前绑定工作区。
   * @param {unknown} input 用户或模型提供的路径。
   * @param {{allowRoot?: boolean}} options 路径解析选项。
   * @returns {string} 规范化后的绝对路径。
   * @throws {Error} 路径无效、过于宽泛或指向敏感位置时抛出。
   */
  function resolveToolPath(workspace, input, options = {}) {
    const base = workspace?.path
      ? path.resolve(String(workspace.path))
      : getDefaultRoot();
    const raw = typeof input === "string" && input.trim() ? input.trim() : ".";
    const expanded =
      raw === "~"
        ? os.homedir()
        : raw.startsWith(`~${path.sep}`) || raw.startsWith("~/")
          ? path.join(os.homedir(), raw.slice(2))
          : raw;
    const target = path.resolve(
      path.isAbsolute(expanded) ? expanded : path.join(base, expanded),
    );
    // 解析完成后统一执行敏感路径校验，防止相对路径绕过规则。
    if (!options.allowRoot && target === base && raw !== ".")
      throw new Error("请指定具体的文件路径");
    if (!isToolPathSafe(target))
      throw new Error(`出于安全原因，禁止访问敏感路径：${target}`);
    return target;
  }

  return resolveToolPath;
}

module.exports = {
  createToolPathResolver,
  isToolPathSafe,
};
