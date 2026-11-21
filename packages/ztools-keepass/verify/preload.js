// preload.js - KeePass 插件预加载脚本
// 暴露文件系统、剪贴板、路径等 Node.js/Electron API 给前端

const { clipboard, nativeImage, dialog } = require("electron");
const fs = require("fs");
const path = require("path");
const os = require("os");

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
  }
};