'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const { writeMp3Metadata, writeFlacMetadata, detectImageMime } = require('./audio-tags');

// Constants matching taurusxin/ncmdump (src/ncmcrypt.cpp)
const NCM_MAGIC = Buffer.from([0x43, 0x54, 0x45, 0x4e, 0x46, 0x44, 0x41, 0x4d]); // "CTENFDAM"
const CORE_KEY = Buffer.from([
  0x68, 0x7a, 0x48, 0x52, 0x41, 0x6d, 0x73, 0x6f,
  0x35, 0x6b, 0x49, 0x6e, 0x62, 0x61, 0x78, 0x57,
]);
const MODIFY_KEY = Buffer.from([
  0x23, 0x31, 0x34, 0x6c, 0x6a, 0x6b, 0x5f, 0x21,
  0x5c, 0x5d, 0x26, 0x30, 0x55, 0x3c, 0x27, 0x28,
]);

const CHUNK_SIZE = 0x8000; // 32 KiB, multiple of 256

/**
 * AES-128-ECB decryption with tolerant PKCS#7 unpadding matching taurusxin/ncmdump.
 * @param {Buffer} key
 * @param {Buffer} encrypted
 * @returns {Buffer}
 */
function aesEcbDecrypt(key, encrypted) {
  if (encrypted.length === 0 || encrypted.length % 16 !== 0) {
    throw new Error('Invalid AES-128-ECB block length');
  }
  const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
  decipher.setAutoPadding(false);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  const pad = decrypted[decrypted.length - 1];
  const validPad = pad > 0 && pad <= 16 ? pad : 0;
  return decrypted.subarray(0, decrypted.length - validPad);
}

/**
 * Build RC4 key box and precomputed 256-byte XOR stream table.
 * @param {Buffer} key
 * @returns {Uint8Array}
 */
function buildKeyStream(key) {
  if (!key || key.length === 0) {
    throw new Error('Empty RC4 key');
  }
  const box = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    box[i] = i;
  }

  let c = 0;
  let lastByte = 0;
  let keyOffset = 0;
  const keyLen = key.length;

  for (let i = 0; i < 256; i++) {
    const swap = box[i];
    c = (swap + lastByte + key[keyOffset++]) & 0xff;
    if (keyOffset >= keyLen) {
      keyOffset = 0;
    }
    box[i] = box[c];
    box[c] = swap;
    lastByte = c;
  }

  const stream = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const j = (i + 1) & 0xff;
    stream[i] = box[(box[j] + box[(box[j] + j) & 0xff]) & 0xff];
  }
  return stream;
}

/**
 * Exact byte reader over an open file descriptor.
 */
function readExact(fd, length, position) {
  const buf = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    const bytesRead = fs.readSync(fd, buf, total, length - total, position + total);
    if (bytesRead <= 0) {
      throw new Error('Unexpected end of NCM file');
    }
    total += bytesRead;
  }
  return buf;
}

/**
 * Parse raw metadata JSON object into normalized fields matching taurusxin/ncmdump.
 * @param {object|null} raw
 */
function normalizeMetadata(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  let artist = '';
  if (Array.isArray(raw.artist)) {
    const names = [];
    for (const item of raw.artist) {
      if (Array.isArray(item) && item.length > 0 && typeof item[0] === 'string' && item[0].trim()) {
        names.push(item[0].trim());
      } else if (typeof item === 'string' && item.trim()) {
        names.push(item.trim());
      }
    }
    artist = names.join('/');
  } else if (typeof raw.artist === 'string') {
    artist = raw.artist;
  }

  return {
    name: typeof raw.musicName === 'string' ? raw.musicName : '',
    album: typeof raw.album === 'string' ? raw.album : '',
    artist,
    bitrate: typeof raw.bitrate === 'number' ? raw.bitrate : 0,
    duration: typeof raw.duration === 'number' ? raw.duration : 0,
    format: typeof raw.format === 'string' ? raw.format.toLowerCase() : '',
    albumPic: typeof raw.albumPic === 'string' ? raw.albumPic : '',
  };
}

/**
 * Parse NCM file header, RC4 key stream, metadata, embedded cover, and audio start offset.
 * @param {string} filePath
 */
