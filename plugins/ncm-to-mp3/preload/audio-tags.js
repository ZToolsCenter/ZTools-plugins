'use strict';

const fs = require('node:fs');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Detect MIME type of cover image bytes (PNG vs JPEG).
 * @param {Buffer} data
 * @returns {'image/png'|'image/jpeg'}
 */
function detectImageMime(data) {
  if (data && data.length >= 8 && data.subarray(0, 8).equals(PNG_MAGIC)) {
    return 'image/png';
  }
  return 'image/jpeg';
}

/**
 * Parse basic PNG width/height from IHDR chunk if available.
 * @param {Buffer} data
 * @returns {{ width: number, height: number }}
 */
function parseImageDimensions(data) {
  if (!data || data.length < 24) {
    return { width: 0, height: 0 };
  }
  // PNG IHDR starts at byte 16 (width uint32BE, height uint32BE)
  if (data.subarray(0, 8).equals(PNG_MAGIC)) {
    return {
      width: data.readUInt32BE(16),
      height: data.readUInt32BE(20),
    };
  }
  // JPEG SOF0/SOF2 marker scan
  if (data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) break;
      const marker = data[offset + 1];
      offset += 2;
      if (marker === 0xd9 || marker === 0xda) break;
      if (offset + 2 > data.length) break;
      const segmentLen = data.readUInt16BE(offset);
      if (segmentLen < 2 || offset + segmentLen > data.length) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        return {
          height: data.readUInt16BE(offset + 3),
          width: data.readUInt16BE(offset + 5),
        };
      }
      offset += segmentLen;
    }
  }
  return { width: 0, height: 0 };
}

/**
 * Encode integer as 4-byte ID3v2 synchsafe integer.
 * @param {number} value
 * @returns {Buffer}
 */
function encodeSynchsafe(value) {
  return Buffer.from([
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f,
  ]);
}

/**
 * Decode 4-byte ID3v2 synchsafe integer.
 * @param {Buffer} buf
 * @param {number} offset
 * @returns {number}
 */
function decodeSynchsafe(buf, offset) {
  return (
    ((buf[offset] & 0x7f) << 21) |
    ((buf[offset + 1] & 0x7f) << 14) |
    ((buf[offset + 2] & 0x7f) << 7) |
    (buf[offset + 3] & 0x7f)
  );
}

/**
 * Build an ID3v2.3 frame (4-byte ID + 4-byte BE size + 2-byte flags + payload).
 * @param {string} frameId
 * @param {Buffer} payload
 * @returns {Buffer}
 */
function buildId3v23Frame(frameId, payload) {
  const header = Buffer.alloc(10);
  header.write(frameId, 0, 4, 'ascii');
  header.writeUInt32BE(payload.length, 4);
  header[8] = 0;
  header[9] = 0;
  return Buffer.concat([header, payload]);
}

/**
 * Build an ID3v2.3 UTF-16LE (with BOM) text frame for maximum player compatibility.
 * @param {string} frameId
 * @param {string} text
 * @returns {Buffer}
 */
function buildId3TextFrame(frameId, text) {
  const encoding = Buffer.from([0x01]); // UTF-16 with BOM
  const bom = Buffer.from([0xff, 0xfe]);
  const textBuf = Buffer.from(text, 'utf16le');
  return buildId3v23Frame(frameId, Buffer.concat([encoding, bom, textBuf]));
}

/**
 * Build an ID3v2.3 APIC (Attached Picture) front cover frame.
 * @param {Buffer} imageData
 * @returns {Buffer}
 */
function buildId3ApicFrame(imageData) {
  const mime = detectImageMime(imageData);
  const payload = Buffer.concat([
    Buffer.from([0x00]), // ISO-8859-1 encoding for description
    Buffer.from(mime, 'ascii'),
    Buffer.from([0x00]), // MIME null terminator
    Buffer.from([0x03]), // Picture type: Cover (front)
    Buffer.from([0x00]), // Empty description null terminator
    imageData,
  ]);
  return buildId3v23Frame('APIC', payload);
}

