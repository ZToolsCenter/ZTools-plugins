/**
 * agreementCache — 协议确认的本地缓存读写
 *
 * 缓存里放什么
 * -----------
 *   agreement_accepted_{type}       已同意的协议版本号（仅作**降级依据**）
 *   unified_agreement_text_{version} 《统一账号服务协议》在线文本缓存
 *   agreement_pending_acceptances   待补偿上报的确认记录（网络抖动时兜底）
 *
 * 纪律
 * ----
 * 1. 缓存**不是举证依据**。举证以服务端记录为准（两个服务端各存各的）。
 *    因此本地缓存只在服务端查不到记录时才参与判定（见 AgreementGate）。
 * 2. 只放「本机事实」：协议版本号与协议文本。不放 token、不放用户标识。
 * 3. 存储落在浏览器 localStorage（经 DomPort），不进宿主 dbStorage——
 *    宿主存储会跨设备同步，而「这台机器上同意过」不该跟着账号跑到别的设备上。
 *
 * 无 DOM 环境（Node 门禁脚本）下自动退化为内存存储，行为一致。
 */

import { getDomPort } from '../ports/DomPort.js';

const memory = new Map();

/** 取底层存储：优先 localStorage，取不到用内存兜底。 */
function _storage() {
  try {
    const storage = getDomPort()?.getStorage?.();
    if (storage && typeof storage.getItem === 'function') {
      return storage;
    }
  } catch {}
  return null;
}

export const AGREEMENT_CACHE_KEYS = {
  /** 已同意版本（降级依据） */
  accepted: (type) => `agreement_accepted_${type}`,
  /** 统一账号协议文本缓存 */
  unifiedText: (version) => `unified_agreement_text_${version}`,
  /** 待补偿上报队列 */
  pending: 'agreement_pending_acceptances',
  /** 图箱协议热更新覆盖：{ version, contentHash, text }（运行时可写，构建期生成模块只读） */
  imageToolboxOverlay: 'image_toolbox_agreement_overlay'
};

/**
 * 读一个缓存值。
 * @param {string} key
 * @returns {string|null}
 */
export function readCache(key) {
  if (!key) {
    return null;
  }
  const storage = _storage();
  if (storage) {
    try {
      const value = storage.getItem(key);
      if (value !== null && value !== undefined) {
        return String(value);
      }
    } catch {}
  }
  return memory.has(key) ? memory.get(key) : null;
}

/**
 * 写一个缓存值。
 * @param {string} key
 * @param {string} value
 * @returns {boolean} 是否成功写入持久化存储
 */
export function writeCache(key, value) {
  if (!key) {
    return false;
  }
  const text = String(value ?? '');
  memory.set(key, text);
  const storage = _storage();
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 删一个缓存值。
 * @param {string} key
 */
export function removeCache(key) {
  if (!key) {
    return;
  }
  memory.delete(key);
  const storage = _storage();
  try {
    storage?.removeItem?.(key);
  } catch {}
}

/**
 * 列出某个前缀下的缓存键（倒序，新版本在前）。
 * @param {string} prefix
 * @returns {string[]}
 */
export function listCacheKeys(prefix) {
  const storage = _storage();
  const keys = new Set();

  if (storage && typeof storage.length === 'number' && typeof storage.key === 'function') {
    try {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key && key.startsWith(prefix)) {
          keys.add(key);
        }
      }
    } catch {}
  }

  for (const key of memory.keys()) {
    if (key.startsWith(prefix)) {
      keys.add(key);
    }
  }

  return [...keys].sort((a, b) => b.localeCompare(a, 'zh-Hans-CN', { numeric: true }));
}

/**
 * 读「已同意版本」。
 * @param {string} type
 * @returns {string|null}
 */
export function readAcceptedVersion(type) {
  const value = readCache(AGREEMENT_CACHE_KEYS.accepted(type));
  return value ? value : null;
}

/**
 * 写「已同意版本」。
 * @param {string} type
 * @param {string} version
 */
