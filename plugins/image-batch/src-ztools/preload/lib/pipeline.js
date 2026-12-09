'use strict';
/**
 * pipeline.js — the Sharp operation pipeline.
 *
 * Pattern (observed reference behaviour, reimplemented clean-room):
 *   decode once -> chain operations -> encode once per file.
 * Every operation receives the in-memory input buffer, builds one Sharp
 * chain, and encodes exactly once at the end. Format shims live in
 * input.js / bmp-ico.js; this module only works with buffers.
 *
 * processImage(sharp, item, op, params) -> { buffer, outExt, width, height }
 *   item: { path, ext, width, height, animated, ... } from inspectImage()
 *   op:   one of compress | convert | resize | crop | rotate | flip |
 *         watermark | corner | pad | border
 */
const { readInputBuffer } = require('./input');
const { encodeBmp, encodeIco } = require('./bmp-ico');
const {
  normalizeExt, parseHexColor, resolveDimension, resolveRadius,
  SHARP_OUTPUT_EXTS, CUSTOM_OUTPUT_EXTS, ALPHA_EXTS, COMPRESSIBLE_EXTS,
} = require('./formats');
const { renderTextWatermark, renderImageWatermark, overlayPosition } = require('./watermark');

function needsAlpha(op, params, itemExt) {
  if (op === 'corner') return true;
  if (op === 'rotate') return true; // transparent background
  if (op === 'pad' && (params.opacity == null || Number(params.opacity) < 100)) return true;
  if (op === 'watermark' && (params.opacity == null || Number(params.opacity) < 100)) return true;
  void itemExt;
  return false;
}

/** Encode a Sharp chain to the requested output format. Returns a Buffer. */
async function encodeChain(pipe, outExt, quality) {
  const q = quality == null ? 80 : Math.max(1, Math.min(100, Number(quality)));
  switch (outExt) {
    // PNG compressionLevel 9 is ~3.6x slower than the default 6 for ~1-2%
    // smaller files — a bad trade for a batch tool. Level 6 is the default.
    case 'png': return pipe.png({ quality: q, compressionLevel: 6 }).toBuffer();
    // libjpeg, not mozjpeg: mozjpeg encodes ~8x slower than libjpeg for a
    // ~5% smaller file. That dominated every JPEG compress/convert (the
    // user reported processing felt slow). Quality setting is unchanged.
    case 'jpeg': return pipe.jpeg({ quality: q }).toBuffer();
    case 'webp': return pipe.webp({ quality: q, lossless: false }).toBuffer();
    case 'avif': return pipe.avif({ quality: q, lossless: false }).toBuffer();
    case 'tiff': return pipe.tiff({ quality: q, compression: 'lzw' }).toBuffer();
    case 'gif': return pipe.gif().toBuffer();
    case 'heic':
    case 'heif': return pipe.heif({ quality: q }).toBuffer();
    default: throw new Error(`不支持的输出格式：${outExt}`);
  }
}

/** Get raw RGBA pixels from a Sharp chain (for BMP/ICO custom encoders). */
async function chainToRaw(pipe) {
  const { data, info } = await pipe.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

async function encodeCustom(pipe, outExt, sharp) {
  if (outExt === 'bmp') {
    const { data, width, height } = await chainToRaw(pipe);
    return encodeBmp(data, width, height);
  }
  if (outExt === 'ico') {
    const { data, width, height } = await chainToRaw(pipe);
    const sizes = [16, 32, 48, 256].filter((s) => s <= Math.max(width, height) || s === 16);
    const images = [];
    for (const size of [...new Set(sizes)]) {
      const png = await sharp(data, { raw: { width, height, channels: 4 }, limitInputPixels: false })
        .resize(size, size, { fit: 'fill' }).png().toBuffer();
      images.push({ size, png });
    }
    return encodeIco(images);
  }
  throw new Error(`不支持的输出格式：${outExt}`);
}

async function finishEncode(pipe, outExt, quality, sharp) {
  if (CUSTOM_OUTPUT_EXTS.has(outExt)) return encodeCustom(pipe, outExt, sharp);
  return encodeChain(pipe, outExt, quality);
}

/** Minimal SVG minify used by the compress operation (no SVGO dependency). */
function minifySvg(buf) {
  let s = buf.toString('utf8');
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/\s{2,}/g, ' ').replace(/>\s+</g, '><').trim();
  return Buffer.from(s, 'utf8');
}

