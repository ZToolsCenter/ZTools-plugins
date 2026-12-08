/**
 * 二维码解析：把图片绘制到 canvas 后交给 jsQR。
 *
 * 识别策略（依次尝试，命中即返回）：
 * 1. 按最长边 1400px 缩放后整图扫描；
 * 2. 放大 1.6 / 2.2 倍再扫，提升小图识别率；
 * 3. 最后按「最小边为块、50% 重叠」分块扫描，兼顾一张图里存在多个二维码的情况。
 */
import jsQR from "jsqr";
import { detectContentType } from "./contentType.js";

const MAX_SIDE = 1400;
const MIN_SIDE = 240;

/**
 * @param {string} url
 * @returns {Promise<HTMLImageElement>}
 */
export function loadImageFromUrl(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("图片加载失败，可能不是有效的图片文件"));
    image.src = url;
  });
}

/**
 * @param {File|Blob} file
 * @returns {Promise<string>}
 */
export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片文件失败"));
    reader.readAsDataURL(file);
  });
}

function computeScale(width, height, maxSide, minSide) {
  const longest = Math.max(width, height);
  const shortest = Math.min(width, height);
  if (longest > maxSide) return maxSide / longest;
  if (shortest < minSide) return Math.min(4, minSide / Math.max(1, shortest));
  return 1;
}

function drawToCanvas(source, maxSide = MAX_SIDE, minSide = MIN_SIDE) {
  const scale = computeScale(source.width, source.height, maxSide, minSide);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingEnabled = true;
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function scanCanvas(canvas) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(data, width, height, { inversionAttempts: "attemptBoth" });
}

function upscale(source, factor) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(source.width * factor);
  canvas.height = Math.round(source.height * factor);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingEnabled = true;
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function createCollector() {
  const seen = new Set();
  const results = [];
  return {
    results,
    push(data) {
      const value = String(data || "");
      if (!value || seen.has(value)) return false;
      seen.add(value);
      results.push({ data: value, type: detectContentType(value) });
      return true;
    },
  };
}

function scanTiles(canvas, collector) {
  const size = Math.min(canvas.width, canvas.height);
  if (size < 160) return;

  const step = Math.max(1, Math.round(size / 2));

  for (let y = 0; y < canvas.height; y += step) {
    for (let x = 0; x < canvas.width; x += step) {
      const tile = document.createElement("canvas");
      tile.width = Math.min(size, canvas.width - x);
      tile.height = Math.min(size, canvas.height - y);
      if (tile.width < 60 || tile.height < 60) continue;

      tile.getContext("2d").drawImage(canvas, x, y, tile.width, tile.height, 0, 0, tile.width, tile.height);
      const code = scanCanvas(tile);
      if (code?.data) collector.push(code.data);

      if (x + size >= canvas.width) break;
    }
    if (y + size >= canvas.height) break;
  }
}

/**
 * 解析一张已加载的图片。
 * @param {HTMLImageElement|HTMLCanvasElement} image
 * @returns {{ data: string, type: string }[]}
 */
export function decodeImageElement(image) {
  const collector = createCollector();
  const base = drawToCanvas(image);

  const direct = scanCanvas(base);
  if (direct?.data) collector.push(direct.data);

  if (!collector.results.length) {
    for (const factor of [1.6, 2.2]) {
      const code = scanCanvas(upscale(base, factor));
      if (code?.data) collector.push(code.data);
      if (collector.results.length) break;
    }
  }

  // 整图命中后仍做一次分块扫描：一张图里常存在多个二维码，
  // 整图只识别出其中一个时，分块能把其余的也找出来（同内容会被去重）。
  scanTiles(base, collector);

  return collector.results;
}

/**
 * 从 dataURL 解析二维码。
 * @param {string} dataUrl
 */
export async function decodeDataUrl(dataUrl) {
  const image = await loadImageFromUrl(dataUrl);
  return decodeImageElement(image);
}

/**
 * 从图片文件解析二维码。
 * @param {File|Blob} file
 */
export async function decodeFile(file) {
  const dataUrl = await fileToDataUrl(file);
  return { dataUrl, results: await decodeDataUrl(dataUrl) };
}
