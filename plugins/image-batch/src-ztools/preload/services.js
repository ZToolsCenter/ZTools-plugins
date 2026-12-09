'use strict';
/**
 * preload.js — plugin entry for the ZTools webview+preload system.
 *
 * Responsibilities only:
 *   1. Put the bundled `runtime-packages/` on the module search path so
 *      `require('sharp')` / `require('pdf-lib')` / `require('gifenc')`
 *      resolve to the vendored copies (offline, no host-provided engine).
 *   2. Build the service (lib/service.js) and expose its API to the
 *      frontend as `window.imgbatch`.
 *   3. Provide file dialogs / shell helpers via Electron when available.
 *
 * All image work lives in lib/*.js — this file stays small on purpose.
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

function initRuntimePackagePaths() {
  const runtimePackagesPath = path.join(__dirname, '..', 'runtime-packages');
  if (!fs.existsSync(runtimePackagesPath)) return;
  const entries = String(process.env.NODE_PATH || '').split(path.delimiter).map((e) => e.trim()).filter(Boolean);
  if (!entries.includes(runtimePackagesPath)) {
    entries.unshift(runtimePackagesPath);
    process.env.NODE_PATH = entries.join(path.delimiter);
    Module._initPaths();
  }
}
initRuntimePackagePaths();

const { createService } = require('./lib/service');

let sharpLib = null;
function getSharp() {
  if (sharpLib) return sharpLib;
  try {
    sharpLib = require('sharp');
    return sharpLib;
  } catch (e) {
    return null;
  }
}

// Settings persist in the plugin's own data dir next to the plugin folder
// (falls back to in-memory when the folder is not writable).
const SETTINGS_FILE = path.join(__dirname, 'settings.json');
function loadSettings() {
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return { outputDir: '', performanceMode: 'balanced', ...parsed };
  } catch {
    return { outputDir: '', performanceMode: 'balanced' };
  }
}
function saveSettings(s) {
  try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2), 'utf8'); } catch { /* ignore */ }
}

const settings = loadSettings();
const service = createService(getSharp, settings);
const origSetSettings = service.setSettings;
service.setSettings = (next) => {
  origSetSettings(next);
  saveSettings(service.getSettings());
};

// ---- Electron / host dialogs (best effort; the frontend has <input> fallbacks)
// The host injects `window.ztools` (showOpenDialog/showSaveDialog/getPath).
// Prefer it; fall back to Electron's remote dialog; the frontend <input>
// fallback covers the rest.
let electron = null;
try { electron = require('electron'); } catch { electron = null; }

function getDialog() {
  if (!electron) return null;
  if (electron.remote && electron.remote.dialog) return electron.remote.dialog;
  if (electron.dialog) return electron.dialog;
  return null;
}

const IMAGE_FILTERS = [
  { name: '图片', extensions: ['jpg', 'jpeg', 'png', 'svg', 'webp', 'tiff', 'tif', 'avif', 'heic', 'heif', 'bmp', 'gif', 'ico'] },
  { name: '所有文件', extensions: ['*'] },
];

/** Normalise the many shapes a host dialog can return to a string array. */
function dialogPaths(res) {
  if (!res) return null;
  if (Array.isArray(res)) return res;
  if (Array.isArray(res.filePaths)) return res.canceled ? null : res.filePaths;
  if (typeof res === 'string') return [res];
  return null;
}

async function pickFiles() {
  if (window.ztools && typeof window.ztools.showOpenDialog === 'function') {
    try {
      const res = await window.ztools.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: IMAGE_FILTERS });
      const paths = dialogPaths(res);
      if (paths) return paths;
    } catch { /* fall through */ }
  }
  const dialog = getDialog();
  if (!dialog) return null;
  const res = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: IMAGE_FILTERS });
  return dialogPaths(res) || [];
}

async function pickFolder() {
  if (window.ztools && typeof window.ztools.showOpenDialog === 'function') {
    try {
      const res = await window.ztools.showOpenDialog({ properties: ['openDirectory'] });
      const paths = dialogPaths(res);
      if (paths && paths[0]) return paths[0];
    } catch { /* fall through */ }
  }
  const dialog = getDialog();
  if (!dialog) return null;
  const res = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  const paths = dialogPaths(res);
  return paths && paths[0] ? paths[0] : null;
}

