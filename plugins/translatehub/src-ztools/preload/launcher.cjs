'use strict'

const { ipcRenderer } = require('electron')
const { release } = require('node:os')
const host = window.ztools
const isMac = process.platform === 'darwin'

let translateWindow
let pendingText
let ready = false

function windowAppearance() {
  if (isMac) {
    return {
      transparent: true,
      vibrancy: 'fullscreen-ui',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 15, y: 13 },
      fullscreenable: false,
    }
  }
  if (process.platform === 'win32' && Number(release().split('.')[2]) >= 22621) {
    return { backgroundMaterial: 'acrylic', backgroundColor: '#00000000' }
  }
  // Keep the system-window fallback readable on platforms without these materials.
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
  return { backgroundColor: dark ? '#202124' : '#ffffff' }
}

function openWindow() {
  ready = false
  translateWindow = host.createBrowserWindow('dist/window.html', {
    width: 1280,
    height: 800,
    frame: false,
    minimizable: isMac,
    maximizable: false,
    closable: isMac,
    show: false,
    ...windowAppearance(),
    webPreferences: { webviewTag: true },
  })
}

function fromWindow(event) {
  return translateWindow &&
    event.senderId === translateWindow.webContents.id &&
    !translateWindow.isDestroyed()
}

function deliverText() {
  if (!ready || pendingText === undefined) return
  const text = pendingText
  pendingText = undefined
  void translateWindow.webContents.executeJavaScript(
    'window.translateHub.translate(' + JSON.stringify(text) + ')',
  ).catch(error => console.error('[聚合翻译] 无法将原文交给窗口', error))
}

function showWindow() {
  if (isMac && translateWindow.isMinimized()) translateWindow.restore()
  if (!isMac || translateWindow.isNormal()) {
    const display = host.getDisplayNearestPoint(host.getCursorScreenPoint())
    const [width, height] = translateWindow.getSize()
    const { x, y, width: screenWidth, height: screenHeight } = display.bounds
    translateWindow.setPosition(
      Math.round(x + (screenWidth - width) / 2),
      Math.round(y + (screenHeight - height) / 2),
    )
  }
  translateWindow.show()
}

function applyWindowOpacity(percent) {
  if (!Number.isInteger(percent) || percent < 40 || percent > 100) return
  translateWindow.setOpacity(percent / 100)
}

ipcRenderer.on('translatehub-ready', (event, opacity) => {
  if (!fromWindow(event)) return
  if (opacity !== 100) applyWindowOpacity(opacity)
  ready = true
  if (pendingText === undefined) return
  showWindow()
  deliverText()
})
ipcRenderer.on('translatehub-opacity', (event, opacity) => {
  if (fromWindow(event)) applyWindowOpacity(opacity)
})
ipcRenderer.on('translatehub-hide', event => {
  if (fromWindow(event)) translateWindow.hide()
})
ipcRenderer.on('translatehub-close', event => {
  if (!fromWindow(event)) return
  translateWindow.destroy()
  translateWindow = undefined
  pendingText = undefined
  ready = false
})
ipcRenderer.on('translatehub-pin', (event, pinned) => {
  if (fromWindow(event) && typeof pinned === 'boolean') {
    translateWindow.setAlwaysOnTop(pinned, 'status')
  }
})

host.onPluginEnter(async ({ code, type, payload }) => {
  if (code !== 'translatehub') return
  pendingText = type === 'over' && typeof payload === 'string' ? payload.slice(0, 5000) : ''
  if (!translateWindow || translateWindow.isDestroyed()) openWindow()
  await host.hideMainWindow(false)
  await host.outPlugin()
  if (ready && pendingText !== undefined && !translateWindow.isDestroyed()) {
    showWindow()
    deliverText()
  }
})
