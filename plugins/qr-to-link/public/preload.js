const fs = require("fs");
const path = require("path");

/**
 * 根据文件扩展名推断图片 MIME 类型
 * @param {string} filePath 本地图片路径
 * @returns {string} MIME 类型
 */
function getImageMimeType(filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const mimeMap = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    bmp: "image/bmp",
    gif: "image/gif",
    svg: "image/svg+xml"
  };
  return mimeMap[ext] || "image/png";
}

/**
 * 暴露给前端渲染进程的本地原生能力
 * 遵循 ZTools 规范：保持源码清晰可读，不做压缩或混淆
 */
window.qrServices = {
  /**
   * 读取本地图片文件并返回 Base64 Data URL
   * @param {string} filePath 本地文件绝对路径
   * @returns {{ dataUrl: string, fileName: string }} 图片 Data URL 与文件名
   */
  readImageAsDataUrl(filePath) {
    if (!filePath || typeof filePath !== "string") {
      throw new Error("无效的图片文件路径");
    }
    if (!fs.existsSync(filePath)) {
      throw new Error(`文件不存在: ${filePath}`);
    }
    const buffer = fs.readFileSync(filePath);
    const mime = getImageMimeType(filePath);
    return {
      dataUrl: `data:${mime};base64,${buffer.toString("base64")}`,
      fileName: path.basename(filePath)
    };
  }
};