/**
 * Parse existing non-conflicting frames from an ID3v2.3 tag if present.
 * @param {Buffer} fileBuf
 * @param {Set<string>} replaceIds
 * @returns {{ audioStart: number, keptFrames: Buffer[] }}
 */
function extractExistingId3(fileBuf, replaceIds) {
  if (
    fileBuf.length < 10 ||
    fileBuf[0] !== 0x49 ||
    fileBuf[1] !== 0x44 ||
    fileBuf[2] !== 0x33
  ) {
    return { audioStart: 0, keptFrames: [] };
  }

  const versionMajor = fileBuf[3];
  const flags = fileBuf[5];
  const tagBodySize = decodeSynchsafe(fileBuf, 6);
  const hasFooter = (flags & 0x10) !== 0;
  const audioStart = Math.min(fileBuf.length, 10 + tagBodySize + (hasFooter ? 10 : 0));

  // Only preserve individual frames cleanly when tag is standard ID3v2.3 without unsynchronisation
  const isUnsync = (flags & 0x80) !== 0;
  const hasExtHeader = (flags & 0x40) !== 0;
  if (versionMajor !== 3 || isUnsync) {
    return { audioStart, keptFrames: [] };
  }

  let cursor = 10;
  const tagEnd = Math.min(fileBuf.length, 10 + tagBodySize);

  if (hasExtHeader && cursor + 4 <= tagEnd) {
    const extSize = fileBuf.readUInt32BE(cursor);
    cursor += 4 + extSize;
  }

  const keptFrames = [];
  while (cursor + 10 <= tagEnd) {
    if (fileBuf[cursor] === 0x00) {
      // Padding starts
      break;
    }
    const frameId = fileBuf.subarray(cursor, cursor + 4).toString('ascii');
    if (!/^[A-Z0-9]{4}$/.test(frameId)) {
      break;
    }
    const frameSize = fileBuf.readUInt32BE(cursor + 4);
    if (frameSize <= 0 || cursor + 10 + frameSize > tagEnd) {
      break;
    }
    if (!replaceIds.has(frameId)) {
      keptFrames.push(fileBuf.subarray(cursor, cursor + 10 + frameSize));
    }
    cursor += 10 + frameSize;
  }

  return { audioStart, keptFrames };
}

/**
 * Write ID3v2.3 metadata (title, artist, album, front cover) into an MP3 file.
 * @param {string} filePath
 * @param {object|null} metadata
 * @param {Buffer|null} imageData
 */
function writeMp3Metadata(filePath, metadata, imageData) {
  const fileBuf = fs.readFileSync(filePath);
  const newFrames = [];
  const replaceIds = new Set();

  if (metadata) {
    if (metadata.name) {
      replaceIds.add('TIT2');
      newFrames.push(buildId3TextFrame('TIT2', metadata.name));
    }
    if (metadata.artist) {
      replaceIds.add('TPE1');
      newFrames.push(buildId3TextFrame('TPE1', metadata.artist));
    }
    if (metadata.album) {
      replaceIds.add('TALB');
      newFrames.push(buildId3TextFrame('TALB', metadata.album));
    }
  }

  if (imageData && imageData.length > 0) {
    replaceIds.add('APIC');
    newFrames.push(buildId3ApicFrame(imageData));
  }

  if (newFrames.length === 0) {
    return;
  }

  const { audioStart, keptFrames } = extractExistingId3(fileBuf, replaceIds);
  const allFrames = [...keptFrames, ...newFrames];
  const framesBuf = Buffer.concat(allFrames);

  const header = Buffer.concat([
    Buffer.from('ID3', 'ascii'),
    Buffer.from([0x03, 0x00, 0x00]), // ID3v2.3.0, flags = 0
    encodeSynchsafe(framesBuf.length),
  ]);

  const audioData = fileBuf.subarray(audioStart);
  const tempPath = `${filePath}.tag.tmp`;
  fs.writeFileSync(tempPath, Buffer.concat([header, framesBuf, audioData]));
  fs.renameSync(tempPath, filePath);
}

