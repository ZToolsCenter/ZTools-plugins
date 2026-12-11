const MAX_TIFF_PADDING_BYTES = 8;
const MIN_FALLBACK_JPEG_BYTES = 1024;
const MIN_FULL_PREVIEW_BYTES = 128 * 1024;
const MAX_IFD_VISITS = 64;
const MAX_IFD_ENTRIES = 512;
const MAX_TAG_COUNT = 256;

function readUInt16(buffer: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset);
}

function readUInt32(buffer: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset);
}

function unsignedTiffTypeSize(type: number): number {
  switch (type) {
    case 1: // BYTE
      return 1;
    case 3: // SHORT
      return 2;
    case 4: // LONG
    case 13: // IFD
      return 4;
    default:
      return 0;
  }
}

function readTagUIntArray(
  buffer: Buffer,
  entryOffset: number,
  littleEndian: boolean
): number[] {
  const type = readUInt16(buffer, entryOffset + 2, littleEndian);
  const count = readUInt32(buffer, entryOffset + 4, littleEndian);
  const elemSize = unsignedTiffTypeSize(type);
  if (elemSize === 0 || count === 0 || count > MAX_TAG_COUNT) return [];

  const totalBytes = count * elemSize;
  const dataOffset =
    totalBytes <= 4 ? entryOffset + 8 : readUInt32(buffer, entryOffset + 8, littleEndian);
  if (dataOffset + totalBytes > buffer.length) return [];

  const values: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const pos = dataOffset + i * elemSize;
    if (type === 3) {
      values.push(readUInt16(buffer, pos, littleEndian));
    } else if (type === 4 || type === 13) {
      values.push(readUInt32(buffer, pos, littleEndian));
    } else {
      values.push(buffer[pos]);
    }
  }
  return values;
}

/**
 * 校验并裁剪 TIFF/IFD 指向的 JPEG 片段（零拷贝 subarray 视图）；
 * 兼容 TIFF 6.0 规范允许的末尾 0x00 偶字节填充。
 */
export function extractValidJpegSlice(
  buffer: Buffer,
  start: number,
  length: number
): Buffer | null {
  if (start < 0 || length < 4 || start + length > buffer.length) return null;
  if (buffer[start] !== 0xff || buffer[start + 1] !== 0xd8 || buffer[start + 2] !== 0xff) {
    return null;
  }

  let end = start + length;
  let trimmedPadding = 0;
  while (
    end - start >= 4 &&
    trimmedPadding < MAX_TIFF_PADDING_BYTES &&
    buffer[end - 1] === 0x00
  ) {
    end -= 1;
    trimmedPadding += 1;
  }

  if (end - start < 4 || buffer[end - 2] !== 0xff || buffer[end - 1] !== 0xd9) {
    return null;
  }
  return buffer.subarray(start, end);
}

/**
 * 按 JPEG 段结构解析完整结束偏移（包含末尾 FF D9），
 * 跳过 APP1(EXIF) 等长度前缀段，避免被内嵌缩略图的 FF D9 误截断。
 */
export function findJpegEndOffset(buffer: Buffer, start: number): number {
  if (start < 0 || start + 4 > buffer.length) return -1;
  if (buffer[start] !== 0xff || buffer[start + 1] !== 0xd8 || buffer[start + 2] !== 0xff) {
    return -1;
  }

  let pos = start + 2;
  let sawScan = false;

  while (pos < buffer.length - 1) {
    if (buffer[pos] !== 0xff) return -1;
    while (pos < buffer.length && buffer[pos] === 0xff) {
      pos += 1;
    }
    if (pos >= buffer.length) return -1;

    const marker = buffer[pos];
    pos += 1;

    // EOI
    if (marker === 0xd9) {
      return sawScan ? pos : -1;
    }

    // 段外不允许再次出现裸 SOI
    if (marker === 0xd8) {
      return -1;
    }

    // 独立无长度标记：RST0..RST7, TEM
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      continue;
    }

    // 所有其余段均带有 2 字节大端长度（含长度字段自身 2 字节）
    if (pos + 2 > buffer.length) return -1;
    const segmentLength = buffer.readUInt16BE(pos);
    if (segmentLength < 2 || pos + segmentLength > buffer.length) return -1;
    pos += segmentLength;

    // SOS (Start of Scan)：其后紧跟熵编码扫描数据，需跳过 FF 00 字节填充与 FF D0..D7 重启标记
    if (marker === 0xda) {
      sawScan = true;
      let foundNextMarker = false;
      while (pos < buffer.length - 1) {
        const ffIndex = buffer.indexOf(0xff, pos);
        if (ffIndex === -1 || ffIndex + 1 >= buffer.length) return -1;
        let nextPos = ffIndex + 1;
        while (nextPos < buffer.length && buffer[nextPos] === 0xff) {
          nextPos += 1;
        }
        if (nextPos >= buffer.length) return -1;
        const nextByte = buffer[nextPos];
        // FF 00（字节填充）或 FF D0..D7（重启标记）仍属于扫描流内部
        if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
          pos = nextPos + 1;
          continue;
        }
        // 回退到标记前的 0xFF，交由外层循环处理（可能是 EOI 或下一段 progressive SOS）
        pos = nextPos - 1;
        foundNextMarker = true;
        break;
      }
      if (!foundNextMarker) return -1;
    }
  }

  return -1;
}

/**
 * 全文件按 JPEG 段结构扫描所有候选 JPEG（零拷贝 subarray 视图，按体积降序）。
 */
