'use strict'

const { ipcRenderer } = require('electron')
const { createNoteStore } = require('./notes')
const channel = require('./window-channel')
const host = window.ztools
const notes = createNoteStore(host)

function changed() {
  host.sendToParent(channel.request, { kind: 'changed' })
}

function isBounds(bounds) {
  return bounds && Number.isInteger(bounds.x) && Number.isInteger(bounds.y) &&
    Number.isInteger(bounds.width) && bounds.width > 0 &&
    Number.isInteger(bounds.height) && bounds.height > 0
}

window.stickyFloat = {
  get: notes.get,
  takeGuide: notes.takeGuide,
  async create(input) {
    const note = await notes.create(input)
    changed()
    return note
  },
  async update(id, patch, updateTimestamp, notify = true) {
    const note = await notes.update(id, patch, updateTimestamp)
    if (notify) changed()
    return note
  },
  geometry() {
    return { winWidth: window.outerWidth, winHeight: window.outerHeight, winX: window.screenX, winY: window.screenY }
  },
  pin(enabled) {
    host.sendToParent(channel.request, { kind: 'pin', enabled: enabled === true })
  },
  dock(enabled) {
    host.sendToParent(channel.request, {
      kind: 'dock',
      enabled: enabled === true,
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    })
  },
  acknowledgeSlide(id, phase) {
    host.sendToParent(channel.request, { kind: 'dock-slide', id, phase })
  },
  onDockChange(listener) {
    function onState(_event, state) {
      const transition = state?.transition
      if (transition && Number.isInteger(transition.id) && ['left', 'right'].includes(transition.side) &&
        typeof transition.restoring === 'boolean' &&
        [transition.frame, transition.from, transition.to].every(isBounds)) {
        listener({ transition })
        return
      }
      if (Number.isInteger(state?.play)) {
        listener({ play: state.play })
        return
      }
      if (!state || ![null, 'left', 'right'].includes(state.side)) return
      listener({ side: state.side, error: typeof state.error === 'string' ? state.error : '' })
    }
    ipcRenderer.on(channel.dockState, onState)
    return () => ipcRenderer.removeListener(channel.dockState, onState)
  },
  close() {
    window.close()
  },
}
