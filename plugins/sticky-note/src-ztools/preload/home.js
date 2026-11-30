'use strict'

const { ipcRenderer } = require('electron')
const { setTimeout, clearTimeout } = require('node:timers')
const { createNoteStore, getBounds } = require('./notes')
const { getDockTarget, getSlideFrame } = require('./dock')
const channel = require('./window-channel')

const host = window.ztools
const notes = createNoteStore(host)
const windows = new Map()
const listeners = new Set()
let nextSlideId = 0

function pin(window, enabled) {
  if (host.isWindows() && enabled) window.setAlwaysOnTop(true, 'screen-saver')
  else window.setAlwaysOnTop(enabled)
}

function recoverBounds(note, areaName = 'workArea') {
  const { winWidth: width, winHeight: height, winX: x, winY: y } = getBounds(note)
  if (!note) return { width, height, x, y }
  const displays = host.getAllDisplays?.() ?? []
  const visible = displays.some(display => {
    const area = display[areaName] ?? display.workArea
    return area && x + Math.min(50, width) <= area.x + area.width && x + width >= area.x + 50 &&
      y >= area.y && y + 25 <= area.y + area.height
  })
  if (visible || !displays.length) return { width, height, x, y }
  const area = host.getPrimaryDisplay?.()?.workArea ?? displays[0]?.workArea
  if (!area) return { width, height, x, y }
  return { width, height, x: area.x, y: area.y }
}

function restoreBounds(saved) {
  const { x, y, width, height } = saved.bounds
  return recoverBounds({ winX: x, winY: y, winWidth: width, winHeight: height }, 'bounds')
}

function restoreWindowSettings(floated, saved) {
  floated.setMinimumSize(...saved.minimumSize)
  floated.setResizable(saved.resizable)
  floated.setHasShadow(saved.hasShadow)
  pin(floated, saved.pinned)
}

function waitForSlide(entry, id, phase, message) {
  return new Promise((resolve, reject) => {
    function finish(acknowledged) {
      clearTimeout(timer)
      entry.slide = undefined
      resolve(acknowledged)
    }
    const timer = setTimeout(() => finish(false), 800)
    entry.slide = { id, phase, finish }
    try {
      entry.floated.webContents.send(channel.dockState, message)
    } catch (error) {
      clearTimeout(timer)
      entry.slide = undefined
      reject(error)
    }
  })
}

async function slideWindow(entry, from, to, side, reducedMotion) {
  const { floated } = entry
  if (!reducedMotion) {
    const id = ++nextSlideId
    const frame = getSlideFrame(from, to)
    const transition = { id, side, frame, from, to, restoring: Boolean(entry.docked) }
    if (await waitForSlide(entry, id, 'ready', { transition }) && !floated.isDestroyed()) {
      // The temporary window covers the entire slide. Its transparent area must not catch clicks.
      floated.setIgnoreMouseEvents(true)
      entry.slideIgnoresMouse = true
      floated.setHasShadow(false)
      floated.setBounds(frame)
      await waitForSlide(entry, id, 'finished', { play: id })
    }
  }
  if (!floated.isDestroyed()) floated.setBounds(to)
}

async function dockWindow(entry, reducedMotion) {
  const { floated } = entry
  const bounds = floated.getBounds()
  const center = { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) }
  const display = host.getDisplayNearestPoint?.(center) ?? host.getPrimaryDisplay?.()
  const target = getDockTarget(bounds, display)
  const saved = {
    bounds, side: target.side,
    minimumSize: floated.getMinimumSize(), resizable: floated.isResizable(),
    pinned: floated.isAlwaysOnTop(), hasShadow: floated.hasShadow(),
  }
  try {
    floated.setResizable(true)
    floated.setMinimumSize(0, 0)
    await slideWindow(entry, bounds, target.bounds, target.side, reducedMotion)
    if (floated.isDestroyed()) return
    floated.setResizable(false)
    floated.setHasShadow(false)
    pin(floated, true)
    entry.docked = saved
  } catch (error) {
    if (!floated.isDestroyed()) {
      floated.setResizable(true)
      floated.setBounds(restoreBounds(saved))
      restoreWindowSettings(floated, saved)
    }
    throw error
  }
}

async function undockWindow(entry, reducedMotion) {
  const { floated, docked: saved } = entry
  const bounds = restoreBounds(saved)
  const dockedBounds = floated.getBounds()
  try {
    floated.setResizable(true)
    await slideWindow(entry, dockedBounds, bounds, saved.side, reducedMotion)
    if (floated.isDestroyed()) return
    restoreWindowSettings(floated, saved)
    entry.docked = undefined
  } catch (error) {
    if (!floated.isDestroyed()) {
      floated.setResizable(true)
      floated.setMinimumSize(0, 0)
      floated.setBounds(dockedBounds)
      floated.setResizable(false)
      floated.setHasShadow(false)
      pin(floated, true)
    }
    throw error
  }
}

async function changeDock(entry, dock, reducedMotion) {
  if (entry.transitioning) return
  entry.transitioning = true
  const { floated } = entry
  let error = ''
  try {
    if (dock && !entry.docked) await dockWindow(entry, reducedMotion)
    if (!dock && entry.docked) await undockWindow(entry, reducedMotion)
  } catch (cause) {
    error = cause instanceof Error ? cause.message : '无法调整便签窗口'
  } finally {
    entry.transitioning = false
    if (!floated.isDestroyed()) {
      if (entry.slideIgnoresMouse) {
        entry.slideIgnoresMouse = false
        floated.setIgnoreMouseEvents(false)
      }
      floated.webContents.send(channel.dockState, { side: entry.docked?.side ?? null, error })
    }
  }
}

ipcRenderer.on(channel.request, (event, message) => {
  const entry = windows.get(event.senderId)
  if (!entry || entry.floated.isDestroyed()) return
  if (message?.kind === 'pin' && typeof message.enabled === 'boolean') pin(entry.floated, message.enabled)
  if (message?.kind === 'dock' && typeof message.enabled === 'boolean') {
    void changeDock(entry, message.enabled, message.reducedMotion === true)
  }
  if (message?.kind === 'dock-slide' && entry.slide &&
      message.id === entry.slide.id && message.phase === entry.slide.phase) {
    entry.slide.finish(true)
  }
  if (message?.kind === 'changed') {
    for (const listener of listeners) listener()
  }
})

async function openFloat(id, type, editing) {
  const note = id ? await notes.get(id) : null
  if (id && !note) throw new Error('找不到便签')
  const params = new URLSearchParams({
    type: note?.type ?? (type === 'todo' ? 'todo' : 'normal'),
    isEdit: String(editing === true),
  })
  if (note) params.set('id', note.id)
  const page = window.location.protocol === 'file:' ? './dist/float.html' : new URL('float.html', window.location.href).href
  for (const [id, entry] of windows) {
    if (entry.floated.isDestroyed()) {
      entry.slide?.finish(false)
      windows.delete(id)
    }
  }
  const floated = host.createBrowserWindow(page + '?' + params, {
    ...recoverBounds(note),
    show: false,
    useContentSize: true,
    acceptFirstMouse: true,
    skipTaskbar: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    roundedCorners: false,
    webPreferences: { preload: './preload/float.js', zoomFactor: 1 },
  }, () => {
    pin(floated, note?.alwaysOnTop !== false)
    floated.show()
  })
  windows.set(floated.webContents.id, { floated })
  host.hideMainWindow()
}

window.stickyNotes = {
  list: notes.list,
  initialize: notes.initialize,
  update: notes.update,
  remove: notes.remove,
  openFloat,
  onChange(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