// ---- Host screen colour picking ------------------------------------------
// window.ztools.screenColorPick is the host's native picker. Unlike the
// Chromium EyeDropper (clipped to the plugin window in Electron) it can
// sample anywhere on screen, and unlike Electron's desktopCapturer it is
// available in the plugin webview (electron.screen is main-process only
// and undefined here, which is why a desktopCapturer-only attempt failed
// silently). Callback API wrapped as a Promise; resolves null when the
// user cancels (callback never fires / no colour), rejects only when the
// host API is missing.
function screenColorPick() {
  return new Promise((resolve, reject) => {
    try {
      const z = (typeof window !== 'undefined') ? window.ztools : null;
      if (!z || typeof z.screenColorPick !== 'function') {
        reject(new Error('当前环境不支持屏幕取色'));
        return;
      }
      z.screenColorPick((color) => {
        if (color && typeof color.hex === 'string' && color.hex) resolve(color.hex);
        else resolve(null);
      });
    } catch (e) {
      reject(e);
    }
  });
}

async function openPath(target) {
  if (electron && electron.shell && electron.shell.openPath) {
    await electron.shell.openPath(target);
    return true;
  }
  return false;
}

// ---- Overlay screen colour picker -----------------------------------------
// Works OUTSIDE the plugin window, without the host's screenColorPick
// (missing in the user's ZTools). The uTools way: HIDE the plugin window,
// then FREEZE the screen — the overlay shows a fresh screenshot as a
// frozen fullscreen image on the topmost layer, so the live screen cannot
// change under the picker and the plugin is never in the capture (v1.0.12
// only shrank the window to a strip and masked its rect, which still left
// the window in the capture when the shrink did not take effect).
//
// Flow (uses only host APIs listed as implemented, except showMainWindow
// which is declared in the .d.ts but not in API_STATUS.md — treat it as
// unconfirmed and always have the redirect fallback):
//   1. hideMainWindow() — the plugin window is GONE from the screen.
//      (NOT outPlugin(): it has no API to bring the window back.)
//   2. fresh host screenCapture — contains no plugin window at all.
//   3. create a fullscreen frameless always-on-top overlay window
//      (createBrowserWindow, dist/picker.html) showing the capture as a
//      FROZEN image with a magnifier; click picks, Esc/right-click cancels.
//   4. the overlay writes the picked hex to the shared dbStorage (the
//      reliable channel; sendToParent is a best-effort extra) and, BEFORE
//      it closes, brings the plugin window back (showMainWindow, else
//      redirect to this plugin so re-entering restores it); the plugin
//      polls for the result, closes the overlay, and restores the window
//      itself as well. A cancel restores the window the same way (no
//      colour change). The plugin is never left hidden with no return path.
//   5. if the page reloaded while hidden (the original promise is gone),
//      the plugin applies a picked colour from dbStorage on re-enter
//      (takePendingPickerResult / the imgbatch:pick-result event).
// Rejects when the overlay cannot be launched (caller falls through to
// the EyeDropper); resolves null when the user cancels.
const PICKER_SESSION_KEY = 'imgbatch:picker-session';
const PICKER_RESULT_KEY = 'imgbatch:picker-result';
const PICKER_CHANNEL = 'imgbatch:pick-color';
const PICKER_RESTORE_PREFIX = 'picker-restore:';
// A pending picker result older than this is stale and must not be applied.
const PICKER_FRESH_MS = 10 * 60 * 1000;
// Token of the pick currently running in this preload instance (null when
// none). Lets the re-entry check tell a live pick (the poller resolves it)
// from a pick whose promise died with a page reload.
let activePickToken = null;

function pickerDb() {
  try {
    const z = (typeof window !== 'undefined') ? window.ztools : null;
    return (z && z.dbStorage) || null;
  } catch { return null; }
}
function readPickerDb(key) {
  try { const d = pickerDb(); return d ? d.getItem(key) : null; } catch { return null; }
}
function removePickerDb(key) {
  try { const d = pickerDb(); if (d) d.removeItem(key); } catch {}
}

// A pending picker result (hex + the field that started the pick) that no
// live pick in this preload instance is waiting for. Peeks only — the
// caller decides whether to consume it.
function peekPendingPickerResult() {
  const result = readPickerDb(PICKER_RESULT_KEY);
  const session = readPickerDb(PICKER_SESSION_KEY);
  if (!result || typeof result.hex !== 'string' || !result.hex) return null;
  if (!session || result.token !== session.token) return null;
  if (session.createdAt && Date.now() - session.createdAt > PICKER_FRESH_MS) return null;
  if (activePickToken && result.token === activePickToken) return null;
  return { hex: result.hex, field: session.field || '' };
}
// Read + consume a pending picker result (see peekPendingPickerResult).
// Used by the frontend on init, in case the re-entry event fired before
// its listener was attached.
function takePendingPickerResult() {
  const pending = peekPendingPickerResult();
  if (!pending) return null;
  removePickerDb(PICKER_RESULT_KEY);
  removePickerDb(PICKER_SESSION_KEY);
  return pending;
}