export function writeAcceptedVersion(type, version) {
  if (!type || !version) {
    return false;
  }
  return writeCache(AGREEMENT_CACHE_KEYS.accepted(type), version);
}

/**
 * 读统一账号协议的文本缓存。
 * @param {string} version
 * @returns {string|null}
 */
export function readUnifiedText(version) {
  if (!version) {
    return null;
  }
  return readCache(AGREEMENT_CACHE_KEYS.unifiedText(version));
}

/**
 * 写统一账号协议的文本缓存。
 * @param {string} version
 * @param {string} text
 */
export function writeUnifiedText(version, text) {
  if (!version || typeof text !== 'string') {
    return false;
  }
  return writeCache(AGREEMENT_CACHE_KEYS.unifiedText(version), text);
}

/**
 * 列出已缓存的统一账号协议版本（新版本在前）。
 * @returns {string[]}
 */
export function listUnifiedTextVersions() {
  return listCacheKeys('unified_agreement_text_').map((key) => key.slice('unified_agreement_text_'.length));
}

/**
 * 读待补偿上报队列。
 * @returns {Array<{type:string, version:string, contentHash:string}>}
 */
export function readPendingAcceptances() {
  const raw = readCache(AGREEMENT_CACHE_KEYS.pending);
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => item && item.type && item.version) : [];
  } catch {
    return [];
  }
}

/**
 * 写待补偿上报队列。
 * @param {Array} list
 */
export function writePendingAcceptances(list) {
  const safe = Array.isArray(list) ? list : [];
  return writeCache(AGREEMENT_CACHE_KEYS.pending, JSON.stringify(safe));
}

/**
 * 把一条确认记录加入待补偿队列（幂等：同 type+version 只留一条）。
 * @param {{type:string, version:string, contentHash:string}} entry
 */
export function enqueuePendingAcceptance(entry) {
  if (!entry?.type || !entry?.version) {
    return;
  }
  const list = readPendingAcceptances();
  const exists = list.some((item) => item.type === entry.type && item.version === entry.version);
  if (!exists) {
    list.push({
      type: entry.type,
      version: entry.version,
      contentHash: entry.contentHash || null
    });
  }
  writePendingAcceptances(list);
}

/**
 * 从待补偿队列移除一条。
 * @param {{type:string, version:string}} entry
 */
export function removePendingAcceptance(entry) {
  if (!entry?.type) {
    return;
  }
  const list = readPendingAcceptances().filter(
    (item) => !(item.type === entry.type && item.version === entry.version)
  );
  writePendingAcceptances(list);
}

/**
 * 读图箱协议热更新覆盖（运行时本地缓存）。
 * @returns {{version:string, contentHash:string, text:string}|null}
 */
export function readImageToolboxOverlay() {
  const raw = readCache(AGREEMENT_CACHE_KEYS.imageToolboxOverlay);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.version === 'string' && typeof parsed.text === 'string') {
      return { version: parsed.version, contentHash: parsed.contentHash || null, text: parsed.text };
    }
  } catch {}
  return null;
}

/**
 * 写图箱协议热更新覆盖（校验通过后由 AgreementHotUpdater 调用）。
 * @param {{version:string, contentHash:string, text:string}} data
 * @returns {boolean}
 */
export function writeImageToolboxOverlay(data) {
  if (!data?.version || typeof data.text !== 'string') {
    return false;
  }
  return writeCache(AGREEMENT_CACHE_KEYS.imageToolboxOverlay, JSON.stringify({
    version: data.version,
    contentHash: data.contentHash || null,
    text: data.text
  }));
}

export default {
  AGREEMENT_CACHE_KEYS,
  readCache,
  writeCache,
  removeCache,
  listCacheKeys,
  readAcceptedVersion,
  writeAcceptedVersion,
  readUnifiedText,
  writeUnifiedText,
  listUnifiedTextVersions,
  readPendingAcceptances,
  writePendingAcceptances,
  enqueuePendingAcceptance,
  removePendingAcceptance,
  readImageToolboxOverlay,
  writeImageToolboxOverlay
};
