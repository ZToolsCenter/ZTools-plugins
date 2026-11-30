/**
 * 通过宿主桌面能力打开本机路径和工作区目录。
 */

const fs = require("node:fs");
const path = require("node:path");
const { requireWorkspace } = require("./workspaces");

/**
 * 使用系统默认应用打开一个已经解析的本机路径。
 * @param {string} targetPath 待打开的文件或目录绝对路径。
 * @returns {unknown} ZTools 打开路径结果。
 * @throws {Error} 路径为空、不存在或不是绝对路径时抛出。
 */
function openPath(targetPath) {
  const resolved = path.resolve(String(targetPath || ""));
  if (
    !targetPath ||
    !path.isAbsolute(String(targetPath)) ||
    !fs.existsSync(resolved)
  )
    throw new Error("要打开的本机路径不存在");
  return window.ztools?.shellOpenPath?.(resolved);
}

/**
 * 使用系统默认应用打开工作区目录。
 * @param {string} workspaceId 工作区标识。
 * @returns {unknown} ZTools 打开路径结果。
 * @throws {Error} 工作区不存在时抛出。
 */
function openWorkspace(workspaceId) {
  const workspace = requireWorkspace(workspaceId);
  return window.ztools?.shellOpenPath?.(workspace.path);
}

module.exports = {
  openPath,
  openWorkspace,
};
