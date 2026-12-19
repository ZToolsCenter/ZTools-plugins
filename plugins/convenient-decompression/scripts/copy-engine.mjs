/**
 * 把引擎资源复制到插件目录：
 *   - 7z-wasm 的胶水代码与 WASM → src-ztools/preload/vendor/7z-wasm
 *   - fflate 的 UMD 单文件 → src-ztools/preload/vendor/fflate
 *   - zip.js 的 CJS 单文件 → src-ztools/preload/vendor/zipjs（大 ZIP 的流式解压通道）
 *
 * 插件运行时只认自身目录，node_modules 不会被一起打包，
 * 所以引擎必须在构建时随插件目录一起落盘。
 *
 * 原生 7-Zip（vendor/native-7z）是**离线兜底**版本：`npm run build` 不会联网，
 * 需要手动刷新时执行 `npm run prepare:engine`（或 fetch-native-7z.mjs）；
 * 新装用户在运行期会自动检查并准备最新引擎，详见 README「引擎更新」。
 */

import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const vendorRoot = join(projectRoot, 'src-ztools', 'preload', 'vendor')

function resolvePackageDir(pkg) {
  return dirname(require.resolve(`${pkg}/package.json`))
}

function copyFiles(pkg, targetDir, files) {
  const pkgDir = resolvePackageDir(pkg)
  mkdirSync(targetDir, { recursive: true })
  for (const [source, name] of files) {
    const from = join(pkgDir, source)
    if (!existsSync(from)) throw new Error(`缺少 ${pkg} 资源文件：${from}`)
    copyFileSync(from, join(targetDir, name || source))
  }
  console.log(`[copy-engine] 已复制 ${pkg} 引擎到 ${targetDir}`)
}

copyFiles('7z-wasm', join(vendorRoot, '7z-wasm'), [
  ['7zz.umd.js'],
  ['7zz.wasm'],
  ['License.txt'],
  ['unRarLicense.txt']
])

// UMD 单文件同时支持 CommonJS（子进程 require）与浏览器，不依赖包内其他模块
copyFiles('fflate', join(vendorRoot, 'fflate'), [
  ['umd/index.js', 'fflate.js'],
  ['LICENSE', 'License.txt']
])

// zip.js：只依赖 node:url，可直接在子进程里 require，用于超大 ZIP 的流式读写
copyFiles('@zip.js/zip.js', join(vendorRoot, 'zipjs'), [
  ['index.cjs', 'zip.cjs'],
  ['LICENSE', 'License.txt']
])

// 原生 7-Zip：构建期由 scripts/fetch-native-7z.mjs 获取，这里仅检查
for (const arch of ['x64', 'x86']) {
  const exe = join(vendorRoot, 'native-7z', arch, '7z.exe')
  if (!existsSync(exe)) {
    console.warn(`[copy-engine] 缺少原生引擎 ${arch}/7z.exe，运行时会退回 7z-wasm（执行 npm run prepare:engine 补齐，离线可用 --use-cached）`)
  }
}
