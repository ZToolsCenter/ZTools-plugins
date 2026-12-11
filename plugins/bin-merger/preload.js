const fs = require('fs');
const path = require('path');

const store = new Map();
let sequence = 0;

function nextId(prefix) {
  sequence += 1;
  return prefix + '_' + Date.now().toString(36) + '_' + sequence;
}

function parseAddressExpr(input) {
  const source = String(input == null ? '' : input).trim().replace(/\s+/g, '');
  if (!source) throw new Error('地址不能为空');

  let index = 0;

  function peek() {
    return source[index];
  }

  function parseExpression() {
    let value = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const operator = source[index];
      index += 1;
      const right = parseTerm();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  }

  function parseTerm() {
    let value = parseFactor();
    while (peek() === '*' || peek() === '/') {
      const operator = source[index];
      index += 1;
      const right = parseFactor();
      if (operator === '/' && right === 0) throw new Error('除数不能为 0');
      value = operator === '*' ? value * right : Math.floor(value / right);
    }
    return value;
  }

  function parseFactor() {
    if (peek() === '(') {
      index += 1;
      const value = parseExpression();
      if (source[index] !== ')') throw new Error('括号不匹配');
      index += 1;
      return value;
    }
    if (peek() === '-') {
      index += 1;
      return -parseFactor();
    }
    if (source.slice(index, index + 2).toLowerCase() === '0x') {
      index += 2;
      const start = index;
      while (index < source.length && /[0-9a-fA-F]/.test(source[index])) index += 1;
      if (index === start) throw new Error('十六进制格式无效');
      return parseInt(source.slice(start, index), 16);
    }
    const start = index;
    while (index < source.length && /[0-9]/.test(source[index])) index += 1;
    if (index === start) throw new Error('地址中包含无效字符');
    return parseInt(source.slice(start, index), 10);
  }

  const result = parseExpression();
  if (index !== source.length) throw new Error('地址表达式格式无效');
  if (!Number.isFinite(result) || result < 0 || result > 0xffffffff) {
    throw new Error('地址必须在 0x00000000 到 0xFFFFFFFF 之间');
  }
  return result >>> 0;
}

function parseIntelHex(buffer) {
  const text = buffer.toString('ascii');
  const lines = text.split(/\r?\n/);
  const segments = [];
  let upper = 0;
  let minAddr = Infinity;
  let maxAddr = -1;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!line.startsWith(':')) throw new Error('HEX 格式错误：记录必须以冒号开头');

    const bytes = Buffer.from(line.slice(1), 'hex');
    if (bytes.length < 5) throw new Error('HEX 格式错误：记录长度过短');

    const count = bytes[0];
    if (bytes.length !== count + 5) throw new Error('HEX 格式错误：记录长度不匹配');

    let checksum = 0;
    for (const byte of bytes) checksum += byte;
    if ((checksum & 0xff) !== 0) throw new Error('HEX 校验和错误');

    const address = (bytes[1] << 8) | bytes[2];
    const type = bytes[3];
    const data = bytes.subarray(4, 4 + count);

    if (type === 0x00) {
      const absolute = upper + address;
      segments.push({ address: absolute, data: Buffer.from(data) });
      if (absolute < minAddr) minAddr = absolute;
      if (absolute + data.length > maxAddr) maxAddr = absolute + data.length;
    } else if (type === 0x02) {
      if (data.length !== 2) throw new Error('HEX 格式错误：段地址记录长度无效');
      upper = ((data[0] << 8) | data[1]) << 4;
    } else if (type === 0x04) {
      if (data.length !== 2) throw new Error('HEX 格式错误：线性地址记录长度无效');
      upper = ((data[0] << 8) | data[1]) << 16;
    } else if (type === 0x01) {
      break;
    }
  }

  if (minAddr === Infinity) throw new Error('HEX 文件中没有数据记录');

  const output = Buffer.alloc(maxAddr - minAddr, 0xff);
  for (const segment of segments) {
    segment.data.copy(output, segment.address - minAddr);
  }
  return { data: output, minAddr: minAddr };
}

