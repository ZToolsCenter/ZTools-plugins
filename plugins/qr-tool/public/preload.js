/**
 * 二维码工具 preload
 *
 * 只封装文件落盘与图片读取这两个最小本地能力，UI 逻辑全部留在渲染进程。
 * 保持 CommonJS 与可读源码，不要压缩或打包本文件。
 */
const fs = require("node:fs");
const path = require("node:path");

const IMAGE_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
};

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function toErrorMessage(error) {
  return String((error && error.message) || error);
}

function decodeDataUrl(dataUrl) {
  const match = /^data:[^;,]+;base64,([\s\S]+)$/i.exec(String(dataUrl || ""));
  if (!match) {
    throw new Error("图片数据格式不正确");
  }
  return Buffer.from(match[1], "base64");
}

window.qrTool = {
  /**
   * 将 PNG dataURL 写入用户选择的路径。
   * @param {string} filePath 目标文件路径（来自 ztools.showSaveDialog）
   * @param {string} dataUrl 图片 dataURL
   */
  savePngFile(filePath, dataUrl) {
    try {
      if (typeof filePath !== "string" || !filePath.trim()) {
        return { ok: false, error: "保存路径无效" };
      }

      const normalized = path.resolve(filePath);
      if (path.extname(normalized).toLowerCase() !== ".png") {
        return { ok: false, error: "仅支持保存为 .png 文件" };
      }

      const buffer = decodeDataUrl(dataUrl);
      fs.mkdirSync(path.dirname(normalized), { recursive: true });
      fs.writeFileSync(normalized, buffer);
      return { ok: true, path: normalized };
    } catch (error) {
      return { ok: false, error: toErrorMessage(error) };
    }
  },

  /**
   * 读取本地图片为 dataURL，供图片类指令传参时解析。
   * @param {string} filePath 图片文件路径
   */
  readImageAsDataUrl(filePath) {
    try {
      if (typeof filePath !== "string" || !filePath.trim()) {
        return { ok: false, error: "文件路径无效" };
      }

      const normalized = path.resolve(filePath);
      const ext = path.extname(normalized).toLowerCase();
      const mime = IMAGE_MIME[ext];
      if (!mime) {
        return { ok: false, error: "不支持的图片格式" };
      }

      const stat = fs.statSync(normalized);
      if (!stat.isFile()) {
        return { ok: false, error: "目标不是文件" };
      }
      if (stat.size > MAX_IMAGE_BYTES) {
        return { ok: false, error: "图片过大（超过 20MB）" };
      }

      const base64 = fs.readFileSync(normalized).toString("base64");
      return { ok: true, dataUrl: `data:${mime};base64,${base64}` };
    } catch (error) {
      return { ok: false, error: toErrorMessage(error) };
    }
  },
};
