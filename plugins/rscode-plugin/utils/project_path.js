const fs = require("fs");
const path = require("path");
const { fileURLToPath } = require("url");

/**
 * 把 RSCode 最近记录里的 location URI 解析成本机路径
 * file:// URI 转本地路径；其它 scheme（vscode-remote:// 等）按远程处理
 * @param uri 条目的 location URI
 * @returns path 本地路径或原始 URI、remote 是否远程
 */
function parseLocation(uri) {
  const text = String(uri || "");
  if (!text) {
    return { path: "", remote: false };
  }
  if (!/^file:/i.test(text)) {
    return { path: text, remote: true };
  }
  try {
    return { path: fileURLToPath(text), remote: false };
  } catch (error) {
    // file://host/share 这类 URI 在本机没有可直接访问的路径，按远程处理
    return { path: text, remote: true };
  }
}

/**
 * 远程路径（ssh://、wsl://、vscode-remote:// 等）
 * 这类路径在本机不存在属正常情况，不能按"路径缺失"处理
 * @param projectPath 路径或 URI
 * @returns 是否远程
 */
function isRemotePath(projectPath) {
  return String(projectPath || "").includes("://");
}

/**
 * 判断路径是否真的缺失（与 OpenIDEA 插件口径一致）
 * 远程路径、WSL 共享目录、相对路径都不算缺失：
 * WSL 发行版停止时目录不可见，但项目仍然有效
 * @param projectPath 项目或文件路径
 * @returns 是否缺失
 */
function isMissing(projectPath) {
  const text = String(projectPath || "");
  if (!text || isRemotePath(text)) {
    return false;
  }
  const uncPath = text.replace(/\//g, "\\").toLowerCase();
  if (uncPath.startsWith("\\\\wsl$") || uncPath.startsWith("\\\\wsl.localhost")) {
    return false;
  }
  if (!path.isAbsolute(text)) {
    return false;
  }
  return !fs.existsSync(text);
}

/**
 * 定位项目的 git 目录：普通仓库是 .git 目录，worktree 是 .git 文件里的 gitdir
 * @param projectPath 项目路径
 * @returns git 目录；不是仓库时返回空串
 */
function resolveGitDir(projectPath) {
  const dotGit = path.join(projectPath, ".git");
  let stat;
  try {
    stat = fs.statSync(dotGit);
  } catch (error) {
    return "";
  }
  if (stat.isDirectory()) {
    return dotGit;
  }
  if (!stat.isFile()) {
    return "";
  }
  try {
    const gitdirLine = fs
      .readFileSync(dotGit, "utf8")
      .split(/\r?\n/)
      .find((line) => line.startsWith("gitdir:"));
    const raw = gitdirLine ? gitdirLine.slice("gitdir:".length).trim() : "";
    if (!raw) {
      return "";
    }
    return path.isAbsolute(raw) ? raw : path.join(projectPath, raw);
  } catch (error) {
    return "";
  }
}

/**
 * 从 .git/HEAD 读取当前分支
 * 与 OpenIDEA 插件一致：refs/heads/* 取分支名，detached HEAD 取 7 位短提交
 * @param projectPath 项目路径
 * @returns 分支名；空串表示无分支；undefined 表示读取失败（不是仓库）
 */
function readLiveBranch(projectPath) {
  const gitDir = resolveGitDir(projectPath);
  if (!gitDir) {
    return undefined;
  }
  let head;
  try {
    head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
  } catch (error) {
    return undefined;
  }
  if (!head) {
    return "";
  }
  if (head.startsWith("ref:")) {
    const reference = head.slice("ref:".length).trim();
    const branchPrefix = "refs/heads/";
    return reference.startsWith(branchPrefix)
      ? reference.slice(branchPrefix.length)
      : "";
  }
  return head.slice(0, 7);
}

exports.parseLocation = parseLocation;
exports.isRemotePath = isRemotePath;
exports.isMissing = isMissing;
exports.resolveGitDir = resolveGitDir;
exports.readLiveBranch = readLiveBranch;
