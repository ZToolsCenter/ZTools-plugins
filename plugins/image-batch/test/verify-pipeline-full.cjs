'use strict';
/**
 * verify-pipeline-full.cjs — full processImage verification with real Sharp.
 * Pixel-content assertions on the 200x100 quadrant image (TL red, TR green,
 * BL blue, BR yellow), not just dimensions.
 * Usage: node test/verify-pipeline-full.cjs
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { processImage } = require('../src-ztools/preload/lib/pipeline');
const { decodeBmp, parseIco } = require('../src-ztools/preload/lib/bmp-ico');
const { makeQuadrantPngDataUrl } = require('./helpers.cjs');

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log('PASS ', name, detail); }
  else { failed++; console.log('FAIL ', name, detail); }
}
async function throws(name, fn, pattern) {
  try {
    await fn();
    check(name, false, 'expected throw, got success');
  } catch (e) {
    check(name, pattern ? pattern.test(e.message) : true, `threw: ${e.message}`);
  }
}

async function pixels(buf) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => {
    const i = (y * info.width + x) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };
  return { w: info.width, h: info.height, at };
}
function eq(a, b) { return a[0] === b[0] && a[1] === b[1] && a[2] === b[2]; }
function approx(a, b, tol) {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
}
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const YELLOW = [255, 255, 0];
const WHITE = [255, 255, 255];

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imgbatch-verify-pipe-'));
  const src = path.join(tmp, 'quad.png');
  fs.writeFileSync(src, Buffer.from(makeQuadrantPngDataUrl().split(',')[1], 'base64'));
  const item = { path: src, ext: 'png', width: 200, height: 100, animated: false };

  // Noisy JPEG source for quality/size checks (quadrant PNG is too small to differ).
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const raw = Buffer.alloc(400 * 300 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = Math.floor(rnd() * 256);
  const jpgPath = path.join(tmp, 'noise.jpg');
  await sharp(raw, { raw: { width: 400, height: 300, channels: 3 } }).jpeg({ quality: 90 }).toFile(jpgPath);
  const jpgItem = { path: jpgPath, ext: 'jpg', width: 400, height: 300, animated: false };

  // SVG sources.
  const svgPath = path.join(tmp, 'test.svg');
  fs.writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#ff0000"/></svg>');
  const svgItem = { path: svgPath, ext: 'svg', width: 200, height: 100, animated: false };
  const svgBigPath = path.join(tmp, 'big.svg');
  const svgBigSrc = '<!-- a very long comment that should be removed by minify ........................................ -->\n<svg  xmlns="http://www.w3.org/2000/svg"   width="200"   height="100">\n  <rect   width="200"   height="100"   fill="#ff0000"  />\n</svg>';
  fs.writeFileSync(svgBigPath, svgBigSrc);
  const svgBigItem = { path: svgBigPath, ext: 'svg', width: 200, height: 100, animated: false };

  // Watermark image sources.
  const smallWm = path.join(tmp, 'wm-small.png');
  await sharp({ create: { width: 40, height: 20, channels: 3, background: { r: 0, g: 0, b: 255 } } }).png().toFile(smallWm);
  const bigWm = path.join(tmp, 'wm-big.png');
  await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 0, g: 0, b: 255 } } }).png().toFile(bigWm);

  // ================= compress =================
  let res = await processImage(sharp, item, 'compress', { quality: 80 });
  let px = await pixels(res.buffer);
  check('compress png keeps 200x100 + outExt png', res.outExt === 'png' && px.w === 200 && px.h === 100, `${res.outExt} ${px.w}x${px.h}`);
  check('compress png keeps quadrants', eq(px.at(5, 5), RED) && eq(px.at(195, 95), YELLOW));
  const q80 = await processImage(sharp, jpgItem, 'compress', { quality: 80 });
  const q30 = await processImage(sharp, jpgItem, 'compress', { quality: 30 });
  check('compress jpg q80 larger than q30', q80.buffer.length > q30.buffer.length, `q80=${q80.buffer.length}B q30=${q30.buffer.length}B`);
  check('compress jpg outExt jpeg', q80.outExt === 'jpeg', q80.outExt);
  const qMax = await processImage(sharp, jpgItem, 'compress', { quality: 80, maxSize: 5 });
  check('compress jpg maxSize 5KB met without error', qMax.buffer.length <= 5 * 1024, `${qMax.buffer.length}B (q80 was ${q80.buffer.length}B)`);
  const svgC = await processImage(sharp, svgBigItem, 'compress', {});
  check('compress svg minifies (smaller, comment removed)', svgC.outExt === 'svg' && svgC.buffer.length < Buffer.byteLength(svgBigSrc) && !svgC.buffer.toString('utf8').includes('<!--'), `${Buffer.byteLength(svgBigSrc)}B -> ${svgC.buffer.length}B`);
  check('compress svg still valid svg', svgC.buffer.toString('utf8').includes('<svg'), svgC.buffer.toString('utf8').slice(0, 40));

  // ================= convert =================
  res = await processImage(sharp, item, 'convert', { format: 'jpg', quality: 90 });
  let meta = await sharp(res.buffer).metadata();
  px = await pixels(res.buffer);
  check('convert png->jpg format/dims/pixels', res.outExt === 'jpeg' && meta.format === 'jpeg' && px.w === 200 && px.h === 100 && approx(px.at(5, 5), RED, 8) && approx(px.at(195, 95), YELLOW, 8), `${meta.format} ${px.w}x${px.h} TL=${px.at(5, 5).slice(0, 3)}`);
  res = await processImage(sharp, item, 'convert', { format: 'webp', quality: 90 });
  meta = await sharp(res.buffer).metadata();
  px = await pixels(res.buffer);
  check('convert png->webp format/dims/pixels', res.outExt === 'webp' && meta.format === 'webp' && px.w === 200 && px.h === 100 && approx(px.at(5, 5), RED, 8) && approx(px.at(195, 95), YELLOW, 8), `${meta.format} ${px.w}x${px.h}`);
  res = await processImage(sharp, item, 'convert', { format: 'tiff', quality: 90 });
  meta = await sharp(res.buffer).metadata();
  px = await pixels(res.buffer);
  check('convert png->tiff format/dims/pixels', res.outExt === 'tiff' && meta.format === 'tiff' && px.w === 200 && px.h === 100 && approx(px.at(5, 5), RED, 2) && approx(px.at(195, 95), YELLOW, 2), `${meta.format} ${px.w}x${px.h}`);
  res = await processImage(sharp, item, 'convert', { format: 'avif', quality: 80 });
  meta = await sharp(res.buffer).metadata();
  px = await pixels(res.buffer);
  check('convert png->avif outExt/dims/pixels', res.outExt === 'avif' && px.w === 200 && px.h === 100 && approx(px.at(5, 5), RED, 12) && approx(px.at(195, 95), YELLOW, 12), `outExt=${res.outExt} meta.format=${meta.format} ${px.w}x${px.h} ${res.buffer.length}B`);
  res = await processImage(sharp, item, 'convert', { format: 'gif' });
  meta = await sharp(res.buffer).metadata();
  px = await pixels(res.buffer);
  check('convert png->gif format/dims/pixels', res.outExt === 'gif' && meta.format === 'gif' && px.w === 200 && px.h === 100 && approx(px.at(5, 5), RED, 12) && approx(px.at(195, 95), YELLOW, 12), `${meta.format} ${px.w}x${px.h}`);
  res = await processImage(sharp, item, 'convert', { format: 'bmp' });
  const bmp = decodeBmp(res.buffer);
  check('convert png->bmp header/dims/pixels', res.outExt === 'bmp' && res.buffer.slice(0, 2).toString() === 'BM' && bmp.width === 200 && bmp.height === 100, `BM ${bmp.width}x${bmp.height} ${res.buffer.length}B`);
  const bmpAt = (x, y) => { const i = (y * bmp.width + x) * 4; return [bmp.data[i], bmp.data[i + 1], bmp.data[i + 2]]; };
  check('convert png->bmp pixel content', eq(bmpAt(5, 5), RED) && eq(bmpAt(195, 5), GREEN) && eq(bmpAt(5, 95), BLUE) && eq(bmpAt(195, 95), YELLOW), `TL=${bmpAt(5, 5)} BR=${bmpAt(195, 95)}`);
  res = await processImage(sharp, item, 'convert', { format: 'ico' });
  const entries = parseIco(res.buffer);
  const sizes = entries.map((e) => `${e.width}x${e.height}`).sort().join(',');
  const largest = [...entries].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const icoPx = await pixels(Buffer.from(largest.data));
  check('convert png->ico entries 16/32/48', res.outExt === 'ico' && sizes === '16x16,32x32,48x48', `entries=${sizes}`);
  check('convert png->ico largest entry pixels', icoPx.w === 48 && icoPx.h === 48 && eq(icoPx.at(2, 2), RED) && eq(icoPx.at(45, 45), YELLOW), `48x48 TL=${icoPx.at(2, 2).slice(0, 3)} BR=${icoPx.at(45, 45).slice(0, 3)}`);
  res = await processImage(sharp, jpgItem, 'convert', { format: 'png' });
  meta = await sharp(res.buffer).metadata();
  check('convert jpg->png outExt/format/dims', res.outExt === 'png' && meta.format === 'png' && res.width === 400 && res.height === 300, `${res.outExt}/${meta.format} ${res.width}x${res.height}`);
  res = await processImage(sharp, svgItem, 'convert', { format: 'png' });
  px = await pixels(res.buffer);
  check('convert svg->png rasterised red', res.outExt === 'png' && px.w === 200 && px.h === 100 && eq(px.at(100, 50), RED), `${px.w}x${px.h} center=${px.at(100, 50).slice(0, 3)}`);

  // ================= resize =================
  res = await processImage(sharp, item, 'resize', { width: 100 });
  check('resize width-only 100 -> 100x50', res.width === 100 && res.height === 50, `${res.width}x${res.height}`);
  res = await processImage(sharp, item, 'resize', { height: 50 });
  check('resize height-only 50 -> 100x50', res.width === 100 && res.height === 50, `${res.width}x${res.height}`);
  res = await processImage(sharp, item, 'resize', { width: 100, height: 50 });
  check('resize width+height 100x50', res.width === 100 && res.height === 50, `${res.width}x${res.height}`);
  res = await processImage(sharp, item, 'resize', { width: '50%' });
  check("resize width '50%' -> 100x50", res.width === 100 && res.height === 50, `${res.width}x${res.height}`);
  res = await processImage(sharp, item, 'resize', { width: 100, height: 100, fit: 'cover' });
  px = await pixels(res.buffer);
  check('resize fit=cover 100x100 centre-crops sides', res.width === 100 && res.height === 100 && eq(px.at(5, 5), RED) && eq(px.at(95, 5), GREEN), `${res.width}x${res.height} TL=${px.at(5, 5).slice(0, 3)} TR=${px.at(95, 5).slice(0, 3)}`);
  res = await processImage(sharp, item, 'resize', { width: 100, height: 100, fit: 'contain' });
  px = await pixels(res.buffer);
  check('resize fit=contain 100x100 with transparent bars', res.width === 100 && res.height === 100 && px.at(50, 5)[3] === 0 && eq(px.at(75, 60), YELLOW), `${res.width}x${res.height} top-alpha=${px.at(50, 5)[3]} mid=${px.at(75, 60).slice(0, 3)}`);
  res = await processImage(sharp, item, 'resize', { width: 100, height: 100, fit: 'fill' });
  px = await pixels(res.buffer);
  check('resize fit=fill 100x100 stretches', res.width === 100 && res.height === 100 && eq(px.at(5, 5), RED) && eq(px.at(95, 5), GREEN), `${res.width}x${res.height}`);
  res = await processImage(sharp, item, 'resize', { width: 100, height: 100, fit: 'inside' });
  check('resize fit=inside 100x100 -> 100x50', res.width === 100 && res.height === 50, `${res.width}x${res.height}`);
  res = await processImage(sharp, item, 'resize', { width: 100, height: 100, fit: 'outside' });
  check('resize fit=outside 100x100 -> 200x100', res.width === 200 && res.height === 100, `${res.width}x${res.height}`);

  // ================= watermark =================
  const quadSet = new Set(['255,0,0', '0,255,0', '0,0,255', '255,255,0']);
  async function countNonQuad(buf, region) {
    const p = await pixels(buf);
    let n = 0;
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      if (region && !(x < region.w && y < region.h)) continue;
      if (!quadSet.has(p.at(x, y).slice(0, 3).join(','))) n++;
    }
    return n;
  }
  res = await processImage(sharp, item, 'watermark', { text: 'TEST', fontSize: 24, fontColor: '#FFFFFF', opacity: 100, position: 'center' });
  const wmCenterTotal = await countNonQuad(res.buffer, null);
  const wmCenterTL = await countNonQuad(res.buffer, { w: 50, h: 25 });
  check('watermark text center appears at centre only', wmCenterTotal > 100 && wmCenterTL === 0, `non-quad total=${wmCenterTotal}, TL50x25=${wmCenterTL}`);
  res = await processImage(sharp, item, 'watermark', { text: 'W', fontSize: 24, fontColor: '#FFFFFF', opacity: 100, tile: true });
  const wmTileTL = await countNonQuad(res.buffer, { w: 50, h: 25 });
  const wmTileTotal = await countNonQuad(res.buffer, null);
  check('watermark text tile appears in many places incl. corner', wmTileTotal > 1000 && wmTileTL > 100, `non-quad total=${wmTileTotal}, TL50x25=${wmTileTL}`);
  res = await processImage(sharp, item, 'watermark', { imagePath: smallWm, opacity: 100, position: 'center' });
  px = await pixels(res.buffer);
  check('watermark image small blue at centre', eq(px.at(100, 50), BLUE) && eq(px.at(5, 5), RED), `center=${px.at(100, 50).slice(0, 3)} corner=${px.at(5, 5).slice(0, 3)}`);
  res = await processImage(sharp, item, 'watermark', { imagePath: bigWm, opacity: 100, position: 'center' });
  px = await pixels(res.buffer);
  check('watermark image oversized is scaled down (no throw), centre blue', res.width === 200 && res.height === 100 && eq(px.at(100, 50), BLUE), `center=${px.at(100, 50).slice(0, 3)} (renderImageWatermark caps at baseW/3, so the "too big" error path is unreachable for image watermarks)`);
  await throws('watermark over-wide text throws', () => processImage(sharp, item, 'watermark', { text: 'W'.repeat(30), fontSize: 24, fontColor: '#FFFFFF', opacity: 100, position: 'center' }), /水印图片尺寸超过原图尺寸/);
  await throws('watermark empty text throws', () => processImage(sharp, item, 'watermark', { text: '', fontSize: 24, position: 'center' }), /水印文本不能为空/);

  // ================= corners =================
  res = await processImage(sharp, item, 'corner', { radius: 20 });
  px = await pixels(res.buffer);
  check('corner radius 20: four corners transparent', px.at(0, 0)[3] === 0 && px.at(199, 0)[3] === 0 && px.at(0, 99)[3] === 0 && px.at(199, 99)[3] === 0, `alphas=${px.at(0, 0)[3]},${px.at(199, 0)[3]},${px.at(0, 99)[3]},${px.at(199, 99)[3]} outExt=${res.outExt}`);
  check('corner radius 20: centre pixel unchanged', eq(px.at(150, 75), YELLOW) && px.at(150, 75)[3] === 255, `center=${px.at(150, 75)}`);

  // ================= pad =================
  res = await processImage(sharp, item, 'pad', { top: 10, bottom: 10, left: 10, right: 10, color: '#FFFFFF' });
  px = await pixels(res.buffer);
  check('pad 10px white -> 220x120, white border', res.width === 220 && res.height === 120 && eq(px.at(0, 0), WHITE) && eq(px.at(5, 5), WHITE), `${res.width}x${res.height} corner=${px.at(0, 0).slice(0, 3)}`);
  check('pad 10px white: inner content intact', eq(px.at(15, 15), RED) && eq(px.at(205, 105), YELLOW), `inner TL=${px.at(15, 15).slice(0, 3)} BR=${px.at(205, 105).slice(0, 3)}`);
  res = await processImage(sharp, item, 'pad', { top: 10, bottom: 10, left: 10, right: 10, color: '#FF0000' });
  px = await pixels(res.buffer);
  check('pad red border colour', eq(px.at(0, 0), RED) && eq(px.at(219, 119), RED), `corner=${px.at(0, 0).slice(0, 3)}`);
  res = await processImage(sharp, jpgItem, 'pad', { top: 10, bottom: 10, left: 10, right: 10, color: '#FFFFFF', opacity: 50 });
  check('pad jpg opacity 50 -> png output', res.outExt === 'png' && res.width === 420 && res.height === 320, `outExt=${res.outExt} ${res.width}x${res.height}`);

  // ================= border =================
  res = await processImage(sharp, item, 'border', { width: 10, color: '#0000FF' });
  px = await pixels(res.buffer);
  check('border 10px blue -> 220x120, blue edge, content intact', res.width === 220 && res.height === 120 && eq(px.at(0, 0), BLUE) && eq(px.at(15, 15), RED), `${res.width}x${res.height} corner=${px.at(0, 0).slice(0, 3)} inner=${px.at(15, 15).slice(0, 3)}`);

  // ================= crop =================
  res = await processImage(sharp, item, 'crop', { ratio: 1 });
  px = await pixels(res.buffer);
  check('crop ratio 1 -> centred 100x100', res.width === 100 && res.height === 100 && eq(px.at(0, 0), RED) && eq(px.at(99, 0), GREEN) && eq(px.at(0, 99), BLUE) && eq(px.at(99, 99), YELLOW), `${res.width}x${res.height}`);
  res = await processImage(sharp, item, 'crop', { left: 100, top: 0, width: 100, height: 50 });
  px = await pixels(res.buffer);
  check('crop rect 100,0,100x50 -> all green', res.width === 100 && res.height === 50 && eq(px.at(0, 0), GREEN) && eq(px.at(99, 49), GREEN), `${res.width}x${res.height}`);
  await throws('crop out of bounds throws', () => processImage(sharp, item, 'crop', { left: 150, top: 0, width: 100, height: 50 }), /截取超出图片尺寸/);

  // ================= rotate =================
  res = await processImage(sharp, item, 'rotate', { angle: 180 });
  px = await pixels(res.buffer);
  check('rotate 180 swaps all corners', eq(px.at(5, 5), YELLOW) && eq(px.at(195, 5), BLUE) && eq(px.at(5, 95), GREEN) && eq(px.at(195, 95), RED), `TL=${px.at(5, 5).slice(0, 3)} TR=${px.at(195, 5).slice(0, 3)}`);
  res = await processImage(sharp, item, 'rotate', { angle: 270 });
  px = await pixels(res.buffer);
  check('rotate 270 -> 100x200, corners rotated', px.w === 100 && px.h === 200 && eq(px.at(5, 5), GREEN) && eq(px.at(95, 5), YELLOW) && eq(px.at(5, 195), RED) && eq(px.at(95, 195), BLUE), `${px.w}x${px.h} TL=${px.at(5, 5).slice(0, 3)}`);
  res = await processImage(sharp, item, 'rotate', { angle: -90 });
  px = await pixels(res.buffer);
  check('rotate -90 equals rotate 270', px.w === 100 && px.h === 200 && eq(px.at(5, 5), GREEN) && eq(px.at(95, 5), YELLOW) && eq(px.at(5, 195), RED) && eq(px.at(95, 195), BLUE), `${px.w}x${px.h}`);
  res = await processImage(sharp, item, 'rotate', { angle: 90, flipV: true });
  px = await pixels(res.buffer);
  check('rotate 90+flipV corners', px.w === 100 && px.h === 200 && eq(px.at(5, 5), RED) && eq(px.at(95, 5), BLUE) && eq(px.at(5, 195), GREEN) && eq(px.at(95, 195), YELLOW), `${px.w}x${px.h} TL=${px.at(5, 5).slice(0, 3)}`);
  res = await processImage(sharp, item, 'rotate', { angle: 270, flipH: true });
  px = await pixels(res.buffer);
  check('rotate 270+flipH equals rotate 90+flipV', px.w === 100 && px.h === 200 && eq(px.at(5, 5), RED) && eq(px.at(95, 5), BLUE) && eq(px.at(5, 195), GREEN) && eq(px.at(95, 195), YELLOW), `${px.w}x${px.h}`);
  res = await processImage(sharp, item, 'rotate', { angle: 180, flipH: true });
  px = await pixels(res.buffer);
  check('rotate 180+flipH corners', eq(px.at(5, 5), BLUE) && eq(px.at(195, 5), YELLOW) && eq(px.at(5, 95), RED) && eq(px.at(195, 95), GREEN), `TL=${px.at(5, 5).slice(0, 3)}`);

  // ================= flip =================
  res = await processImage(sharp, item, 'flip', { way: 'horizontal' });
  px = await pixels(res.buffer);
  check('flip horizontal swaps left/right', eq(px.at(5, 5), GREEN) && eq(px.at(195, 5), RED) && eq(px.at(5, 95), YELLOW) && eq(px.at(195, 95), BLUE));
  res = await processImage(sharp, item, 'flip', { way: 'vertical' });
  px = await pixels(res.buffer);
  check('flip vertical swaps top/bottom', eq(px.at(5, 5), BLUE) && eq(px.at(195, 5), YELLOW) && eq(px.at(5, 95), RED) && eq(px.at(195, 95), GREEN));
  await throws('flip illegal way throws', () => processImage(sharp, item, 'flip', { way: 'diagonal' }), /翻转方向必须是 horizontal 或 vertical/);

  // ================= boundaries =================
  await throws('unknown op throws', () => processImage(sharp, item, 'blur', {}), /未知操作/);
  await throws('resize without size throws', () => processImage(sharp, item, 'resize', {}), /请至少指定宽度或高度/);
  await throws('crop without width/height throws', () => processImage(sharp, item, 'crop', { left: 0, top: 0 }), /请指定裁剪的宽度和高度/);
  await throws('rotate 400 throws', () => processImage(sharp, item, 'rotate', { angle: 400 }), /旋转角度必须是 -360 到 360/);
  await throws('convert unsupported format throws', () => processImage(sharp, item, 'convert', { format: 'xyz' }), /不支持的目标格式/);
  await throws('compress gif throws', () => processImage(sharp, { path: src, ext: 'gif', width: 200, height: 100, animated: false }, 'compress', { quality: 80 }), /不支持压缩/);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
