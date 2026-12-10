'use strict';
/**
 * formats.js — format constants and helpers.
 * Clean-room implementation based on observed behaviour of the reference
 * plugin (input/output format lists), not on any other plugin's code.
 */

// Input formats accepted by the UI / folder scan.
const INPUT_EXTS = ['jpg', 'jpeg', 'png', 'svg', 'webp', 'tiff', 'tif', 'avif', 'heic', 'heif', 'bmp', 'gif', 'ico'];
// Formats Sharp (libvips) can decode directly from a file/buffer.
const SHARP_INPUT_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'tiff', 'tif', 'avif', 'gif', 'bmp', 'heic', 'heif', 'svg']);
// Formats Sharp can encode directly.
const SHARP_OUTPUT_EXTS = new Set(['png', 'jpeg', 'jpg', 'webp', 'tiff', 'tif', 'avif', 'gif', 'heif', 'heic']);
// Formats that need a pure-JS encoder (Sharp cannot write them).
const CUSTOM_OUTPUT_EXTS = new Set(['bmp', 'ico']);
// Formats that support an alpha channel.
const ALPHA_EXTS = new Set(['png', 'webp', 'tiff', 'tif', 'avif', 'gif', 'ico', 'bmp']);
// Formats where `quality` is meaningful.
const QUALITY_EXTS = new Set(['png', 'jpeg', 'jpg', 'webp', 'tiff', 'tif', 'avif']);
// Formats supported by the compress operation.
const COMPRESSIBLE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'tiff', 'tif', 'avif', 'svg']);

const IMAGE_EXT_RE = /\.(png|jpe?g|svg|webp|tiff?|avif|heic|heif|bmp|gif|ico)$/i;

function extOf(filePath) {
  const m = String(filePath || '').match(/\.([A-Za-z0-9]+)$/);
  return m ? m[1].toLowerCase() : '';
}

function normalizeExt(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (e === 'jpg') return 'jpeg';
  if (e === 'tif') return 'tiff';
  return e;
}

function isImageFile(filePath) {
  return IMAGE_EXT_RE.test(String(filePath || ''));
}

/** Parse a hex colour like "#FFFFFF" / "#fff" into {r,g,b}. Returns null on bad input. */
function parseHexColor(str, fallback = '#FFFFFF') {
  let s = String(str == null ? fallback : str).trim();
  if (!s.startsWith('#')) s = '#' + s;
  const m = s.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (!m) return parseHexColor(fallback, '#FFFFFF');
  let hex = m[1];
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

/** "800" | "50%" -> pixel value given the original dimension. */
function resolveDimension(value, original) {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (s.endsWith('%')) {
    const pct = parseFloat(s.slice(0, -1));
    if (!Number.isFinite(pct) || pct <= 0) throw new Error(`尺寸参数格式错误：${value}`);
    return Math.max(1, Math.round(original * (pct / 100)));
  }
  const n = parseInt(s, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`尺寸参数格式错误：${value}`);
  return n;
}

/** "10" | "10%" -> pixel radius given the shorter side. */
function resolveRadius(value, shorterSide) {
  if (value == null || value === '') throw new Error('圆角半径不能为空');
  const s = String(value).trim();
  if (s.endsWith('%')) {
    const pct = parseFloat(s.slice(0, -1));
    if (!Number.isFinite(pct) || pct < 0) throw new Error('圆角半径格式错误，应为数字（如 10）或百分比（如 10%）');
    return Math.round(shorterSide * (pct / 100));
  }
  const n = parseFloat(s);
  if (!Number.isFinite(n) || n < 0) throw new Error('圆角半径不能为负数');
  return Math.round(n);
}

module.exports = {
  INPUT_EXTS,
  SHARP_INPUT_EXTS,
  SHARP_OUTPUT_EXTS,
  CUSTOM_OUTPUT_EXTS,
  ALPHA_EXTS,
  QUALITY_EXTS,
  COMPRESSIBLE_EXTS,
  IMAGE_EXT_RE,
  extOf,
  normalizeExt,
  isImageFile,
  parseHexColor,
  resolveDimension,
  resolveRadius,
};
