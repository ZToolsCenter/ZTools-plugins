// preload.js - KeePass 插件预加载脚本
// 暴露文件系统、剪贴板、路径等 Node.js/Electron API 给前端

const { clipboard, nativeImage, dialog, safeStorage } = require("electron");
const fs = require("fs");
const path = require("path");
const os = require("os");

// ===== 主密码记忆：DPAPI 加密落盘 =====
// 存储在 ZTools 用户数据目录下的 keepass-creds.json。
// 密文由 Windows DPAPI(safeStorage) 绑定当前用户账户，其他用户/机器无法解密。
function resolveCredFile() {
  // 优先用 Electron 的 userData（随应用走，权限稳定）
  try {
    const { app } = require("electron");
    if (app && typeof app.getPath === "function") {
      return path.join(app.getPath("userData"), "keepass-creds.json");
    }
  } catch (e) {}
  // 兜底：用户漫游目录
  return path.join(
    process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
    "ZTools", "keepass-creds.json"
  );
}

let _credFile = null;
function credFile() {
  if (!_credFile) _credFile = resolveCredFile();
  return _credFile;
}

function readCredStore() {
  try {
    if (!fs.existsSync(credFile())) return {};
    return JSON.parse(fs.readFileSync(credFile(), "utf8")) || {};
  } catch (e) {
    return {};
  }
}

function writeCredStore(store) {
  try {
    const dir = path.dirname(credFile());
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(credFile(), JSON.stringify(store, null, 2), { mode: 0o600 });
    return true;
  } catch (e) {
    return false;
  }
}

window.ztoolsPlugin = {
  // 复制文本到系统剪贴板
  copyText: (text) => {
    clipboard.writeText(text);
    return true;
  },

  // 读取系统剪贴板文本
  readText: () => {
    return clipboard.readText();
  },

  // 复制图片
  copyImage: (base64OrPath) => {
    clipboard.writeImage(nativeImage.createFromPath(base64OrPath));
  },

  // 读取文件 (返回 ArrayBuffer 用于 kdbxweb)
  readFileBuffer: (filePath) => {
    const buffer = fs.readFileSync(filePath);
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  },

  // 写入二进制文件
  writeFileBuffer: (filePath, buffer) => {
    return fs.writeFileSync(filePath, Buffer.from(buffer));
  },

  // 检查文件是否存在
  existsSync: (filePath) => {
    return fs.existsSync(filePath);
  },

  // 获取文件信息
  statSync: (filePath) => {
    const stat = fs.statSync(filePath);
    return {
      size: stat.size,
      mtime: stat.mtimeMs,
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory()
    };
  },

  // 获取系统路径
  getPath: (name) => {
    const paths = {
      home: os.homedir(),
      desktop: path.join(os.homedir(), "Desktop"),
      documents: path.join(os.homedir(), "Documents"),
      downloads: path.join(os.homedir(), "Downloads"),
      temp: os.tmpdir(),
      appData: process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
      userData: process.env.APPDATA || path.join(os.homedir(), ".config")
    };
    return paths[name] || paths.home;
  },

  // 打开文件对话框
  showOpenDialog: async (options = {}) => {
    const { dialog } = require("electron");
    return dialog.showOpenDialog(options);
  },

  // 保存文件对话框
  showSaveDialog: async (options = {}) => {
    const { dialog } = require("electron");
    return dialog.showSaveDialog(options);
  },

  // ===== 主密码记忆 API =====
  // 加密能力是否可用（Windows DPAPI；其他平台用 safeStorage 的等效实现）
  canEncryptPassword: () => {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch (e) {
      return false;
    }
  },

  // 保存某数据库的主密码（key 用数据库名/路径，value 为明文，落盘前加密）
  saveDatabasePassword: (dbKey, plainPassword) => {
    if (!dbKey || !plainPassword) return false;
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      const store = readCredStore();
      store[dbKey] = {
        data: safeStorage.encryptString(plainPassword).toString("base64"),
        savedAt: Date.now()
      };
      return writeCredStore(store);
    } catch (e) {
      return false;
    }
  },

  // 读取某数据库的主密码，没有则返回空字符串
  loadDatabasePassword: (dbKey) => {
    if (!dbKey) return "";
    try {
      const store = readCredStore();
      const rec = store[dbKey];
      if (!rec || !rec.data) return "";
      return safeStorage.decryptString(Buffer.from(rec.data, "base64"));
    } catch (e) {
      return "";
    }
  },

  // 是否已记住该库的密码
  hasDatabasePassword: (dbKey) => {
    try {
      const store = readCredStore();
      return !!(store[dbKey] && store[dbKey].data);
    } catch (e) {
      return false;
    }
  },

  // 清除某库的记忆密码（不传 dbKey 则清空全部）
  clearDatabasePassword: (dbKey) => {
    try {
      if (!dbKey) return writeCredStore({});
      const store = readCredStore();
      delete store[dbKey];
      return writeCredStore(store);
    } catch (e) {
      return false;
    }
  }
};
