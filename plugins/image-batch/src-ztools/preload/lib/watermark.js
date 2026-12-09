'use strict';
/**
 * watermark.js — build a watermark overlay image (PNG buffer) from text or
 * from another image file, ready to be composited by Sharp.
 *
 * Text watermark: the text is rendered as SVG (system font stack) with the
 * requested size / colour / opacity / rotation / padding / optional border,
 * then rasterised by Sharp. This keeps text crisp at any size and lets the
 * pipeline composite it with `tile` support.
 */
const { parseHexColor } = require('./formats');

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Render text to a PNG buffer.
 * opts: { text, fontSize, fontColor, opacity (1-100), angle (-180..180),
 *         padding, border (border size in px, 0 = none) }
 * Returns { buffer, width, height } — width/height are the raster size.
 */
async function renderTextWatermark(sharp, opts) {
  const text = String(opts.text || '');
  if (!text) throw new Error('水印文本不能为空');
  const fontSize = Math.max(10, Math.min(200, Number(opts.fontSize) || 24));
  const color = parseHexColor(opts.fontColor, '#FFFFFF');
  const opacity = Math.max(1, Math.min(100, Number(opts.opacity) || 50)) / 100;
  const angle = Math.max(-180, Math.min(180, Number(opts.angle) || 0));
  const padding = Math.max(0, Number(opts.padding) || 0);
  const border = Math.max(0, Number(opts.border) || 0);
  const hex = `#${((1 << 24) + (color.r << 16) + (color.g << 8) + color.b).toString(16).slice(1)}`;

  // Measure text width with a canvas-free estimate: render once, read size.
  // We render the SVG at a generous width, then trim with Sharp.
  const estWidth = Math.ceil(text.length * fontSize * 0.72) + padding * 2 + border * 2 + 8;
  const estHeight = Math.ceil(fontSize * 1.5) + padding * 2 + border * 2;
  const cx = estWidth / 2;
  const cy = estHeight / 2;
  const borderSvg = border > 0
    ? `<rect x="${border / 2}" y="${border / 2}" width="${estWidth - border}" height="${estHeight - border}" fill="none" stroke="${hex}" stroke-width="${border}" stroke-opacity="${opacity}" rx="4"/>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${estWidth}" height="${estHeight}">`
    + `<g transform="rotate(${angle} ${cx} ${cy})" opacity="${opacity}">`
    + borderSvg
    + `<text x="${cx}" y="${cy}" font-family="system-ui, 'Segoe UI', 'Microsoft YaHei', sans-serif" font-size="${fontSize}" fill="${hex}" text-anchor="middle" dominant-baseline="central">${escapeXml(text)}</text>`
    + `</g></svg>`;
  const rendered = await sharp(Buffer.from(svg), { limitInputPixels: false }).png().toBuffer({ resolveWithObject: true });
  // Trim transparent borders so positioning math uses the real glyph box.
  const trimmed = await sharp(rendered.data, { limitInputPixels: false }).trim().png().toBuffer({ resolveWithObject: true });
  return { buffer: trimmed.data, width: trimmed.info.width, height: trimmed.info.height };
}

/** Position of the overlay's top-left corner inside the base image. */
function overlayPosition(baseW, baseH, overW, overH, position) {
  switch (position) {
    case 'left top': return { left: 0, top: 0 };
    case 'top': return { left: Math.round((baseW - overW) / 2), top: 0 };
    case 'right top': return { left: baseW - overW, top: 0 };
    case 'left': return { left: 0, top: Math.round((baseH - overH) / 2) };
    case 'right': return { left: baseW - overW, top: Math.round((baseH - overH) / 2) };
    case 'left bottom': return { left: 0, top: baseH - overH };
    case 'bottom': return { left: Math.round((baseW - overW) / 2), top: baseH - overH };
    case 'right bottom': return { left: baseW - overW, top: baseH - overH };
    case 'center':
    default: return { left: Math.round((baseW - overW) / 2), top: Math.round((baseH - overH) / 2) };
  }
}

/**
 * Prepare an image file as a watermark overlay: scale it down so it covers
 * at most 1/3 of the base image width, apply opacity via an alpha channel.
 */
async function renderImageWatermark(sharp, watermarkPath, baseW, baseH, opts) {
  const opacity = Math.max(1, Math.min(100, Number(opts.opacity) || 50)) / 100;
  const angle = Math.max(-180, Math.min(180, Number(opts.angle) || 0));
  const maxW = Math.max(16, Math.floor(baseW / 3));
  let pipe = sharp(watermarkPath, { limitInputPixels: false }).resize({ width: maxW, withoutEnlargement: true });
  if (angle) pipe = pipe.rotate(angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } });
  // Apply opacity: composite the image over a transparent canvas with an alpha mask is
  // expensive; instead multiply the alpha channel by rendering via raw pixels is overkill.
  // Sharp has no direct opacity op, so we bake opacity into the PNG by compositing
  // the image onto transparency with `composite` + blend 'over' at reduced alpha is not
  // available either — use an SVG alpha mask trick is fragile. Instead: flatten the
  // alpha channel by extracting it, scaling it, and re-joining.
  const { data, info } = await pipe.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = Buffer.from(data);
  for (let i = 3; i < px.length; i += 4) px[i] = Math.round(px[i] * opacity);
  const buffer = await sharp(px, { raw: { width: info.width, height: info.height, channels: 4 }, limitInputPixels: false })
    .png().toBuffer();
  return { buffer, width: info.width, height: info.height };
}

module.exports = { renderTextWatermark, renderImageWatermark, overlayPosition };
