'use strict';
/**
 * bmp-ico.js — pure-JS BMP and ICO encode/decode helpers.
 *
 * Sharp/libvips cannot write BMP or ICO, and cannot read ICO at all, so the
 * plugin handles those two formats itself:
 *   - ICO read:  an .ico is a container of PNG and/or BMP (DIB) images; we
 *     extract the largest PNG entry, or convert the largest BMP entry.
 *   - BMP write: 24-bit uncompressed BMP from raw RGBA pixels.
 *   - ICO write: pack one or more PNG images (different sizes) into an ICO.
 */

function isPng(buf) {
  return buf && buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

/**
 * Parse an ICO file buffer. Returns an array of {width, height, bytesOffset, bytesSize, data}
 * or throws. Width/height byte 0 means 256.
 */
function parseIco(buf) {
  if (!buf || buf.length < 6) throw new Error('不是有效的 ICO 文件');
  const reserved = buf.readUInt16LE(0);
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  if (reserved !== 0 || (type !== 1 && type !== 2) || count < 1 || count > 64) {
    throw new Error('不是有效的 ICO 文件');
  }
  const entries = [];
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    if (off + 16 > buf.length) break;
    const w = buf[off] === 0 ? 256 : buf[off];
    const h = buf[off + 1] === 0 ? 256 : buf[off + 1];
    const size = buf.readUInt32LE(off + 8);
    const offset = buf.readUInt32LE(off + 12);
    if (offset + size > buf.length || size === 0) continue;
    entries.push({ width: w, height: h, bytesOffset: offset, bytesSize: size, data: buf.subarray(offset, offset + size) });
  }
  if (!entries.length) throw new Error('ICO 文件中没有可用的图片');
  return entries;
}

/** Largest entry first. */
function largestEntry(entries) {
  return [...entries].sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

/**
 * Convert an ICO buffer to a PNG buffer using Sharp for the BMP-entry case.
 * PNG entries are returned as-is. `sharp` is the Sharp factory.
 */
async function icoToPngBuffer(buf, sharp) {
  const entries = parseIco(buf);
  const pngEntry = entries.find((e) => isPng(e.data));
  if (pngEntry) return Buffer.from(pngEntry.data);
  const entry = largestEntry(entries);
  // BMP (DIB) entry: it is a BITMAPINFOHEADER + optional palette + pixel
  // data (+AND mask). Wrap it in a BMP file header and decode it with the
  // pure-JS decoder — Sharp cannot sniff BMP from a buffer, so handing the
  // wrapped BMP to Sharp fails with "unsupported image format" (this is why
  // DIB-based ICOs imported fine but failed every operation).
  const dib = entry.data;
  if (dib.length < 40) throw new Error('ICO 中的 BMP 数据损坏');
  const headerSize = dib.readUInt32LE(0);
  const width = dib.readInt32LE(4);
  const heightRaw = dib.readInt32LE(8);
  const bitCount = dib.readUInt16LE(14);
  // DIB height is doubled when an AND mask follows the XOR image.
  const dibHeight = heightRaw > 0 ? Math.floor(heightRaw / 2) : heightRaw;
  const imageHeight = Math.abs(dibHeight);
  const colorsUsed = dib.readUInt32LE(32) || (bitCount <= 8 ? (1 << bitCount) : 0);
  const paletteSize = bitCount <= 8 ? colorsUsed * 4 : 0;
  const pixelDataOffset = headerSize + paletteSize;
  const fileSize = 14 + dib.length;
  const bmp = Buffer.alloc(fileSize);
  bmp.write('BM', 0, 'ascii');
  bmp.writeUInt32LE(fileSize, 2);
  bmp.writeUInt32LE(0, 6);
  bmp.writeUInt32LE(14 + pixelDataOffset, 10);
  dib.copy(bmp, 14);
  // Fix the height field in the copied header so the decoder reads one image.
  bmp.writeInt32LE(dibHeight, 14 + 8);
  const { data } = decodeBmp(bmp);
  // Apply the AND mask (1-bit transparency) that follows the XOR pixel data.
  // A set bit means transparent. The mask rows are stored in the same order
  // as the XOR rows (bottom-up for a positive height).
  const rowSize = Math.floor((bitCount * width + 31) / 32) * 4;
  const xorSize = rowSize * imageHeight;
  const andRowSize = Math.floor((width + 31) / 32) * 4;
  const andOff = pixelDataOffset + xorSize; // offset within the DIB
  for (let y = 0; y < imageHeight; y++) {
    const andRow = heightRaw > 0 ? (imageHeight - 1 - y) : y;
    for (let x = 0; x < width; x++) {
      const byteIdx = andOff + andRow * andRowSize + (x >> 3);
      const bit = byteIdx < dib.length ? (dib[byteIdx] >> (7 - (x & 7))) & 1 : 0;
      if (bit) data[(y * width + x) * 4 + 3] = 0;
    }
  }
  return sharp(data, { raw: { width, height: imageHeight, channels: 4 }, limitInputPixels: false }).png().toBuffer();
}

/** Read width/height of an ICO file (largest entry), without decoding pixels. */
function icoDimensions(buf) {
  const entries = parseIco(buf);
  const e = largestEntry(entries);
  return { width: e.width, height: e.height };
}

/**
 * Encode raw RGBA pixels as a 24-bit uncompressed BMP.
 * `raw` is a Buffer of width*height*4 bytes (RGBA, top-down rows).
 */
function encodeBmp(raw, width, height) {
  const rowSize = Math.floor((24 * width + 31) / 32) * 4;
  const pixelDataSize = rowSize * height;
  const fileSize = 54 + pixelDataSize;
  const out = Buffer.alloc(fileSize);
  out.write('BM', 0, 'ascii');
  out.writeUInt32LE(fileSize, 2);
  out.writeUInt32LE(0, 6);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14); // BITMAPINFOHEADER size
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22); // positive = bottom-up
  out.writeUInt16LE(1, 26); // planes
  out.writeUInt16LE(24, 28); // bits per pixel
  out.writeUInt32LE(0, 30); // BI_RGB, no compression
  out.writeUInt32LE(pixelDataSize, 34);
  out.writeInt32LE(2835, 38); // ~72 DPI
  out.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const srcRow = height - 1 - y; // BMP is bottom-up
    const dstOff = 54 + y * rowSize;
    for (let x = 0; x < width; x++) {
      const s = (srcRow * width + x) * 4;
      const d = dstOff + x * 3;
      out[d] = raw[s + 2]; // B
      out[d + 1] = raw[s + 1]; // G
      out[d + 2] = raw[s]; // R
    }
  }
  return out;
}

