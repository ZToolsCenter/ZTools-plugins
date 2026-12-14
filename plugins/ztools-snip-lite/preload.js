'use strict';

// Z截贴 - ZTools 插件预加载脚本
// 只使用 CommonJS 与清晰可读的源码，符合 ZTools 对 preload 的要求。
// 职责：截图会话、子窗口管理、图片落盘/读取、剪贴板、父子窗口消息中转。

const fs = require('fs');
const os = require('os');
const path = require('path');

let electron = {};
try {
  electron = require('electron') || {};
} catch (error) {
  electron = {};
}

function ztools() {
  return window.ztools || {};
}

const CHILD_CHANNEL = 'zt-snip:child';
const PARENT_CHANNEL = 'zt-snip:parent';
const TMP_DIR = path.join(os.tmpdir(), 'ztools-snip-lite');

const MAC_WINDOW_OPTS = {};

const CHILD_WEB_PREFERENCES = {
  nodeIntegration: true,
  webSecurity: false,
  backgroundThrottling: false,
  preload: path.join(__dirname, 'preload.js')
};

let capturing = false;
const pins = new Map();
const pinBars = new Map();
const pinBarTimers = new Map();
const pinHover = new Map();
const PIN_BAR_WIDTH = 540;
const PIN_BAR_HEIGHT = 44;
const PIN_PAD = 8;

function zt() {
  try {
    return window.ztools || {};
  } catch (error) {
    return {};
  }
}

function isChildWindow() {
  try {
    const params = new URLSearchParams(window.location.search || '');
    return params.get('view') === 'pin' || params.get('view') === 'pinbar';
  } catch (error) {
    return false;
  }
}

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch (error) {
    return false;
  }
}

function dataUrlToBuffer(dataUrl) {
  const text = String(dataUrl || '');
  const comma = text.indexOf(',');
  if (comma < 0) throw new Error('不是合法的 Data URL');
  return Buffer.from(text.slice(comma + 1), 'base64');
}

function readImageFile(filePath) {
  const ext = String(path.extname(filePath || '')).replace('.', '').toLowerCase();
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png';
  const buffer = fs.readFileSync(filePath);
  return 'data:' + mime + ';base64,' + buffer.toString('base64');
}

function writeTempShot(dataUrl) {
  if (!dataUrl) return '';
  ensureDir(TMP_DIR);
  const file = path.join(TMP_DIR, 'shot-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '.png');
  fs.writeFileSync(file, dataUrlToBuffer(dataUrl));
  return file;
}

function removeTempShot(filePath) {
  if (!filePath) return;
  try {
    const resolved = path.resolve(filePath);
    // 只允许删除本插件生成的临时截图，避免异常路径误删其他文件。
    if (path.dirname(resolved) !== path.resolve(TMP_DIR)) return;
    if (!/^shot-\d+-[a-z0-9]+\.png$/i.test(path.basename(resolved))) return;
    fs.unlinkSync(resolved);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      console.warn('[zt-snip] 清理临时截图失败', error);
    }
  }
}

