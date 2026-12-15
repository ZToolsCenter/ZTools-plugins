// z剪切板「钉住」浮窗控制器。
// 宿主 createBrowserWindow 只接受 file:// 相对地址或 file:// 绝对地址，
// 因此开发模式需要用插件安装目录（dist）的 file:// 基址拼出 mini.html。

const MINI_PAGE = 'mini.html'
// Electron 置顶层级：screen-saver 是最高层，可盖过全屏窗口和其他置顶窗口；
// 仅传 true 时默认 floating 层级，会被全屏应用或更高层级的窗口盖住。
const TOPMOST_LEVEL = 'screen-saver'
const DEFAULT_SIZE = { width: 330, height: 440 }
const MIN_SIZE = { width: 260, height: 240 }
const MAX_SIZE = { width: 560, height: 820 }
const EDGE_GAP = 24

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function normalizeSize(size) {
  const rawWidth = Number(size && size.width) || DEFAULT_SIZE.width
  const rawHeight = Number(size && size.height) || DEFAULT_SIZE.height
  return {
    width: clamp(Math.round(rawWidth), MIN_SIZE.width, MAX_SIZE.width),
    height: clamp(Math.round(rawHeight), MIN_SIZE.height, MAX_SIZE.height)
  }
}

/**
 * 解析 mini 页面地址。
 * @param {string} dirUrl 插件 dist 目录的 file:// 地址，可为空。
 * @returns {string} 相对或绝对页面地址。
 */
function resolveMiniUrl(dirUrl) {
  if (!dirUrl || typeof dirUrl !== 'string') return MINI_PAGE
  return dirUrl.replace(/\/+$/, '') + '/' + MINI_PAGE
}

/**
 * 计算浮窗位置：优先贴近光标，超出工作区时收敛到边缘。
 * @param {{x:number,y:number}} cursor 光标屏幕坐标。
 * @param {{x:number,y:number,width:number,height:number}} workArea 显示器工作区。
 * @param {{width:number,height:number}} size 窗口尺寸。
 * @returns {{x:number,y:number}} 窗口左上角坐标。
 */
function resolvePosition(cursor, workArea, size) {
  const point = {
    x: Number(cursor && cursor.x) || 0,
    y: Number(cursor && cursor.y) || 0
  }
  if (!workArea || !workArea.width || !workArea.height) {
    return { x: point.x + EDGE_GAP, y: point.y + EDGE_GAP }
  }
  const x = clamp(
    point.x + EDGE_GAP,
    workArea.x + EDGE_GAP,
    workArea.x + workArea.width - size.width - EDGE_GAP
  )
  const y = clamp(
    point.y + EDGE_GAP,
    workArea.y + EDGE_GAP,
    workArea.y + workArea.height - size.height - EDGE_GAP
  )
  return { x: Math.round(x), y: Math.round(y) }
}

function isAlive(win) {
  if (!win || typeof win !== 'object') return false
  if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false
  return true
}

function isErrorResult(result) {
  return result instanceof Error || (result && typeof result.message === 'string' && !result.id)
}

/**
 * 把窗口提升到 Electron 最高置顶层级。
 * 宿主白名单方法可能是同步方法，也可能是返回 Promise 的异步方法；
 * 老版本宿主可能不接受 level 参数，因此同步抛错或异步失败时回退到仅传 true。
 * @param {object} win 窗口对象。
 * @returns {boolean} 是否已发起置顶设置。
 */
function applyTopmost(win) {
  if (!win || typeof win.setAlwaysOnTop !== 'function') return false

  const fallback = () => {
    try {
      win.setAlwaysOnTop(true)
      return true
    } catch (error) {
      console.error('设置浮窗置顶失败:', error)
      return false
    }
  }

  try {
    const result = win.setAlwaysOnTop(true, TOPMOST_LEVEL)
    if (result && typeof result.then === 'function' && typeof result.catch === 'function') {
      result.catch(() => fallback())
    }
    return true
  } catch (error) {
    return fallback()
  }
}

/**
 * 创建浮窗控制器。
 * @param {object} deps 依赖。
 * @param {object} deps.ztools 宿主 API。
 * @param {string} deps.dirUrl 插件 dist 目录 file:// 地址。
 * @param {Function} deps.createWindow 可选的窗口创建函数，便于测试。
 * @returns {{open: Function, close: Function, getWindow: Function}} 控制器。
 */
function createMiniWindowController({ ztools, dirUrl, createWindow } = {}) {
  let win = null

  function buildOptions(position, size) {
    return {
      ...position,
      width: size.width,
      height: size.height,
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      maxWidth: MAX_SIZE.width,
      maxHeight: MAX_SIZE.height,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: true,
      hasShadow: true,
      backgroundColor: '#00000000',
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        zoomFactor: 1
      }
    }
  }

  function open() {
    if (isAlive(win)) {
      // 复用浮窗时重新提升层级，避免被其他窗口压到下面后仍停留在低层级。
      applyTopmost(win)
      win.show?.()
      win.focus?.()
      return win
    }
    win = null

    const creator = typeof createWindow === 'function'
      ? createWindow
      : (...args) => ztools?.createBrowserWindow?.(...args)
    if (typeof creator !== 'function') {
      throw new Error('当前宿主不支持创建独立窗口')
    }

    const size = normalizeSize(DEFAULT_SIZE)
    let position = { x: EDGE_GAP, y: EDGE_GAP }
    try {
      const cursor = ztools?.getCursorScreenPoint?.() || { x: 0, y: 0 }
      const display = ztools?.getDisplayNearestPoint?.(cursor)
      position = resolvePosition(cursor, display?.workArea, size)
    } catch (error) {
      console.error('获取浮窗位置失败:', error)
    }

    const result = creator(resolveMiniUrl(dirUrl), buildOptions(position, size))
    if (isErrorResult(result)) {
      const message = result instanceof Error ? result.message : String(result.message)
      throw new Error(message || '创建浮窗失败')
    }
    if (!isAlive(result)) {
      throw new Error('创建浮窗失败：宿主未返回窗口对象')
    }

    win = result
    try {
      applyTopmost(win)
      win.show?.()
      win.focus?.()
    } catch (error) {
      console.error('设置浮窗属性失败:', error)
    }
    // 宿主窗口方法不含 on('closed')，关闭状态由 isAlive() 每次检查 isDestroyed() 判定。
    return win
  }

  function close() {
    if (!isAlive(win)) {
      win = null
      return false
    }
    try {
      win.close?.()
    } catch (error) {
      console.error('关闭浮窗失败:', error)
    }
    win = null
    return true
  }

  function getWindow() {
    return isAlive(win) ? win : null
  }

  return { open, close, getWindow }
}

module.exports = {
  createMiniWindowController,
  resolveMiniUrl,
  resolvePosition,
  normalizeSize,
  isAlive,
  isErrorResult,
  applyTopmost,
  TOPMOST_LEVEL,
  DEFAULT_SIZE,
  MIN_SIZE,
  MAX_SIZE,
  MINI_PAGE
}
