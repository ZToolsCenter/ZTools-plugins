const fs = require("fs");
const path = require("path");
const { execFile, execFileSync } = require("child_process");
const { isMissing, isRemotePath } = require("./project_path");

const APP_BUNDLE_NAME = "OpenIDEA.app";

/**
 * 定位 OpenIDEA 安装位置
 * 每次调用都重新探测（成本只是几次 existsSync），应用刚安装/移动也能立即生效
 * @returns { appPath, cliPath, needsShell, icon } ；未安装时 appPath/cliPath 为空串
 */
function resolveApp() {
  if (process.platform === "win32") {
    return resolveWindowsApp();
  }
  return resolveMacApp();
}

/**
 * macOS：安装目录即 .app 路径，CLI 是 bundle 内的 shell 脚本
 * @returns 应用信息
 */
function resolveMacApp() {
  const homeDir = process.env.HOME || "";
  const candidates = [
    path.join("/Applications", APP_BUNDLE_NAME),
    path.join(homeDir, "Applications", APP_BUNDLE_NAME)
  ];
  const appPath = candidates.find((candidate) => fs.existsSync(candidate)) || "";
  const cliPath = appPath
    ? path.join(appPath, "Contents", "Resources", "bin", "openidea")
    : "";
  return {
    appPath: appPath,
    cliPath: fs.existsSync(cliPath) ? cliPath : "",
    needsShell: false,
    icon: getFileIcon(appPath)
  };
}

/**
 * Windows：主程序是 openidea.exe，安装位置随安装方式不同；
 * "安装 openidea 命令"会在 %LOCALAPPDATA%\OpenIDEA\bin 写一个 openidea.cmd 包装脚本
 * @returns 应用信息
 */
function resolveWindowsApp() {
  const localAppData = process.env.LOCALAPPDATA || "";
  const programFiles = process.env.ProgramFiles || "";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "";
  // 环境变量缺失时跳过对应候选：path.join("", ...) 会得到相对路径，可能误命中当前目录
  const installRoots = [localAppData, programFiles, programFilesX86].filter(Boolean);
  const candidates = [
    ...installRoots.map((root) => path.join(root, "OpenIDEA", "openidea.exe")),
    ...(localAppData ? [path.join(localAppData, "Programs", "OpenIDEA", "openidea.exe")] : []),
    ...(localAppData ? [path.join(localAppData, "OpenIDEA", "bin", "openidea.cmd")] : [])
  ];
  const installed = candidates.find((candidate) => fs.existsSync(candidate));
  if (installed) {
    return buildWindowsApp(installed);
  }
  const onPath = findExecutableOnPath("openidea");
  return onPath ? buildWindowsApp(onPath) : { appPath: "", cliPath: "", needsShell: false, icon: "" };
}

/**
 * 把找到的可执行文件/包装脚本归一为启动信息
 * @param commandPath exe 或 openidea.cmd 路径
 * @returns 应用信息
 */
function buildWindowsApp(commandPath) {
  // 包装脚本里带着真实 exe 路径：直接执行 exe 比经过 cmd.exe 更稳，也避免引号转义问题
  const isWrapper = /\.cmd$/i.test(commandPath);
  const exePath = isWrapper ? readWrapperExecutable(commandPath) : commandPath;
  const launchPath = exePath || commandPath;
  return {
    appPath: launchPath,
    cliPath: launchPath,
    // 解析不出真实 exe 时只能交给 cmd.exe 执行 .cmd
    needsShell: !exePath,
    icon: getFileIcon(exePath || commandPath)
  };
}

/**
 * 从 openidea.cmd 包装脚本中取真实 exe 路径
 * 脚本由 OpenIDEA 生成，形如 "<exe>" --cli %*
 * @param wrapperPath 包装脚本路径
 * @returns exe 路径；解析失败返回空串
 */
function readWrapperExecutable(wrapperPath) {
  try {
    const matched = /^"([^"]+)"\s+--cli/m.exec(fs.readFileSync(wrapperPath, "utf8"));
    // 生成脚本时 % 被转义成 %%，这里还原
    return matched ? matched[1].replace(/%%/g, "%") : "";
  } catch (error) {
    return "";
  }
}

/**
 * 在 PATH 中查找命令（Windows 的 where 会按 PATHEXT 命中 openidea.cmd）
 * @param executableName 命令名
 * @returns 绝对路径；找不到时返回空串
 */
function findExecutableOnPath(executableName) {
  try {
    const output = execFileSync("where", [executableName], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    return String(output).split(/\r?\n/)[0].trim();
  } catch (error) {
    return "";
  }
}

/**
 * 取应用图标（宿主不支持时返回空串）
 * @param filePath 应用路径（macOS 传 .app，Windows 传 exe）
 * @returns 图标路径
 */
function getFileIcon(filePath) {
  if (!filePath) {
    return "";
  }
  try {
    return window.ztools.getFileIcon(filePath) || "";
  } catch (error) {
    return "";
  }
}

/**
 * 在 OpenIDEA 中打开项目
 * @param projectPath 项目绝对路径
 */
function launchProject(projectPath) {
  if (typeof projectPath !== "string" || !projectPath.trim()) {
    showNotification("项目路径无效");
    return;
  }
  const app = resolveApp();
  if (!app.appPath) {
    showNotification("未找到 OpenIDEA，请先安装或手动指定路径");
    return;
  }
  // CLI 要求路径真实存在，缺失/远程项目直接调用只会得到一句英文报错，这里提前给出可读提示
  if (isRemotePath(projectPath)) {
    showNotification("远程项目请从 OpenIDEA 欢迎页打开：" + projectPath);
    return;
  }
  if (isMissing(projectPath)) {
    showNotification("项目目录不存在：" + projectPath);
    return;
  }

  const onLaunched = (error) => {
    if (!error) {
      return;
    }
    console.error("launch project failed:", error.message);
    showNotification("OpenIDEA 启动失败：" + String(error.message).split("\n")[0]);
  };

  if (process.platform === "darwin") {
    // 优先用应用自带 CLI：会复用已运行实例，并按项目窗口打开
    if (app.cliPath) {
      execFile(app.cliPath, [projectPath], onLaunched);
      return;
    }
    // 兜底：CLI 缺失时交给 LaunchServices
    execFile("/usr/bin/open", ["-a", app.appPath, projectPath], onLaunched);
    return;
  }

  if (app.needsShell) {
    // .cmd 无法被 execFile 直接执行，必须经 cmd.exe；包装脚本内部已补 --cli
    execFile(
      process.env.ComSpec || "cmd.exe",
      // /s 会剥掉首尾引号，因此整条命令要再包一层引号
      ["/d", "/s", "/c", '""' + app.cliPath + '" "' + projectPath + '""'],
      onLaunched
    );
    return;
  }
  // --cli 必须是第一个参数（CLI 用它识别命令行模式）
  execFile(app.cliPath, ["--cli", projectPath], onLaunched);
}

/**
 * 系统通知（宿主不支持时忽略）
 * @param message 通知内容
 */
function showNotification(message) {
  if (window.ztools && typeof window.ztools.showNotification === "function") {
    window.ztools.showNotification(message);
  }
}

exports.resolveApp = resolveApp;
exports.launchProject = launchProject;
