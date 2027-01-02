"use strict";

const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const STORAGE_KEY = "winc-executable-path";

function getZtools() {
  if (typeof ztools !== "undefined") return ztools;
  if (typeof window !== "undefined" && window.ztools) return window.ztools;
  return null;
}

function isFile(filePath) {
  try {
    return Boolean(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDirectory(dirPath) {
  try {
    return Boolean(dirPath) && fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function firstExistingFile(candidates) {
  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return candidate;
  }
  return null;
}

function normalizeFolderPath(raw) {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  const winStyle = /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value);
  value = winStyle ? path.win32.normalize(value) : path.normalize(value);
  if (winStyle) {
    if (!/^[A-Za-z]:\\$/.test(value)) value = value.replace(/\\+$/, "");
  } else if (value.length > 1) {
    value = value.replace(/\/+$/, "");
  }
  return value || null;
}

function folderKey(folder) {
  const normalized = normalizeFolderPath(folder);
  if (!normalized) return null;
  const winStyle = /^[A-Za-z]:\\/.test(normalized) || normalized.startsWith("\\\\");
  return winStyle ? normalized.toLowerCase() : normalized;
}

// Winc 的 recentFolderOpened 使用微秒时间戳；兼容毫秒、秒和纳秒。
function toMillis(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 1e17) return Math.round(n / 1e6);
  if (n > 1e14) return Math.round(n / 1e3);
  if (n > 1e11) return Math.round(n);
  if (n > 1e9) return Math.round(n * 1000);
  return 0;
}

function findStatePath(env = process.env, platform = process.platform) {
  const candidates = [];
  if (env.WINC_STATE_PATH) candidates.push(env.WINC_STATE_PATH);
  if (env.WINC_HOME) candidates.push(path.join(env.WINC_HOME, "state.json"));

  if (platform === "win32") {
    if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, "Winc", "state.json"));
    if (env.APPDATA) candidates.push(path.join(env.APPDATA, "Winc", "state.json"));
  } else if (platform === "darwin") {
    const home = env.HOME || require("os").homedir();
    candidates.push(path.join(home, "Library", "Application Support", "Winc", "state.json"));
  } else {
    const home = env.HOME || require("os").homedir();
    candidates.push(path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "Winc", "state.json"));
    candidates.push(path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "Winc", "state.json"));
  }

  const existing = candidates.find((candidate) => isFile(candidate));
  return { path: existing || candidates[0] || "", exists: Boolean(existing) };
}

function collectProjects(state, options = {}) {
  const existsDir = options.existsDir || isDirectory;
  const items = new Map();

  function add(rawFolder, timestamp, patch = {}) {
    const folder = normalizeFolderPath(rawFolder);
    const key = folderKey(folder);
    if (!folder || !key) return;
    let item = items.get(key);
    if (!item) {
      item = {
        folder,
        key,
        timestamp: 0,
        order: Number.MAX_SAFE_INTEGER,
        session: false,
        tabCount: 0,
        last: false,
      };
      items.set(key, item);
    }
    if (timestamp > item.timestamp) item.timestamp = timestamp;
    if (typeof patch.order === "number" && patch.order < item.order) item.order = patch.order;
    if (patch.session) {
      item.session = true;
      if (patch.tabCount > item.tabCount) item.tabCount = patch.tabCount;
    }
    if (patch.last) item.last = true;
  }

  const recent = Array.isArray(state && state.recent) ? state.recent : [];
  recent.forEach((folder, index) => {
    add(folder, 0, { order: index });
  });

  const recentFolderOpened =
    state && state.recentFolderOpened && typeof state.recentFolderOpened === "object"
      ? state.recentFolderOpened
      : {};
  for (const [folder, rawTime] of Object.entries(recentFolderOpened)) {
    add(folder, toMillis(rawTime));
  }

  const sessions = Array.isArray(state && state.sessions) ? state.sessions : [];
  for (const session of sessions) {
    if (!session || typeof session.folder !== "string") continue;
    add(session.folder, 0, {
      session: true,
      tabCount: Array.isArray(session.files) ? session.files.length : 0,
    });
  }

  if (state && typeof state.last === "string") {
    add(state.last, 0, { last: true });
  }

  const mapped = [];
  let droppedNonexistent = 0;
  for (const item of items.values()) {
    const exists = existsDir(item.folder);
    if (!exists) {
      droppedNonexistent += 1;
      if (!options.includeMissing) continue;
    }
    const title = path.win32.basename(item.folder) || item.folder;
    mapped.push({
      title,
      subtitle: item.folder,
      folder: item.folder,
      timestamp: item.timestamp,
      session: item.session,
      tabCount: item.tabCount,
      last: item.last,
      exists,
    });
  }

  mapped.sort((a, b) => {
    const aOrder = items.get(folderKey(a.folder))?.order ?? Number.MAX_SAFE_INTEGER;
    const bOrder = items.get(folderKey(b.folder))?.order ?? Number.MAX_SAFE_INTEGER;
    if (a.timestamp !== b.timestamp) return b.timestamp - a.timestamp;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.title.localeCompare(b.title, "zh-CN");
  });

  return {
    items: mapped,
    droppedNonexistent,
    rawCounts: {
      recent: recent.length,
      recentFolderOpened: Object.keys(recentFolderOpened).length,
      sessions: sessions.length,
      recentFiles: Array.isArray(state && state.recentFiles) ? state.recentFiles.length : 0,
    },
  };
}