function addFiles(inputPaths) {
  const list = Array.isArray(inputPaths) ? inputPaths : [inputPaths];
  const results = [];

  for (const input of list) {
    if (!input) continue;
    const filePath = String(input);
    const name = path.basename(filePath);
    const ext = path.extname(filePath).toLowerCase();

    if (ext !== '.bin' && ext !== '.hex') {
      results.push({ error: '不支持的文件类型：' + name });
      continue;
    }

    try {
      const fileBuffer = fs.readFileSync(filePath);
      const id = nextId('file');
      let baseAddr = 0;
      let data = fileBuffer;

      if (ext === '.hex') {
        const parsed = parseIntelHex(fileBuffer);
        data = parsed.data;
        baseAddr = parsed.minAddr;
      }

      store.set(id, {
        id: id,
        type: 'file',
        name: name,
        path: filePath,
        ext: ext,
        data: data,
        baseAddr: baseAddr
      });

      results.push({
        id: id,
        name: name,
        path: filePath,
        ext: ext,
        size: data.length,
        suggestedAddr: baseAddr
      });
    } catch (error) {
      results.push({ error: name + '：' + error.message });
    }
  }

  return results;
}

function getFileInfo(id) {
  const record = store.get(id);
  if (!record) throw new Error('文件不存在或已被移除');
  return {
    id: record.id,
    name: record.name,
    ext: record.ext,
    size: record.data.length,
    baseAddr: record.baseAddr
  };
}

function removeFile(id) {
  return store.delete(id);
}

function mergeFiles(entries) {
  const items = [];

  for (const entry of entries || []) {
    const record = store.get(entry.id);
    if (!record || record.type !== 'file') throw new Error('文件不存在：' + entry.id);
    let address = parseAddressExpr(entry.addr);
    if (record.ext === '.hex' && address === 0) address = record.baseAddr;
    items.push({ record: record, address: address });
  }

  if (items.length === 0) throw new Error('请先添加要合并的文件');

  const ranges = items.map(function (item) {
    return [item.address, item.address + item.record.data.length];
  });
  const sorted = ranges.slice().sort(function (a, b) {
    return a[0] - b[0];
  });
  for (let i = 0; i < sorted.length - 1; i += 1) {
    if (sorted[i][1] > sorted[i + 1][0]) {
      throw new Error('地址范围重叠，请检查每个文件的地址设置');
    }
  }

  const baseAddr = Math.min.apply(null, ranges.map(function (range) {
    return range[0];
  }));
  const maxAddr = Math.max.apply(null, ranges.map(function (range) {
    return range[1];
  }));

  const merged = Buffer.alloc(maxAddr - baseAddr, 0xff);
  for (const item of items) {
    item.record.data.copy(merged, item.address - baseAddr);
  }

  const id = nextId('merged');
  store.set(id, {
    id: id,
    type: 'merged',
    name: 'merged.bin',
    data: merged,
    baseAddr: baseAddr
  });

  return {
    id: id,
    startAddr: baseAddr,
    endAddr: maxAddr,
    size: merged.length
  };
}

function getPreview(id, offset, length) {
  const record = store.get(id);
  if (!record) throw new Error('目标不存在');

  const start = Math.max(0, parseInt(offset, 10) || 0);
  const count = parseInt(length, 10) || 4096;
  const end = Math.min(record.data.length, start + count);
  const lines = [];

  for (let position = start; position < end; position += 16) {
    const chunk = record.data.subarray(position, Math.min(position + 16, end));
    const hex = Array.from(chunk).map(function (byte) {
      return byte.toString(16).padStart(2, '0').toUpperCase();
    }).join(' ');
    const ascii = Array.from(chunk).map(function (byte) {
      return byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '.';
    }).join('');
    lines.push({ offset: position, hex: hex, ascii: ascii });
  }

  return { lines: lines, start: start, end: end, total: record.data.length };
}

