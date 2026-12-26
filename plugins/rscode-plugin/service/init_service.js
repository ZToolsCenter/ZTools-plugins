const fs = require("fs");
const os = require("os");
const path = require("path");
const { readItemTableValue } = require("../utils/sqlite_reader");
const { resolveApp } = require("../utils/launcher");
const { parseLocation, isMissing, readLiveBranch } = require("../utils/project_path");

// RSCode 把最近打开记录写在 shared storage（源码 native/crates/app/src/main.rs open_shared_storage）：
// 默认 ~/.vscode-gpui-shared/sharedStorage/state.vscdb，而不是 ~/.rscode/User/globalStorage/state.vscdb。
// 目录名沿用 RSCode 早期项目名 vscode-gpui，升级后未改，不能按产品名 .rscode 推断。
const SHARED_DATA_DIR_NAME = ".vscode-gpui-shared";
const SHARED_STORAGE_KEY = "history.recentlyOpenedPathsList";
// RSCode 当前不读这个位置；保留作旧版/异常环境兜底
const LEGACY_USER_DATA_DIR_NAME = ".rscode";

/**
 * 初始化服务：定位 RSCode 安装位置、读取最近打开记录
 */
class InitService {
  // RSCode 应用信息（安装路径 / CLI / 图标）
  app = null;

  // 最近条目列表（保持 RSCode 的存储顺序：工作区/文件夹在前，文件在后）
  projects = [];

  /**
   * 初始化入口：每次进入插件都重新读取，保证刚打开过的条目立刻出现在列表里
   */
  init() {
    this.app = resolveApp();
    this.projects = readRecentProjects();
  }
}

/**
 * 宿主提供的 home 目录（宿主不可用时按系统用户目录兜底）
 * @returns home 目录路径
 */
function getHomeDir() {
  try {
    const homeDir = window.ztools.getPath("home");
    if (homeDir) {
      return homeDir;
    }
  } catch (error) {
    // 宿主不支持 getPath 时走 os.homedir
  }
  return os.homedir();
}

/**
 * RSCode 最近记录的候选数据库路径（按优先级）
 * @returns 数据库路径数组
 */
function getDbFilePaths() {
  const homeDir = getHomeDir();
  return [
    path.join(homeDir, SHARED_DATA_DIR_NAME, "sharedStorage", "state.vscdb"),
    path.join(homeDir, LEGACY_USER_DATA_DIR_NAME, "User", "globalStorage", "state.vscdb")
  ];
}

/**
 * 读取 history.recentlyOpenedPathsList 的原始 JSON 文本
 * @returns JSON 文本；文件不存在、表/键不存在或解析失败时返回空串
 */
function readStoredEntriesValue() {
  for (const dbFilePath of getDbFilePaths()) {
    if (!fs.existsSync(dbFilePath)) {
      continue;
    }
    try {
      const value = readItemTableValue(dbFilePath, SHARED_STORAGE_KEY);
      if (value) {
        return value;
      }
    } catch (error) {
      console.error("read rscode storage failed:", dbFilePath, error.message);
    }
  }
  return "";
}

/**
 * 判断条目类型（与 RSCode recently_opened.rs 的 kind() 口径一致）
 * @param entry 最近记录条目
 * @returns "workspace" | "folder" | "file" | ""
 */
function getEntryKind(entry) {
  if (!entry || typeof entry !== "object") {
    return "";
  }
  const workspace = entry.workspace;
  if (
    workspace &&
    typeof workspace.id === "string" &&
    typeof workspace.configPath === "string"
  ) {
    return "workspace";
  }
  if (typeof entry.folderUri === "string") {
    return "folder";
  }
  if (typeof entry.fileUri === "string") {
    return "file";
  }
  return "";
}

/**
 * 取条目的 location URI（与 RSCode recently_opened.rs 的 location() 口径一致）
 * @param entry 最近记录条目
 * @param kind 条目类型
 * @returns URI 字符串
 */
function getEntryLocation(entry, kind) {
  if (kind === "workspace") {
    return entry.workspace.configPath;
  }
  if (kind === "folder") {
    return entry.folderUri;
  }
  return entry.fileUri;
}

/**
 * 条目展示名：优先用 RSCode 存储的 label，其次按类型取文件名
 * @param kind 条目类型
 * @param projectPath 本地路径或远程 URI
 * @param label 存储的 label
 * @returns 展示名
 */
function buildProjectName(kind, projectPath, label) {
  if (label) {
    return label;
  }
  if (kind === "workspace") {
    // RSCode 展示工作区时会去掉 .code-workspace 扩展名
    const baseName = path.basename(projectPath);
    return path.basename(projectPath, path.extname(projectPath)) || baseName;
  }
  return path.basename(projectPath) || projectPath;
}

/**
 * 把单条最近记录转成插件内部项目数据
 * @param entry 最近记录条目
 * @returns 项目数据；无效条目返回 null
 */
function buildProject(entry) {
  const kind = getEntryKind(entry);
  if (!kind) {
    return null;
  }
  const uri = getEntryLocation(entry, kind);
  if (!uri) {
    return null;
  }
  const location = parseLocation(uri);
  if (!location.path) {
    return null;
  }

  const label = typeof entry.label === "string" ? entry.label.trim() : "";
  // 远程条目不在本机判缺失；缺失条目不读 git 分支（目录都不存在，读也读不到）
  const missing = !location.remote && isMissing(location.path);
  let branch = "";
  if (kind === "folder" && !location.remote && !missing) {
    const liveBranch = readLiveBranch(location.path);
    branch = typeof liveBranch === "string" ? liveBranch : "";
  }

  return {
    kind: kind,
    uri: uri,
    label: label,
    path: location.path,
    name: buildProjectName(kind, location.path, label),
    branch: branch,
    missing: missing,
    remote: location.remote
  };
}

/**
 * 读取最近打开记录
 * @returns 项目数组；数据文件不存在或格式异常时返回空数组
 */
function readRecentProjects() {
  let stored;
  try {
    const rawValue = readStoredEntriesValue();
    if (!rawValue) {
      return [];
    }
    stored = JSON.parse(rawValue);
  } catch (error) {
    console.error("parse rscode recent projects failed:", error.message);
    return [];
  }
  const entries = Array.isArray(stored && stored.entries) ? stored.entries : [];

  const projects = [];
  const seenKeys = new Set();
  for (const entry of entries) {
    const project = buildProject(entry);
    if (!project) {
      continue;
    }
    // 与 RSCode comparison_key 一致：file 路径忽略大小写，其它 URI 原样比较
    const key = project.remote
      ? project.uri
      : project.path.toLowerCase();
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    projects.push(project);
  }
  return projects;
}

exports.initService = new InitService();
exports.getDbFilePaths = getDbFilePaths;
exports.buildProject = buildProject;
