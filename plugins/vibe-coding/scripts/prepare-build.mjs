import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptsDir = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(scriptsDir, '..')
const pluginRoot = path.join(projectRoot, 'src-ztools')
const pageBuildDirectory = path.join(pluginRoot, 'dist')
const preloadDependencyDirectory = path.join(pluginRoot, 'preload', 'node_modules')

// 插件版本以 src-ztools/plugin.json 为准；package.json 必须同步，避免发布产物与源码版本不一致。
const manifestVersion = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8')).version
const packageVersion = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).version
if (manifestVersion !== packageVersion) {
  throw new Error(`Version mismatch: src-ztools/plugin.json is ${manifestVersion} but package.json is ${packageVersion}`)
}

/**
 * 递归删除目录中的 Finder 元数据，避免 Vite 清空构建目录时被锁定文件阻塞。
 * @param {string} directory 待清理目录。
 * @returns {void} 无返回值。
 */
function removeFinderMetadata(directory) {
  if (!fs.existsSync(directory)) return
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name)
    if (entry.name === '.DS_Store' && entry.isFile()) {
      try { fs.unlinkSync(target) } catch { /* 锁定文件交由后续删除统一报告。 */ }
    } else if (entry.isDirectory()) {
      removeFinderMetadata(target)
    }
  }
}

/**
 * 删除上一次构建复制的目录；优先原子改名，降低文件占用导致的竞争。
 * @param {string} directory 待删除目录。
 * @returns {void} 无返回值。
 */
function removeGeneratedDirectory(directory) {
  if (!fs.existsSync(directory)) return
  const tombstone = `${directory}.old-${process.pid}`
  try { fs.renameSync(directory, tombstone) } catch { /* 改名失败时回退为直接删除。 */ }
  const target = fs.existsSync(tombstone) ? tombstone : directory
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

removeFinderMetadata(pageBuildDirectory)
// preload 依赖每次构建都从根目录 node_modules 重新复制，避免残留已移除或已升级的旧版本。
removeGeneratedDirectory(preloadDependencyDirectory)
