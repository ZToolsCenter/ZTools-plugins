'use strict'

/* eslint-disable @typescript-eslint/no-require-imports -- Electron 插件 preload 使用 CommonJS。 */

const fs = require('node:fs/promises')
const path = require('node:path')
const { validateLocalPluginLogo } = require('./plugin-logo-validation')

/**
 * 只读检查闭源插件的图标及构建产物，不执行构建、安装依赖或修改项目文件。
 * @param {{projectPath:string}} input plugin.json 所在的插件根目录
 * @returns {Promise<{success:boolean,error?:string}>} 缺少产物时返回手动构建提示
 */
async function validatePluginBuild(input) {
  const projectPath = input?.projectPath
  if (typeof projectPath !== 'string' || !path.isAbsolute(projectPath)) {
    return { success: false, error: '插件项目路径无效' }
  }
  try {
    const config = JSON.parse(await fs.readFile(path.join(projectPath, 'plugin.json'), 'utf8'))
    // 先校验图标，再判断是否需要 dist，静态及无页面插件同样禁止默认图标。
    const logoError = await validateLocalPluginLogo(projectPath, config.logo)
    if (logoError) return { success: false, error: logoError }
    const main = typeof config.main === 'string' ? config.main.replace(/\\/g, '/') : ''
    // 静态页面和无页面插件不依赖 dist，继续使用宿主原有的打包校验。
    if (!path.posix.normalize(main).startsWith('dist/')) return { success: true }

    const distLabel = path.basename(projectPath) === 'src-ztools' ? 'src-ztools/dist' : 'dist'
    const guidance = '请先在项目根目录执行 npm run build，构建完成后再提交审核。'
    const distStat = await statIfExists(path.join(projectPath, 'dist'))
    if (!distStat?.isDirectory()) {
      return { success: false, error: `未找到 ${distLabel} 构建目录。${guidance}` }
    }
    const mainStat = await statIfExists(path.resolve(projectPath, main))
    if (!mainStat?.isFile()) {
      return { success: false, error: `构建产物不完整，未找到入口文件 ${main}。${guidance}` }
    }
    return { success: true }
  } catch (error) {
    return { success: false, error: `检查插件构建产物失败：${error.message}` }
  }
}

/**
 * 将不存在的文件转换为空结果，其余文件系统错误保持原样。
 * @param {string} filePath 待检查的文件或目录
 * @returns {Promise<import('node:fs').Stats|null>} 文件状态
 */
async function statIfExists(filePath) {
  try {
    return await fs.stat(filePath)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

module.exports = { validatePluginBuild }
