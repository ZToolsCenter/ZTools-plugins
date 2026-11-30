/**
 * 图片附件仓库的延迟单例，以及页面读写图片附件的桥接操作。
 */

const { getPluginDataPaths } = require("./plugin-data");

let attachmentStore = null;

/**
 * 延迟创建图片附件存储，确保宿主用户数据目录已经注入。
 * @returns {ReturnType<typeof createAttachmentStore>} 图片附件存储实例。
 * @throws {Error} ZTools 用户数据目录不可用时抛出。
 */
function getAttachmentStore() {
  if (!attachmentStore) {
    const { createAttachmentStore } = require("./storage/attachment-store");
    attachmentStore = createAttachmentStore(getPluginDataPaths().pluginDataRoot);
  }
  return attachmentStore;
}

/**
 * 将用户选择或粘贴的图片保存到内容寻址附件仓库。
 * @param {{bytes: unknown, mediaType?: string, name?: string}} input 图片字节和元数据。
 * @returns {Record<string, unknown>} 可写入会话的轻量图片引用。
 * @throws {Error} 图片无效、超限或保存失败时抛出。
 */
function saveImageAttachment(input) {
  return getAttachmentStore().saveImage(input);
}

/**
 * 读取图片附件并生成仅供当前界面预览的数据地址。
 * @param {string} attachmentId 图片附件标识。
 * @returns {{mediaType: string, dataUrl: string}} 图片媒体类型和预览地址。
 * @throws {Error} 图片附件不存在或已损坏时抛出。
 */
function readImageAttachment(attachmentId) {
  const image = getAttachmentStore().readImage(attachmentId);
  return {
    mediaType: image.mediaType,
    dataUrl: `data:${image.mediaType};base64,${image.bytes.toString("base64")}`,
  };
}

module.exports = {
  getAttachmentStore,
  saveImageAttachment,
  readImageAttachment,
};
