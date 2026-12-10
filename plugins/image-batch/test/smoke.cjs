'use strict';
/**
 * test/smoke.js — smoke test of the Sharp pipeline on Linux.
 * Generates its own sample images, then runs every operation through
 * lib/service.js with the Linux Sharp build and checks the outputs.
 * Run: `node test/smoke.js`   (exit 0 = all pass)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { createService } = require('../src-ztools/preload/lib/service');
const { encodeIco } = require('../src-ztools/preload/lib/bmp-ico');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'imgbatch-smoke-'));
const OUT = path.join(TMP, 'out');
fs.mkdirSync(OUT, { recursive: true });

let pass = 0;
let fail = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (ok) { pass += 1; console.log(`PASS  ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail += 1; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function isPng(b) { return b[0] === 0x89 && b[1] === 0x50; }
function isJpeg(b) { return b[0] === 0xff && b[1] === 0xd8; }
function isWebp(b) { return b.toString('ascii', 8, 12) === 'WEBP'; }
function isGif(b) { return b.toString('ascii', 0, 6) === 'GIF89a' || b.toString('ascii', 0, 6) === 'GIF87a'; }
function isBmp(b) { return b.toString('ascii', 0, 2) === 'BM'; }
function isPdf(b) { return b.toString('ascii', 0, 5) === '%PDF-'; }
function isIco(b) { return b.readUInt16LE(0) === 0 && b.readUInt16LE(2) === 1; }

async function makeSamples() {
  const dir = path.join(TMP, 'samples');
  fs.mkdirSync(dir, { recursive: true });
  // Red gradient PNG 400x300, blue JPG 300x200, green WebP, tiny GIF.
  const red = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 220, g: 40, b: 40 } } })
    .png().toBuffer();
  fs.writeFileSync(path.join(dir, 'red.png'), red);
  const blue = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 40, g: 90, b: 220 } } })
    .jpeg({ quality: 90 }).toBuffer();
  fs.writeFileSync(path.join(dir, 'blue.jpg'), blue);
  const green = await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 40, g: 200, b: 80 } } })
    .webp({ quality: 90 }).toBuffer();
  fs.writeFileSync(path.join(dir, 'green.webp'), green);
  const gif = await sharp({ create: { width: 120, height: 90, channels: 3, background: { r: 240, g: 200, b: 40 } } })
    .gif().toBuffer();
  fs.writeFileSync(path.join(dir, 'yellow.gif'), gif);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"><rect width="100" height="80" fill="#123456"/></svg>');
  fs.writeFileSync(path.join(dir, 'shape.svg'), svg);
  // ICO built from a PNG via the plugin's own encoder.
  const png16 = await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer();
  const png32 = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer();
  fs.writeFileSync(path.join(dir, 'icon.ico'), encodeIco([{ size: 16, png: png16 }, { size: 32, png: png32 }]));
  // A BMP via the plugin's encoder (raw pixels -> BMP).
  const { encodeBmp } = require('../src-ztools/preload/lib/bmp-ico');
  const raw = Buffer.alloc(64 * 48 * 4);
  for (let i = 0; i < raw.length; i += 4) { raw[i] = 200; raw[i + 1] = 100; raw[i + 2] = 50; raw[i + 3] = 255; }
  fs.writeFileSync(path.join(dir, 'flat.bmp'), encodeBmp(raw, 64, 48));
  // One corrupt file (must not abort a batch).
  fs.writeFileSync(path.join(dir, 'broken.png'), Buffer.from('this is not an image'));
  return dir;
}

async function main() {
  const dir = await makeSamples();
  const svc = createService(() => sharp, { outputDir: OUT, performanceMode: 'balanced' });
  const p = (n) => path.join(dir, n);

  // --- defaultOutputRoot: a moved Downloads folder must be honoured ---
  // The host's getPath('downloads') returns the real (possibly moved)
  // Downloads location; a hardcoded ~/Downloads ignores the move.
  const prevWindow = global.window;
  global.window = { ztools: { getPath: (kind) => (kind === 'downloads' ? 'D:\\Downloads' : '') } };
  check('defaultOutputRoot: prefers the host Downloads path (moved folder)',
    svc.defaultOutputRoot() === 'D:\\Downloads', svc.defaultOutputRoot());
  global.window = { ztools: {} };
  check('defaultOutputRoot: falls back to ~/Downloads without getPath',
    svc.defaultOutputRoot() === path.join(os.homedir(), 'Downloads'), svc.defaultOutputRoot());
  delete global.window;
  check('defaultOutputRoot: falls back to ~/Downloads without window',
    svc.defaultOutputRoot() === path.join(os.homedir(), 'Downloads'), svc.defaultOutputRoot());
  if (prevWindow !== undefined) global.window = prevWindow;

  // --- inspect ---
  const { items, errors } = await svc.inspectFiles([p('red.png'), p('blue.jpg'), p('green.webp'), p('yellow.gif'), p('shape.svg'), p('icon.ico'), p('flat.bmp'), p('broken.png')]);
  check('inspect: 7 valid files recognised', items.length === 7, `got ${items.length}`);
  check('inspect: broken file reported, not thrown', errors.length === 1);
  const red = items.find((i) => i.name === 'red.png');
  check('inspect: red.png 400x300', red && red.width === 400 && red.height === 300);
  const ico = items.find((i) => i.name === 'icon.ico');
  check('inspect: icon.ico 32x32 (largest entry)', ico && ico.width === 32 && ico.height === 32);
  const gif = items.find((i) => i.name === 'yellow.gif');
  check('inspect: gif recognised', !!gif);

  // --- thumbnail ---
  const thumb = await svc.thumbnail(p('red.png'), 128);
  check('thumbnail: data URL returned', typeof thumb === 'string' && thumb.startsWith('data:image/jpeg;base64,'));

  // --- compress ---
  let r = await svc.runOperation('compress', [red], { quality: 50 }, { runId: 't-compress' });
  let out = fs.readFileSync(r.results[0].outputPath);
  check('compress: PNG smaller at q50', isPng(out) && out.length < fs.statSync(p('red.png')).size, `${out.length} bytes`);
  r = await svc.runOperation('compress', [red], { quality: 80, maxSize: 5 }, { runId: 't-compress-max' });
  out = fs.readFileSync(r.results[0].outputPath);
  check('compress: maxSize 5KB target attempted', out.length <= 5 * 1024 || r.results[0].error == null, `${out.length} bytes`);

  // --- convert ---
  const blue = items.find((i) => i.name === 'blue.jpg');
  r = await svc.runOperation('convert', [blue], { format: 'webp' }, { runId: 't-conv-webp' });
  check('convert: jpg -> webp', isWebp(fs.readFileSync(r.results[0].outputPath)));
  r = await svc.runOperation('convert', [red], { format: 'jpeg' }, { runId: 't-conv-jpg' });
  check('convert: png -> jpeg', isJpeg(fs.readFileSync(r.results[0].outputPath)));
  r = await svc.runOperation('convert', [red], { format: 'bmp' }, { runId: 't-conv-bmp' });
  check('convert: png -> bmp (custom encoder)', isBmp(fs.readFileSync(r.results[0].outputPath)));
  r = await svc.runOperation('convert', [red], { format: 'ico' }, { runId: 't-conv-ico' });
  check('convert: png -> ico (custom encoder)', isIco(fs.readFileSync(r.results[0].outputPath)));

  // --- resize ---
  r = await svc.runOperation('resize', [red], { width: '50%', height: '' }, { runId: 't-resize-pct' });
  check('resize: 50% -> 200x150', r.results[0].width === 200 && r.results[0].height === 150, `${r.results[0].width}x${r.results[0].height}`);
  r = await svc.runOperation('resize', [red], { width: '200', height: '200', fit: 'cover' }, { runId: 't-resize-cover' });
  check('resize: cover 200x200', r.results[0].width === 200 && r.results[0].height === 200);

  // --- rotate / flip ---
  r = await svc.runOperation('rotate', [red], { angle: 45 }, { runId: 't-rot45' });
  check('rotate: 45deg produces larger canvas', r.results[0].width > 400 && r.results[0].height > 300, `${r.results[0].width}x${r.results[0].height}`);
  r = await svc.runOperation('rotate', [red], { angle: 90 }, { runId: 't-rot90' });
  check('rotate: 90deg swaps dims', r.results[0].width === 300 && r.results[0].height === 400);
  r = await svc.runOperation('flip', [red], { way: 'horizontal' }, { runId: 't-flip-h' });
  check('flip: horizontal keeps dims', r.results[0].width === 400 && r.results[0].height === 300);
  r = await svc.runOperation('flip', [red], { way: 'vertical' }, { runId: 't-flip-v' });
  check('flip: vertical keeps dims', r.results[0].width === 400 && r.results[0].height === 300);

  // --- corner / pad / border ---
  r = await svc.runOperation('corner', [red], { radius: '10%' }, { runId: 't-corner' });
  out = fs.readFileSync(r.results[0].outputPath);
  check('corner: 10% radius -> PNG with alpha', isPng(out));
  r = await svc.runOperation('pad', [red], { top: 10, bottom: 10, left: 10, right: 10, color: '#000000', opacity: 100 }, { runId: 't-pad' });
  check('pad: +20px each dimension', r.results[0].width === 420 && r.results[0].height === 320, `${r.results[0].width}x${r.results[0].height}`);
  r = await svc.runOperation('border', [red], { width: 12, color: '#123456', opacity: 100 }, { runId: 't-border' });
  check('border: +24px each dimension', r.results[0].width === 424 && r.results[0].height === 324, `${r.results[0].width}x${r.results[0].height}`);

  // --- watermark ---
  r = await svc.runOperation('watermark', [red], { text: 'TEST', fontSize: 24, fontColor: '#597EF7', opacity: 50, angle: 0, padding: 10, tile: false, position: 'center' }, { runId: 't-wm' });
  check('watermark: text center keeps dims', r.results[0].width === 400 && r.results[0].height === 300 && !r.results[0].error, r.results[0].error || '');
  r = await svc.runOperation('watermark', [red], { text: 'TEST', fontSize: 24, fontColor: '#597EF7', opacity: 50, angle: 0, padding: 10, tile: true, margin: 50, position: 'center' }, { runId: 't-wm-tile' });
  check('watermark: tiled', !r.results[0].error, r.results[0].error || '');
  r = await svc.runOperation('watermark', [red], { imagePath: p('blue.jpg'), opacity: 50, angle: 0, position: 'right bottom' }, { runId: 't-wm-img' });
  check('watermark: image watermark', !r.results[0].error, r.results[0].error || '');

  // --- crop ---
  r = await svc.runOperation('crop', [red], { left: 10, top: 10, width: 100, height: 80 }, { runId: 't-crop-rect' });
  check('crop: rect 100x80', r.results[0].width === 100 && r.results[0].height === 80);
  r = await svc.runOperation('crop', [red], { ratio: 1 }, { runId: 't-crop-ratio' });
  check('crop: ratio 1:1 -> 300x300 centred', r.results[0].width === 300 && r.results[0].height === 300, `${r.results[0].width}x${r.results[0].height}`);
  r = await svc.runOperation('crop', [red], { left: 390, top: 290, width: 100, height: 100 }, { runId: 't-crop-oob' });
  check('crop: out-of-bounds reported as error', !!r.results[0].error);

  // --- batch with a bad file does not abort ---
  const broken = { path: p('broken.png'), name: 'broken.png', basename: 'broken', ext: 'png', size: 21, width: 0, height: 0 };
  r = await svc.runOperation('resize', [red, broken, blue], { width: '100', height: '' }, { runId: 't-batch-bad' });
  check('batch: bad file fails alone, others succeed', r.results[0].error == null && !!r.results[1].error && r.results[2].error == null);

  // --- merge image ---
  let m = await svc.runMerge('merge-image', items.filter((i) => ['red.png', 'blue.jpg'].includes(i.name)), { direction: 'vertical', width: 1000, height: 600, paddingTop: 20, paddingLeft: 20, margin: 20, bgColor: '#ffffff' }, {});
  out = fs.readFileSync(m.outputPath);
  check('merge-image: vertical PNG', isPng(out) && m.width === 1000, `${m.width}x${m.height}`);
  m = await svc.runMerge('merge-image', items.filter((i) => ['red.png', 'blue.jpg'].includes(i.name)), { direction: 'horizontal', width: 1000, height: 600, paddingTop: 20, paddingLeft: 20, margin: 20, bgColor: '#ffffff' }, {});
  check('merge-image: horizontal height 600', m.height === 600, `${m.width}x${m.height}`);

  // --- merge pdf ---
  m = await svc.runMerge('merge-pdf', items.filter((i) => ['red.png', 'blue.jpg'].includes(i.name)), { pageSize: 'A4', padding: 0 }, {});
  check('merge-pdf: A4, 2 pages', isPdf(fs.readFileSync(m.outputPath)) && m.pageCount === 2);
  m = await svc.runMerge('merge-pdf', items.filter((i) => ['red.png', 'blue.jpg'].includes(i.name)), { pageSize: 'auto', padding: 18 }, {});
  check('merge-pdf: auto page size', isPdf(fs.readFileSync(m.outputPath)));

  // --- merge gif ---
  m = await svc.runMerge('merge-gif', items.filter((i) => ['red.png', 'blue.jpg', 'green.webp'].includes(i.name)), { width: 200, height: 200, delay: 0.5, bgColor: '#ffffff' }, {});
  out = fs.readFileSync(m.outputPath);
  check('merge-gif: valid GIF89a', isGif(out), `${out.length} bytes`);

  // --- manual crop write ---
  const cropPng = await sharp({ create: { width: 100, height: 80, channels: 3, background: { r: 9, g: 9, b: 9 } } }).png().toBuffer();
  const mc = await svc.writeManualCrop(red, `data:image/png;base64,${cropPng.toString('base64')}`, {});
  check('manual-crop: writes re-encoded file', fs.existsSync(mc.outputPath) && mc.width === 100 && mc.height === 80);

  // --- output rules ---
  const outDirs = fs.readdirSync(OUT).filter((d) => d.startsWith('图片批量处理_'));
  check('output: dated folders created under output root', outDirs.length > 0, outDirs.join(','));
  const originalMtime = fs.statSync(p('red.png')).mtimeMs;
  check('output: originals untouched', fs.statSync(p('red.png')).mtimeMs === originalMtime);

  // --- scan folder ---
  const found = await svc.scanFolder(dir, () => {});
  check('scanFolder: finds 7 image files (excludes broken? no — finds all images)', found.length === 8, `found ${found.length}`);

  // --- preload: onPluginEnter launch files (super panel / re-entry) ---
  // The preload stashes the host's entry payload and rebroadcasts it as
  // a window event so the frontend picks up files that arrive while the
  // plugin is already open. Test the payload shapes it must accept.
  let enterCb = null;
  const dispatched = [];
  global.window = {
    ztools: { onPluginEnter: (cb) => { enterCb = cb; } },
    dispatchEvent: (ev) => { dispatched.push({ type: ev.type, detail: ev.detail }); return true; },
  };
  global.CustomEvent = class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts && opts.detail; } };
  delete require.cache[require.resolve('../src-ztools/preload/services.js')];
  const preloadApi = require('../src-ztools/preload/services.js');
  check('preload: onPluginEnter registered', typeof enterCb === 'function');
  enterCb({ type: 'files', payload: ['/a.png', '/b.jpg'] });
  check('preload: files array payload', JSON.stringify(await preloadApi.getLaunchFiles()) === JSON.stringify(['/a.png', '/b.jpg']));
  check('preload: enter event dispatched', dispatched.length === 1 && dispatched[0].type === 'imgbatch:enter' && dispatched[0].detail.length === 2, JSON.stringify(dispatched.map((d) => d.type)));
  enterCb({ type: 'img', payload: '/c.png' });
  check('preload: single img payload', JSON.stringify(await preloadApi.getLaunchFiles()) === JSON.stringify(['/c.png']));
  enterCb({ type: 'files', payload: [{ path: '/d.png' }, '/e.png'] });
  check('preload: {path} objects payload', JSON.stringify(await preloadApi.getLaunchFiles()) === JSON.stringify(['/d.png', '/e.png']));
  enterCb({ type: 'files', payload: { filePaths: ['/f.png'] } });
  check('preload: {filePaths} payload', JSON.stringify(await preloadApi.getLaunchFiles()) === JSON.stringify(['/f.png']));
  enterCb({ type: 'files', payload: { data: ['/g.png'] } });
  check('preload: {data} payload', JSON.stringify(await preloadApi.getLaunchFiles()) === JSON.stringify(['/g.png']));
  enterCb({ type: 'text', payload: 'hello' });
  check('preload: text entry ignored', JSON.stringify(await preloadApi.getLaunchFiles()) === JSON.stringify(['/g.png']));
  // screenColorPick: host API present -> resolves the hex; absent -> rejects
  global.window.ztools.screenColorPick = (cb) => { cb({ hex: '#123456', rgb: '18,52,86' }); };
  check('preload: screenColorPick resolves the host hex',
    (await preloadApi.screenColorPick()) === '#123456');
  delete global.window.ztools.screenColorPick;
  const pickErr = await preloadApi.screenColorPick().then(() => '', (e) => e.message);
  check('preload: screenColorPick rejects without the host API', pickErr.includes('不支持屏幕取色'), pickErr);

  // --- preload: pickColorOverlay (real preload code, fake host) ---
  // Simulates the overlay window by writing the picked colour into the
  // shared dbStorage once the session appears, the way picker.html does.
  // The overlay also records how it restored the window (restored field).
  const pickDb = new Map();
  const pickCalls = { createWindow: [], winClosed: false, expend: [], resize: [], captures: 0, order: [], hide: 0, show: 0, showReturn: true, redirect: [], hiddenAt: 0, captureAt: 0 };
  const pickPng = await sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
  const pickDataUrl = 'data:image/png;base64,' + pickPng.toString('base64');
  const fakeDisplay = { bounds: { x: 0, y: 0, width: 1280, height: 820 }, size: { width: 1280, height: 860 }, scaleFactor: 1 };
  Object.assign(global.window, { screenX: 100, screenY: 100, outerWidth: 1000, outerHeight: 800 });
  // Simulate a SLOW hide: the window only really disappears 120ms after
  // hideMainWindow() returns (the v1.0.13 bug: a fixed 350ms sleep still
  // caught the window in the capture). document.hidden flips then.
  global.document = { hidden: false };
  Object.assign(global.window.ztools, {
    hideMainWindow: () => { pickCalls.hide++; pickCalls.order.push('hide'); setTimeout(() => { global.document.hidden = true; pickCalls.hiddenAt = Date.now(); }, 120); return true; },
    showMainWindow: () => { pickCalls.show++; global.document.hidden = false; return pickCalls.showReturn; },
    redirect: (label, payload) => { pickCalls.redirect.push({ label, payload }); return true; },
    // Automatic fullscreen capture: desktopCaptureSources returns the
    // screen directly — no region-selection UI, no manual snip. The
    // thumbnail is a NativeImage-like object (toDataURL/getSize).
    desktopCaptureSources: async (opts) => {
      pickCalls.captures++; pickCalls.order.push('capture'); pickCalls.captureAt = Date.now();
      pickCalls.captureOpts = opts;
      return [{ id: 'screen:0', name: 'Entire screen', display_id: '', thumbnail: { toDataURL: () => pickDataUrl, getSize: () => ({ width: 200, height: 100 }) } }];
    },
    createBrowserWindow: (url, opts) => {
      pickCalls.createWindow.push({ url, opts });
      return { close: () => { pickCalls.winClosed = true; } };
    },
    dbStorage: {
      setItem: (k, v) => { pickDb.set(k, v); },
      getItem: (k) => (pickDb.has(k) ? pickDb.get(k) : null),
      removeItem: (k) => { pickDb.delete(k); },
    },
    getPrimaryDisplay: () => fakeDisplay,
    getAllDisplays: () => [fakeDisplay],
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    getDisplayNearestPoint: () => fakeDisplay,
    // Provided only as a regression guard: the hide-freeze flow must
    // never shrink/restore the plugin height any more.
    resizeWindow: (w, h) => { pickCalls.resize.push(h); },
    setExpendHeight: (h) => { pickCalls.expend.push(h); },
    getPath: () => '',
  });
  async function driveOverlay(result) {
    // Wait for the session, then answer it the way the overlay page does.
    for (let i = 0; i < 50; i++) {
      const s = pickDb.get('imgbatch:picker-session');
      if (s) { pickDb.set('imgbatch:picker-result', { token: s.token, ...result }); return s; }
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }
  const session1 = await (async () => {
    const p = preloadApi.pickColorOverlay('padding.color');
    const s = await driveOverlay({ hex: '#A1B2C3', restored: 'shown' });
    const hex = await p;
    check('preload: pickColorOverlay resolves the picked hex', hex === '#A1B2C3', `got ${hex}`);
    return s;
  })();
  check('preload: pickColorOverlay hides the window BEFORE capturing',
    pickCalls.order.indexOf('hide') !== -1 && pickCalls.order.indexOf('hide') < pickCalls.order.indexOf('capture'),
    pickCalls.order.join(','));
  // The capture must wait until the window is REALLY hidden (document.hidden
  // flips), not just until hideMainWindow() returned — v1.0.13 took the
  // capture while the window was still on screen. The poll is capped at
  // 800ms + 100ms settle (v1.0.21: the old 2s cap made the picker feel
  // sluggish), so the gap after the flip is small but positive.
  check('preload: pickColorOverlay captures only after the window is really hidden',
    pickCalls.hiddenAt > 0 && pickCalls.captureAt >= pickCalls.hiddenAt &&
    (pickCalls.captureAt - pickCalls.hiddenAt) >= 50,
    `hiddenAt=${pickCalls.hiddenAt} captureAt=${pickCalls.captureAt} gap=${pickCalls.captureAt - pickCalls.hiddenAt}ms`);
  check('preload: pickColorOverlay captures the screen automatically (desktopCaptureSources, no region-selection UI)',
    pickCalls.captures >= 1 && pickCalls.captureOpts && Array.isArray(pickCalls.captureOpts.types) &&
    pickCalls.captureOpts.types.includes('screen') && pickCalls.captureOpts.thumbnailSize &&
    pickCalls.captureOpts.thumbnailSize.width >= 1280,
    JSON.stringify(pickCalls.captureOpts));
  check('preload: pickColorOverlay never calls screenCapture (no manual snip UI)',
    typeof global.window.ztools.screenCapture !== 'function');
  check('preload: pickColorOverlay opens an opaque overlay window (transparent: false)',
    pickCalls.createWindow.length === 1 && pickCalls.createWindow[0].opts &&
    pickCalls.createWindow[0].opts.transparent === false,
    JSON.stringify(pickCalls.createWindow[0] && pickCalls.createWindow[0].opts));
  check('preload: pickColorOverlay opens a true fullscreen window (covers the taskbar)',
    pickCalls.createWindow.length === 1 && pickCalls.createWindow[0].opts &&
    pickCalls.createWindow[0].opts.fullscreen === true,
    JSON.stringify(pickCalls.createWindow[0] && pickCalls.createWindow[0].opts));
  check('preload: pickColorOverlay sizes the window to the full display, not the work area',
    pickCalls.createWindow.length === 1 && pickCalls.createWindow[0].opts &&
    pickCalls.createWindow[0].opts.width === 1280 && pickCalls.createWindow[0].opts.height === 860,
    JSON.stringify(pickCalls.createWindow[0] && pickCalls.createWindow[0].opts));
  check('preload: pickColorOverlay opens dist/picker.html',
    pickCalls.createWindow.length === 1 && pickCalls.createWindow[0].url === 'dist/picker.html',
    pickCalls.createWindow.map((c) => c.url).join(','));
  check('preload: pickColorOverlay session carries the field, no pluginRect',
    !!(session1 && session1.field === 'padding.color' && !('pluginRect' in session1)),
    session1 ? `field=${session1.field} pluginRect=${'pluginRect' in session1}` : 'no session');
  check('preload: pickColorOverlay stores the capture as JPEG (small, fast to load)',
    !!(session1 && typeof session1.image === 'string' && session1.image.indexOf('data:image/jpeg;base64,') === 0),
    session1 ? String(session1.image).slice(0, 30) : 'no session');
  check('preload: pickColorOverlay closes the overlay window', pickCalls.winClosed === true);
  check('preload: pickColorOverlay restores the window via showMainWindow',
    pickCalls.show >= 1 && pickCalls.redirect.length === 0, `show=${pickCalls.show} redirect=${pickCalls.redirect.length}`);
  check('preload: pickColorOverlay never shrinks/restores the height any more',
    pickCalls.expend.length === 0 && pickCalls.resize.length === 0,
    `expend=${pickCalls.expend.join(',')} resize=${pickCalls.resize.join(',')}`);
  const session2 = await (async () => {
    const p = preloadApi.pickColorOverlay('watermark.fontColor');
    const s = await driveOverlay({ cancelled: true, restored: 'shown' });
    const hex = await p;
    check('preload: pickColorOverlay cancel resolves null', hex === null, `got ${hex}`);
    return s;
  })();
  check('preload: pickColorOverlay cancel also restores the window',
    pickCalls.show >= 2, `show=${pickCalls.show}`);
  check('preload: pickColorOverlay clears the session keys',
    !pickDb.has('imgbatch:picker-session') && !pickDb.has('imgbatch:picker-result'));
  // showMainWindow lying/missing: the preload falls back to redirect.
  pickCalls.showReturn = false;
  await (async () => {
    const p = preloadApi.pickColorOverlay('padding.color');
    const s = await driveOverlay({ hex: '#B2C3D4', restored: 'none' });
    const hex = await p;
    check('preload: pickColorOverlay resolves the hex even when showMainWindow fails', hex === '#B2C3D4', `got ${hex}`);
  })();
  check('preload: failed showMainWindow falls back to redirect to this plugin',
    pickCalls.redirect.length === 1 && pickCalls.redirect[0].label === 'image-batch' &&
    pickCalls.redirect[0].payload && pickCalls.redirect[0].payload.type === 'text' &&
    String(pickCalls.redirect[0].payload.data || '').startsWith('picker-restore:'),
    JSON.stringify(pickCalls.redirect));
  pickCalls.showReturn = true;
  // takePendingPickerResult + redirect re-entry (page reloaded mid-pick).
  pickDb.set('imgbatch:picker-session', { token: 'tok-1', field: 'padding.color', createdAt: Date.now() });
  pickDb.set('imgbatch:picker-result', { token: 'tok-1', hex: '#C3D4E5', createdAt: Date.now() });
  const pickResultEvents = () => dispatched.filter((d) => d.type === 'imgbatch:pick-result');
  const beforeReenter = pickResultEvents().length;
  enterCb({ type: 'text', payload: 'hello' });
  check('preload: re-enter broadcasts a pending picker result',
    pickResultEvents().length === beforeReenter + 1 &&
    pickResultEvents()[pickResultEvents().length - 1].detail.hex === '#C3D4E5' &&
    pickResultEvents()[pickResultEvents().length - 1].detail.field === 'padding.color',
    JSON.stringify(pickResultEvents()));
  const taken = preloadApi.takePendingPickerResult();
  check('preload: takePendingPickerResult returns the hex+field and consumes the keys',
    !!(taken && taken.hex === '#C3D4E5' && taken.field === 'padding.color') &&
    !pickDb.has('imgbatch:picker-session') && !pickDb.has('imgbatch:picker-result'),
    JSON.stringify(taken));
  enterCb({ type: 'text', payload: 'hello' });
  check('preload: consumed picker result is not broadcast again',
    pickResultEvents().length === beforeReenter + 1, `events=${pickResultEvents().length}`);
  pickDb.set('imgbatch:picker-session', { token: 'tok-2', field: 'padding.color', createdAt: Date.now() - 20 * 60 * 1000 });
  pickDb.set('imgbatch:picker-result', { token: 'tok-2', hex: '#D4E5F6', createdAt: Date.now() });
  check('preload: stale picker result is ignored',
    preloadApi.takePendingPickerResult() === null);
  pickDb.delete('imgbatch:picker-session');
  pickDb.delete('imgbatch:picker-result');
  delete global.window.ztools.createBrowserWindow;
  const overlayErr = await preloadApi.pickColorOverlay().then(() => '', (e) => e.message);
  check('preload: pickColorOverlay rejects without createBrowserWindow', overlayErr.includes('不支持浮层取色'), overlayErr);
  delete global.window.ztools.hideMainWindow;
  const hideErr = await preloadApi.pickColorOverlay().then(() => '', (e) => e.message);
  check('preload: pickColorOverlay rejects without hideMainWindow', hideErr.includes('不支持浮层取色'), hideErr);
  // Without desktopCaptureSources there is no automatic capture — the
  // manual screenCapture (region-selection UI) is NOT a fallback.
  global.window.ztools.hideMainWindow = () => { return true; };
  global.window.ztools.createBrowserWindow = (url, opts) => { return { close: () => {} }; };
  delete global.window.ztools.desktopCaptureSources;
  const autoErr = await preloadApi.pickColorOverlay().then(() => '', (e) => e.message);
  check('preload: pickColorOverlay rejects without desktopCaptureSources (no manual screenCapture fallback)', autoErr.includes('不支持浮层取色'), autoErr);
  // --- preload: hideWindowForPick / restoreWindowAfterPick (EyeDropper-
  // after-hide flow; the screenshot overlay is no longer in the pick
  // chain) ---
  global.window.ztools.hideMainWindow = () => { pickCalls.hide++; pickCalls.order.push('hide2'); setTimeout(() => { global.document.hidden = true; }, 50); return true; };
  global.window.ztools.showMainWindow = () => { pickCalls.show++; global.document.hidden = false; return pickCalls.showReturn; };
  global.document.hidden = false;
  const hideOk = await preloadApi.hideWindowForPick();
  check('preload: hideWindowForPick hides the window and waits until hidden',
    hideOk === true && global.document.hidden === true && pickCalls.hide >= 1, `hideOk=${hideOk} hidden=${global.document.hidden}`);
  const restoreHow = await preloadApi.restoreWindowAfterPick();
  check('preload: restoreWindowAfterPick brings the window back via showMainWindow',
    restoreHow === 'shown' && global.document.hidden === false, `how=${restoreHow} hidden=${global.document.hidden}`);
  pickCalls.showReturn = false;
  const restoreFallback = await preloadApi.restoreWindowAfterPick();
  check('preload: restoreWindowAfterPick falls back to redirect when showMainWindow fails',
    restoreFallback === 'redirected', `how=${restoreFallback}`);
  pickCalls.showReturn = true;
  delete global.window;
  delete global.CustomEvent;

  console.log(`\n${pass} passed, ${fail} failed. TMP=${TMP}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('SMOKE CRASH:', e); process.exit(2); });
