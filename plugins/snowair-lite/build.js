'use strict'
const fs = require('node:fs')
const path = require('node:path')
const release = require('./release.json')
const { verified } = require('./binary.js')

async function build() {
  const output = path.join(__dirname, 'dist')
  const bin = path.join(output, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const file = path.join(bin, 'SnowAir-Lite.exe')
  if (process.env.SNOWAIR_LITE_EXE) {
    fs.copyFileSync(process.env.SNOWAIR_LITE_EXE, file)
  } else {
    const response = await fetch(release.url, { signal: AbortSignal.timeout(120000) })
    if (!response.ok || !response.url.startsWith('https://')) throw Error('Download failed ' + response.status)
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  }
  if (!verified(file)) {
    fs.unlinkSync(file)
    throw Error('SnowAir Lite SHA-256 mismatch')
  }
  // Portable config prevents the bundled copy taking over Windows logon.
  fs.writeFileSync(path.join(bin, 'config.json'), '\uFEFF' + JSON.stringify({
    common: { autoStart: false, runAsAdmin: false, languageAuto: true, updateCheckFreq: 0 }
  }), 'utf16le')
  for (const name of ['plugin.json','preload.js','binary.js','release.json','logo.png',
    'README.md','CHANGELOG.md','NOTICE','LICENSE']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(output, name))
  }
  console.log('SnowAir Lite v0.1.33 verified · ' + release.sha256)
}
build().catch(error => { console.error(error); process.exitCode = 1 })
