const fs = require("fs");
const path = require("path");
const { resolveApp } = require("../utils/launcher");
const { isMissing, isRemotePath, readLiveBranch } = require("../utils/project_path");

// 配置目录名即应用 bundle id（Tauri 的 app_config_dir 规则）：
// macOS 为 ~/Library/Application Support，Windows 为 %APPDATA%
const CONFIG_DIR_NAME = "ai.l0ng.openidea";
const RECENT_FILE_NAME = "recent.json";
const RECENT_GROUPS_FILE_NAME = "recent-groups.json";

/**
 * 初始化服务：定位 OpenIDEA 安装位置、读取最近项目
 */
class InitService {
  // OpenIDEA 应用信息（安装路径 / CLI / 图标）
  app = null;

  // 最近项目列表（已按打开时间倒序）
  projects = [];

  /**
   * 初始化入口：每次进入插件都重新读取，保证刚打开过的项目立刻出现在列表里
   */
  init() {
    this.app = resolveApp();
    this.projects = readRecentProjects(readRecentGroups());
  }
}

/**
 * OpenIDEA 配置根目录
 * 优先用宿主提供的 appData（macOS: ~/Library/Application Support，Windows: %APPDATA%），
 * 宿主不可用时按平台环境变量兜底
 * @returns 配置根目录路径
 */
function getAppDataDir() {
  try {
    const appDataDir = window.ztools.getPath("appData");
    if (appDataDir) {
      return appDataDir;
    }
  } catch (error) {
    // 宿主不支持 getPath 时走环境变量兜底
  }
  if (process.platform === "win32") {
    return process.env.APPDATA || "";
  }
  return path.join(process.env.HOME || "", "Library", "Application Support");
}

/**
 * recent.json 绝对路径
 * @returns 文件路径
 */
function getRecentFilePath() {
  return path.join(getAppDataDir(), CONFIG_DIR_NAME, RECENT_FILE_NAME);
}

/**
 * recent-groups.json 绝对路径
 * @returns 文件路径
 */
function getRecentGroupsFilePath() {
  return path.join(getAppDataDir(), CONFIG_DIR_NAME, RECENT_GROUPS_FILE_NAME);
}

/**
 * 路径去重键：Windows 文件系统不区分大小写
 * @param projectPath 项目路径
 * @returns 去重键
 */
function normalizePathKey(projectPath) {
  return process.platform === "win32" ? projectPath.toLowerCase() : projectPath;
}

/**
 * 读取项目分组，返回 path → 组名 的映射
 * 归一规则与官方 normalize 一致：组名去空白、空名/重名丢弃、每个路径只归属第一个组；
 * 不在 recent.json 里的路径自然查不到，无需额外处理
 * @returns 分组映射；文件不存在或格式异常时返回空 Map
 */
function readRecentGroups() {
  const groupByPath = new Map();
  let groupList;
  try {
    groupList = JSON.parse(fs.readFileSync(getRecentGroupsFilePath(), "utf8"));
  } catch (error) {
    // 没有建过分组时文件不存在，属正常情况
    return groupByPath;
  }
  if (!Array.isArray(groupList)) {
    return groupByPath;
  }

  const seenNames = new Set();
  const seenPaths = new Set();
  for (const group of groupList) {
    const groupName = typeof group?.name === "string" ? group.name.trim() : "";
    if (!groupName || seenNames.has(groupName)) {
      continue;
    }
    seenNames.add(groupName);

    const groupPaths = Array.isArray(group.paths) ? group.paths : [];
    for (const rawPath of groupPaths) {
      const projectPath = typeof rawPath === "string" ? rawPath.trim() : "";
      if (!projectPath) {
        continue;
      }
      const pathKey = normalizePathKey(projectPath);
      if (seenPaths.has(pathKey)) {
        continue;
      }
      seenPaths.add(pathKey);
      groupByPath.set(pathKey, groupName);
    }
  }
  return groupByPath;
}

/**
 * 读取最近项目列表
 * @param groupByPath 分组映射（path → 组名）
 * @returns 项目数组；文件不存在或格式异常时返回空数组
 */
function readRecentProjects(groupByPath) {
  const recentFilePath = getRecentFilePath();
  let recentProjectList;
  try {
    recentProjectList = JSON.parse(fs.readFileSync(recentFilePath, "utf8"));
  } catch (error) {
    // 未安装/从未打开过项目时文件不存在，属正常情况
    return [];
  }
  if (!Array.isArray(recentProjectList)) {
    return [];
  }

  const projects = [];
  const seenPaths = new Set();
  for (const item of recentProjectList) {
    const projectPath = typeof item?.path === "string" ? item.path.trim() : "";
    if (!projectPath) {
      continue;
    }
    // 同一路径只保留第一条（文件本身已去重，这里防止手改后出现重复项）
    const pathKey = normalizePathKey(projectPath);
    if (seenPaths.has(pathKey)) {
      continue;
    }
    seenPaths.add(pathKey);

    // missing 字段是上次展示时写入的，可能过期：以磁盘实际状态重新判定
    const missing = isMissing(projectPath);
    // branch 是上次打开时持久化的，官方展示前会从 .git/HEAD 刷新，这里保持一致
    const liveBranch = readLiveBranch(projectPath);
    const storedBranch = typeof item.branch === "string" ? item.branch : "";

    projects.push({
      path: projectPath,
      name: String(item.name || path.basename(projectPath)).trim(),
      branch: missing ? "" : liveBranch === undefined ? storedBranch : liveBranch,
      openedAtMs: Number(item.openedAtMs) || 0,
      missing: missing,
      remote: isRemotePath(projectPath),
      group: groupByPath.get(pathKey) || ""
    });
  }

  // 最近打开的排在前面
  return projects.sort((prev, next) => next.openedAtMs - prev.openedAtMs);
}

exports.initService = new InitService();
exports.getRecentFilePath = getRecentFilePath;