/**
 * Parse a FLAC VORBIS_COMMENT block into vendor string and comments list.
 * @param {Buffer} payload
 */
function parseVorbisComment(payload) {
  let offset = 0;
  if (payload.length < 8) {
    return { vendor: 'ztools-ncm-converter', comments: [] };
  }
  const vendorLen = payload.readUInt32LE(offset);
  offset += 4;
  if (offset + vendorLen + 4 > payload.length) {
    return { vendor: 'ztools-ncm-converter', comments: [] };
  }
  const vendor = payload.subarray(offset, offset + vendorLen).toString('utf8');
  offset += vendorLen;

  const commentCount = payload.readUInt32LE(offset);
  offset += 4;
  const comments = [];
  for (let i = 0; i < commentCount; i++) {
    if (offset + 4 > payload.length) break;
    const len = payload.readUInt32LE(offset);
    offset += 4;
    if (offset + len > payload.length) break;
    comments.push(payload.subarray(offset, offset + len).toString('utf8'));
    offset += len;
  }
  return { vendor, comments };
}

/**
 * Encode a FLAC VORBIS_COMMENT block payload.
 * @param {string} vendor
 * @param {string[]} comments
 * @returns {Buffer}
 */
function buildVorbisCommentPayload(vendor, comments) {
  const vendorBuf = Buffer.from(vendor || 'ztools-ncm-converter', 'utf8');
  const vendorLenBuf = Buffer.alloc(4);
  vendorLenBuf.writeUInt32LE(vendorBuf.length, 0);

  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32LE(comments.length, 0);

  const parts = [vendorLenBuf, vendorBuf, countBuf];
  for (const comment of comments) {
    const cBuf = Buffer.from(comment, 'utf8');
    const cLenBuf = Buffer.alloc(4);
    cLenBuf.writeUInt32LE(cBuf.length, 0);
    parts.push(cLenBuf, cBuf);
  }
  return Buffer.concat(parts);
}

/**
 * Encode a FLAC PICTURE (block type 6) payload.
 * @param {Buffer} imageData
 * @returns {Buffer}
 */
function buildFlacPicturePayload(imageData) {
  const mime = detectImageMime(imageData);
  const mimeBuf = Buffer.from(mime, 'ascii');
  const { width, height } = parseImageDimensions(imageData);

  const header1 = Buffer.alloc(8);
  header1.writeUInt32BE(3, 0); // Picture type 3: Front Cover
  header1.writeUInt32BE(mimeBuf.length, 4);

  const header2 = Buffer.alloc(24);
  header2.writeUInt32BE(0, 0); // Description length = 0
  header2.writeUInt32BE(width, 4);
  header2.writeUInt32BE(height, 8);
  header2.writeUInt32BE(0, 12); // Color depth
  header2.writeUInt32BE(0, 16); // Indexed color count
  header2.writeUInt32BE(imageData.length, 20);

  return Buffer.concat([header1, mimeBuf, header2, imageData]);
}

/**
 * Encode a FLAC metadata block with its 4-byte header.
 * @param {number} type
 * @param {Buffer} payload
 * @param {boolean} isLast
 * @returns {Buffer}
 */
function encodeFlacBlock(type, payload, isLast) {
  if (payload.length > 0xffffff) {
    throw new Error('FLAC metadata block exceeds 16 MiB limit');
  }
  const header = Buffer.alloc(4);
  header[0] = (isLast ? 0x80 : 0x00) | (type & 0x7f);
  header[1] = (payload.length >> 16) & 0xff;
  header[2] = (payload.length >> 8) & 0xff;
  header[3] = payload.length & 0xff;
  return Buffer.concat([header, payload]);
}

/**
 * Write FLAC VORBIS_COMMENT and PICTURE metadata blocks into a FLAC file.
 * @param {string} filePath
 * @param {object|null} metadata
 * @param {Buffer|null} imageData
 */