// Bring the plugin window back after the overlay closes. showMainWindow
// is unconfirmed (in the .d.ts, not in API_STATUS.md), so a lying or
// missing implementation falls through to redirecting to this plugin —
// re-entering shows the window. Returns 'shown' | 'redirected' | 'none'.
async function restoreWindow(token) {
  const z = (typeof window !== 'undefined') ? window.ztools : null;
  if (z && typeof z.showMainWindow === 'function') {
    let ok = false;
    try { ok = z.showMainWindow(); } catch {}
    if (ok) {
      await sleep(400);
      // If the page still reports hidden, the call lied — fall through.
      try {
        if (typeof document === 'undefined' || !document.hidden) return 'shown';
      } catch { return 'shown'; }
    }
  }
  try {
    if (z && typeof z.redirect === 'function') {
      z.redirect('image-batch', { type: 'text', data: PICKER_RESTORE_PREFIX + token });
      await sleep(500);
      return 'redirected';
    }
  } catch {}
  return 'none';
}

function parsePngSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function virtualDisplayBounds(displays) {
  if (!Array.isArray(displays) || !displays.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  displays.forEach((d) => {
    const b = d.bounds || { x: 0, y: 0, width: d.size.width, height: d.size.height };
    minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width); maxY = Math.max(maxY, b.y + b.height);
  });
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Wait until the plugin window is actually hidden before capturing.
// A fixed sleep is not enough: hideMainWindow() returns while the window
// is still fading out / the compositor still shows it, so a capture taken
// 350ms later still contains the window (user report on v1.0.13: the
// picker returned the plugin's own colour at the window's old position).
// document.hidden turns true once the page is really not visible; poll it
// briefly, then let the compositor settle. NOTE: in this host
// document.hidden may never flip (v1.0.18 logs: still false after the
// hide returned), so the poll is capped SHORT — the user asked (v1.0.22)
// to stop polishing and just make the click-to-pick faster, and waiting
// out a cap that never fires is the single biggest delay in the flow.
// When there is no document (Node test env), fall back to a fixed 300ms.
async function waitForWindowHidden() {
  try {
    if (typeof document !== 'undefined' && document && typeof document.hidden === 'boolean') {
      const deadline = Date.now() + 300;
      while (!document.hidden && Date.now() < deadline) {
        await sleep(50);
      }
      await sleep(50);
      return;
    }
  } catch { /* fall through to the fixed wait */ }
  await sleep(300);
}

// ---- Automatic fullscreen capture (no region-selection UI) -------------
// The host's screenCapture() shows a region-selection box and waits for
// the user to snip a region first — the user explicitly does not want
// that. desktopCaptureSources() returns the screen(s) directly, no UI,
// so the pick is: click 屏幕取色 -> window hides -> fullscreen capture
// -> frozen overlay, with no manual step in between.
// The thumbnail may be a NativeImage-like object (toDataURL/getSize),
// a data-URL string, or a raw base64 string; normalise all of them.
function normaliseCaptureSources(sources) {
  const list = Array.isArray(sources) ? sources : (sources ? [sources] : []);
  const out = [];
  for (const s of list) {
    if (!s) continue;
    let dataUrl = null;
    let width = 0, height = 0;
    const thumb = s.thumbnail;
    try {
      if (thumb) {
        if (typeof thumb === 'string') {
          dataUrl = thumb.startsWith('data:') ? thumb : 'data:image/png;base64,' + thumb;
        } else if (typeof thumb.toDataURL === 'function') {
          dataUrl = thumb.toDataURL();
          if (typeof thumb.getSize === 'function') {
            const sz = thumb.getSize();
            if (sz) { width = sz.width || 0; height = sz.height || 0; }
          }
        } else if (typeof thumb.toPNG === 'function') {
          const buf = thumb.toPNG();
          if (buf && buf.length) dataUrl = 'data:image/png;base64,' + Buffer.from(buf).toString('base64');
        }
      }
    } catch { /* try the next source */ }
    if (!dataUrl) continue;
    if (!width || !height) {
      const parsed = parsePngSize(Buffer.from((dataUrl.split(',')[1] || ''), 'base64'));
      if (parsed) { width = parsed.width; height = parsed.height; }
    }
    out.push({ id: s.id || '', name: s.name || '', displayId: s.display_id || '', width, height, dataUrl });
  }
  return out;
}

/** Capture the primary display (or the whole virtual screen) without
 * showing any region-selection UI. Returns { dataUrl, width, height }.
 * Throws when the host cannot provide a screen capture. */
async function captureScreenAuto(z) {
  if (!z || typeof z.desktopCaptureSources !== 'function') {
    throw new Error('当前环境不支持自动全屏截图');
  }
  // Ask for a thumbnail at the display's DIP size, not physical pixels:
  // the overlay window is DIP-sized and the magnifier samples per-DIP
  // colours, so physical pixels only multiply the capture / convert /
  // store cost (a 1.5x screen: 2.25x the pixels) without changing what
  // colour a screen position reports. The user asked (v1.0.22) for speed
  // over pixel count; DIP resolution is what the picker actually needs.
  let thumbW = 2560, thumbH = 1600;
  try {
    const displays = typeof z.getAllDisplays === 'function' ? z.getAllDisplays() : [];
    if (displays && displays.length) {
      const vb = virtualDisplayBounds(displays);
      if (vb) { thumbW = Math.round(vb.width); thumbH = Math.round(vb.height); }
    } else if (typeof z.getPrimaryDisplay === 'function') {
      const p = z.getPrimaryDisplay();
      if (p && p.size) { thumbW = Math.round(p.size.width); thumbH = Math.round(p.size.height); }
    }
  } catch { /* fall back to the default size */ }
  thumbW = Math.max(640, Math.min(3840, thumbW));
  thumbH = Math.max(360, Math.min(2160, thumbH));
  const raw = await z.desktopCaptureSources({ types: ['screen'], thumbnailSize: { width: thumbW, height: thumbH } });
  const sources = normaliseCaptureSources(raw).filter((s) => s.dataUrl);
  if (!sources.length) throw new Error('自动截图失败：未返回屏幕画面');
  // Prefer the primary display's source when the host names it; else the
  // first (and usually only) screen source.
  let primary = null;
  try { primary = typeof z.getPrimaryDisplay === 'function' ? z.getPrimaryDisplay() : null; } catch {}
  let chosen = sources[0];
  if (primary) {
    const byId = sources.find((s) => s.displayId && primary.id && String(s.displayId) === String(primary.id));
    if (byId) chosen = byId;
    else if (sources.length > 1) {
      const bySize = sources.find((s) => s.width === Math.round(primary.size.width) && s.height === Math.round(primary.size.height));
      if (bySize) chosen = bySize;
    }
  }
  return { dataUrl: chosen.dataUrl, width: chosen.width, height: chosen.height };
}

async function pickColorOverlay(field) {
  const z = (typeof window !== 'undefined') ? window.ztools : null;
  if (!z || typeof z.hideMainWindow !== 'function' ||
      typeof z.desktopCaptureSources !== 'function' ||
      typeof z.createBrowserWindow !== 'function' || !z.dbStorage) {
    throw new Error('当前环境不支持浮层取色');
  }
  const token = 'pick-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  activePickToken = token;

  // 1. Hide the plugin window, then wait until it is actually gone from
  // the screen before the capture is taken. A fixed sleep is not enough
  // (v1.0.13: 350ms still caught the window in the capture). If hiding
  // fails, abort — a capture with the window in it is worse than no
  // overlay at all.
  try {
    z.hideMainWindow();
  } catch (e) {
    activePickToken = null;
    throw new Error('无法隐藏插件窗口');
  }
  await waitForWindowHidden();

  // 2. Fresh automatic fullscreen capture (10s timeout — a host call
  // that never resolves must not hang the picker). No region-selection
  // UI: desktopCaptureSources returns the screen directly, so clicking
  // 屏幕取色 captures the whole screen at once. The capture contains
  // no plugin window.
  let rawBase64;
  let autoSize = null;
  try {
    const cap = await Promise.race([
      captureScreenAuto(z),
      new Promise((_, reject) => setTimeout(() => reject(new Error('截图超时')), 10000)),
    ]);
    rawBase64 = cap.dataUrl;
    autoSize = (cap.width && cap.height) ? { width: cap.width, height: cap.height } : null;
  } catch (e) {
    await restoreWindow(token);
    activePickToken = null;
    throw e;
  }

  // Normalise to a small JPEG data URL. The capture comes back as PNG,
  // and a 4K desktop PNG is several MB as base64 — writing that to
  // dbStorage is slow and the overlay may fail to load it at all, which
  // is exactly the v1.0.21 regression: the overlay opened black. JPEG
  // quality 92 keeps colours accurate to ~1 RGB step (fine for picking)
  // at a fraction of the size. Resolution is only reduced beyond 4K, so
  // a 4K screen still gets a 4K capture (user report on v1.0.20: a 4K
  // screen showed a 1920x1080 capture — the old 1920 cap is gone).
  let dataUrl = rawBase64.startsWith('data:') ? rawBase64 : 'data:image/png;base64,' + rawBase64;
  let imgSize = autoSize;
  try {
    let buf = Buffer.from(dataUrl.split(',')[1] || '', 'base64');
    const sharp = getSharp();
    if (sharp && buf.length) {
      const meta = await sharp(buf).metadata();
      if (meta && meta.width) {
        imgSize = { width: meta.width, height: meta.height };
        let pipeline = sharp(buf);
        if (meta.width > 3840) {
          pipeline = pipeline.resize({ width: 3840, withoutEnlargement: true });
        }
        const out = await pipeline.jpeg({ quality: 92 }).toBuffer();
        const meta2 = await sharp(out).metadata();
        buf = out;
        imgSize = { width: meta2.width, height: meta2.height };
        dataUrl = 'data:image/jpeg;base64,' + out.toString('base64');
        console.log('[imgbatch pick] capture converted to JPEG:', imgSize.width + 'x' + imgSize.height, 'bytes=' + out.length);
      }
    }
    if (!imgSize) imgSize = parsePngSize(buf);
  } catch (e) { console.log('[imgbatch pick] capture JPEG conversion failed, keeping PNG:', e && e.message); /* keep the original image */ }

  // Which screen area the capture covers, and which display the overlay
  // opens on (the cursor's display when the capture is the virtual screen).
  let primary = null;
  let displays = [];
  try { primary = typeof z.getPrimaryDisplay === 'function' ? z.getPrimaryDisplay() : null; } catch {}
  try { displays = typeof z.getAllDisplays === 'function' ? z.getAllDisplays() : []; } catch {}
  if (!primary && displays.length) primary = displays[0];
  let frame = primary && primary.bounds ? primary.bounds : { x: 0, y: 0, width: 1280, height: 860 };
  let target = primary;
  if (primary && imgSize) {
    const sf = primary.scaleFactor || 1;
    const approx = (a, b, tol) => Math.abs(a - b) <= tol;
    // The capture is now requested at DIP size (v1.0.23, speed), but the
    // host may still return physical pixels — match either.
    const pDip = { w: primary.size.width, h: primary.size.height };
    const pPhys = { w: primary.size.width * sf, h: primary.size.height * sf };
    const vb = virtualDisplayBounds(displays);
    if ((approx(imgSize.width, pDip.w, 4) && approx(imgSize.height, pDip.h, 4)) ||
        (approx(imgSize.width, pPhys.w, 4) && approx(imgSize.height, pPhys.h, 4))) {
      frame = primary.bounds;
      target = primary;
    } else if (vb) {
      const vDip = { w: vb.width, h: vb.height };
      const vPhys = { w: vb.width * sf, h: vb.height * sf };
      if ((approx(imgSize.width, vDip.w, 8) && approx(imgSize.height, vDip.h, 8)) ||
          (approx(imgSize.width, vPhys.w, 8) && approx(imgSize.height, vPhys.h, 8))) {
        frame = vb;
        try {
          if (typeof z.getCursorScreenPoint === 'function' && typeof z.getDisplayNearestPoint === 'function') {
            const d = z.getDisplayNearestPoint(z.getCursorScreenPoint());
            if (d) target = d;
          }
        } catch { target = primary; }
      }
    }
  }
  const targetBounds = (target && target.bounds) || frame;
  // Window rect: use the display's full size, not bounds — in this host
  // bounds may be the work area (taskbar excluded), which is exactly why
  // the v1.0.20 overlay still left the Windows taskbar visible below it
  // even with fullscreen: true. The origin still comes from bounds so a
  // multi-display overlay opens on the right screen.
  const winW = (target && target.size && target.size.width) || targetBounds.width;
  const winH = (target && target.size && target.size.height) || targetBounds.height;
  const winX = (typeof targetBounds.x === 'number') ? targetBounds.x : 0;
  const winY = (typeof targetBounds.y === 'number') ? targetBounds.y : 0;

  // Write the session (no pluginRect any more — the window is hidden, so
  // there is nothing to mask), then open the overlay on the target display.
  const session = { token, field: field || '', image: dataUrl, frame, target: targetBounds, primary, displays, createdAt: Date.now() };
  try { z.dbStorage.setItem(PICKER_SESSION_KEY, session); } catch (e) {
    await restoreWindow(token);
    activePickToken = null;
    throw new Error('无法写入取色会话');
  }
  let win = null;
  try {
    win = z.createBrowserWindow('dist/picker.html', {
      width: winW, height: winH,
      x: winX, y: winY,
      frame: false, resizable: false, minimizable: false, maximizable: false,
      // True fullscreen: a frameless window sized to the display bounds
      // still leaves the Windows taskbar visible below it (the user sees
      // "two taskbars" — the overlay's bottom bar plus the system one).
      // fullscreen covers the taskbar as well.
      fullscreen: true, fullscreenable: true,
      skipTaskbar: true, alwaysOnTop: true, alwayOnTop: true,
      show: true, center: false,
      // Explicitly opaque: the overlay must show the FROZEN capture, not
      // let the live screen show through (v1.0.13 user report: the screen
      // behind was visibly moving while picking).
      transparent: false,
      backgroundColor: '#000000',
      webPreferences: { zoomFactor: 1 },
    });
  } catch (e) {
    try { z.dbStorage.removeItem(PICKER_SESSION_KEY); } catch {}
    await restoreWindow(token);
    activePickToken = null;
    throw e;
  }

  // Wait for the overlay's result (dbStorage polling is the reliable
  // channel; ipcRenderer is a best-effort second path when available).
  // If the overlay window disappears without writing a result (crash /
  // closed from outside), treat it as a cancel instead of waiting out
  // the full 120s with the plugin hidden.
  const result = await new Promise((resolve) => {
    let settled = false;
    const finish = (res) => { if (!settled) { settled = true; resolve(res); } };
    let ipcListener = null;
    try {
      const ipc = electron && electron.ipcRenderer;
      if (ipc && typeof ipc.on === 'function') {
        ipcListener = (event, payload) => {
          if (payload && payload.token === token) finish(payload);
        };
        ipc.on(PICKER_CHANNEL, ipcListener);
      }
    } catch { /* polling below still works */ }
    const deadline = Date.now() + 120000;
    const timer = setInterval(() => {
      let res = null;
      try { res = z.dbStorage.getItem(PICKER_RESULT_KEY); } catch {}
      if (res && res.token === token) {
        clearInterval(timer);
        if (ipcListener) { try { electron.ipcRenderer.off(PICKER_CHANNEL, ipcListener); } catch {} }
        finish(res);
      } else if (Date.now() > deadline) {
        clearInterval(timer);
        if (ipcListener) { try { electron.ipcRenderer.off(PICKER_CHANNEL, ipcListener); } catch {} }
        finish({ token, cancelled: true, timeout: true });
      } else {
        try {
          if (win && (win.closed === true || (typeof win.isDestroyed === 'function' && win.isDestroyed()))) {
            clearInterval(timer);
            if (ipcListener) { try { electron.ipcRenderer.off(PICKER_CHANNEL, ipcListener); } catch {} }
            finish({ token, cancelled: true, overlayGone: true });
          }
        } catch {}
      }
    }, 150);
  });

  // Clean up: close the overlay, clear the session keys, bring the
  // plugin window back. The overlay already tried to restore itself (its
  // result carries `restored`); only take the redirect path when it did not.
  try { if (win && typeof win.close === 'function') win.close(); } catch {}
  try { z.dbStorage.removeItem(PICKER_SESSION_KEY); } catch {}
  try { z.dbStorage.removeItem(PICKER_RESULT_KEY); } catch {}
  if (result && (result.restored === 'redirected' || result.restored === 'shown')) {
    try { if (typeof z.showMainWindow === 'function') z.showMainWindow(); } catch {}
  } else {
    await restoreWindow(token);
  }
  activePickToken = null;
  if (result && typeof result.hex === 'string' && result.hex) return result.hex;
  return null;
}


// ---- Launch files ---------------------------------------------------------
// The host delivers the entry payload via `window.ztools.onPluginEnter`.
// For `files` entries the payload is the list of paths (or objects with a
// `path` field); for `img` entries it is a single image path / data URL.
// We stash them here so the frontend can pick them up on start.
let launchFiles = [];
function normaliseLaunchPayload(payload) {
  if (!payload) return [];
  if (typeof payload === 'string') return [payload];
  if (Array.isArray(payload)) return payload.flatMap((p) => normaliseLaunchPayload(p));
  if (typeof payload === 'object') {
    if (typeof payload.path === 'string') return [payload.path];
    if (Array.isArray(payload.filePaths)) return payload.filePaths.filter((p) => typeof p === 'string');
    if (Array.isArray(payload.files)) return payload.files.flatMap((p) => normaliseLaunchPayload(p));
    // redirect-style { type, data } and other nested wrappers
    if ('data' in payload) return normaliseLaunchPayload(payload.data);
  }
  return [];
}
try {
  if (window.ztools && typeof window.ztools.onPluginEnter === 'function') {
    window.ztools.onPluginEnter(({ type, payload } = {}) => {
      if (type === 'files' || type === 'img' || type === 'file') {
        launchFiles = normaliseLaunchPayload(payload);
        // The frontend only reads launch files once at startup; entries
        // that arrive while the plugin is already open (e.g. files picked
        // in the super panel) must reach it live, so broadcast them.
        try {
          if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('imgbatch:enter', { detail: [...launchFiles] }));
          }
        } catch { /* event dispatch unavailable */ }
      }
      // A colour picked in the overlay can arrive via a redirect re-entry:
      // the overlay wrote the result to dbStorage and redirected back here
      // to show the window again. If no live pick in this instance is
      // waiting for it (the page reloaded and the promise is gone),
      // broadcast it so the frontend can apply it to the field that
      // started the pick. (peek only — the frontend consumes it.)
      try {
        const pending = peekPendingPickerResult();
        if (pending && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('imgbatch:pick-result', { detail: pending }));
        }
      } catch { /* no pending picker result */ }
    });
  }
} catch { /* host API unavailable; UI file picking still works */ }