function inspectNcmFile(filePath) {
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    let offset = 0;

    // 1. Verify magic header ("CTENFDAM")
    const magic = readExact(fd, 8, offset);
    offset += 8;
    if (!magic.equals(NCM_MAGIC)) {
      throw new Error('不是有效的网易云音乐 NCM 文件（文件头不匹配）');
    }

    // Skip 2-byte gap
    offset += 2;

    // 2. Read & decrypt RC4 key data
    const keyLen = readExact(fd, 4, offset).readUInt32LE(0);
    offset += 4;
    if (keyLen === 0 || offset + keyLen > stat.size) {
      throw new Error('损坏的 NCM 文件（密钥段异常）');
    }

    const keyData = readExact(fd, keyLen, offset);
    offset += keyLen;
    for (let i = 0; i < keyData.length; i++) {
      keyData[i] ^= 0x64;
    }

    const decryptedKey = aesEcbDecrypt(CORE_KEY, keyData);
    if (decryptedKey.length <= 17) {
      throw new Error('损坏的 NCM 文件（解密密钥长度不足）');
    }
    // Strip "neteasecloudmusic" (17 bytes)
    const keyStream = buildKeyStream(decryptedKey.subarray(17));

    // 3. Read & decrypt metadata JSON (optional in some NCM files)
    const metaLen = readExact(fd, 4, offset).readUInt32LE(0);
    offset += 4;
    let metadata = null;
    const warnings = [];

    if (metaLen > 0) {
      if (offset + metaLen > stat.size) {
        throw new Error('损坏的 NCM 文件（元数据段越界）');
      }
      const modifyData = readExact(fd, metaLen, offset);
      offset += metaLen;
      for (let i = 0; i < modifyData.length; i++) {
        modifyData[i] ^= 0x63;
      }

      try {
        // Strip "163 key(Don't modify):" (22 bytes)
        const base64Str = modifyData.subarray(22).toString('utf8');
        const modifyOut = Buffer.from(base64Str, 'base64');
        const decryptedMeta = aesEcbDecrypt(MODIFY_KEY, modifyOut);
        // Strip "music:" (6 bytes)
        const jsonStr = decryptedMeta.subarray(6).toString('utf8');
        metadata = normalizeMetadata(JSON.parse(jsonStr));
      } catch (err) {
        warnings.push(`元数据解析失败，已跳过标签写入: ${err.message}`);
      }
    } else {
      warnings.push('文件缺少元数据，将仅解密音频');
    }

    // 4. Skip CRC32 (4 bytes) + image version (1 byte), then read cover frame
    offset += 5;
    const coverFrameLen = readExact(fd, 4, offset).readUInt32LE(0);
    offset += 4;
    const imageLen = readExact(fd, 4, offset).readUInt32LE(0);
    offset += 4;

    let imageData = null;
    if (imageLen > 0) {
      if (offset + imageLen > stat.size) {
        throw new Error('损坏的 NCM 文件（封面数据越界）');
      }
      imageData = readExact(fd, imageLen, offset);
      offset += imageLen;
    } else {
      warnings.push('文件未内置专辑封面');
    }

    if (coverFrameLen > imageLen) {
      offset += coverFrameLen - imageLen;
    }

    if (offset >= stat.size) {
      throw new Error('损坏的 NCM 文件（缺少音频数据）');
    }

    // Peek first 16 bytes of audio stream to detect format without decrypting whole file
    const peekLen = Math.min(16, stat.size - offset);
    const peekBuf = readExact(fd, peekLen, offset);
    for (let i = 0; i < peekBuf.length; i++) {
      peekBuf[i] ^= keyStream[i & 0xff];
    }

    const format = detectAudioFormat(peekBuf, metadata);

    return {
      filePath,
      fileSize: stat.size,
      audioOffset: offset,
      audioSize: stat.size - offset,
      keyStream,
      metadata,
      imageData,
      imageMime: imageData ? detectImageMime(imageData) : null,
      format,
      warnings,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Identify output format (mp3 or flac) from decrypted header bytes and metadata.
 * @param {Buffer} headerBytes
 * @param {object|null} metadata
 * @returns {'mp3'|'flac'}
 */
function detectAudioFormat(headerBytes, metadata) {
  if (headerBytes.length >= 3) {
    // "ID3"
    if (headerBytes[0] === 0x49 && headerBytes[1] === 0x44 && headerBytes[2] === 0x33) {
      return 'mp3';
    }
    // "fLaC"
    if (
      headerBytes.length >= 4 &&
      headerBytes[0] === 0x66 &&
      headerBytes[1] === 0x4c &&
      headerBytes[2] === 0x61 &&
      headerBytes[3] === 0x43
    ) {
      return 'flac';
    }
    // Raw MPEG frame sync (MP3 without ID3v2 header)
    if (headerBytes[0] === 0xff && (headerBytes[1] & 0xe0) === 0xe0) {
      return 'mp3';
    }
  }
  if (metadata && metadata.format === 'mp3') {
    return 'mp3';
  }
  return 'flac';
}

/**
 * Download album cover image from albumPic URL when embedded cover is missing.
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<Buffer|null>}
 */
function fetchCoverImage(url, timeoutMs = 8000, redirectCount = 0) {
  return new Promise((resolve) => {
    if (!url || !/^https?:\/\//i.test(url) || redirectCount > 3) {
      resolve(null);
      return;
    }
    const client = url.startsWith('https://') ? https : http;
    const req = client.get(
      url,
      { timeout: timeoutMs, headers: { 'User-Agent': 'ZTools-NCM-Converter/1.0' } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          fetchCoverImage(res.headers.location, timeoutMs, redirectCount + 1).then(resolve);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks = [];
        let total = 0;
        const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total <= MAX_IMAGE_BYTES) {
            chunks.push(chunk);
          } else {
            req.destroy();
            resolve(null);
          }
        });
        res.on('end', () => {
          const data = Buffer.concat(chunks);
          resolve(data.length > 16 ? data : null);
        });
        res.on('error', () => resolve(null));
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

/**
 * Resolve final output file path with conflict handling ('overwrite' | 'rename' | 'skip').
 */
function resolveOutputPath(inputPath, ext, options = {}) {
  const { outputDir = '', baseDir = '', preserveStructure = true, conflictMode = 'overwrite' } = options;
  const parsed = path.parse(inputPath);
  const fileName = `${parsed.name}.${ext}`;

  let targetDir = parsed.dir;
  if (outputDir) {
    if (preserveStructure && baseDir) {
      const rel = path.relative(baseDir, parsed.dir);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        targetDir = path.join(outputDir, rel);
      } else {
        targetDir = outputDir;
      }
    } else {
      targetDir = outputDir;
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  let candidate = path.join(targetDir, fileName);

  if (fs.existsSync(candidate)) {
    if (conflictMode === 'skip') {
      return { outputPath: candidate, skipped: true };
    }
    if (conflictMode === 'rename') {
      let index = 1;
      while (fs.existsSync(candidate)) {
        candidate = path.join(targetDir, `${parsed.name} (${index}).${ext}`);
        index += 1;
      }
    }
  }

  return { outputPath: candidate, skipped: false };
}

/**
 * Convert a single .ncm file to .mp3 or .flac (lossless decrypt + metadata/cover fix).
 * @param {string} inputPath
 * @param {object} [options]
 * @returns {Promise<object>}
 */
async function dumpNcmFile(inputPath, options = {}) {
  const {
    outputDir = '',
    baseDir = '',
    preserveStructure = true,
    conflictMode = 'overwrite',
    fixMetadata = true,
    fetchMissingCover = false,
    onProgress = null,
  } = options;

  if (!fs.existsSync(inputPath)) {
    throw new Error(`文件不存在: ${inputPath}`);
  }

  const info = inspectNcmFile(inputPath);
  const { outputPath, skipped } = resolveOutputPath(inputPath, info.format, {
    outputDir,
    baseDir,
    preserveStructure,
    conflictMode,
  });

  if (skipped) {
    return {
      inputPath,
      outputPath,
      format: info.format,
      skipped: true,
      metadata: info.metadata,
      hasCover: Boolean(info.imageData),
      coverDataUrl: info.imageData
        ? `data:${info.imageMime};base64,${info.imageData.toString('base64')}`
        : null,
      warnings: info.warnings,
    };
  }

  // Stream decrypt into a temporary file in the target folder, then finalize atomically
  const tempPath = `${outputPath}.ncmdump.tmp`;
  const inFd = fs.openSync(inputPath, 'r');
  const outFd = fs.openSync(tempPath, 'w');

  try {
    const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
    let readOffset = info.audioOffset;
    let streamOffset = 0;
    const totalBytes = info.audioSize;

    while (streamOffset < totalBytes) {
      const toRead = Math.min(CHUNK_SIZE, totalBytes - streamOffset);
      const bytesRead = fs.readSync(inFd, buffer, 0, toRead, readOffset);
      if (bytesRead <= 0) {
        break;
      }

      for (let i = 0; i < bytesRead; i++) {
        buffer[i] ^= info.keyStream[(streamOffset + i) & 0xff];
      }

      fs.writeSync(outFd, buffer, 0, bytesRead);
      readOffset += bytesRead;
      streamOffset += bytesRead;

      if (typeof onProgress === 'function' && totalBytes > 0) {
        onProgress(Math.min(95, Math.round((streamOffset / totalBytes) * 95)));
      }
    }
  } catch (err) {
    fs.closeSync(outFd);
    fs.closeSync(inFd);
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch (_) {
      // ignore cleanup errors
    }
    throw err;
  }

  fs.closeSync(outFd);
  fs.closeSync(inFd);

  // Move temp file to final outputPath
  fs.renameSync(tempPath, outputPath);

  let coverBuffer = info.imageData;
  let coverMime = info.imageMime;

  if (!coverBuffer && fetchMissingCover && info.metadata && info.metadata.albumPic) {
    const fetched = await fetchCoverImage(info.metadata.albumPic);
    if (fetched) {
      coverBuffer = fetched;
      coverMime = detectImageMime(fetched);
    }
  }

  // Restore ID3v2 / FLAC metadata & cover
  if (fixMetadata && (info.metadata || coverBuffer)) {
    try {
      if (info.format === 'mp3') {
        writeMp3Metadata(outputPath, info.metadata, coverBuffer);
      } else if (info.format === 'flac') {
        writeFlacMetadata(outputPath, info.metadata, coverBuffer);
      }
    } catch (metaErr) {
      info.warnings.push(`音频已解密，但写入标签失败: ${metaErr.message}`);
    }
  }

  if (typeof onProgress === 'function') {
    onProgress(100);
  }

  const outStat = fs.statSync(outputPath);

  return {
    inputPath,
    outputPath,
    outputSize: outStat.size,
    format: info.format,
    skipped: false,
    metadata: info.metadata,
    hasCover: Boolean(coverBuffer),
    coverDataUrl: coverBuffer
      ? `data:${coverMime || detectImageMime(coverBuffer)};base64,${coverBuffer.toString('base64')}`
      : null,
    warnings: info.warnings,
  };
}

/**
 * Scan paths (files and/or directories) and collect all .ncm files.
 * @param {string[]} inputPaths
 * @param {{ recursive?: boolean }} [options]
 * @returns {Array<{ filePath: string, baseDir: string, size: number, fileName: string }>}
 */
function collectNcmFiles(inputPaths, options = {}) {
  const { recursive = true } = options;
  const seen = new Set();
  const results = [];

  function walk(dirPath, rootBaseDir) {
    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (recursive) {
          walk(fullPath, rootBaseDir);
        }
      } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.ncm') {
        const normalized = path.resolve(fullPath);
        if (!seen.has(normalized)) {
          seen.add(normalized);
          let size = 0;
          try {
            size = fs.statSync(normalized).size;
          } catch (_) {
            // ignore
          }
          results.push({
            filePath: normalized,
            baseDir: rootBaseDir,
            size,
            fileName: entry.name,
          });
        }
      }
    }
  }

  for (const rawPath of inputPaths || []) {
    if (!rawPath || typeof rawPath !== 'string') continue;
    const normalized = path.resolve(rawPath);
    if (!fs.existsSync(normalized)) continue;
    let stat;
    try {
      stat = fs.statSync(normalized);
    } catch (_) {
      continue;
    }
    if (stat.isDirectory()) {
      walk(normalized, normalized);
    } else if (stat.isFile() && path.extname(normalized).toLowerCase() === '.ncm') {
      if (!seen.has(normalized)) {
        seen.add(normalized);
        results.push({
          filePath: normalized,
          baseDir: path.dirname(normalized),
          size: stat.size,
          fileName: path.basename(normalized),
        });
      }
    }
  }

  return results;
}

module.exports = {
  NCM_MAGIC,
  CORE_KEY,
  MODIFY_KEY,
  aesEcbDecrypt,
  buildKeyStream,
  inspectNcmFile,
  dumpNcmFile,
  collectNcmFiles,
  resolveOutputPath,
  detectAudioFormat,
};