function writeFlacMetadata(filePath, metadata, imageData) {
  const fileBuf = fs.readFileSync(filePath);
  if (
    fileBuf.length < 4 ||
    fileBuf[0] !== 0x66 ||
    fileBuf[1] !== 0x4c ||
    fileBuf[2] !== 0x61 ||
    fileBuf[3] !== 0x43
  ) {
    return;
  }

  let cursor = 4;
  const blocks = [];
  let isLast = false;

  while (!isLast && cursor + 4 <= fileBuf.length) {
    const headerByte = fileBuf[cursor];
    isLast = (headerByte & 0x80) !== 0;
    const type = headerByte & 0x7f;
    const len = (fileBuf[cursor + 1] << 16) | (fileBuf[cursor + 2] << 8) | fileBuf[cursor + 3];
    cursor += 4;
    if (cursor + len > fileBuf.length) {
      throw new Error('Malformed FLAC metadata block');
    }
    blocks.push({ type, payload: fileBuf.subarray(cursor, cursor + len) });
    cursor += len;
  }

  const audioFrames = fileBuf.subarray(cursor);

  // Merge existing VORBIS_COMMENT block if present
  let vendor = 'ztools-ncm-converter';
  let comments = [];
  const existingVorbis = blocks.find((b) => b.type === 4);
  if (existingVorbis) {
    const parsed = parseVorbisComment(existingVorbis.payload);
    vendor = parsed.vendor;
    comments = parsed.comments;
  }

  const replaceKeys = new Set();
  const additions = [];
  if (metadata) {
    if (metadata.name) {
      replaceKeys.add('TITLE');
      additions.push(`TITLE=${metadata.name}`);
    }
    if (metadata.artist) {
      replaceKeys.add('ARTIST');
      additions.push(`ARTIST=${metadata.artist}`);
    }
    if (metadata.album) {
      replaceKeys.add('ALBUM');
      additions.push(`ALBUM=${metadata.album}`);
    }
  }

  const filteredComments = comments.filter((entry) => {
    const eqIdx = entry.indexOf('=');
    if (eqIdx === -1) return true;
    const key = entry.slice(0, eqIdx).toUpperCase();
    return !replaceKeys.has(key);
  });

  const nextBlocks = [];
  for (const blk of blocks) {
    // Skip old VORBIS_COMMENT if we are rewriting it, and skip old PICTURE if new cover provided
    if (blk.type === 4 && additions.length > 0) continue;
    if (blk.type === 6 && imageData && imageData.length > 0) continue;
    nextBlocks.push(blk);
  }

  if (additions.length > 0) {
    const vorbisPayload = buildVorbisCommentPayload(vendor, [...filteredComments, ...additions]);
    // Insert right after STREAMINFO (type 0) when possible
    const insertIdx = nextBlocks.length > 0 && nextBlocks[0].type === 0 ? 1 : 0;
    nextBlocks.splice(insertIdx, 0, { type: 4, payload: vorbisPayload });
  }

  if (imageData && imageData.length > 0) {
    const picPayload = buildFlacPicturePayload(imageData);
    // Insert before trailing PADDING block if present
    const padIdx = nextBlocks.findIndex((b) => b.type === 1);
    if (padIdx >= 0) {
      nextBlocks.splice(padIdx, 0, { type: 6, payload: picPayload });
    } else {
      nextBlocks.push({ type: 6, payload: picPayload });
    }
  }

  const encodedBlocks = nextBlocks.map((blk, idx) =>
    encodeFlacBlock(blk.type, blk.payload, idx === nextBlocks.length - 1)
  );

  const tempPath = `${filePath}.tag.tmp`;
  fs.writeFileSync(tempPath, Buffer.concat([Buffer.from('fLaC', 'ascii'), ...encodedBlocks, audioFrames]));
  fs.renameSync(tempPath, filePath);
}

module.exports = {
  detectImageMime,
  parseImageDimensions,
  writeMp3Metadata,
  writeFlacMetadata,
  encodeSynchsafe,
  decodeSynchsafe,
};