async function getLaunchFiles() {
  if (launchFiles.length) return [...launchFiles];
  return [];
}

// NOTE: no eager Downloads resolution here. lib/output.js defaultOutputRoot()
// already prefers the host's Downloads path (window.ztools.getPath) when
// available, so settings.outputDir stays '' (= default) and the stored
// output-root kind in the frontend is not disturbed. An earlier version
// wrote the host path into settings.outputDir at init, which made the
// settings dialog read the kind back as 'custom' even for Downloads.

// ---- EyeDropper-after-hide support -------------------------------------
// The fullscreen screenshot-overlay picker (pickColorOverlay) kept
// failing in the real client (v1.0.12–v1.0.15): stale capture with the
// window in it, blank canvas sampling #000000, live screen showing
// through. The pick chain now uses the Chromium EyeDropper after hiding
// the plugin window instead — it samples the LIVE screen directly, so
// there is no screenshot, no canvas and no coordinate mapping to break.
// The frontend opens the EyeDropper synchronously (user activation),
// then hides the window while the picker is already open, and restores
// it once the picker resolves. These two bridge methods are the
// hide/restore halves of that flow.
async function hideWindowForPick() {
  const z = (typeof window !== 'undefined') ? window.ztools : null;
  if (!z || typeof z.hideMainWindow !== 'function') throw new Error('当前环境不支持隐藏窗口');
  try { z.hideMainWindow(); } catch (e) { throw new Error('无法隐藏插件窗口'); }
  await waitForWindowHidden();
  try { console.log('[imgbatch pick] hideWindowForPick: window hidden, document.hidden =', (typeof document !== 'undefined') ? document.hidden : 'n/a'); } catch { /* no console */ }
  return true;
}
async function restoreWindowAfterPick() {
  const token = 'pick-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const how = await restoreWindow(token);
  try { console.log('[imgbatch pick] restoreWindowAfterPick:', how); } catch { /* no console */ }
  return how;
}