function buildProjects(state, options = {}) {
  return collectProjects(state, options).items;
}

function loadRecentDetailed(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const stateInfo =
    options.statePath !== undefined
      ? { path: options.statePath, exists: isFile(options.statePath) }
      : findStatePath(env, platform);

  let state = null;
  let error = null;
  if (!stateInfo.exists) {
    error = `未找到 Winc 状态文件：${stateInfo.path || "(未知路径)"}`;
  } else {
    try {
      state = JSON.parse(fs.readFileSync(stateInfo.path, "utf-8"));
    } catch (e) {
      error = `读取 Winc 状态文件失败：${e instanceof Error ? e.message : String(e)}`;
    }
  }

  const collected = state ? collectProjects(state, options) : { items: [], droppedNonexistent: 0, rawCounts: {} };
  return {
    items: collected.items,
    diag: {
      statePath: stateInfo.path,
      stateExists: stateInfo.exists,
      error,
      rawCounts: collected.rawCounts,
      mappedCount: collected.items.length,
      droppedNonexistent: collected.droppedNonexistent,
    },
  };
}

function loadRecentProjects(options = {}) {
  return loadRecentDetailed(options).items;
}

function readConfiguredExecutable() {
  const api = getZtools();
  if (!api || !api.dbStorage) return null;
  try {
    const stored = api.dbStorage.getItem(STORAGE_KEY);
    if (typeof stored === "string" && isFile(stored)) return stored;
  } catch {
    // Ignore unavailable or malformed storage.
  }
  return null;
}

function storeConfiguredExecutable(executable) {
  const api = getZtools();
  if (!api || !api.dbStorage) return;
  try {
    api.dbStorage.setItem(STORAGE_KEY, executable);
  } catch {
    // The selected executable stays usable for the current session.
  }
}

function whereLines(names) {
  if (process.platform !== "win32") return [];
  const lines = [];
  for (const name of names) {
    try {
      const result = spawnSync("where.exe", [name], { encoding: "utf8", windowsHide: true });
      if (result.status === 0 && typeof result.stdout === "string") {
        for (const line of result.stdout.split(/\r?\n/)) {
          const trimmed = line.trim().replace(/^"(.*)"$/, "$1");
          if (trimmed) lines.push(trimmed);
        }
      }
    } catch {
      // Fall through to fixed candidates.
    }
  }
  return lines;
}

