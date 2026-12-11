'use strict'

/* eslint-disable @typescript-eslint/no-require-imports -- Electron 插件 preload 辅助模块由 CommonJS 运行时加载。 */

const path = require('node:path')

const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i
const WINDOWS_DRIVE_ABSOLUTE_PATTERN = /^[a-z]:[\\/]/i
const WINDOWS_UNC_PATTERN = /^(?:\\\\|\/\/)/

/**
 * 判断路径是否为带盘符或 UNC 前缀的 Windows 绝对路径。
 * @param {unknown} value 待判断的路径
 * @returns {boolean} 是否为 Windows 绝对路径
 */
function isWindowsAbsolutePath(value) {
  if (typeof value !== 'string') return false
  if (!WINDOWS_DRIVE_ABSOLUTE_PATTERN.test(value) && !WINDOWS_UNC_PATTERN.test(value)) {
    return false
  }
  return path.win32.isAbsolute(value)
}

/**
 * 判断输入是否为不能作为本地文件读取的 URL。
 * @param {unknown} value 待判断的文件引用
 * @returns {boolean} 是否包含非 file URL scheme
 */
function hasNonFileURLScheme(value) {
  if (typeof value !== 'string' || isWindowsAbsolutePath(value)) return false
  return URL_SCHEME_PATTERN.test(value) && !/^file:/i.test(value)
}

module.exports = {
  hasNonFileURLScheme,
  isWindowsAbsolutePath,
}
