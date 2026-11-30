/**
 * 工作区索引：登记、创建、导入、移除工作区，以及侧边栏折叠状态。
 */

const { createWorkspaceStore } = require("./storage/workspace-store");
const { getPluginDataPaths } = require("./plugin-data");
const { STORAGE_KEYS, readStorage, writeStorage } = require("./settings");

let workspaceStore = null;

/**
 * 延迟创建工作区索引服务，确保根目录来自当前插件隔离域。
 * @returns {ReturnType<typeof createWorkspaceStore>} 工作区索引服务。
 * @throws {Error} 插件数据目录或宿主存储不可用时抛出。
 */
function getWorkspaceStore() {
  if (!workspaceStore) {
    workspaceStore = createWorkspaceStore({
      read: readStorage,
      write: writeStorage,
      storageKey: STORAGE_KEYS.workspaces,
      rootDirectory: getPluginDataPaths().workspaceRoot,
    });
  }
  return workspaceStore;
}

/**
 * 读取全部已登记工作区。
 * @returns {Array<Record<string, unknown>>} 有效工作区记录。
 */
function getWorkspaces() {
  return getWorkspaceStore().list();
}

/**
 * 根据标识获取已登记工作区。
 * @param {unknown} workspaceId 工作区标识。
 * @returns {Record<string, unknown>} 匹配的工作区。
 * @throws {Error} 工作区未登记时抛出。
 */
function requireWorkspace(workspaceId) {
  const workspace = getWorkspaceStore().get(workspaceId);
  if (!workspace) throw new Error("工作区不存在或已被移除");
  return workspace;
}

/**
 * 创建一个只包含空目录的工作区并登记到本地索引。
 * @param {{name?: unknown}} input 工作区创建参数。
 * @returns {Record<string, unknown>} 已创建工作区。
 * @throws {Error} 工作区名称无效或目录创建失败时抛出。
 */
function createWorkspace(input = {}) {
  return getWorkspaceStore().create(input.name);
}

/**
 * 选择并登记一个本地文件夹，不修改文件夹内容。
 * @returns {Record<string, unknown>|null} 已登记工作区；用户取消时返回空值。
 */
function importWorkspace() {
  const selected = window.ztools?.showOpenDialog?.({
    properties: ["openDirectory", "createDirectory"],
  });
  const root = Array.isArray(selected) ? selected[0] : null;
  return root ? getWorkspaceStore().register(root) : null;
}

/**
 * 保存侧边栏工作区的折叠状态。
 * @param {string[]} workspaceIds 已折叠工作区标识。
 * @returns {boolean} 是否完成写入。
 */
function saveCollapsedWorkspaces(workspaceIds) {
  const validIds = new Set(getWorkspaces().map((item) => item.id));
  const normalized = Array.isArray(workspaceIds)
    ? [...new Set(workspaceIds.filter((id) => validIds.has(id)))]
    : [];
  return writeStorage(STORAGE_KEYS.collapsedWorkspaces, normalized);
}

/**
 * 读取侧边栏已折叠的工作区标识。
 * @returns {unknown} 已保存的折叠标识；未保存时为空数组。
 */
function readCollapsedWorkspaceIds() {
  return readStorage(STORAGE_KEYS.collapsedWorkspaces, []);
}

module.exports = {
  getWorkspaces,
  requireWorkspace,
  createWorkspace,
  importWorkspace,
  saveCollapsedWorkspaces,
  readCollapsedWorkspaceIds,
};
