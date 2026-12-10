'use strict';
/** Rotate+flip pipeline checks with real Sharp (Linux build in node_modules).
 * The rotate op must apply the panel's flip toggles in the same Sharp chain:
 * one runOperation, one output folder, and the result dialog points at the
 * final file. Quadrant image: TL red, TR green, BL blue, BR yellow (200x100).
 * Usage: node test/pipeline-check.cjs
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { processImage } = require('../src-ztools/preload/lib/pipeline');
const { makeQuadrantPngDataUrl } = require('./helpers.cjs');

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log('PASS ', name, detail); }
  else { failed++; console.log('FAIL ', name, detail); }
}

async function pixels(buf) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => {
    const i = (y * info.width + x) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  return { w: info.width, h: info.height, at };
}

function eq(a, b) { return a[0] === b[0] && a[1] === b[1] && a[2] === b[2]; }
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const YELLOW = [255, 255, 0];

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imgbatch-pipe-'));
  const src = path.join(tmp, 'quad.png');
  const b64 = makeQuadrantPngDataUrl().split(',')[1];
  fs.writeFileSync(src, Buffer.from(b64, 'base64'));
  const item = { path: src, ext: 'png', width: 200, height: 100, animated: false };

  // baseline: rotate 0, no flip — unchanged
  let res = await processImage(sharp, item, 'rotate', { angle: 0 });
  let px = await pixels(res.buffer);
  check('rotate 0 keeps 200x100', px.w === 200 && px.h === 100, `${px.w}x${px.h}`);
  check('rotate 0 keeps quadrants', eq(px.at(5, 5), RED) && eq(px.at(195, 5), GREEN) && eq(px.at(5, 95), BLUE) && eq(px.at(195, 95), YELLOW));

  // rotate 0 + flipH — left/right swap
  res = await processImage(sharp, item, 'rotate', { angle: 0, flipH: true });
  px = await pixels(res.buffer);
  check('rotate+flipH keeps 200x100', px.w === 200 && px.h === 100, `${px.w}x${px.h}`);
  check('rotate+flipH swaps left/right', eq(px.at(5, 5), GREEN) && eq(px.at(195, 5), RED) && eq(px.at(5, 95), YELLOW) && eq(px.at(195, 95), BLUE));

  // rotate 0 + flipV — top/bottom swap
  res = await processImage(sharp, item, 'rotate', { angle: 0, flipV: true });
  px = await pixels(res.buffer);
  check('rotate+flipV swaps top/bottom', eq(px.at(5, 5), BLUE) && eq(px.at(195, 5), YELLOW) && eq(px.at(5, 95), RED) && eq(px.at(195, 95), GREEN));

  // rotate 0 + both flips — 180-degree equivalent
  res = await processImage(sharp, item, 'rotate', { angle: 0, flipH: true, flipV: true });
  px = await pixels(res.buffer);
  check('rotate+flipH+flipV swaps both', eq(px.at(5, 5), YELLOW) && eq(px.at(195, 5), BLUE) && eq(px.at(5, 95), GREEN) && eq(px.at(195, 95), RED));

  // rotate 90 + flipH: dimensions swap and the flip applies on the rotated image
  res = await processImage(sharp, item, 'rotate', { angle: 90, flipH: true });
  px = await pixels(res.buffer);
  check('rotate 90+flipH is 100x200', px.w === 100 && px.h === 200, `${px.w}x${px.h}`);
  const rotOnly = await processImage(sharp, item, 'rotate', { angle: 90 });
  const pxRot = await pixels(rotOnly.buffer);
  check('rotate 90+flipH differs from rotate 90 alone',
    !eq(px.at(5, 5), pxRot.at(5, 5)) || !eq(px.at(95, 5), pxRot.at(95, 5)));

  // standalone flip op still works
  res = await processImage(sharp, item, 'flip', { way: 'horizontal' });
  px = await pixels(res.buffer);
  check('standalone flip horizontal still works', eq(px.at(5, 5), GREEN) && eq(px.at(195, 5), RED));

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