/**
 * Pack PNG buffers into an ICO file.
 * `images` is [{size, png: Buffer}] — size is the edge length (16/32/48/256...).
 */
function encodeIco(images) {
  const count = images.length;
  const headerSize = 6 + count * 16;
  let total = headerSize;
  for (const img of images) total += img.png.length;
  const out = Buffer.alloc(total);
  out.writeUInt16LE(0, 0);
  out.writeUInt16LE(1, 2);
  out.writeUInt16LE(count, 4);
  let offset = headerSize;
  images.forEach((img, i) => {
    const o = 6 + i * 16;
    out[o] = img.size >= 256 ? 0 : img.size;
    out[o + 1] = img.size >= 256 ? 0 : img.size;
    out[o + 2] = 0; // colour count
    out[o + 3] = 0;
    out.writeUInt16LE(1, o + 4); // planes
    out.writeUInt16LE(32, o + 6); // bits per pixel
    out.writeUInt32LE(img.png.length, o + 8);
    out.writeUInt32LE(offset, o + 12);
    img.png.copy(out, offset);
    offset += img.png.length;
  });
  return out;
}

/**
 * Decode a BMP buffer (1/4/8/24/32-bit, uncompressed) to RGBA raw pixels.
 * Returns { data, width, height } with top-down rows.
 * Paletted BMPs resolve indices through the colour table; 32-bit keeps its
 * alpha byte. Throws on RLE-compressed BMPs (rare in practice).
 */
function decodeBmp(buf) {
  if (!buf || buf.length < 54 || buf.toString('ascii', 0, 2) !== 'BM') throw new Error('不是有效的 BMP 文件');
  const dataOffset = buf.readUInt32LE(10);
  const headerSize = buf.readUInt32LE(14);
  if (headerSize < 40) throw new Error('不支持的 BMP 头');
  const width = buf.readInt32LE(18);
  const heightRaw = buf.readInt32LE(22);
  const planes = buf.readUInt16LE(26);
  const bitCount = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);
  if (width <= 0 || heightRaw === 0 || planes !== 1) throw new Error('不支持的 BMP 文件');
  if (compression !== 0) throw new Error('不支持压缩的 BMP 文件（仅支持无压缩）');
  if (![1, 4, 8, 24, 32].includes(bitCount)) throw new Error(`不支持的 BMP 位深：${bitCount}（仅支持 1/4/8/24/32 位）`);
  const height = Math.abs(heightRaw);
  const topDown = heightRaw < 0;
  const bytesPerPixel = bitCount >= 24 ? bitCount / 8 : 0;
  const rowSize = Math.floor((bitCount * width + 31) / 32) * 4;
  // Colour table for 1/4/8-bit: right after the header, 4 bytes per entry
  // (B, G, R, reserved). Count comes from the header, else 2^bitCount.
  let palette = null;
  if (bitCount <= 8) {
    const colorsUsed = buf.readUInt32LE(46) || (1 << bitCount);
    const palOff = 14 + headerSize;
    palette = [];
    for (let i = 0; i < colorsUsed; i++) {
      const o = palOff + i * 4;
      if (o + 4 > buf.length) break;
      palette.push([buf[o], buf[o + 1], buf[o + 2], buf[o + 3]]);
    }
  }
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    const srcOff = dataOffset + srcRow * rowSize;
    for (let x = 0; x < width; x++) {
      const d = (y * width + x) * 4;
      if (bitCount === 24 || bitCount === 32) {
        const s = srcOff + x * bytesPerPixel;
        out[d] = buf[s + 2];
        out[d + 1] = buf[s + 1];
        out[d + 2] = buf[s];
        out[d + 3] = bitCount === 32 ? buf[s + 3] : 255;
      } else {
        let idx;
        if (bitCount === 8) idx = buf[srcOff + x];
        else if (bitCount === 4) { const b = buf[srcOff + (x >> 1)]; idx = (x & 1) ? (b & 0x0f) : (b >> 4); }
        else { const b = buf[srcOff + (x >> 3)]; idx = (b >> (7 - (x & 7))) & 1; }
        const c = (palette && palette[idx]) || [0, 0, 0, 0];
        out[d] = c[2];
        out[d + 1] = c[1];
        out[d + 2] = c[0];
        out[d + 3] = 255;
      }
    }
  }
  return { data: out, width, height };
}

/** Decode a BMP buffer to a PNG buffer via Sharp (for the pipeline). */
async function bmpToPngBuffer(buf, sharp) {
  const { data, width, height } = decodeBmp(buf);
  return sharp(data, { raw: { width, height, channels: 4 }, limitInputPixels: false }).png().toBuffer();
}

module.exports = { isPng, parseIco, largestEntry, icoToPngBuffer, icoDimensions, encodeBmp, encodeIco, decodeBmp, bmpToPngBuffer };
