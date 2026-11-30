/**
 * 宿主进程与子进程环境：真实宿主路径、命令 PATH 以及可选的下载令牌。
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { normalizePathEnvironment } = require("./runtime/tools/shell-command");

/**
 * 从当前 ZTools Electron 进程取得可重新启动主应用的真实宿主路径。
 * @returns {string} 当前宿主主程序绝对路径；进程信息异常时返回空字符串。
 */
function getRunningHostExecutablePath() {
  const executablePath = String(process.execPath || "").trim();
  if (
    !executablePath ||
    !path.isAbsolute(executablePath) ||
    !fs.existsSync(executablePath)
  )
    return "";
  if (process.platform === "darwin") {
    const marker = ".app/Contents/Frameworks/";
    const markerIndex = executablePath.indexOf(marker);
    if (markerIndex >= 0) {
      // Renderer 位于 Helper.app 中，需要回到同一主应用包的 MacOS 可执行文件。
      const appBundle = executablePath.slice(0, markerIndex + 4);
      const appName = path.basename(appBundle, ".app");
      const mainExecutable = path.join(appBundle, "Contents", "MacOS", appName);
      if (fs.existsSync(mainExecutable)) return fs.realpathSync(mainExecutable);
    }
  }
  return fs.realpathSync(executablePath);
}

/**
 * 构建可在 Finder 或 Spotlight 启动 ZTools 时使用的命令环境。
 * @returns {NodeJS.ProcessEnv} 补齐运行时目录、宿主位置和 Windows Python UTF-8 设置后的进程环境。
 */
function getCommandEnvironment() {
  const env = normalizePathEnvironment({ ...process.env, NO_COLOR: "1" });
  // Python 连接管道时可能回退到 GBK，显式要求其标准流输出 UTF-8，避免 Node 解码出错。
  if (process.platform === "win32") {
    env.PYTHONIOENCODING = "utf-8";
    env.PYTHONUTF8 = "1";
  }
  const pathKey = process.platform === "win32" ? "Path" : "PATH";
  const currentPath = String(env[pathKey] || "")
    .split(path.delimiter)
    .filter(Boolean);
  const extraPaths = [];
  const home = env.HOME || os.homedir();
  /**
   * 将存在且尚未登记的目录加入额外 PATH。
   * @param {unknown} entry 候选目录。
   * @returns {void} 无返回值。
   */
  const addPath = (entry) => {
    if (entry && fs.existsSync(entry) && !extraPaths.includes(entry))
      extraPaths.push(entry);
  };

  addPath(env.FNM_MULTISHELL_PATH);
  addPath(path.join(home, ".volta", "bin"));
  addPath(path.join(home, ".asdf", "shims"));
  addPath(path.join(home, ".local", "share", "mise", "shims"));
  addPath("/opt/homebrew/bin");
  addPath("/usr/local/bin");

  // nvm 将各 Node 版本放在独立 bin 目录，需要逐个补入宿主 PATH。
  const nvmVersions = path.join(home, ".nvm", "versions", "node");
  try {
    for (const version of fs.readdirSync(nvmVersions).sort().reverse())
      addPath(path.join(nvmVersions, version, "bin"));
  } catch {
    // nvm 为可选依赖，读取失败时继续使用系统 PATH。
  }

  env[pathKey] = [...new Set([...extraPaths, ...currentPath])].join(path.delimiter);
  const runningHostExecutable = getRunningHostExecutablePath();
  // 子进程始终使用当前 ZTools 实例，避免 E2E 自动选择到另一安装版本。
  if (runningHostExecutable)
    env.ZTOOLS_E2E_EXECUTABLE_PATH = runningHostExecutable;
  return env;
}

/**
 * 尝试从 ZTools 宿主获取当前插件的短期下载令牌。
 * @returns {Promise<string>} 可用的 Bearer token；未登录或宿主不支持时返回空字符串。
 */
async function getOptionalFileDownloadToken() {
  if (typeof window.ztools?.getUserTempToken !== "function") return "";
  try {
    const credential = await window.ztools.getUserTempToken();
    return typeof credential?.token === "string" ? credential.token : "";
  } catch {
    // 文件下载允许匿名访问，临时鉴权失败不应阻断搜索工具安装。
    return "";
  }
}

module.exports = {
  getRunningHostExecutablePath,
  getCommandEnvironment,
  getOptionalFileDownloadToken,
};
