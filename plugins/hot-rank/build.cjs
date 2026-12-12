const fs = require('node:fs')
fs.rmSync('dist', { recursive: true, force: true })
fs.mkdirSync('dist')
for (const file of ['plugin.json', 'index.html', 'logo.svg', 'ui', 'preload']) {
  fs.cpSync(file, 'dist/' + file, { recursive: true })
}
