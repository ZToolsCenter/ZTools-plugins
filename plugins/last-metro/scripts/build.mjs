// Both the ZTools developer loader and a standalone browser use the same entry.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const manifest = JSON.parse(readFileSync('plugin.json', 'utf8'))
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
if (manifest.version !== pkg.version || manifest.name !== pkg.name) {
  throw new Error('plugin.json 与 package.json 的名称或版本不一致')
}

function verifyTree(dir) {
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    if (file.isDirectory()) verifyTree(join(dir, file.name))
    else if (!file.isFile() || !/\.(js|css|svg|woff2|png|webp|wav|mp3)$/.test(file.name)) {
      throw new Error('请检查资源 ' + join(dir, file.name))
    }
  }
}
verifyTree('src')
rmSync('dist', { recursive: true, force: true })
mkdirSync('dist')
for (const path of ['index.html', 'plugin.json', 'logo.png', 'runtime.js', 'src']) {
  cpSync(path, join('dist', path), { recursive: true })
}

const html = readFileSync(join('dist', manifest.main), 'utf8')
const refs = html.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)=["']([^"']+)["']/gi)
for (const path of [manifest.logo, ...Array.from(refs, match => match[1])]) {
  if (path.includes('..') || /^[/\\]|:/.test(path) || !statSync(join('dist', path)).isFile()) {
    throw new Error('请检查入口资源 ' + path)
  }
}
console.log(manifest.title, manifest.version, '→ dist/plugin.json')