function searchTarget(id, query) {
  const record = store.get(id);
  if (!record) throw new Error('目标不存在');

  const text = String(query == null ? '' : query).trim();
  if (!text) return { count: 0, matches: [], mode: 'hex' };

  const withoutPrefix = text.replace(/0x/gi, '');
  const hexMode = withoutPrefix.trim().length > 0 && /^[0-9a-fA-F\s]+$/.test(withoutPrefix);
  let needle;

  if (hexMode) {
    let hexText = withoutPrefix.replace(/\s+/g, '');
    if (hexText.length % 2 !== 0) hexText = '0' + hexText;
    needle = Buffer.from(hexText, 'hex');
  } else {
    needle = Buffer.from(text, 'utf8');
  }

  if (needle.length === 0) return { count: 0, matches: [], mode: hexMode ? 'hex' : 'ascii' };

  const matches = [];
  const data = record.data;
  for (let position = 0; position <= data.length - needle.length; position += 1) {
    let matched = true;
    for (let index = 0; index < needle.length; index += 1) {
      if (data[position + index] !== needle[index]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      matches.push(position);
      if (matches.length >= 1000) break;
    }
  }

  return { count: matches.length, matches: matches, mode: hexMode ? 'hex' : 'ascii' };
}

function saveBuffer(id, filePath) {
  const record = store.get(id);
  if (!record) throw new Error('目标不存在');
  fs.writeFileSync(filePath, record.data);
  return { filePath: filePath, size: record.data.length };
}

function makeHexLine(count, address, type, data) {
  const bytes = [count, (address >> 8) & 0xff, address & 0xff, type];
  let sum = 0;
  for (const byte of bytes) sum += byte;
  for (const byte of data) {
    const value = byte & 0xff;
    bytes.push(value);
    sum += value;
  }
  bytes.push((-sum) & 0xff);
  return ':' + bytes.map(function (byte) {
    return byte.toString(16).padStart(2, '0').toUpperCase();
  }).join('');
}

function bufferToIntelHex(buffer, startAddr) {
  const lines = [];
  let extendedAddr = -1;
  let offset = 0;

  while (offset < buffer.length) {
    const absolute = (startAddr + offset) >>> 0;
    const high = (absolute >>> 16) & 0xffff;
    const low = absolute & 0xffff;

    if (high !== extendedAddr) {
      lines.push(makeHexLine(2, 0, 0x04, [(high >> 8) & 0xff, high & 0xff]));
      extendedAddr = high;
    }

    // 单条数据记录不能跨 64KB 边界，按剩余空间与 16 字节取最小
    const maxLen = Math.min(16, 0x10000 - low, buffer.length - offset);
    const chunk = buffer.subarray(offset, offset + maxLen);
    lines.push(makeHexLine(chunk.length, low, 0x00, chunk));
    offset += maxLen;
  }

  lines.push(':00000001FF');
  return lines.join('\r\n') + '\r\n';
}

function buildIntelHex(id) {
  const record = store.get(id);
  if (!record) throw new Error('目标不存在');
  // 保留原始二进制数据，真正的 HEX 文本编码在 saveHex 时进行，
  // 这样记录也能用于数据预览，且避免二次编码。
  const hexId = nextId('hex');
  store.set(hexId, {
    id: hexId,
    type: 'hex',
    name: 'merged.hex',
    data: Buffer.from(record.data),
    baseAddr: record.baseAddr || 0
  });
  return { id: hexId, startAddr: record.baseAddr || 0, size: record.data.length };
}

function saveHex(id, filePath) {
  const record = store.get(id);
  if (!record) throw new Error('目标不存在');
  const text = bufferToIntelHex(record.data, record.baseAddr || 0);
  fs.writeFileSync(filePath, text, 'ascii');
  return { filePath: filePath, size: Buffer.byteLength(text), startAddr: record.baseAddr || 0 };
}

function clearStore() {
  store.clear();
}

window.binMerger = {
  addFiles: addFiles,
  getFileInfo: getFileInfo,
  removeFile: removeFile,
  mergeFiles: mergeFiles,
  getPreview: getPreview,
  searchTarget: searchTarget,
  saveBuffer: saveBuffer,
  buildIntelHex: buildIntelHex,
  saveHex: saveHex,
  clear: clearStore,
  parseAddress: parseAddressExpr
};
