'use strict'

/* eslint-disable @typescript-eslint/no-require-imports -- Electron 插件 preload 使用 CommonJS。 */

const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const { hasNonFileURLScheme } = require('./local-file-reference')

// Vue、React 模板与 CLI 使用相同的默认图标，按文件内容判断，改名不能绕过。
const DEFAULT_LOGO_SHA256 = '8912367f96e8b21c9bf5e138415347c61eca8d93abccd59650a6b81aaecbd0f6'
const DEFAULT_PLUGIN_LOGO_MESSAGE = 'logo不能使用默认图标，可以使用ai生成svg转png图标'

/**
 * 判断图标内容是否与模板默认图标一致，供两种发布方式共用。
 * @param {Buffer} content 图标文件的原始字节
 * @returns {boolean} 是否为默认图标
 */
function isDefaultPluginLogo(content) {
  return createHash('sha256').update(content).digest('hex') === DEFAULT_LOGO_SHA256
}

/**
 * 检查闭源插件 plugin.json 实际指定的本地图标，不扫描其他文件或发起网络请求。
 * @param {string} projectPath plugin.json 所在的插件目录
 * @param {unknown} logo plugin.json 中的 logo 字段
 * @returns {Promise<string>} 默认图标的拦截提示，通过时返回空字符串
 */
async function validateLocalPluginLogo(projectPath, logo) {
  // 保留既有空图标、远程图标行为；此处只补上本地默认图标拦截。
  if (typeof logo !== 'string' || !logo || hasNonFileURLScheme(logo)) return ''
  const candidate = /^file:/i.test(logo) ? fileURLToPath(logo) : path.resolve(projectPath, logo)
  const [root, target] = await Promise.all([fs.realpath(projectPath), fs.realpath(candidate)])
  const relative = path.relative(root, target)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('插件图标必须位于项目目录内')
  }
  return isDefaultPluginLogo(await fs.readFile(target)) ? DEFAULT_PLUGIN_LOGO_MESSAGE : ''
}

module.exports = { DEFAULT_PLUGIN_LOGO_MESSAGE, isDefaultPluginLogo, validateLocalPluginLogo }
