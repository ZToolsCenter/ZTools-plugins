const fs = require("fs");

// SQLite 3 文件头魔数（固定 16 字节）
const SQLITE_HEADER = "SQLite format 3\u0000";
// 表 B-tree 页类型：0x0d 叶子页、0x05 内部页
const PAGE_TYPE_TABLE_LEAF = 0x0d;
const PAGE_TYPE_TABLE_INTERIOR = 0x05;

/**
 * 读取 SQLite 变长整数（1~9 字节，大端）
 * @param buf 数据
 * @param offset 起始偏移
 * @returns value 数值、length 占用字节数
 */
function readVarint(buf, offset) {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    const byte = buf[offset + i];
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      return { value, length: i + 1 };
    }
  }
  // 第 9 字节不再只取低 7 位，而是整个字节 8 位都参与
  value = value * 256 + buf[offset + 8];
  return { value, length: 9 };
}

/**
 * 读取有符号大端整数
 * @param buf 数据
 * @param offset 起始偏移
 * @param size 字节数（1~6）
 * @returns 数值
 */
function readSignedInt(buf, offset, size) {
  let value = 0;
  for (let i = 0; i < size; i++) {
    value = value * 256 + buf[offset + i];
  }
  const signBit = Math.pow(2, size * 8 - 1);
  return value >= signBit ? value - signBit * 2 : value;
}

/**
 * 解析 SQLite 记录（record）为列值数组
 * 只需要文本/整数，其它类型按 SQLite 序列类型规则转换
 * @param payload 记录的完整 payload
 * @returns 列值数组
 */
function parseRecord(payload) {
  const headerSize = readVarint(payload, 0);
  let offset = headerSize.length;
  const serialTypes = [];
  while (offset < headerSize.value) {
    const serialType = readVarint(payload, offset);
    offset += serialType.length;
    serialTypes.push(serialType.value);
  }

  const values = [];
  let dataOffset = headerSize.value;
  for (const serialType of serialTypes) {
    let size = 0;
    let value;
    if (serialType === 0) {
      value = null;
    } else if (serialType >= 1 && serialType <= 4) {
      size = serialType;
      value = readSignedInt(payload, dataOffset, size);
    } else if (serialType === 5) {
      size = 6;
      value = readSignedInt(payload, dataOffset, size);
    } else if (serialType === 6) {
      size = 8;
      value = payload.readBigInt64BE(dataOffset);
    } else if (serialType === 7) {
      size = 8;
      value = payload.readDoubleBE(dataOffset);
    } else if (serialType === 8) {
      value = 0;
    } else if (serialType === 9) {
      value = 1;
    } else if (serialType >= 12) {
      if (serialType % 2 === 0) {
        size = (serialType - 12) / 2;
        value = Buffer.from(payload.subarray(dataOffset, dataOffset + size));
      } else {
        size = (serialType - 13) / 2;
        // RSCode 的 state.vscdb 固定 UTF-8（下方 openDatabase 已校验）
        value = payload.subarray(dataOffset, dataOffset + size).toString("utf8");
      }
    } else {
      throw new Error("不支持的 SQLite 序列类型：" + serialType);
    }
    dataOffset += size;
    values.push(value);
  }
  return values;
}

/**
 * 以只读方式打开 SQLite 数据库文件
 * 只实现读取表 B-tree 所需的最小子集，不依赖原生模块或 sqlite3 命令
 * @param dbFilePath 数据库文件路径
 * @returns 扫描表的方法及页信息
 */
