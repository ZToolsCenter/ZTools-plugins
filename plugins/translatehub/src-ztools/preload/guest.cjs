'use strict'

const { ipcRenderer } = require('electron')

// Keep the shortcut available while the provider's source editor owns focus.
window.addEventListener('keydown', event => {
  if (event.code === 'Escape') {
    event.preventDefault()
    ipcRenderer.sendToHost('translatehub-escape')
  }
}, true)
