/**
 * 插件存储键、设置默认值、可选项与规范化规则的唯一来源。
 * 页面只消费这里返回的已规范化值，不再自行复制范围和默认值。
 */

const STORAGE_KEYS = {
  workspaces: "zvc:workspaces",
  selectedModel: "zvc:selected-model",
  autoApproveTools: "zvc:auto-approve-tools",
  activeConversation: "zvc:active-conversation",
  collapsedWorkspaces: "zvc:collapsed-workspaces",
  streamBatchIntervalMs: "zvc:stream-batch-interval-ms",
  autoCompactionThresholdPercent: "zvc:auto-compaction-threshold-percent",
  toolConcurrencyLimit: "zvc:tool-concurrency-limit",
};

const DEFAULT_STREAM_BATCH_INTERVAL_MS = 50;
const MAX_STREAM_BATCH_INTERVAL_MS = 1000;
const DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT = 70;
const DEFAULT_TOOL_CONCURRENCY_LIMIT = 10;
const MAX_TOOL_CONCURRENCY_LIMIT = 50;

// 设置界面可选值；页面通过 getInitialState().settingOptions 读取，避免两端各维护一份。
const SETTING_OPTIONS = Object.freeze({
  streamBatchIntervalMs: Object.freeze([0, 20, 30, 50, 100, 200]),
  autoCompactionThresholdPercent: Object.freeze([50, 60, 70, 75, 80, 85, 90, 95]),
  toolConcurrencyLimit: Object.freeze([1, 2, 3, 5, 10, 15, 20]),
});

/**
 * 从 ZTools 插件存储读取值，并在缺失或异常时返回默认值。
 * @param {string} key 存储键。
 * @param {unknown} fallback 默认值。
 * @returns {unknown} 已存储的值或默认值。
 */
function readStorage(key, fallback) {
  try {
    const value = window.ztools?.dbStorage?.getItem(key);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

/**
 * 将流事件合并间隔规范化到 ZTools AI 接口允许的范围。
 * @param {unknown} value 用户设置或请求传入的毫秒值。
 * @returns {number} 0 到 1000 之间的整数毫秒值。
 */
function normalizeStreamBatchIntervalMs(value) {
  const interval = Number(value);
  if (!Number.isFinite(interval) || interval < 0)
    return DEFAULT_STREAM_BATCH_INTERVAL_MS;
  return Math.min(MAX_STREAM_BATCH_INTERVAL_MS, Math.round(interval));
}

/**
 * 将自动压缩阈值规范化为设置界面和运行时共同支持的百分比。
 * @param {unknown} value 用户设置或存储中的百分比。
 * @returns {number} 50 到 95 之间的整数百分比。
 */
function normalizeAutoCompactionThresholdPercent(value) {
  const percent = Number(value);
  if (!Number.isFinite(percent))
    return DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT;
  return Math.min(95, Math.max(50, Math.round(percent)));
}

/**
 * 将工具并发上限规范化到调度器和设置界面共同支持的范围。
 * @param {unknown} value 用户设置或存储中的并发数量。
 * @returns {number} 1 到 50 之间的整数并发上限。
 */
function normalizeToolConcurrencyLimit(value) {
  const limit = Number(value);
  if (!Number.isFinite(limit)) return DEFAULT_TOOL_CONCURRENCY_LIMIT;
  return Math.min(MAX_TOOL_CONCURRENCY_LIMIT, Math.max(1, Math.round(limit)));
}

/**
 * 将包括 Vue 响应式代理在内的值转换为可克隆普通数据。
 * @param {unknown} value 渲染层数据。
 * @param {unknown} fallback 序列化失败时的默认值。
 * @returns {unknown} JSON 兼容的普通数据。
 */
function toPlainStorageValue(value, fallback = null) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return fallback;
  }
}

/**
 * 将可序列化值写入 ZTools 插件存储。
 * @param {string} key 存储键。
 * @param {unknown} value 待保存值。
 * @returns {boolean} 是否完成写入。
 */
function writeStorage(key, value) {
  const plainValue = toPlainStorageValue(value);
  window.ztools?.dbStorage?.setItem(key, plainValue);
  return true;
}

/**
 * 返回设置界面可选值的普通数组副本，避免页面响应式代理触碰冻结常量。
 * @returns {{streamBatchIntervalMs: number[], autoCompactionThresholdPercent: number[], toolConcurrencyLimit: number[]}} 设置可选值。
 */