export function scanFallbackJpegs(buffer: Buffer): Buffer[] {
  const candidates: Buffer[] = [];
  let offset = 0;

  while (offset < buffer.length - 4) {
    const soi = buffer.indexOf(Buffer.from([0xff, 0xd8, 0xff]), offset);
    if (soi === -1) break;

    const end = findJpegEndOffset(buffer, soi);
    if (end > soi) {
      const length = end - soi;
      if (length >= MIN_FALLBACK_JPEG_BYTES) {
        candidates.push(buffer.subarray(soi, end));
      }
      offset = end;
    } else {
      offset = soi + 2;
    }
  }

  candidates.sort((a, b) => b.length - a.length);
  return candidates;
}

function mergeCandidatesBySlice(primary: Buffer[], secondary: Buffer[]): Buffer[] {
  const seen = new Set<string>();
  const merged: Buffer[] = [];
  for (const list of [primary, secondary]) {
    for (const slice of list) {
      const key = `${slice.byteOffset}:${slice.byteLength}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(slice);
    }
  }
  merged.sort((a, b) => b.length - a.length);
  return merged;
}

/**
 * 从 DNG (TIFF/IFD 容器) 中提取所有候选内嵌 JPEG 预览图（零拷贝视图，按体积降序）：
 * - 优先解析 TIFF IFD / SubIFD 中的 JPEGInterchangeFormat 与单 Strip 预览；
 * - 若未命中、最大候选偏小（仅命中缩略图）或显式要求 `includeFallbackScan`，则补充全文件段解析扫描并去重合并。
 */
export function extractEmbeddedJpegsFromDng(
  buffer: Buffer,
  options: { includeFallbackScan?: boolean } = {}
): Buffer[] {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return [];

  const byteOrder = buffer.subarray(0, 2).toString("ascii");
  const littleEndian = byteOrder === "II";
  const bigEndian = byteOrder === "MM";
  if (!littleEndian && !bigEndian) {
    return scanFallbackJpegs(buffer);
  }

  const magic = readUInt16(buffer, 2, littleEndian);
  if (magic !== 42) {
    return scanFallbackJpegs(buffer);
  }

  const firstIfdOffset = readUInt32(buffer, 4, littleEndian);
  const queue: number[] = [firstIfdOffset];
  const visitedIfds = new Set<number>();
  const seenSlices = new Set<string>();
  const ifdCandidates: Buffer[] = [];

  const considerSlice = (start: number, length: number) => {
    const slice = extractValidJpegSlice(buffer, start, length);
    if (!slice) return;
    const key = `${slice.byteOffset}:${slice.byteLength}`;
    if (seenSlices.has(key)) return;
    seenSlices.add(key);
    ifdCandidates.push(slice);
  };

  while (queue.length > 0 && visitedIfds.size < MAX_IFD_VISITS) {
    const ifdOffset = queue.shift()!;
    if (!ifdOffset || visitedIfds.has(ifdOffset) || ifdOffset + 2 > buffer.length) {
      continue;
    }
    visitedIfds.add(ifdOffset);

    const entryCount = readUInt16(buffer, ifdOffset, littleEndian);
    const entriesEnd = ifdOffset + 2 + entryCount * 12;
    if (entryCount === 0 || entryCount > MAX_IFD_ENTRIES || entriesEnd + 4 > buffer.length) {
      continue;
    }

    let jpegOffset: number | undefined;
    let jpegLength: number | undefined;
    let stripOffsets: number[] = [];
    let stripByteCounts: number[] = [];

    for (let i = 0; i < entryCount; i += 1) {
      const entryOffset = ifdOffset + 2 + i * 12;
      const tag = readUInt16(buffer, entryOffset, littleEndian);

      if (tag === 0x014a || tag === 0x8769) {
        // SubIFDs or ExifIFD
        for (const subOffset of readTagUIntArray(buffer, entryOffset, littleEndian)) {
          if (subOffset > 0 && !visitedIfds.has(subOffset)) {
            queue.push(subOffset);
          }
        }
      } else if (tag === 0x0201) {
        // JPEGInterchangeFormat
        jpegOffset = readTagUIntArray(buffer, entryOffset, littleEndian)[0];
      } else if (tag === 0x0202) {
        // JPEGInterchangeFormatLength
        jpegLength = readTagUIntArray(buffer, entryOffset, littleEndian)[0];
      } else if (tag === 0x0111) {
        // StripOffsets
        stripOffsets = readTagUIntArray(buffer, entryOffset, littleEndian);
      } else if (tag === 0x0117) {
        // StripByteCounts
        stripByteCounts = readTagUIntArray(buffer, entryOffset, littleEndian);
      }
    }

    if (jpegOffset !== undefined && jpegLength !== undefined) {
      considerSlice(jpegOffset, jpegLength);
    }

    if (stripOffsets.length === 1 && stripByteCounts.length === 1) {
      considerSlice(stripOffsets[0], stripByteCounts[0]);
    }

    const nextIfdOffset = readUInt32(buffer, entriesEnd, littleEndian);
    if (nextIfdOffset > 0 && !visitedIfds.has(nextIfdOffset)) {
      queue.push(nextIfdOffset);
    }
  }

  ifdCandidates.sort((a, b) => b.length - a.length);

  const needsFallbackScan =
    Boolean(options.includeFallbackScan) ||
    ifdCandidates.length === 0 ||
    ifdCandidates[0].length < MIN_FULL_PREVIEW_BYTES;

  if (!needsFallbackScan) {
    return ifdCandidates;
  }

  return mergeCandidatesBySlice(ifdCandidates, scanFallbackJpegs(buffer));
}

/**
 * 从 DNG (TIFF/IFD 容器) 中提取最大尺寸的内嵌 JPEG 预览图。
 */
export function extractEmbeddedJpegFromDng(buffer: Buffer): Buffer | null {
  return extractEmbeddedJpegsFromDng(buffer)[0] ?? null;
}
