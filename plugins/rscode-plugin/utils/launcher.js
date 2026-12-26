const fs = require("fs");
const path = require("path");
const { execFile, execFileSync } = require("child_process");
const { isMissing, isRemotePath } = require("./project_path");

const APP_BUNDLE_NAME = "RSCode.app";
// macOS 应用自带 CLI（与 /usr/local/bin/rscode 软链指向同一个脚本）
const MAC_CLI_RELATIVE_PATH = ["Contents", "Resources", "app", "bin", "code"];

/**
 * 定位 RSCode 安装位置
 * 每次调用都重新探测（成本只是几次 existsSync），应用刚安装/移动也能立即生效
 * @returns { appPath, cliPath, launchPath, needsShell, icon }；未安装时 appPath 为空串
 */
function resolveApp() {
  if (process.platform === "win32") {
    return resolveWindowsApp();
  }
  return resolveMacApp();
}

/**
 * macOS：安装目录即 .app 路径，CLI 是 bundle 内的 bash 脚本
 * @returns 应用信息
 */
function resolveMacApp() {
  const homeDir = process.env.HOME || "";
  const candidates = [
    path.join("/Applications", APP_BUNDLE_NAME),
    path.join(homeDir, "Applications", APP_BUNDLE_NAME)
  ];
  const appPath = candidates.find((candidate) => fs.existsSync(candidate)) || "";
  const cliPath = appPath ? path.join(appPath, ...MAC_CLI_RELATIVE_PATH) : "";
  return {
    appPath: appPath,
    cliPath: cliPath && fs.existsSync(cliPath) ? cliPath : "",
    launchPath: "",
    needsShell: false,
    icon: getFileIcon(appPath)
  };
}

/**
 * Windows：主程序是 rscode.exe，User Setup 同时把 rscode 加入 PATH
 * 安装位置随安装方式不同，先探测常见目录，再查 PATH
 * @returns 应用信息
 */
function resolveWindowsApp() {
  const localAppData = process.env.LOCALAPPDATA || "";
  const programFiles = process.env.ProgramFiles || "";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "";
  // 环境变量缺失时跳过对应候选：path.join("", ...) 会得到相对路径，可能误命中当前目录
  const installRoots = [localAppData, programFiles, programFilesX86].filter(Boolean);
  const candidates = [
    ...installRoots.map((root) => path.join(root, "RSCode", "rscode.exe")),
    ...(localAppData
      ? [
          path.join(localAppData, "Programs", "RSCode", "rscode.exe"),
          path.join(localAppData, "RSCode", "rscode.exe")
        ]
      : [])
  ];
  const installed = candidates.find((candidate) => fs.existsSync(candidate));
  if (installed) {
    return buildWindowsApp(installed);
  }
  const onPath = findExecutableOnPath("rscode");
  return onPath
    ? buildWindowsApp(onPath)
    : { appPath: "", cliPath: "", launchPath: "", needsShell: false, icon: "" };
}

/**
 * 把找到的可执行文件/包装脚本归一为启动信息
 * @param commandPath rscode.exe 或 rscode.cmd 路径
 * @returns 应用信息
 */
function buildWindowsApp(commandPath) {
  // .cmd/.bat 无法被 execFile 直接执行，必须交给 cmd.exe
  const needsShell = /\.(cmd|bat)$/i.test(commandPath);
  return {
    appPath: commandPath,
    cliPath: commandPath,
    launchPath: commandPath,
    needsShell: needsShell,
    icon: getFileIcon(commandPath)
  };
}

/**
 * 在 PATH 中查找命令（Windows 的 where 会按 PATHEXT 命中 rscode.cmd）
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
 * 在 RSCode 中打开最近条目（项目目录、工作区文件或普通文件）
 * @param item 列表项数据（来自 service/features.js）
 */
function launchProject(item) {
  const projectPath = item && typeof item.path === "string" ? item.path : "";
  if (!projectPath.trim()) {
    showNotification("路径无效");
    return;
  }
  const app = resolveApp();
  if (!app.appPath) {
    showNotification("未找到 RSCode，请先安装或手动指定路径");
    return;
  }
  if (item.remote || isRemotePath(projectPath)) {
    showNotification("远程条目请从 RSCode 打开：" + projectPath);
    return;
  }
  if (item.missing || isMissing(projectPath)) {
    showNotification(
      (item.kind === "folder" ? "项目目录不存在：" : "文件不存在：") + projectPath
    );
    return;
  }

  const onLaunched = (error) => {
    if (!error) {
      return;
    }
    console.error("launch project failed:", error.message);
    showNotification("RSCode 启动失败：" + String(error.message).split("\n")[0]);
  };

  if (process.platform === "darwin") {
    // 优先用应用自带 CLI：会复用已运行实例，并按目标路径打开
    if (app.cliPath) {
      execFile(app.cliPath, [projectPath], onLaunched);
      return;
    }
    // 兜底：CLI 缺失时交给 LaunchServices
    execFile("/usr/bin/open", ["-a", app.appPath, projectPath], onLaunched);
    return;
  }

  if (app.needsShell) {
    // /s 会剥掉首尾引号，因此整条命令要再包一层引号
    execFile(
      process.env.ComSpec || "cmd.exe",
      ["/d", "/s", "/c", '""' + app.launchPath + '" "' + projectPath + '""'],
      onLaunched
    );
    return;
  }
  execFile(app.launchPath, [projectPath], onLaunched);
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
