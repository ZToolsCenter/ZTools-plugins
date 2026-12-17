'use strict'
const { spawn } = require('node:child_process')
const path = require('node:path')
const { executable } = require('./binary.js')

const modes = { capture: [], long: ['--enter=long'], pin: ['--enter=pin'],
  ocr: ['--enter=ocr'], video: ['--enter=video'] }
let starting = false

async function launch(args) {
  if (starting) return
  starting = true
  const api = window.ztools
  try {
    const file = executable(__dirname, process.env.APPDATA)
    await api.hideMainWindow()
    // Wait until the launcher has disappeared from the composited desktop.
    await new Promise(resolve => setTimeout(resolve, 180))
    await new Promise((resolve, reject) => {
      const child = spawn(file, ['--auto-quit=true', ...args], {
        cwd: path.dirname(file), shell: false, detached: true, stdio: 'ignore'
      })
      child.once('error', reject)
      child.once('spawn', () => { child.unref(); resolve() })
    })
  } catch (error) {
    await api.showNotification('轻雪截图启动失败 · ' + (error.code || error.message))
  } finally {
    starting = false
    await api.outPlugin()
  }
}

window.exports = Object.fromEntries(Object.entries(modes).map(([code, args]) =>
  [code, { mode: 'none', args: { enter: () => launch(args) } }]))
