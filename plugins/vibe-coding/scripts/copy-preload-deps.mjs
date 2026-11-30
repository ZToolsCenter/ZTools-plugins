import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const preloadRoot = path.join(projectRoot, 'src-ztools', 'preload')
const sourceModules = path.join(projectRoot, 'node_modules')
const targetModules = path.join(preloadRoot, 'node_modules')

/**
 * 读取 JSON 文件。
 * @param {string} file 文件路径。
 * @returns {Record<string, any>} 解析结果。
 */
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

const preloadManifest = readJson(path.join(preloadRoot, 'package.json'))
const projectManifest = readJson(path.join(projectRoot, 'package.json'))
const declared = Object.keys(preloadManifest.dependencies || {})

// preload 依赖必须同时登记在项目根 package.json，由根目录锁文件固定实际安装版本。
for (const name of declared) {
  if (!projectManifest.dependencies?.[name]) {
    throw new Error(`preload dependency "${name}" must also be declared in package.json dependencies`)
  }
}

/**
 * 将依赖及其运行时依赖原样复制到 preload 同级 node_modules，保持未打包且可读。
 * @param {string} name 依赖包名。
 * @param {Set<string>} copied 已复制的包名。
 * @returns {void} 无返回值。
 */
function copyDependency(name, copied) {
  if (copied.has(name)) return
  copied.add(name)
  const source = path.join(sourceModules, name)
  if (!fs.existsSync(source)) throw new Error(`${name} dependency is missing; run npm install before building`)
  const target = path.join(targetModules, name)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.cpSync(source, target, {
    recursive: true,
    filter: (file) => path.basename(file) !== '.DS_Store',
  })
  console.log(`Copied preload dependency: ${path.relative(projectRoot, target)}`)
  const manifest = readJson(path.join(source, 'package.json'))
  for (const child of Object.keys(manifest.dependencies || {})) {
    // 包内自带 node_modules 的依赖已随目录复制，只有提升到根目录的依赖需要单独复制。
    if (!fs.existsSync(path.join(source, 'node_modules', child))) copyDependency(child, copied)
  }
}

const copied = new Set()
for (const name of declared) copyDependency(name, copied)
