'use strict'

const path = require('node:path')

function readCatalogIcon(host, reference) {
  const prefix = 'ztools-icon://'
  if (typeof reference !== 'string' || !reference.startsWith(prefix)) return ''
  try {
    // The host icon protocol is registered for built-in plugins only.
    const filename = decodeURIComponent(reference.slice(prefix.length))
    return path.isAbsolute(filename) ? host.getFileIcon(filename) || '' : ''
  } catch {
    return ''
  }
}

module.exports = { readCatalogIcon }
