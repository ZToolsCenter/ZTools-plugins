'use strict';
/**
 * merge.js — merge many images into one image, one PDF, or one GIF.
 *
 * merge-image: a blank Sharp canvas + composite (one decode per input,
 * scaled only when it would overflow the canvas, exactly like the
 * reference behaviour).
 * merge-pdf: pdf-lib, one page per image; fixed page sizes or `auto`
 * (page = image size + padding), images centred with `fit`.
 * merge-gif: gifenc (pure JS) — each frame is resized to the frame size
 * on a solid background, quantised, and appended with the frame delay.
 */
const fs = require('fs');
const path = require('path');
const { PDFDocument, PageSizes, rgb } = require('pdf-lib');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');
const { readInputBuffer } = require('./input');
const { parseHexColor } = require('./formats');

async function toPngBuffer(sharp, item) {
  const buf = await readInputBuffer(item.path, sharp);
  return sharp(buf, { limitInputPixels: false }).png().toBuffer();
}

/**
 * Merge images into a single PNG.
 * opts: { direction 'vertical'|'horizontal', width (vertical canvas width),
 *         height (horizontal canvas height), paddingTop, paddingLeft,
 *         margin, bgColor }
 * Returns { buffer, width, height }.
 */
async function mergeToImage(sharp, items, opts = {}) {
  const direction = opts.direction === 'horizontal' ? 'horizontal' : 'vertical';
  const bg = parseHexColor(opts.bgColor || '#ffffff', '#ffffff');
  const paddingTop = Math.max(0, Number(opts.paddingTop ?? 20));
  const paddingLeft = Math.max(0, Number(opts.paddingLeft ?? 20));
  const margin = Math.max(0, Number(opts.margin ?? 20));
  const background = { r: bg.r, g: bg.g, b: bg.b, alpha: 1 };

  const composites = [];
  let canvasW, canvasH;
  // ICO/BMP inputs cannot be composited by path (Sharp cannot read ICO at
  // all, and BMP needs its shim) — always normalise them to PNG buffers.
  const needsBuffer = (item) => item.ext === 'ico' || item.ext === 'bmp';
  if (direction === 'vertical') {
    const width = Math.max(100, Number(opts.width ?? 1000));
    const innerW = width - paddingLeft * 2;
    let y = paddingTop;
    for (const item of items) {
      if (item.width > innerW || needsBuffer(item)) {
        const buf = await toPngBuffer(sharp, item);
        const { data, info } = await sharp(buf, { limitInputPixels: false })
          .resize({ width: Math.min(innerW, item.width), withoutEnlargement: !needsBuffer(item) && item.width <= innerW }).toBuffer({ resolveWithObject: true });
        composites.push({ input: data, left: paddingLeft, top: y });
        y += info.height + margin;
      } else {
        composites.push({ input: item.path, left: Math.round((width - item.width) / 2), top: y });
        y += item.height + margin;
      }
    }
    if (items.length) y -= margin;
    canvasW = width;
    canvasH = y + paddingTop;
  } else {
    const height = Math.max(100, Number(opts.height ?? 600));
    const innerH = height - paddingTop * 2;
    let x = paddingLeft;
    for (const item of items) {
      if (item.height > innerH || needsBuffer(item)) {
        const buf = await toPngBuffer(sharp, item);
        const { data, info } = await sharp(buf, { limitInputPixels: false })
          .resize({ height: Math.min(innerH, item.height), withoutEnlargement: !needsBuffer(item) && item.height <= innerH }).toBuffer({ resolveWithObject: true });
        composites.push({ input: data, left: x, top: paddingTop + Math.round((innerH - info.height) / 2) });
        x += info.width + margin;
      } else {
        composites.push({ input: item.path, left: x, top: Math.round((height - item.height) / 2) });
        x += item.width + margin;
      }
    }
    if (items.length) x -= margin;
    canvasW = x + paddingLeft;
    canvasH = height;
  }
  const buffer = await sharp({ create: { width: canvasW, height: canvasH, channels: 3, background } })
    .composite(composites.map((c) => ({ ...c, limitInputPixels: false })))
    .png().toBuffer();
  return { buffer, width: canvasW, height: canvasH };
}

const PDF_SIZES = { A4: PageSizes.A4, A3: PageSizes.A3, A5: PageSizes.A5, Letter: PageSizes.Letter };

/**
 * Merge images into a PDF. opts: { pageSize 'A4'|'A3'|'A5'|'Letter'|'auto',
 * padding 0|18|36 }. Returns { buffer, pageCount }.
 */
async function mergeToPdf(sharp, items, opts = {}) {
  const pageSize = opts.pageSize || 'A4';
  const padding = Number(opts.padding ?? 0);
  const doc = await PDFDocument.create();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const pngBuf = await toPngBuffer(sharp, item);
    const image = await doc.embedPng(pngBuf);
    const { width: iw, height: ih } = image.size();
    let page;
    if (pageSize === 'auto') {
      page = doc.addPage([iw + padding * 2, ih + padding * 2]);
      page.drawImage(image, { x: padding, y: padding, width: iw, height: ih });
    } else {
      const size = PDF_SIZES[pageSize] || PageSizes.A4;
      page = doc.addPage(size);
      const [pw, ph] = size;
      const availW = pw - padding * 2;
      const availH = ph - padding * 2;
      const scale = Math.min(availW / iw, availH / ih, 1);
      const w = iw * scale;
      const h = ih * scale;
      page.drawImage(image, { x: padding + (availW - w) / 2, y: padding + (availH - h) / 2, width: w, height: h });
    }
    void i;
  }
  const buffer = Buffer.from(await doc.save());
  return { buffer, pageCount: items.length };
}

/**
 * Merge images into an animated GIF. opts: { width, height, delay (seconds),
 * bgColor }. Returns { buffer }.
 */
async function mergeToGif(sharp, items, opts = {}) {
  const width = Math.max(20, Number(opts.width ?? 500));
  const height = Math.max(20, Number(opts.height ?? 500));
  const delaySec = Math.max(0.05, Number(opts.delay ?? 1));
  const bg = parseHexColor(opts.bgColor || '#ffffff', '#ffffff');
  const gif = GIFEncoder();
  for (const item of items) {
    const buf = await readInputBuffer(item.path, sharp);
    const { data, info } = await sharp(buf, { limitInputPixels: false })
      .resize(width, height, { fit: 'contain', background: { r: bg.r, g: bg.g, b: bg.b, alpha: 1 } })
      .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const palette = quantize(data, 256);
    const index = applyPalette(data, palette);
    gif.writeFrame(index, width, height, { palette, delay: Math.round(delaySec * 1000) });
    void info;
  }
  gif.finish();
  return { buffer: Buffer.from(gif.bytes()) };
}

module.exports = { mergeToImage, mergeToPdf, mergeToGif };
