/**
 * 生成记录与解析记录的持久化。
 *
 * 存储适配器只需实现 get(key)/set(key, value)，由 bridge 负责选择
 * ztools.dbStorage 或 localStorage，因此本模块可在 Node 中直接测试。
 */

export const HISTORY_LIMIT = 50;
export const HISTORY_KINDS = ["gen", "dec"];

function emptyDoc() {
  return { gen: [], dec: [] };
}

/**
 * 记录只保留文本与元信息：历史版本可能存过缩略图，读取时一并丢弃，
 * 避免图片长期占用存储空间。
 */
function stripRecord(record) {
  if (!record || typeof record !== "object") return null;
  const { thumb, ...rest } = record;
  return rest;
}

function normalizeList(list) {
  if (!Array.isArray(list)) return [];
  return list.map(stripRecord).filter(Boolean);
}

function normalizeDoc(raw) {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  if (!value || typeof value !== "object") return emptyDoc();
  return {
    gen: normalizeList(value.gen),
    dec: normalizeList(value.dec),
  };
}

export function createHistoryId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 去重键：生成记录按内容，解析记录按所有结果文本。
 * @param {'gen'|'dec'} kind
 * @param {object} record
 */
export function historyKey(kind, record) {
  if (kind === "gen") return String(record?.content ?? "").trim();
  const results = Array.isArray(record?.results) ? record.results : [];
  return results.map((item) => String(item?.data ?? "")).join("\u0000");
}

export class HistoryStore {
  /**
   * @param {{ storage: { get(key: string): any, set(key: string, value: any): void }, key?: string, limit?: number }} options
   */
  constructor({ storage, key = "qr-tool:history:v1", limit = HISTORY_LIMIT } = {}) {
    if (!storage || typeof storage.get !== "function" || typeof storage.set !== "function") {
      throw new Error("HistoryStore 需要一个 storage 适配器");
    }
    this.storage = storage;
    this.key = key;
    this.limit = limit;
  }

  read() {
    return normalizeDoc(this.storage.get(this.key));
  }

  write(doc) {
    this.storage.set(this.key, doc);
    return doc;
  }

  list(kind) {
    const doc = this.read();
    return HISTORY_KINDS.includes(kind) ? doc[kind] : [];
  }

  /**
   * 新增记录：同键记录合并并置顶，超出上限按 FIFO 淘汰。
   * @param {'gen'|'dec'} kind
   * @param {object} record
   */
  add(kind, record) {
    if (!HISTORY_KINDS.includes(kind)) throw new Error(`未知的记录类型: ${kind}`);

    const key = historyKey(kind, record);
    if (!key) return null;

    const doc = this.read();
    const entry = {
      ...record,
      key,
      id: record.id || createHistoryId(),
      time: record.time || Date.now(),
    };

    doc[kind] = [entry, ...doc[kind].filter((item) => item.key !== key)].slice(0, this.limit);
    this.write(doc);
    return entry;
  }

  remove(kind, id) {
    if (!HISTORY_KINDS.includes(kind)) throw new Error(`未知的记录类型: ${kind}`);
    const doc = this.read();
    doc[kind] = doc[kind].filter((item) => item.id !== id);
    this.write(doc);
    return doc[kind];
  }

  /**
   * @param {'gen'|'dec'|'all'} [kind]
   */
  clear(kind = "all") {
    const doc = this.read();
    if (kind === "all") {
      doc.gen = [];
      doc.dec = [];
    } else if (HISTORY_KINDS.includes(kind)) {
      doc[kind] = [];
    } else {
      throw new Error(`未知的记录类型: ${kind}`);
    }
    this.write(doc);
    return doc;
  }
}
