/**
 * 二维码生成：封装 qrcode 库，统一参数校验与导出格式。
 *
 * 白边按真实像素计算：导出图片总尺寸始终等于所选尺寸，
 * 二维码本体绘制在 total - 2 × margin 的区域内。
 */
import QRCode from "qrcode";

export const ERROR_LEVELS = ["L", "M", "Q", "H"];
export const MARGIN_RANGE = { min: 0, max: 64 };
export const SIZE_RANGE = { min: 128, max: 2048 };

export const DEFAULT_OPTIONS = {
  size: 512,
  level: "M",
  margin: 16,
  fg: "#111111",
  bg: "#ffffff",
};

const MIN_INNER = 64;

function clampInt(value, min, max, fallback) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function normalizeColor(value, fallback) {
  return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? value : fallback;
}

/**
 * 校验并补全生成参数。
 * @param {Partial<typeof DEFAULT_OPTIONS>} options
 */
export function normalizeOptions(options = {}) {
  const total = clampInt(options.size, SIZE_RANGE.min, SIZE_RANGE.max, DEFAULT_OPTIONS.size);
  // 白边不能吃掉整个画布，至少给二维码本体留出 MIN_INNER。
  const maxMargin = Math.min(MARGIN_RANGE.max, Math.floor((total - MIN_INNER) / 2));
  const margin = Math.min(maxMargin, clampInt(options.margin, MARGIN_RANGE.min, MARGIN_RANGE.max, DEFAULT_OPTIONS.margin));

  return {
    total,
    margin,
    inner: total - margin * 2,
    errorCorrectionLevel: ERROR_LEVELS.includes(options.level) ? options.level : DEFAULT_OPTIONS.level,
    color: {
      dark: normalizeColor(options.fg, DEFAULT_OPTIONS.fg),
      light: normalizeColor(options.bg, DEFAULT_OPTIONS.bg),
    },
  };
}

function assertContent(text) {
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("内容为空");
  }
}

function createCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * 只渲染二维码本体（无白边），由调用方负责补边。
 */
async function renderBody(text, options) {
  const canvas = createCanvas(options.inner, options.inner);
  await QRCode.toCanvas(canvas, text, {
    width: options.inner,
    margin: 0,
    errorCorrectionLevel: options.errorCorrectionLevel,
    color: options.color,
  });
  // qrcode 会写入内联 style 覆盖页面尺寸，统一清掉。
  canvas.style.removeProperty("width");
  canvas.style.removeProperty("height");
  return canvas;
}

function drawWithMargin(target, body, options) {
  const context = target.getContext("2d");
  context.fillStyle = options.color.light;
  context.fillRect(0, 0, options.total, options.total);
  context.imageSmoothingEnabled = false;
  context.drawImage(body, options.margin, options.margin, options.inner, options.inner);
}

/**
 * 渲染到已有 canvas。
 * @param {HTMLCanvasElement} canvas
 * @param {string} text
 * @param {Partial<typeof DEFAULT_OPTIONS>} options
 */
export async function renderToCanvas(canvas, text, options = {}) {
  assertContent(text);
  const normalized = normalizeOptions(options);
  const body = await renderBody(text, normalized);

  canvas.width = normalized.total;
  canvas.height = normalized.total;
  drawWithMargin(canvas, body, normalized);

  // 同上：避免库写入的内联宽高影响响应式尺寸。
  canvas.style.removeProperty("width");
  canvas.style.removeProperty("height");
}

/**
 * 导出指定尺寸的 PNG dataURL（总尺寸含白边）。
 * @param {string} text
 * @param {Partial<typeof DEFAULT_OPTIONS>} options
 */
export async function toDataUrl(text, options = {}) {
  assertContent(text);
  const normalized = normalizeOptions(options);

  const body = await renderBody(text, normalized);
  const canvas = createCanvas(normalized.total, normalized.total);
  drawWithMargin(canvas, body, normalized);
  return canvas.toDataURL("image/png");
}