'use strict'
const fs = require('node:fs')
const crypto = require('node:crypto')
const path = require('node:path')
const release = require('./release.json')

function verified(file) {
  const stat = fs.statSync(file)
  return stat.isFile() && stat.size === release.size &&
    crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === release.sha256
}

function executable(root, appData) {
  // Only reuse the registered Lite binary if it matches this exact release.
  if (appData) {
    try {
      const stateFile = path.join(appData, 'SnowAir', 'local.json')
      const bytes = fs.readFileSync(stateFile)
      const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf16le' : 'utf8'
      const file = JSON.parse(bytes.toString(encoding).replace(/^\uFEFF/, '')).state?.autoStartExe
      if (typeof file === 'string' && /^[A-Za-z]:[\\/]/.test(file) &&
          path.basename(file).toLowerCase() === 'snowair-lite.exe' && verified(file)) return file
    } catch {
      // Missing or unreadable local state is normal on a first run.
    }
  }
  const dir = root.replace(/\.asar$/i, '.asar.unpacked')
  const file = path.join(dir, 'bin', 'SnowAir-Lite.exe')
  if (!fs.existsSync(path.join(dir, 'bin', 'config.json')) || !verified(file)) {
    throw new Error('内置程序不完整或版本不符，请重新安装轻雪截图插件')
  }
  return file
}

module.exports = { verified, executable }
