import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src-ztools')
const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8'))
const preloadEntry = path.join(pluginRoot, manifest.preload)
const preloadRoot = path.dirname(preloadEntry)

/**
 * 列出 preload 目录下全部 JavaScript 文件，跳过构建时复制的第三方依赖。
 * @param {string} directory 待遍历目录。
 * @returns {string[]} 文件绝对路径。
 */
function listScripts(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : listScripts(target)
    return entry.name.endsWith('.js') ? [target] : []
  })
}

if (!fs.existsSync(preloadEntry)) throw new Error(`plugin.json preload entry is missing: ${manifest.preload}`)
const scripts = listScripts(preloadRoot)
// preload 以可读 CommonJS 原样交付，逐个文件做语法检查，覆盖延迟 require 的模块。
for (const file of scripts) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' })
console.log(`preload syntax OK: ${scripts.length} files under ${path.relative(process.cwd(), preloadRoot)}`)
