/**
 * 延迟解析宿主为当前插件分配的数据目录布局，整个 preload 生命周期共享一份。
 */

const { createPluginDataPaths } = require("./storage/data-paths");

let pluginDataPaths = null;

/**
 * 延迟解析宿主为当前插件分配的专属数据目录布局。
 * @returns {ReturnType<typeof createPluginDataPaths>} 插件文件系统数据目录布局。
 * @throws {Error} 宿主未提供有效插件数据目录时抛出。
 */
function getPluginDataPaths() {
  if (!pluginDataPaths) {
    pluginDataPaths = createPluginDataPaths((name) => window.ztools?.getPath?.(name));
  }
  return pluginDataPaths;
}

module.exports = {
  getPluginDataPaths,
};