// ---- Drag & drop path resolution ------------------------------------------
// Why this lives in the preload, not the frontend: the frontend's drop
// handler reads `file.path`, but this webview does not populate it, so every
// drag (file or folder) ended with "拖入的文件无法读取路径" (user report
// 2026-12-09; files under D:\Pictures\测试用). The sanctioned Electron API
// is `webUtils.getPathForFile(file)`, but a File passed from the renderer to
// the preload is structured-cloned and loses its path, so the drop must be
// handled HERE, where the File objects are originals. The preload listens in
// the capture phase, resolves real paths, and hands them to the frontend via
// a `imgbatch:drop-paths` CustomEvent; the frontend's own drop handler is
// then only a fallback. Folders are supported too: `dataTransfer.files` is
// empty for a folder drop, so entries are enumerated via webkitGetAsEntry.
//
// If no real path can be resolved (no webUtils and no file.path), the file
// content is copied to a temp file so the drop still works; the queue then
// points at the temp copy, so "替换原图" for such an item replaces the temp
// file, not the user's original — an acceptable edge case for a fallback.
const os = require('os');

function resolveDroppedFilePath(file, getPathForFile) {
  if (!file) return '';
  if (file.path) return file.path;
  if (getPathForFile) {
    try { return getPathForFile(file) || ''; } catch { return ''; }
  }
  return '';
}