function resolveFromWhereLine(line) {
  const resolved = path.resolve(line);
  if (/\.exe$/i.test(resolved) && isFile(resolved)) return resolved;
  const dir = path.dirname(resolved);
  for (const candidate of [path.join(dir, "winc.exe"), path.resolve(dir, "..", "winc.exe")]) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

function resolveWincExecutable(env = process.env, options = {}) {
  const configured =
    options.configured !== undefined ? options.configured : readConfiguredExecutable();
  if (configured && isFile(configured)) return configured;

  const envCandidates = [env.ZTOOLS_WINC_EXECUTABLE, env.WINC_EXECUTABLE].filter(Boolean);
  const fromEnv = firstExistingFile(envCandidates);
  if (fromEnv) return fromEnv;

  if (options.discover === false) return null;

  for (const line of whereLines(["winc.exe", "winc"])) {
    const found = resolveFromWhereLine(line);
    if (found) return found;
  }

  const candidates = [];
  if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, "Programs", "Winc", "winc.exe"));
  if (env.ProgramFiles) candidates.push(path.join(env.ProgramFiles, "Winc", "winc.exe"));
  if (env["ProgramFiles(x86)"]) candidates.push(path.join(env["ProgramFiles(x86)"], "Winc", "winc.exe"));
  if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, "Winc", "winc.exe"));
  return firstExistingFile(candidates);
}

function configureWincExecutable() {
  const api = getZtools();
  if (!api || typeof api.showOpenDialog !== "function") {
    return { ok: false, canceled: false, reason: "当前环境无法打开文件选择框" };
  }
  let selected;
  try {
    selected = api.showOpenDialog({
      title: "选择 Winc 的 winc.exe",
      buttonLabel: "选择 winc.exe",
      filters: [{ name: "Winc", extensions: ["exe"] }],
      properties: ["openFile"],
    });
  } catch (e) {
    return { ok: false, canceled: false, reason: e instanceof Error ? e.message : String(e) };
  }
  const executable = Array.isArray(selected) ? selected[0] : null;
  if (!executable) return { ok: false, canceled: true };
  if (path.basename(executable).toLowerCase() !== "winc.exe" || !isFile(executable)) {
    return { ok: false, canceled: false, reason: "请选择 Winc 安装目录中的 winc.exe" };
  }
  storeConfiguredExecutable(executable);
  return { ok: true, path: executable };
}

function buildLaunchArgs(folder) {
  return ["--launcher", folder];
}

async function openProject(item, options = {}) {
  const folder = normalizeFolderPath(typeof item === "string" ? item : item && item.folder);
  if (!folder || !isDirectory(folder)) {
    return { ok: false, reason: folder ? `项目目录不存在：${folder}` : "无效的项目路径" };
  }

  const platform = options.platform || process.platform;
  if (platform !== "win32") {
    return { ok: false, reason: "当前仅支持 Windows 版 Winc" };
  }

  let executable = options.executable || resolveWincExecutable(options.env || process.env);
  if (!executable) {
    const configured = configureWincExecutable();
    if (!configured.ok) {
      return {
        ok: false,
        reason: configured.canceled ? "未配置 Winc 可执行文件" : configured.reason || "未找到 Winc",
      };
    }
    executable = configured.path;
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = spawn(executable, buildLaunchArgs(folder), {
        cwd: path.dirname(executable),
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.once("error", (error) => {
        finish({ ok: false, reason: `启动 Winc 失败：${error.message}` });
      });
      child.once("spawn", () => {
        child.unref();
        finish({ ok: true, executable });
      });
    } catch (error) {
      finish({ ok: false, reason: `启动 Winc 失败：${error instanceof Error ? error.message : String(error)}` });
    }
  });
}

function revealFolder(item, options = {}) {
  const folder = normalizeFolderPath(typeof item === "string" ? item : item && item.folder);
  if (!folder || !isDirectory(folder)) {
    return { ok: false, reason: "项目目录不存在" };
  }
  const platform = options.platform || process.platform;
  try {
    const command = platform === "win32" ? "explorer.exe" : platform === "darwin" ? "open" : "xdg-open";
    const child = spawn(command, [folder], { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", () => {});
    child.unref();
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

module.exports = {
  STORAGE_KEY,
  normalizeFolderPath,
  toMillis,
  findStatePath,
  collectProjects,
  buildProjects,
  loadRecentDetailed,
  loadRecentProjects,
  resolveWincExecutable,
  configureWincExecutable,
  buildLaunchArgs,
  openProject,
  revealFolder,
};
