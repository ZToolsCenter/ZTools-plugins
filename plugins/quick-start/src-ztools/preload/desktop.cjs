'use strict'

const { ipcRenderer } = require('electron')
const { release } = require('node:os')

function windowMaterial() {
  if (process.platform === 'darwin') {
    return { transparent: true, vibrancy: 'under-window', visualEffectState: 'active' }
  }
  if (process.platform === 'win32' && Number(release().split('.')[2]) >= 22621) {
    return { backgroundMaterial: 'acrylic' }
  }
  return { transparent: true }
}

function createDesktopController(host, onAction) {
  const windows = new Map()
  const states = new Map()
  let timer

  function forget(id) {
    const entry = windows.get(id)
    windows.delete(id)
    if (entry && !entry.win.isDestroyed()) entry.win.destroy()
    if (!windows.size) {
      clearInterval(timer)
      timer = undefined
    }
  }

  function saveBounds() {
    for (const [id, { win }] of windows) {
      if (win.isDestroyed()) { forget(id); continue }
      const bounds = win.getBounds()
      const prior = states.get(id) ?? {}
      if (bounds.height <= 35 && !prior.bounds) continue
      if (bounds.height <= 35) bounds.height = prior.bounds.height
      if (JSON.stringify(prior.bounds) === JSON.stringify(bounds)) continue
      const config = { ...prior, bounds }
      states.set(id, config)
      host.dbStorage.setItem('desktopBox/' + id, config)
    }
  }

  function update(group, config) {
    const entry = windows.get(group.id)
    if (!entry || entry.win.isDestroyed()) return
    entry.group = group
    if (entry.loaded) entry.win.webContents.send('sdqd:box:data', { group, config: states.get(group.id), settings: config })
  }

  function show(group, settings, oldConfig) {
    const id = group.id
    const entry = windows.get(id)
    if (entry && !entry.win.isDestroyed()) {
      update(group, settings)
      entry.win.showInactive()
      return
    }
    const stored = host.dbStorage.getItem('desktopBox/' + id)
    const saved = stored && typeof stored === 'object' ? stored : oldConfig || {}
    const config = { ...saved, auto: Boolean(saved.auto), mode: (saved.mode ?? saved.showMode) === 'list' ? 'list' : 'app' }
    const validBounds = saved.bounds && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(saved.bounds[key]))
    const visibleBounds = validBounds && host.getAllDisplays().some(({ workArea }) =>
      saved.bounds.x >= workArea.x && saved.bounds.y >= workArea.y &&
      saved.bounds.x + 40 <= workArea.x + workArea.width &&
      saved.bounds.y + 30 <= workArea.y + workArea.height)
    states.set(id, config)
    const win = host.createBrowserWindow('dist/box.html', {
      width: 272, height: 236, ...(visibleBounds ? saved.bounds : {}),
      show: false, backgroundColor: '#00000000', frame: false, ...windowMaterial(),
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
      acceptFirstMouse: true, webPreferences: { preload: 'preload/box.cjs' },
    }, () => {
      const current = windows.get(id)
      if (!current || win.isDestroyed() || current.win.id !== win.id) return
      current.loaded = true
      config.bounds = win.getBounds()
      update(current.group, settings)
      if (config.auto) { win.setResizable(false); win.setSize(config.bounds.width, 30) }
      win.showInactive()
    })
    windows.set(id, { win, group, loaded: false })
    timer ??= setInterval(saveBounds, 500)
  }

  function sync(groups, settings, desktop) {
    const desired = groups.filter(group => group.desktopBoxId)
    for (const id of windows.keys()) if (!desired.some(group => group.id === id)) forget(id)
    for (const group of desired) {
      const config = desktop[group.desktopBoxId] || desktop[group.id]
      if (windows.get(group.id)?.win.isDestroyed() !== false) show(group, settings, config)
      else update(group, settings)
    }
  }

  ipcRenderer.on('sdqd:box:action', (event, action, payload) => {
    const entry = [...windows.values()].find(({ win }) =>
      !win.isDestroyed() && win.webContents.id === event.senderId)
    if (!entry) return
    const { win, group } = entry
    const config = states.get(group.id)
    if (action === 'hover') {
      if (config.auto) win.setSize(config.bounds.width, payload ? config.bounds.height : 30)
      return
    }
    if (action === 'config') {
      saveBounds()
      const current = states.get(group.id)
      const next = {
        ...current,
        auto: typeof payload?.auto === 'boolean' ? payload.auto : current.auto,
        mode: ['app', 'list'].includes(payload?.mode) ? payload.mode : current.mode,
      }
      states.set(group.id, next)
      host.dbStorage.setItem('desktopBox/' + group.id, next)
      win.setResizable(!next.auto)
      win.setSize(next.bounds.width, next.bounds.height)
      win.webContents.send('sdqd:box:config', next)
      return
    }
    onAction(group.id, action, payload)
  })
  window.addEventListener('unload', () => { clearInterval(timer) }, { once: true })
  return { sync }
}

module.exports = { createDesktopController }
