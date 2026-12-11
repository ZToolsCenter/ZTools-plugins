'use strict';
/**
 * input.js — reading an input image into a Sharp-ready buffer + metadata.
 *
 * Format shims (observed reference behaviour, reimplemented):
 *   - ico:   Sharp cannot read it — extract the PNG entry (or convert the
 *            BMP entry) with the pure-JS ICO helper, then feed PNG to Sharp.
 *   - heic / heif / tiff / svg / bmp: Sharp/libvips decodes them directly;
 *            they are still normalised through a buffer so every operation
 *            works on the same in-memory representation (decode once).
 *   - gif / webp animation: metadata().pages > 1 marks the file animated;
 *            the pipeline keeps `animated: true` so Sharp preserves frames
 *            where the operation supports it.
 */
const fs = require('fs');
const { extOf } = require('./formats');
const { localizeError } = require('./errors');
const { icoToPngBuffer, icoDimensions, bmpToPngBuffer } = require('./bmp-ico');

async function readInputBuffer(filePath, sharp) {
  const ext = extOf(filePath);
  const raw = await fs.promises.readFile(filePath);
  if (ext === 'ico') return icoToPngBuffer(raw, sharp);
  // libvips cannot sniff BMP from a bare buffer — decode it ourselves.
  // Sniff the content as well as the extension: a BMP that was written
  // over a .jpg name (replace-originals before v1.0.27 did not rename on
  // a format change) is still a BMP, and must be decoded here, not handed
  // raw to Sharp (which then reports "unsupported image format").
  if (ext === 'bmp' || isBmpBuffer(raw)) return bmpToPngBuffer(raw, sharp);
  if (isIcoBuffer(raw)) return icoToPngBuffer(raw, sharp);
  return raw;
}

/** BMP magic: 'BM' at offset 0. No other image format starts with it. */
function isBmpBuffer(buf) {
  return !!buf && buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d;
}

/** ICO magic: 00 00 01 00 at offset 0. */
function isIcoBuffer(buf) {
  return !!buf && buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0;
}

/**
 * Inspect one file. Returns
 * { path, name, basename, ext, size, width, height, animated, density, chromaSubsampling }
 * or throws with a readable message.
 */
async function inspectImage(filePath, sharp) {
  const stat = await fs.promises.stat(filePath);
  const name = filePath.split(/[\\/]/).pop();
  const dot = name.lastIndexOf('.');
  const basename = dot > 0 ? name.slice(0, dot) : name;
  const ext = extOf(filePath);
  if (ext === 'ico') {
    const raw = await fs.promises.readFile(filePath);
    const { width, height } = icoDimensions(raw);
    return { path: filePath, name, basename, ext, size: stat.size, width, height, animated: false, density: null, chromaSubsampling: null };
  }
  const buf = await readInputBuffer(filePath, sharp);
  let meta;
  try {
    meta = await sharp(buf, { limitInputPixels: false }).metadata();
  } catch (e) {
    throw new Error(`无法读取图片信息：${localizeError(e)}`);
  }
  if (!meta || !meta.width || !meta.height) throw new Error('无法读取图片信息：不是有效的图片文件');
  return {
    path: filePath,
    name,
    basename,
    ext,
    size: stat.size,
    width: meta.width,
    height: meta.height,
    animated: (meta.pages || 1) > 1,
    density: meta.density || null,
    chromaSubsampling: meta.chromaSubsampling || null,
  };
}

module.exports = { readInputBuffer, inspectImage };