async function processImage(sharp, item, op, params = {}) {
  const ext = normalizeExt(item.ext);
  const inputBuf = await readInputBuffer(item.path, sharp);
  const animated = !!item.animated;

  // --- compress ------------------------------------------------------------
  if (op === 'compress') {
    if (!COMPRESSIBLE_EXTS.has(ext)) throw new Error(`“${ext}”格式不支持压缩`);
    if (ext === 'svg') {
      const data = minifySvg(inputBuf);
      return { buffer: data, outExt: 'svg', width: item.width, height: item.height };
    }
    const quality = params.quality == null ? 80 : Math.max(1, Math.min(100, Number(params.quality)));
    const maxSizeKb = params.maxSize ? Number(params.maxSize) : null;
    const encodeAt = async (q) => {
      const pipe = sharp(inputBuf, { limitInputPixels: false, animated });
      return encodeChain(pipe, ext, q);
    };
    let data = await encodeAt(quality);
    if (maxSizeKb && data.length > maxSizeKb * 1024) {
      // Iteratively lower quality until the target size is met (or floor hit).
      // Step 10 down to q20, then step 5 to q1: libjpeg needs a lower floor
      // than mozjpeg did to reach the same cap (e.g. noise at q10 is 10.5KB
      // with libjpeg but 3.4KB with mozjpeg; q5 reaches 4.9KB), so the floor
      // is 1, not 10. A very small target still implies heavy degradation.
      let q = quality;
      while (data.length > maxSizeKb * 1024 && q > 1) {
        q = Math.max(1, q - (q > 20 ? 10 : 5));
        data = await encodeAt(q);
      }
    }
    const meta = await sharp(data, { limitInputPixels: false }).metadata().catch(() => null);
    return { buffer: data, outExt: ext, width: (meta && meta.width) || item.width, height: (meta && meta.height) || item.height };
  }

  // --- convert -------------------------------------------------------------
  if (op === 'convert') {
    const target = normalizeExt(params.format || params.targetFormat || ext);
    if (!SHARP_OUTPUT_EXTS.has(target) && !CUSTOM_OUTPUT_EXTS.has(target)) {
      throw new Error(`不支持的目标格式：${target}`);
    }
    // BMP sources become JPEG by convention (BMP has no alpha need here);
    // ICO sources become PNG. Other sources keep their pixels.
    let pipe = sharp(inputBuf, { limitInputPixels: false, animated });
    if ((target === 'jpeg') && !ALPHA_EXTS.has(ext)) pipe = pipe.flatten({ background: '#ffffff' });
    if (ext === 'svg') pipe = sharp(inputBuf, { limitInputPixels: false }).toFormat('png');
    const data = await finishEncode(pipe, target, params.quality == null ? 90 : params.quality, sharp);
    const meta = await sharp(data, { limitInputPixels: false }).metadata().catch(() => null);
    return { buffer: data, outExt: target, width: (meta && meta.width) || item.width, height: (meta && meta.height) || item.height };
  }

  // --- single-op pipeline (resize / crop / rotate / flip / watermark / corner / pad / border)
  let pipe = sharp(inputBuf, { limitInputPixels: false, animated });
  let outExt = ext;
  // SVG must be rasterised before pixel operations.
  if (ext === 'svg') {
    const raster = await sharp(inputBuf, { limitInputPixels: false }).png().toBuffer();
    pipe = sharp(raster, { limitInputPixels: false });
    outExt = 'png';
  }
  const quality = params.quality == null ? 90 : Number(params.quality);

  if (op === 'resize') {
    const w = params.width != null && params.width !== '' ? resolveDimension(params.width, item.width) : null;
    const h = params.height != null && params.height !== '' ? resolveDimension(params.height, item.height) : null;
    if (!w && !h) throw new Error('请至少指定宽度或高度');
    const fit = params.fit || 'cover';
    pipe = pipe.resize({ width: w || undefined, height: h || undefined, fit, background: { r: 0, g: 0, b: 0, alpha: 0 } });
  } else if (op === 'crop') {
    if (params.ratio) {
      const ratio = Number(params.ratio);
      if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('裁剪比例无效');
      let cw, ch, left, top;
      if (item.width / item.height > ratio) { ch = item.height; cw = Math.round(ch * ratio); left = Math.round((item.width - cw) / 2); top = 0; }
      else { cw = item.width; ch = Math.round(cw / ratio); left = 0; top = Math.round((item.height - ch) / 2); }
      pipe = pipe.extract({ left, top, width: cw, height: ch });
    } else {
      const left = Math.max(0, Number(params.left) || 0);
      const top = Math.max(0, Number(params.top) || 0);
      const width = Number(params.width);
      const height = Number(params.height);
      if (!width || !height) throw new Error('请指定裁剪的宽度和高度');
      if (left + width > item.width || top + height > item.height) throw new Error('截取超出图片尺寸');
      pipe = pipe.extract({ left, top, width, height });
    }
  } else if (op === 'rotate') {
    const angle = Number(params.angle);
    if (!Number.isFinite(angle) || angle < -360 || angle > 360) throw new Error('旋转角度必须是 -360 到 360 之间的整数');
    pipe = pipe.rotate(angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } });
    // 旋转面板的翻转开关：同一条链里接着翻转，一次输出就是最终结果。
    // 不要拆成两次 runOperation：第二次会另建一个日期文件夹，而结果
    // 弹窗只认第一次的输出，用户打开文件夹就只能看到旋转、看不到翻转。
    if (params.flipH) pipe = pipe.flop();
    if (params.flipV) pipe = pipe.flip();
  } else if (op === 'flip') {
    if (params.way === 'horizontal') pipe = pipe.flop();
    else if (params.way === 'vertical') pipe = pipe.flip();
    else throw new Error('翻转方向必须是 horizontal 或 vertical');
  } else if (op === 'watermark') {
    let overlay;
    if (params.imagePath) {
      overlay = await renderImageWatermark(sharp, params.imagePath, item.width, item.height, params);
    } else {
      overlay = await renderTextWatermark(sharp, params);
    }
    if (overlay.width > item.width || overlay.height > item.height) {
      throw new Error('水印图片尺寸超过原图尺寸');
    }
    if (params.tile) {
      const margin = Math.max(0, Number(params.margin) || 50);
      pipe = pipe.composite([{ input: overlay.buffer, tile: true, left: 0, top: 0 }]);
      void margin;
    } else {
      const pos = overlayPosition(item.width, item.height, overlay.width, overlay.height, params.position || 'center');
      pipe = pipe.composite([{ input: overlay.buffer, left: pos.left, top: pos.top }]);
    }
  } else if (op === 'corner') {
    const radius = resolveRadius(params.radius, Math.min(item.width, item.height));
    const mask = Buffer.from(
      `<svg><rect x="0" y="0" width="${item.width}" height="${item.height}" rx="${radius}" ry="${radius}"/></svg>`);
    pipe = pipe.composite([{ input: mask, blend: 'dest-in' }]);
  } else if (op === 'pad' || op === 'border') {
    const color = parseHexColor(params.color || '#FFFFFF', '#FFFFFF');
    const opacity = Math.max(0, Math.min(100, params.opacity == null ? 100 : Number(params.opacity))) / 100;
    let top, bottom, left, right;
    if (op === 'border') {
      const w = Math.max(0, Number(params.width ?? params.size ?? 10));
      top = bottom = left = right = w;
    } else {
      top = Math.max(0, Number(params.top ?? 10));
      bottom = Math.max(0, Number(params.bottom ?? 10));
      left = Math.max(0, Number(params.left ?? 10));
      right = Math.max(0, Number(params.right ?? 10));
    }
    pipe = pipe.extend({ top, bottom, left, right, background: { r: color.r, g: color.g, b: color.b, alpha: opacity } });
  } else {
    throw new Error(`未知操作：${op}`);
  }

  // Operations that introduce transparency cannot stay in JPEG/BMP.
  if (needsAlpha(op, params, ext) && !ALPHA_EXTS.has(outExt)) outExt = 'png';
  if (outExt === 'jpeg') pipe = pipe.flatten({ background: '#ffffff' });

  const data = await finishEncode(pipe, outExt, quality, sharp);
  const meta = await sharp(data, { limitInputPixels: false }).metadata().catch(() => null);
  return {
    buffer: data,
    outExt,
    width: (meta && meta.width) || item.width,
    height: (meta && meta.height) || item.height,
  };
}

module.exports = { processImage, encodeChain, finishEncode };
