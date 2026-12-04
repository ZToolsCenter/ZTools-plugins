'use strict'

const { ipcRenderer } = require('electron')
const { readCatalogIcon } = require('./catalog-icon.cjs')
const host = window.ztools
let data
let listener
let configListener

ipcRenderer.on('sdqd:box:data', (_event, next) => {
  data = next
  listener?.(next)
})
ipcRenderer.on('sdqd:box:config', (_event, next) => {
  if (data) data.config = next
  configListener?.(next)
})
window.sdqdBox = {
  dark: () => host.isDarkColors(),
  onTheme: callback => host.onThemeChange(callback),
  onData(callback) {
    listener = callback
    if (data) callback(data)
  },
  onConfig(callback) { configListener = callback },
  send: (action, payload) => host.sendToParent('sdqd:box:action', action, payload),
  pathForFile: file => host.getPathForFile(file),
  catalogIcon: reference => readCatalogIcon(host, reference),
  icon(reference) {
    if (typeof reference !== 'string' || !reference.startsWith('attachment/')) return reference
    const data = host.db.getAttachment(reference)
    const type = host.db.getAttachmentType(reference)
    return data && /^image\//.test(type ?? '') ? 'data:' + type + ';base64,' + Buffer.from(data).toString('base64') : ''
  },
}
