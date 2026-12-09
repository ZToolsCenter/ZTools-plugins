'use strict';
/* Shared Playwright harness for the Vue frontend tests.
 * Serves src-ztools/dist over HTTP with a stubbed window.imgbatch
 * injected before the bundle, so the app mounts and runs exactly like
 * in the ZTools webview (minus the real Sharp backend).
 * The stub is driven by window.__stub flags/counters the tests can
 * read and write with page.evaluate.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');

const DIST = path.join(__dirname, '..', 'src-ztools', 'dist');

/** Minimal solid-colour PNG data URL (no sharp dependency). */
function makePngDataUrl(width, height, r, g, b) {
  return makePngDataUrlFn(width, height, () => [r, g, b]);
}

/** 200x100 four-quadrant PNG: TL red, TR green, BL blue, BR yellow.
 * Used to verify crop output CONTENT (not just dimensions) after rotate. */
function makeQuadrantPngDataUrl() {
  return makePngDataUrlFn(200, 100, (x, y) => {
    if (x < 100 && y < 50) return [255, 0, 0];
    if (x >= 100 && y < 50) return [0, 255, 0];
    if (x < 100) return [0, 0, 255];
    return [255, 255, 0];
  });
}

/** Minimal PNG data URL from a per-pixel colour function. */
function makePngDataUrlFn(width, height, pixelFn) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 3)] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * (1 + width * 3) + 1 + x * 3;
      const [r, g, b] = pixelFn(x, y);
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(td) : crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  // crc32 (zlib.crc32 does not exist in Node stdlib) — small table impl.
  function crc32(buf) {
    let table = crc32.table;
    if (!table) {
      table = crc32.table = new Int32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return 'data:image/png;base64,' + png.toString('base64');
}

const TEST_IMG = makePngDataUrl(200, 100, 0, 122, 139);
const TEST_IMG_2 = makePngDataUrl(200, 100, 200, 60, 60);

function stubScript() {
  return `<script>
window.__stub = { writeCalls: 0, replaceCalls: 0, imageDataUrlError: false, pickFilesResult: null, pickFolderResult: null, openPathCalls: [], cropSessionCalls: 0, cropWrites: [], runOps: [], pickOverlayMode: 'resolve', pickOverlayHex: '#123456', createWindowCalls: [], createWindowClosed: false, screenCaptureCalls: 0 };
var __IMG = ${JSON.stringify(TEST_IMG)};
var __QUAD = ${JSON.stringify(makeQuadrantPngDataUrl())};
// dbStorage shared across pages on this origin (localStorage-backed), so
// the plugin page and the picker overlay page can pass a session/result.
function __dbStorage() {
  return {
    setItem: function(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch(e){} },
    getItem: function(k){ try { var s = localStorage.getItem(k); return s == null ? null : JSON.parse(s); } catch(e){ return null; } },
    removeItem: function(k){ try { localStorage.removeItem(k); } catch(e){} },
  };
}
window.imgbatch = {
  getSettings: function(){ return {}; },
  setSettings: function(){},
  getLaunchFiles: function(){ return Promise.resolve([]); },
  defaultOutputRoot: function(){ return Promise.resolve('/tmp/dl'); },
  inspectFiles: function(paths){ return Promise.resolve({ items: paths.map(function(p){
    var name = p.split('/').pop();
    return { path: p, name: name, basename: name.replace(/\\.[^.]+$/, ''), ext: (p.split('.').pop() || 'png'), size: 123456, width: 800, height: 600, animated: false };
  }), errors: [] }); },
  thumbnail: function(){ return Promise.resolve(__IMG); },
  imageDataUrl: function(){ return window.__stub.imageDataUrlError ? Promise.reject(new Error('读图失败')) : Promise.resolve(__IMG); },
  pickFiles: function(){ return Promise.resolve(window.__stub.pickFilesResult); },
  pickFolder: function(){ return Promise.resolve(window.__stub.pickFolderResult !== undefined && window.__stub.pickFolderResult !== null ? window.__stub.pickFolderResult : null); },
  scanFolder: function(){ return Promise.resolve([]); },
  openPath: function(p){ window.__stub.openPathCalls.push(p); return Promise.resolve(true); },
  runOperation: function(op, items, params){ window.__stub.runOps.push({ op: op, params: params || {} }); return Promise.resolve({ results: items.map(function(i){ return { item: i, outputPath: '/tmp/dl/out_' + i.name, width: 800, height: 600, size: 90000 }; }), outputDir: '/tmp/dl' }); },
  runMerge: function(){ return Promise.resolve({ outputPath: '/tmp/dl/x.png', outputDir: '/tmp/dl' }); },
  previewOperation: function(){ return Promise.resolve({ dataUrl: __IMG, width: 800, height: 600, size: 90000 }); },
  screenColorPick: function(){ return Promise.resolve('#00ff00'); },
  // Overlay picker (stub): mode 'resolve' -> hex, 'cancel' -> null,
  // 'reject' -> unavailable (falls through to the EyeDropper).
  // Records the field id the ColorField passes (param path, e.g.
  // 'padding.color') so tests can assert the re-entry apply target.
  pickColorOverlay: function(field){
    window.__stub.pickOverlayField = field;
    var m = window.__stub.pickOverlayMode || 'resolve';
    if (m === 'reject') return Promise.reject(new Error('no overlay picker'));
    if (m === 'cancel') return Promise.resolve(null);
    return Promise.resolve(window.__stub.pickOverlayHex || '#123456');
  },
  // EyeDropper-after-hide support (stub): hide/restore the plugin window.
  // hideWindowForPick rejects when window.__stub.hideForPickMode is
  // 'reject' (simulating an unavailable host hide), so the chain falls
  // through to the in-window EyeDropper. Calls are recorded for asserts.
  hideWindowForPick: function(){ window.__stub.hideForPickCalls = (window.__stub.hideForPickCalls || 0) + 1; if (window.__stub.hideForPickMode === 'reject') return Promise.reject(new Error('no hide')); return Promise.resolve(true); },
  restoreWindowAfterPick: function(){ window.__stub.restoreAfterPickCalls = (window.__stub.restoreAfterPickCalls || 0) + 1; return Promise.resolve('shown'); },
  cancelRun: function(){},
  writeManualCrop: function(item, dataUrl, opts){ window.__stub.writeCalls++; window.__stub.cropWrites.push({ item: item, dataUrl: dataUrl, sessionDir: opts && opts.sessionDir }); return Promise.resolve({ outputPath: '/tmp/dl/crop-session/' + item.name, size: 1234 }); },
  beginManualCropSession: function(){ window.__stub.cropSessionCalls++; return Promise.resolve({ outputDir: '/tmp/dl/crop-session' }); },
  replaceOriginals: function(pairs){ window.__stub.replaceCalls++; return Promise.resolve({ results: pairs.map(function(){ return { ok: true }; }), okCount: pairs.length, failCount: 0 }); },
};
window.ztools = {
  getPath: function(kind){ return kind === 'pictures' ? '/tmp/pictures' : kind === 'desktop' ? '/tmp/desktop' : kind === 'downloads' ? '/tmp/dl' : ''; },
  dbStorage: __dbStorage(),
  createBrowserWindow: function(url, opts){ window.__stub.createWindowCalls.push({ url: url, opts: opts }); return { close: function(){ window.__stub.createWindowClosed = true; } }; },
  screenCapture: function(cb){ window.__stub.screenCaptureCalls++; cb(__QUAD); },
  getPrimaryDisplay: function(){ return { bounds: { x: 0, y: 0, width: 1280, height: 860 }, size: { width: 1280, height: 860 }, scaleFactor: 1 }; },
  getAllDisplays: function(){ return [{ bounds: { x: 0, y: 0, width: 1280, height: 860 }, size: { width: 1280, height: 860 }, scaleFactor: 1 }]; },
  getCursorScreenPoint: function(){ return { x: 100, y: 100 }; },
  getDisplayNearestPoint: function(){ return { bounds: { x: 0, y: 0, width: 1280, height: 860 }, size: { width: 1280, height: 860 }, scaleFactor: 1 }; },
  resizeWindow: function(){}, setExpendHeight: function(){},
};
</script>`;
}

/** Minimal window.ztools for the picker overlay page (dist/picker.html):
 * localStorage-backed dbStorage (shared with the plugin page on this
 * origin) plus the display APIs and the restore APIs the overlay uses.
 * Restore calls are recorded on window.__pickerStub for assertions. */
function pickerStubScript() {
  return `<script>
window.__pickerStub = { showMainWindowCalls: 0, redirectCalls: [], hideMainWindowCalls: 0 };
window.ztools = {
  dbStorage: {
    setItem: function(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch(e){} },
    getItem: function(k){ try { var s = localStorage.getItem(k); return s == null ? null : JSON.parse(s); } catch(e){ return null; } },
    removeItem: function(k){ try { localStorage.removeItem(k); } catch(e){} },
  },
  getPrimaryDisplay: function(){ return { bounds: { x: 0, y: 0, width: 1280, height: 860 }, size: { width: 1280, height: 860 }, scaleFactor: 1 }; },
  getAllDisplays: function(){ return [{ bounds: { x: 0, y: 0, width: 1280, height: 860 }, size: { width: 1280, height: 860 }, scaleFactor: 1 }]; },
  sendToParent: function(){},
  hideMainWindow: function(){ window.__pickerStub.hideMainWindowCalls++; return true; },
  showMainWindow: function(){ window.__pickerStub.showMainWindowCalls++; return true; },
  redirect: function(label, payload){ window.__pickerStub.redirectCalls.push({ label: label, payload: payload }); return true; },
};
</script>`;
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

/** Start the stub server. Returns { url, close }. */
function startStubServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split('?')[0]);
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const file = path.join(DIST, rel);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end('not found'); return;
    }
    let body = fs.readFileSync(file);
    if (rel === 'index.html') {
      const html = body.toString('utf8');
      body = Buffer.from(html.replace('<script type="module"', stubScript() + '<script type="module"'));
    } else if (rel === 'picker.html') {
      const html = body.toString('utf8');
      body = Buffer.from(html.replace('<script>', pickerStubScript() + '<script>'));
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}/index.html`, close: () => server.close() });
    });
  });
}

async function newPage(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForSelector('#navList li', { timeout: 10000 });
  return { page, errors };
}

/** Simulate a document-level drop of files with .path (like the old jsdom tests). */
async function dropFiles(page, paths) {
  await page.evaluate((ps) => {
    const ev = new Event('drop', { bubbles: true, cancelable: true });
    ev.dataTransfer = { files: ps.map((p) => ({ path: p })) };
    document.dispatchEvent(ev);
  }, paths);
  await page.waitForTimeout(400);
}

module.exports = { startStubServer, newPage, dropFiles, TEST_IMG, TEST_IMG_2, makeQuadrantPngDataUrl };