function openDatabase(dbFilePath) {
  const db = fs.readFileSync(dbFilePath);
  if (
    db.length < 100 ||
    db.subarray(0, 16).toString("latin1") !== SQLITE_HEADER
  ) {
    throw new Error("不是有效的 SQLite 数据库");
  }
  let pageSize = db.readUInt16BE(16);
  if (pageSize === 1) {
    pageSize = 65536;
  }
  if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) {
    throw new Error("SQLite 页大小无效：" + pageSize);
  }
  const reservedBytes = db[20];
  const usableSize = pageSize - reservedBytes;
  const encoding = db.readUInt32BE(56) || 1;
  if (encoding !== 1) {
    // 非 UTF-8 需要额外解码，RSCode 的 state.vscdb 固定为 UTF-8，不在此处理
    throw new Error("不支持的 SQLite 文本编码：" + encoding);
  }
  const pageCount = Math.floor(db.length / pageSize);
  if (pageCount < 1) {
    throw new Error("SQLite 数据库没有完整页");
  }

  /**
   * 读取单个 cell 的完整 payload（跨溢出页时拼接）
   * @param pageNo 页号（从 1 开始）
   * @param cellOffset cell 相对页起始的偏移
   * @param payloadSize payload 总字节数
   * @returns payload Buffer
   */
  function readPayload(pageNo, cellOffset, payloadSize) {
    const pageStart = (pageNo - 1) * pageSize;
    // 表叶子页本地负载上限与溢出阈值（SQLite 官方公式）
    const maxLocal = usableSize - 35;
    const minLocal = Math.floor(((usableSize - 12) * 32) / 255) - 23;
    let localSize;
    if (payloadSize <= maxLocal) {
      localSize = payloadSize;
    } else {
      const k = minLocal + ((payloadSize - minLocal) % (usableSize - 4));
      localSize = k <= maxLocal ? k : minLocal;
    }

    const start = pageStart + cellOffset;
    let payload = Buffer.from(db.subarray(start, start + localSize));
    let remaining = payloadSize - localSize;
    if (remaining > 0) {
      let overflowPage = db.readUInt32BE(start + localSize);
      let guard = 0;
      while (remaining > 0) {
        if (overflowPage < 1 || overflowPage > pageCount) {
          throw new Error("SQLite 溢出页号无效：" + overflowPage);
        }
        // 每页最多跳 pageCount 次，防止损坏文件造成死循环
        if (++guard > pageCount + 1) {
          throw new Error("SQLite 溢出页链过长");
        }
        const overflowStart = (overflowPage - 1) * pageSize;
        const chunkSize = Math.min(remaining, usableSize - 4);
        payload = Buffer.concat([
          payload,
          db.subarray(overflowStart + 4, overflowStart + 4 + chunkSize)
        ]);
        remaining -= chunkSize;
        overflowPage = db.readUInt32BE(overflowStart);
      }
    }
    return payload;
  }

  /**
   * 遍历表 B-tree 的所有行
   * @param rootPage 表根页号
   * @param onRow 行回调；返回 true 时提前结束
   * @returns 是否被 onRow 提前结束
   */
  function scanTableRows(rootPage, onRow) {
    const stack = [rootPage];
    const visitedPages = new Set();
    while (stack.length) {
      const pageNo = stack.pop();
      if (pageNo < 1 || pageNo > pageCount) {
        throw new Error("SQLite 页号越界：" + pageNo);
      }
      if (visitedPages.has(pageNo)) {
        throw new Error("SQLite B-tree 存在环：" + pageNo);
      }
      visitedPages.add(pageNo);

      const pageStart = (pageNo - 1) * pageSize;
      // 第 1 页开头是 100 字节文件头，B-tree 页头从偏移 100 开始
      const headerOffset = pageStart + (pageNo === 1 ? 100 : 0);
      const pageType = db[headerOffset];
      const cellCount = db.readUInt16BE(headerOffset + 3);

      if (pageType === PAGE_TYPE_TABLE_LEAF) {
        for (let i = 0; i < cellCount; i++) {
          const cellPtr = db.readUInt16BE(headerOffset + 8 + i * 2);
          const cellStart = pageStart + cellPtr;
          const payloadSize = readVarint(db, cellStart);
          const rowId = readVarint(db, cellStart + payloadSize.length);
          const payload = readPayload(
            pageNo,
            cellPtr + payloadSize.length + rowId.length,
            payloadSize.value
          );
          if (onRow(parseRecord(payload)) === true) {
            return true;
          }
        }
      } else if (pageType === PAGE_TYPE_TABLE_INTERIOR) {
        const children = [];
        for (let i = 0; i < cellCount; i++) {
          const cellPtr = db.readUInt16BE(headerOffset + 12 + i * 2);
          children.push(db.readUInt32BE(pageStart + cellPtr));
        }
        const rightMost = db.readUInt32BE(headerOffset + 8);
        // 栈后进先出：先压最右子树，再逆序压各子树，保证按页顺序遍历
        stack.push(rightMost);
        for (let i = children.length - 1; i >= 0; i--) {
          stack.push(children[i]);
        }
      } else {
        throw new Error("SQLite 表页类型无效：" + pageType);
      }
    }
    return false;
  }

  return {
    pageSize,
    usableSize,
    pageCount,
    scanTableRows
  };
}

/**
 * 读取 ItemTable 中指定 key 的文本值
 * RSCode 的 state.vscdb 表结构固定为 ItemTable(key TEXT, value BLOB/TEXT)
 * @param dbFilePath 数据库文件路径
 * @param key 键名
 * @returns 值文本；表或键不存在时返回空串
 */
function readItemTableValue(dbFilePath, key) {
  const database = openDatabase(dbFilePath);

  // 先查 sqlite_master（根页固定为 1）拿到 ItemTable 的根页号
  let tableRootPage = 0;
  database.scanTableRows(1, (row) => {
    // sqlite_master 列：type, name, tbl_name, rootpage, sql
    if (row[0] === "table" && String(row[1]).toLowerCase() === "itemtable") {
      tableRootPage = Number(row[3]);
      return true;
    }
    return false;
  });
  if (!tableRootPage) {
    return "";
  }

  let value = "";
  database.scanTableRows(tableRootPage, (row) => {
    if (String(row[0]) === key) {
      const rawValue = row[1];
      if (Buffer.isBuffer(rawValue)) {
        value = rawValue.toString("utf8");
      } else if (rawValue == null) {
        value = "";
      } else {
        value = String(rawValue);
      }
      return true;
    }
    return false;
  });
  return value;
}

exports.openDatabase = openDatabase;
exports.readItemTableValue = readItemTableValue;