function getSettingOptions() {
  return {
    streamBatchIntervalMs: [...SETTING_OPTIONS.streamBatchIntervalMs],
    autoCompactionThresholdPercent: [...SETTING_OPTIONS.autoCompactionThresholdPercent],
    toolConcurrencyLimit: [...SETTING_OPTIONS.toolConcurrencyLimit],
  };
}

/**
 * 读取已保存的全局设置，并统一套用默认值与范围规则。
 * @returns {{autoApproveTools: boolean, streamBatchIntervalMs: number, autoCompactionThresholdPercent: number, toolConcurrencyLimit: number}} 已规范化的设置值。
 */
function readSettings() {
  return {
    autoApproveTools:
      readStorage(STORAGE_KEYS.autoApproveTools, true) !== false,
    streamBatchIntervalMs: normalizeStreamBatchIntervalMs(
      readStorage(
        STORAGE_KEYS.streamBatchIntervalMs,
        DEFAULT_STREAM_BATCH_INTERVAL_MS,
      ),
    ),
    autoCompactionThresholdPercent: normalizeAutoCompactionThresholdPercent(
      readStorage(
        STORAGE_KEYS.autoCompactionThresholdPercent,
        DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT,
      ),
    ),
    toolConcurrencyLimit: normalizeToolConcurrencyLimit(
      readStorage(
        STORAGE_KEYS.toolConcurrencyLimit,
        DEFAULT_TOOL_CONCURRENCY_LIMIT,
      ),
    ),
  };
}

/**
 * 读取上次保存的默认宿主模型标识。
 * @returns {unknown} 已保存的模型标识；未保存时为空字符串。
 */
function readSelectedModel() {
  return readStorage(STORAGE_KEYS.selectedModel, "");
}

/**
 * 保存宿主模型列表中的默认选择标识。
 * @param {string} selectedModel 当前宿主模型标识。
 * @returns {boolean} 是否完成写入。
 */
function saveSelectedModel(selectedModel) {
  writeStorage(STORAGE_KEYS.selectedModel, String(selectedModel || ""));
  return true;
}

/**
 * 保存工具自动执行开关。
 * @param {unknown} value 开关值。
 * @returns {boolean} 已规范化并保存的开关值。
 */
function saveAutoApproveTools(value) {
  const enabled = Boolean(value);
  writeStorage(STORAGE_KEYS.autoApproveTools, enabled);
  return enabled;
}

/**
 * 保存宿主 AI 流事件的合并间隔。
 * @param {unknown} value 用户选择的毫秒值。
 * @returns {number} 已规范化并保存的毫秒值。
 */
function saveStreamBatchIntervalMs(value) {
  const interval = normalizeStreamBatchIntervalMs(value);
  writeStorage(STORAGE_KEYS.streamBatchIntervalMs, interval);
  return interval;
}

/**
 * 保存自动压缩上下文的触发阈值。
 * @param {unknown} value 用户选择的百分比。
 * @returns {number} 已规范化并保存的整数百分比。
 */
function saveAutoCompactionThresholdPercent(value) {
  const percent = normalizeAutoCompactionThresholdPercent(value);
  writeStorage(STORAGE_KEYS.autoCompactionThresholdPercent, percent);
  return percent;
}

/**
 * 保存后续工具调度使用的最大并发调用数。
 * @param {unknown} value 用户选择的并发数量。
 * @returns {number} 已规范化并保存的并发上限。
 */
function saveToolConcurrencyLimit(value) {
  const limit = normalizeToolConcurrencyLimit(value);
  writeStorage(STORAGE_KEYS.toolConcurrencyLimit, limit);
  return limit;
}

module.exports = {
  STORAGE_KEYS,
  DEFAULT_STREAM_BATCH_INTERVAL_MS,
  MAX_STREAM_BATCH_INTERVAL_MS,
  DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT,
  DEFAULT_TOOL_CONCURRENCY_LIMIT,
  MAX_TOOL_CONCURRENCY_LIMIT,
  SETTING_OPTIONS,
  readStorage,
  writeStorage,
  toPlainStorageValue,
  normalizeStreamBatchIntervalMs,
  normalizeAutoCompactionThresholdPercent,
  normalizeToolConcurrencyLimit,
  getSettingOptions,
  readSettings,
  readSelectedModel,
  saveSelectedModel,
  saveAutoApproveTools,
  saveStreamBatchIntervalMs,
  saveAutoCompactionThresholdPercent,
  saveToolConcurrencyLimit,
};