function imageSizeOf(dataUrl) {
  try {
    if (electron.nativeImage) {
      const image = electron.nativeImage.createFromDataURL(dataUrl);
      const size = image.getSize();
      if (size && size.width && size.height) return size;
    }
  } catch (error) {
    // ignore
  }
  return { width: 400, height: 300 };
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function cursorPoint() {
  try {
    if (typeof zt().getCursorScreenPoint === 'function') return zt().getCursorScreenPoint();
  } catch (error) {
    // ignore
  }
  return { x: 0, y: 0 };
}

function displayFor(bounds) {
  const point = bounds && Number.isFinite(bounds.x)
    ? { x: bounds.x, y: bounds.y }
    : cursorPoint();
  try {
    if (typeof zt().getDisplayNearestPoint === 'function') {
      const display = zt().getDisplayNearestPoint(point);
      if (display && display.bounds) return display;
    }
  } catch (error) {
    // ignore
  }
  try {
    if (typeof zt().getPrimaryDisplay === 'function') {
      const display = zt().getPrimaryDisplay();
      if (display && display.bounds) return display;
    }
  } catch (error) {
    // ignore
  }
  return {
    id: 0,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1
  };
}

function scaleFactorOf(display) {
  try {
    const value = Number(display && display.scaleFactor);
    if (Number.isFinite(value) && value > 0) return value;
  } catch (error) {
    // ignore
  }
  return 1;
}

function areaOf(display) {
  return (display && (display.workArea || display.bounds)) || {
    x: 0,
    y: 0,
    width: 1920,
    height: 1040
  };
}

function sanitizeBounds(bounds) {
  if (!bounds) return null;
  const x = Number(bounds.x);
  const y = Number(bounds.y);
  const width = Number(bounds.width);
  const height = Number(bounds.height);
  if (![x, y, width, height].every(function (n) { return Number.isFinite(n); })) return null;
  if (width < 4 || height < 4) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function freezeVisualZoom(win) {
  try {
    if (win && typeof win.setVisualZoomLevelLimits === 'function') {
      win.setVisualZoomLevelLimits(1, 1);
    }
  } catch (error) {
    // host may not expose this method
  }
}

function raiseWindow(win, level) {
  try {
    if (win && typeof win.setAlwaysOnTop === 'function') {
      win.setAlwaysOnTop(true, level || 'floating');
    }
    // 只调整窗口层级，不主动抢占 ZTools 主界面的键盘焦点。
    if (win && typeof win.moveTop === 'function') win.moveTop();
  } catch (error) {
    // ignore
  }
}

// 主界面或系统保存对话框需要显示时，暂时释放贴图的最高置顶层级。
function setPinsTopmost(enabled) {
  for (const entry of pins.values()) {
    try {
      if (entry && entry.win && typeof entry.win.setAlwaysOnTop === 'function') {
        if (enabled) raiseWindow(entry.win, 'screen-saver');
        else entry.win.setAlwaysOnTop(false);
      }
    } catch (error) {
      // ignore
    }
  }
  for (const bar of pinBars.values()) {
    try {
      if (bar && typeof bar.setAlwaysOnTop === 'function') {
        if (enabled) {
          if (typeof bar.isVisible !== 'function' || bar.isVisible()) raiseWindow(bar, 'screen-saver');
        } else {
          bar.setAlwaysOnTop(false);
        }
      }
    } catch (error) {
      // ignore
    }
  }
}

function restorePinZOrder(win) {
  let pinId = null;
  for (const [id, entry] of pins) {
    if (entry && entry.win === win) {
      pinId = id;
      break;
    }
  }
  if (!pinId) return;

  // 拖动改变窗口位置后重新应用置顶层级，但不激活窗口。
  raiseWindow(win, 'screen-saver');
  placePinBar(pinId);

  const bar = pinBars.get(pinId);
  try {
    if (bar && typeof bar.isVisible === 'function' && bar.isVisible()) {
      raiseWindow(bar, 'screen-saver');
    }
  } catch (error) {
    // ignore
  }
}

function showWindowInactive(win) {
  try {
    if (!win) return;
    // Electron 的 showInactive() 只显示窗口，不激活窗口。
    if (typeof win.showInactive === 'function') win.showInactive();
    else if (typeof win.show === 'function') win.show();
  } catch (error) {
    // ignore
  }
}

function onWinClosed(win, handler) {
  try {
    if (win && typeof win.on === 'function') win.on('closed', handler);
  } catch (error) {
    // ignore
  }
}

function closeWindow(win) {
  try {
    if (win && typeof win.close === 'function') win.close();
  } catch (error) {
    // ignore
  }
}

function endRun(force) {
  setTimeout(function () {
    try {
      const api = zt();
      if (typeof api.outPlugin === 'function') {
        // 仅在仍有贴图时保留后台进程；无贴图时彻底结束插件进程。
        const shouldKill = Boolean(force) || pins.size === 0;
        Promise.resolve(api.outPlugin(shouldKill)).catch(function () {});
      }
    } catch (error) {
      // ignore
    }
  }, 120);
}

function removePinByWebContents(senderId) {
  const targetId = Number(senderId);
  for (const [pinId, entry] of pins) {
    if (entry && Number(entry.wc) === targetId) {
      // 先同步从注册表移除，避免 closed 事件晚于 outPlugin 判断。
      closePinBar(pinId);
      pins.delete(pinId);
      removeTempShot(entry.file);
      return pinId;
    }
  }
  return null;
}

function copyDataUrl(dataUrl) {
  try {
    if (electron.clipboard && electron.nativeImage) {
      const image = electron.nativeImage.createFromDataURL(dataUrl);
      if (image && (!image.isEmpty || !image.isEmpty())) {
        electron.clipboard.writeImage(image);
        return true;
      }
    }
  } catch (error) {
    // fall through to host API
  }
  try {
    if (typeof ztools().copyImage === 'function') {
      return Boolean(ztools().copyImage(dataUrl));
    }
  } catch (error) {
    // ignore
  }
  return false;
}

async function saveDataUrl(dataUrl) {
  let target = '';
  // 保存对话框打开期间临时降低贴图层级，避免 screen-saver 级别窗口遮挡系统弹窗。
  setPinsTopmost(false);
  try {
    const fallbackDir = typeof ztools().getPath === 'function'
      ? (ztools().getPath('desktop') || TMP_DIR)
      : TMP_DIR;
    const defaultPath = path.join(
      fallbackDir,
      'zt-snip-' + Date.now() + '.png'
    );
    const result = ztools().showSaveDialog({
      title: '保存截图',
      defaultPath: defaultPath,
      filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    });
    target = await Promise.resolve(result);
  } catch (error) {
    target = '';
  } finally {
    // 对话框关闭后恢复所有仍存在的贴图和可见工具栏的置顶层级。
    setPinsTopmost(true);
  }
  if (!target) return false;
  try {
    ensureDir(path.dirname(target));
    fs.writeFileSync(target, dataUrlToBuffer(dataUrl));
    return true;
  } catch (error) {
    console.warn('[zt-snip] 保存失败', error);
    return false;
  }
}

function openPinWindow(dataUrl, preferBounds, exactBounds) {
  if (!dataUrl) return null;
  const filePath = writeTempShot(dataUrl);
  const display = displayFor(preferBounds);
  const area = areaOf(display);
  const sf = scaleFactorOf(display);
  const size = imageSizeOf(dataUrl);
  const box = sanitizeBounds(preferBounds);
  const useBounds = Boolean(exactBounds && box);

  // 来自原生框选的 bounds 已是逻辑像素：直接按选区尺寸贴回原位。
  let width = useBounds
    ? box.width
    : Math.max(80, Math.round((size.width || 400) / sf));
  let height = useBounds
    ? box.height
    : Math.max(80, Math.round((size.height || 300) / sf));

  if (!useBounds) {
    const maxW = Math.max(200, area.width * 0.8);
    const maxH = Math.max(160, area.height * 0.8);
    if (width > maxW) {
      height = Math.round(height * maxW / width);
      width = Math.round(maxW);
    }
    if (height > maxH) {
      width = Math.round(width * maxH / height);
      height = Math.round(maxH);
    }
  }

  // 给窗口留出一圈透明边距，用于绘制 CSS 投影；图片本身仍贴回原位。
  width += PIN_PAD * 2;
  height += PIN_PAD * 2;

  let x;
  let y;
  if (box) {
    x = Math.round(box.x - PIN_PAD);
    y = Math.round(box.y - PIN_PAD);
  } else {
    x = Math.round(cursorPoint().x - width / 2);
    y = Math.round(cursorPoint().y - height / 2);
  }
  x = clamp(x, area.x, Math.max(area.x, area.x + area.width - width));
  y = clamp(y, area.y, Math.max(area.y, area.y + area.height - height));

  const id = 'pin-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  const query = [
    'view=pin',
    'pinId=' + encodeURIComponent(id),
    'shot=' + encodeURIComponent(filePath),
    'sf=' + encodeURIComponent(String(sf))
  ].join('&');
  let win = null;
  try {
    win = ztools().createBrowserWindow('pin.html?' + query, {
      x: x,
      y: y,
      width: width,
      height: height,
      useContentSize: true,
      frame: false,
      ...MAC_WINDOW_OPTS,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      title: 'Z截贴 - 贴图',
      webPreferences: CHILD_WEB_PREFERENCES
    }, function () {
      raiseWindow(win, 'floating');
      freezeVisualZoom(win);
      const entry = pins.get(id);
      if (entry && win && win.webContents) entry.wc = win.webContents.id;
    });
  } catch (error) {
    console.warn('[zt-snip] 创建贴图窗失败', error);
  }

  if (win) {
    pins.set(id, {
      id: id,
      win: win,
      wc: 0,
      file: filePath,
      bounds: { x: x, y: y, width: width, height: height },
      base: { width: size.width, height: size.height }
    });
    onWinClosed(win, function () {
      const entry = pins.get(id);
      closePinBar(id);
      pins.delete(id);
      if (entry) removeTempShot(entry.file);
      if (pins.size === 0) endRun(true);
    });
    openPinBar(id, { x: x, y: y, width: width, height: height });
  } else {
    removeTempShot(filePath);
  }
  return win;
}

function placePinBar(pinId) {
  const entry = pins.get(pinId);
  const bar = pinBars.get(pinId);
  if (!entry || !bar || !entry.win) return;
  try {
    const b = entry.win.getBounds();
    const area = areaOf(displayFor(b));
    let x = Math.round(b.x + (b.width - PIN_BAR_WIDTH) / 2);
    // 工具栏优先固定显示在贴图下方；仅在屏幕边界处进行限位。
    let y = Math.round(b.y + b.height + 8);
    x = clamp(x, area.x, Math.max(area.x, area.x + area.width - PIN_BAR_WIDTH));
    y = clamp(y, area.y, Math.max(area.y, area.y + area.height - PIN_BAR_HEIGHT));
    bar.setBounds({ x: x, y: y, width: PIN_BAR_WIDTH, height: PIN_BAR_HEIGHT });
  } catch (error) {
    // ignore
  }
}

function openPinBar(pinId, bounds) {
  if (!pinId) return null;
  const query = 'view=pinbar&pinId=' + encodeURIComponent(pinId);
  let win = null;
  try {
    win = ztools().createBrowserWindow('pinbar.html?' + query, {
      x: Math.round(Number(bounds && bounds.x) || 0),
      y: Math.round(Number(bounds && bounds.y) || 0),
      width: PIN_BAR_WIDTH,
      height: PIN_BAR_HEIGHT,
      useContentSize: true,
      frame: false,
      ...MAC_WINDOW_OPTS,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      title: 'Z截贴 - 工具',
      webPreferences: CHILD_WEB_PREFERENCES
    }, function () {
      raiseWindow(win, 'screen-saver');
      freezeVisualZoom(win);
      const entry = pins.get(pinId);
      if (entry && win && win.webContents) entry.barWc = win.webContents.id;
    });
  } catch (error) {
    console.warn('[zt-snip] 创建悬浮工具栏失败', error);
  }
  if (win) {
    pinBars.set(pinId, win);
    if (win.webContents) {
      const entry = pins.get(pinId);
      if (entry) entry.barWc = win.webContents.id;
    }
    placePinBar(pinId);
    // 截图生成贴图后立即显示工具栏，不再等待鼠标移入贴图。
    showWindowInactive(win);
    raiseWindow(win, 'screen-saver');
  }
  return win;
}

function closePinBar(pinId) {
  const timer = pinBarTimers.get(pinId);
  if (timer) clearTimeout(timer);
  pinBarTimers.delete(pinId);
  pinHover.delete(pinId);

  const bar = pinBars.get(pinId);
  pinBars.delete(pinId);
  if (bar) {
    // 先立即隐藏，避免 close() 等待窗口生命周期事件时工具栏仍留在屏幕上。
    try { if (typeof bar.hide === 'function') bar.hide(); } catch (error) { /* ignore */ }
    closeWindow(bar);
  }
}

function setPinBarVisible(pinId, visible) {
  const bar = pinBars.get(pinId);
  if (!bar) return;
  const timer = pinBarTimers.get(pinId);
  if (timer) clearTimeout(timer);
  pinBarTimers.delete(pinId);
  if (visible) {
    placePinBar(pinId);
    showWindowInactive(bar);
    raiseWindow(bar, 'screen-saver');
    return;
  }
  const hide = function () {
    const state = pinHover.get(pinId);
    if (state && (state.image || state.bar)) return;
    try { bar.hide(); } catch (error) { /* ignore */ }
    pinBarTimers.delete(pinId);
  };
  pinBarTimers.set(pinId, setTimeout(hide, 260));
}

function refreshPinBarHover(pinId) {
  const state = pinHover.get(pinId) || { image: false, bar: false };
  pinHover.set(pinId, state);
  setPinBarVisible(pinId, Boolean(state.image || state.bar));
}

function winByWc(wcId) {
  const id = Number(wcId);
  if (!id) return null;
  for (const entry of pins.values()) {
    try {
      if (entry.win && entry.win.webContents && Number(entry.win.webContents.id) === id) {
        return entry.win;
      }
    } catch (error) {
      // ignore
    }
  }
  return null;
}

function sendToChild(wcId, payload) {
  const id = Number(wcId);
  if (!id) return false;
  try {
    if (electron.ipcRenderer && typeof electron.ipcRenderer.sendTo === 'function') {
      electron.ipcRenderer.sendTo(id, CHILD_CHANNEL, payload);
      return true;
    }
  } catch (error) {
    // fall through
  }
  try {
    const win = winByWc(id);
    if (win && win.webContents && typeof win.webContents.send === 'function') {
      win.webContents.send(CHILD_CHANNEL, payload);
      return true;
    }
  } catch (error) {
    // ignore
  }
  return false;
}

function currentPinId() {
  try {
    return new URLSearchParams(window.location.search || '').get('pinId') || '';
  } catch (error) {
    return '';
  }
}

function askParent(payload) {
  const pinId = currentPinId();
  if (pinId && !payload.pinId) payload.pinId = pinId;
  try {
    if (typeof ztools().sendToParent === 'function') {
      ztools().sendToParent(PARENT_CHANNEL, payload);
      return true;
    }
  } catch (error) {
    // ignore
  }
  return false;
}

/**
 * 请求宿主隐藏主窗口并截图，确认后创建贴图，取消后恢复主窗口。
 * @returns {Promise<void>} 截图请求完成后结束的 Promise。
 */
async function startCapture() {
  if (capturing) return;
  const api = ztools();
  // 校验接口后再锁定会话，避免旧宿主缺少截图能力时留下状态。
  if (typeof api.screenCapture !== 'function') {
    console.warn('[zt-snip] 当前 ZTools 版本不支持 screenCapture');
    endRun();
    return;
  }

  capturing = true;
  // 会话超时后允许重试，旧会话的迟到回调不能影响新会话。
  let timer = setTimeout(() => {
    timer = null;
    capturing = false;
    console.warn('[zt-snip] 截图会话超时，已解锁');
  }, 180000);

  /**
   * 处理当前截图回调。
   * @param {string} image 截图数据，取消时为空。
   * @param {object | undefined} bounds 截图选区。
   * @returns {void} 无返回值。
   */
  const finish = function (image, bounds) {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    capturing = false;
    try {
      if (!image) {
        // 取消时由插件主动返回主窗口。
        if (typeof api.showMainWindow === 'function') api.showMainWindow();
        return;
      }
      const box = sanitizeBounds(bounds);
      // 截图确认后直接创建桌面贴图，不进入截图编辑器。
      openPinWindow(image, box, true);
    } finally {
      endRun();
    }
  };

  try {
    // 将隐藏窗口和截图放进同一次宿主请求。
    await api.screenCapture(finish);
  } catch (error) {
    console.warn('[zt-snip] 截图失败', error);
    // 已完成或已超时的请求不能再改变会话状态。
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    capturing = false;
    endRun();
  }
}

function handleChildMessage(senderId, payload) {
  if (!payload || typeof payload !== 'object') return;
  const event = payload.event;
  const win = winByWc(senderId);

  if (event === 'pinReady') {
    for (const entry of pins.values()) {
      try {
        if (entry.win && entry.win.webContents && Number(entry.win.webContents.id) === Number(senderId)) {
          entry.wc = Number(senderId);
        }
      } catch (error) {
        // ignore
      }
    }
    return;
  }
  if (event === 'pinHover' || event === 'pinbarHover') {
    const state = pinHover.get(payload.pinId) || { image: false, bar: false };
    if (event === 'pinHover') state.image = Boolean(payload.value);
    else state.bar = Boolean(payload.value);
    pinHover.set(payload.pinId, state);
    refreshPinBarHover(payload.pinId);
    return;
  }
  if (event === 'pinbarAction') {
    const entry = pins.get(payload.pinId);
    if (payload.action === 'close') {
      // 关闭按钮来自工具栏时，先同步隐藏工具栏，再关闭贴图窗口。
      closePinBar(payload.pinId);
    }
    if (entry && entry.wc) sendToChild(entry.wc, { event: 'toolbarAction', action: payload.action, value: payload.value });
    return;
  }
  if (event === 'shadow') {
    const entry = pins.get(payload.pinId);
    if (entry && entry.wc) {
      sendToChild(entry.wc, { event: 'shadowState', enabled: Boolean(payload.enabled) });
    }
    return;
  }
  if (event === 'saveCopy') {
    saveDataUrl(payload.dataUrl).then(function (ok) {
      if (win && win.webContents) sendToChild(win.webContents.id, { event: ok ? 'saveSucceeded' : 'saveFailed' });
    });
    return;
  }
  if (event === 'moveBy') {
    if (!win) return;
    try {
      const b = win.getBounds();
      win.setBounds({
        x: Math.round(b.x + Number(payload.dx || 0)),
        y: Math.round(b.y + Number(payload.dy || 0)),
        width: b.width,
        height: b.height
      });
      restorePinZOrder(win);
    } catch (error) {
      // ignore
    }
    return;
  }
  if (event === 'moveTo') {
    if (!win) return;
    try {
      const b = win.getBounds();
      win.setBounds({
        x: Math.round(Number(payload.x) || 0),
        y: Math.round(Number(payload.y) || 0),
        width: b.width,
        height: b.height
      });
      restorePinZOrder(win);
      if (payload.pinId) placePinBar(payload.pinId);
    } catch (error) {
      // ignore
    }
    return;
  }
  if (event === 'resize') {
    if (!win) return;
    try {
      const width = Math.max(80, Math.round(Number(payload.width) || 200)) + PIN_PAD * 2;
      const height = Math.max(80, Math.round(Number(payload.height) || 160)) + PIN_PAD * 2;
      const b = win.getBounds();
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      win.setBounds({
        x: Math.round(cx - width / 2),
        y: Math.round(cy - height / 2),
        width: width,
        height: height
      });
      if (payload.pinId) placePinBar(payload.pinId);
    } catch (error) {
      // ignore
    }
    return;
  }
  if (event === 'pin') {
    let bounds = null;
    if (win) {
      try { bounds = win.getBounds(); } catch (error) { bounds = null; }
    }
    openPinWindow(payload.dataUrl, bounds);
    closeWindow(win);
    endRun();
    return;
  }
  if (event === 'copy') {
    if (payload.close) removePinByWebContents(senderId);
    copyDataUrl(payload.dataUrl);
    if (payload.close) {
      closeWindow(win);
      endRun();
    }
    return;
  }
  if (event === 'save') {
    saveDataUrl(payload.dataUrl).then(function (ok) {
      if (ok) {
        removePinByWebContents(senderId);
        closeWindow(win);
        endRun();
      } else {
        sendToChild(senderId, { event: 'saveFailed' });
      }
    });
    return;
  }
  if (event === 'close') {
    // 先同步移除贴图与工具栏，再关闭窗口，避免退出判断早于 closed 回调。
    removePinByWebContents(senderId);
    closeWindow(win);
    endRun();
    return;
  }
  if (event === 'finish') {
    endRun(Boolean(payload.force));
  }
}

if (!isChildWindow()) {
  try {
    if (electron.ipcRenderer) {
      electron.ipcRenderer.on(PARENT_CHANNEL, function (event, payload) {
        try {
          handleChildMessage(event && event.senderId, payload);
        } catch (error) {
          console.warn('[zt-snip] 处理子窗消息失败', error);
        }
      });
    }
  } catch (error) {
    // browser dev mode without IPC
  }
}

const bridge = {
  readImage: function (filePath) {
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        return { ok: false, error: '图片文件已失效' };
      }
      return { ok: true, dataUrl: readImageFile(filePath) };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  },

  copyImage: function (dataUrl) {
    return { ok: copyDataUrl(dataUrl) };
  },

  onMessage: function (handler) {
    if (typeof handler !== 'function') return { ok: false };
    try {
      if (electron.ipcRenderer) {
        electron.ipcRenderer.on(CHILD_CHANNEL, function (event, payload) {
          handler(payload);
        });
        return { ok: true };
      }
    } catch (error) {
      // ignore
    }
    return { ok: false };
  },

  captureNow: function () {
    if (capturing) return { ok: false, error: '截图正在进行中' };
    startCapture();
    return { ok: true };
  },

  ready: function (view) {
    if (isChildWindow()) return { ok: askParent({ event: 'pinReady' }) };
    return { ok: true };
  },

  pin: function (dataUrl) {
    if (!dataUrl) return { ok: false, error: '没有图片' };
    if (isChildWindow()) return { ok: askParent({ event: 'pin', dataUrl: dataUrl }) };
    return { ok: Boolean(openPinWindow(dataUrl)) };
  },

  pinHover: function (value) {
    return { ok: askParent({ event: 'pinHover', value: Boolean(value) }) };
  },

  pinbarHover: function (value) {
    return { ok: askParent({ event: 'pinbarHover', value: Boolean(value) }) };
  },

  pinbarAction: function (action, value) {
    return { ok: askParent({ event: 'pinbarAction', action: action, value: value }) };
  },



  shadow: function (enabled) {
    return { ok: askParent({ event: 'shadow', enabled: Boolean(enabled) }) };
  },

  saveCopy: function (dataUrl) {
    if (!dataUrl) return { ok: false, error: '没有图片' };
    return { ok: askParent({ event: 'saveCopy', dataUrl: dataUrl }) };
  },

  save: function (dataUrl) {
    if (isChildWindow()) return { ok: askParent({ event: 'save', dataUrl: dataUrl }) };
    return saveDataUrl(dataUrl).then(function (ok) { return { ok: ok }; });
  },

  moveBy: function (dx, dy) {
    if (isChildWindow()) return { ok: askParent({ event: 'moveBy', dx: dx, dy: dy }) };
    return { ok: false };
  },

  moveTo: function (x, y) {
    if (isChildWindow()) return { ok: askParent({ event: 'moveTo', x: x, y: y }) };
    return { ok: false };
  },

  resize: function (width, height) {
    if (isChildWindow()) return { ok: askParent({ event: 'resize', width: width, height: height }) };
    return { ok: false };
  },

  copy: function (dataUrl, closeAfter) {
    if (isChildWindow()) {
      return { ok: askParent({ event: 'copy', dataUrl: dataUrl, close: Boolean(closeAfter) }) };
    }
    return { ok: copyDataUrl(dataUrl) };
  },

  close: function () {
    if (isChildWindow()) return { ok: askParent({ event: 'close' }) };
    return { ok: false };
  },

  finish: function (force) {
    if (isChildWindow()) return { ok: askParent({ event: 'finish', force: Boolean(force) }) };
    endRun(Boolean(force));
    return { ok: true };
  }
};

try {
  window.zsnip = bridge;
} catch (error) {
  // ignore
}
try {
  if (electron.contextBridge) electron.contextBridge.exposeInMainWorld('zsnip', bridge);
} catch (error) {
  // ignore
}

if (!isChildWindow()) {
  let pluginOutRegistered = false;
  window.exports = {
    'capture': {
      mode: 'none',
      args: {
        enter: function () {
          const api = zt();
          // 入口回调执行时宿主 API 已注入；先降低贴图层级，避免遮挡 ZTools 主界面。
          setPinsTopmost(false);
          if (!pluginOutRegistered && typeof api.onPluginOut === 'function') {
            pluginOutRegistered = true;
            api.onPluginOut(function (isKill) {
              // 普通退出主界面时恢复贴图置顶；宿主强制杀进程时不再操作窗口。
              if (!isKill) setPinsTopmost(true);
            });
          }
          startCapture();
        }
      }
    }
  };
}