function entryFile(entry) {
  return new Promise((resolve) => {
    try { entry.file((f) => resolve(f || null), () => resolve(null)); }
    catch { resolve(null); }
  });
}

function readAllEntries(dirEntry) {
  return new Promise((resolve) => {
    let reader;
    try { reader = dirEntry.createReader(); } catch { resolve([]); return; }
    const out = [];
    const readBatch = () => {
      try {
        reader.readEntries((entries) => {
          if (!entries || !entries.length) { resolve(out); return; }
          out.push(...entries);
          readBatch();
        }, () => resolve(out));
      } catch { resolve(out); }
    };
    readBatch();
  });
}

async function entryPaths(entry, getPathForFile, writeTemp) {
  if (!entry) return [];
  if (entry.isFile) {
    const f = await entryFile(entry);
    if (!f) return [];
    const p = resolveDroppedFilePath(f, getPathForFile);
    if (p) return [p];
    const tp = await writeTemp(f);
    return tp ? [tp] : [];
  }
  if (entry.isDirectory) {
    const children = await readAllEntries(entry);
    const out = [];
    for (const child of children) out.push(...await entryPaths(child, getPathForFile, writeTemp));
    return out;
  }
  return [];
}

function setupDropPathResolver() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const getPathForFile = electron && electron.webUtils && typeof electron.webUtils.getPathForFile === 'function'
    ? (f) => electron.webUtils.getPathForFile(f)
    : null;
  // Temp copies for files whose real path cannot be resolved.
  const tmpRoot = path.join(os.tmpdir(), 'imgbatch-drop');
  async function writeTemp(file) {
    try {
      const name = String(file.name || 'image').replace(/[\\/:*?"<>|]/g, '_') || 'image';
      const dir = path.join(tmpRoot, Date.now().toString(36));
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, name);
      const buf = Buffer.from(await file.arrayBuffer());
      fs.writeFileSync(dest, buf);
      return dest;
    } catch { return ''; }
  }
  document.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    if (!dt) return;
    // Prefer DataTransferItem entries: they cover dropped folders too
    // (dataTransfer.files is empty for a folder drop).
    let entries = [];
    try {
      const items = Array.from(dt.items || []);
      entries = items
        .map((it) => (it && typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
        .filter(Boolean);
    } catch { entries = []; }
    const files = Array.from(dt.files || []);
    if (!entries.length && !files.length) return; // nothing dropped; let the app handle it
    // A real file/folder drop: claim it so the app's own drop handler does
    // not also run and show the "cannot read path" toast.
    e.preventDefault();
    e.stopImmediatePropagation();
    (async () => {
      let paths = [];
      if (entries.length) {
        for (const entry of entries) paths.push(...await entryPaths(entry, getPathForFile, writeTemp));
      } else {
        for (const f of files) {
          const p = resolveDroppedFilePath(f, getPathForFile);
          if (p) paths.push(p);
          else { const tp = await writeTemp(f); if (tp) paths.push(tp); }
        }
      }
      paths = [...new Set(paths)];
      window.dispatchEvent(new CustomEvent('imgbatch:drop-paths', { detail: { paths } }));
    })();
  }, true); // capture: runs before the app's bubble-phase drop listener
}
setupDropPathResolver();

// ---- Expose the bridge ----------------------------------------------------
const api = {
  ...service,
  pickFiles,
  pickFolder,
  openPath,
  screenColorPick,
  pickColorOverlay,
  hideWindowForPick,
  restoreWindowAfterPick,
  takePendingPickerResult,
  getLaunchFiles,
  version: '1.0.32',
};

if (typeof window !== 'undefined') {
  window.imgbatch = api;
  // Also expose through contextBridge when the host enables context isolation.
  try {
    const contextBridge = electron && electron.contextBridge;
    if (contextBridge && typeof contextBridge.exposeInMainWorld === 'function') {
      contextBridge.exposeInMainWorld('imgbatch', api);
    }
  } catch { /* direct window assignment already done */ }
}

module.exports = api;
