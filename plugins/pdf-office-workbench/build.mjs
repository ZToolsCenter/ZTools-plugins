import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const target = 'dist/preload/node_modules'
execFileSync(process.execPath, [process.env.npm_execpath, 'ci', '--prefix', 'preload', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund'], { stdio: 'inherit' })
rmSync('dist', { recursive: true, force: true })
mkdirSync(target, { recursive: true })
for (const entry of ['index.html', 'logo.svg', 'plugin.json', 'src', 'preload']) {
  cpSync(entry, 'dist/' + entry, { recursive: true, filter: file => !file.endsWith('node_modules') })
}
// 仅拷贝运行必需的可读源文件，保留许可证，不打包原生 canvas 和调试映射。
for (const name of ['fflate', 'pdf-lib', '@pdf-lib', 'tslib', 'pako']) {
  cpSync('preload/node_modules/' + name, target + '/' + name, {
    recursive: true,
    filter: file => !file.endsWith('.map') && !file.endsWith('.min.js') &&
      !/pdf-lib[/\\](dist|es|ts3\.4|src)$/.test(file)
  })
}
for (const name of ['LICENSE', 'legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs', 'cmaps']) {
  const file = '/pdfjs-dist/' + name
  cpSync('preload/node_modules' + file, target + file, { recursive: true })
}
