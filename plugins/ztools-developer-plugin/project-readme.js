'use strict'

/* eslint-disable @typescript-eslint/no-require-imports -- Electron 插件 preload 辅助模块由 CommonJS 运行时加载。 */

const fs = require('node:fs')
const path = require('node:path')

const MAX_PROJECT_README_SIZE = 2 * 1024 * 1024

/**
 * 读取插件项目根目录下固定名称的 README.md。
 * @param {{projectPath:string,configPath?:string|null}} input 当前开发项目与配置路径
 * @returns {Promise<{content:string}>} README Markdown 原文
 */
async function readProjectReadme(input) {
  if (typeof input?.projectPath !== 'string' || !input.projectPath.trim()) {
    throw new Error('插件项目未绑定有效路径')
  }

  let projectRoot
  try {
    projectRoot = await fs.promises.realpath(path.resolve(input.projectPath))
  } catch {
    throw new Error('插件项目目录不存在或无法访问')
  }
  const projectStats = await fs.promises.stat(projectRoot)
  if (!projectStats.isDirectory()) throw new Error('插件项目路径不是目录')

  // 新模板的 plugin.json 位于 src-ztools；开发项目登记路径因此可能指向该子目录。
  if (typeof input.configPath === 'string' && input.configPath.trim()) {
    let configPath
    try {
      configPath = await fs.promises.realpath(path.resolve(input.configPath))
    } catch {
      throw new Error('plugin.json 不存在或无法访问')
    }
    if (path.basename(configPath) !== 'plugin.json') throw new Error('插件配置文件无效')
    const configDirectory = path.dirname(configPath)
    const configProjectRoot =
      path.basename(configDirectory) === 'src-ztools'
        ? path.dirname(configDirectory)
        : configDirectory
    const projectRelative = path.relative(configProjectRoot, projectRoot)
    if (projectRelative !== '' && projectRelative !== 'src-ztools') {
      throw new Error('插件项目路径与 plugin.json 不匹配')
    }
    projectRoot = configProjectRoot
  }

  const readmeCandidate = path.join(projectRoot, 'README.md')
  let readmePath
  try {
    readmePath = await fs.promises.realpath(readmeCandidate)
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error('项目根目录未找到 README.md')
    throw new Error('README.md 无法访问')
  }
  const relativePath = path.relative(projectRoot, readmePath)
  if (relativePath.startsWith(`..${path.sep}`) || relativePath === '..' || path.isAbsolute(relativePath)) {
    throw new Error('README.md 必须位于插件项目根目录')
  }

  const readmeStats = await fs.promises.stat(readmePath)
  if (!readmeStats.isFile()) throw new Error('README.md 不是普通文件')
  if (readmeStats.size > MAX_PROJECT_README_SIZE) {
    throw new Error('README.md 不能超过 2MB')
  }

  const content = await fs.promises.readFile(readmePath, 'utf8')
  if (!content.trim()) throw new Error('README.md 内容为空')
  return { content }
}

module.exports = { readProjectReadme }
