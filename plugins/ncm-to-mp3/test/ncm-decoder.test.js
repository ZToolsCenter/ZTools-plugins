'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  NCM_MAGIC,
  CORE_KEY,
  MODIFY_KEY,
  buildKeyStream,
  inspectNcmFile,
  dumpNcmFile,
  collectNcmFiles,
} = require('../preload/ncm-decoder');
const { decodeSynchsafe, encodeSynchsafe } = require('../preload/audio-tags');

/**
 * Helper: AES-128-ECB encrypt with PKCS#7 padding to construct valid test .ncm files.
 */
function aesEcbEncrypt(key, plain) {
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

/**
 * Build a minimal valid PNG buffer (1x1) with PNG signature and IHDR width/height.
 */
function makeMinimalPng(width = 64, height = 64) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const crc = Buffer.alloc(4);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, crc]);
}

/**
 * Build a minimal valid JPEG header buffer for cover tests.
 */
function makeMinimalJpeg() {
  return Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x20, 0x00, 0x30, 0x01, 0x01, 0x11, 0x00, // SOF0 48x32
    0xff, 0xd9, // EOI
  ]);
}

/**
 * Construct a synthetic .ncm binary matching the exact layout parsed by taurusxin/ncmdump.
 */
function buildSyntheticNcm({
  rc4Key = Buffer.from('test-rc4-key-2026-ncmdump-secret'),
  metadata = null,
  coverData = null,
  extraCoverPadding = 0,
  audioData,
}) {
  const parts = [];

  // 1. Magic + 2-byte gap
  parts.push(NCM_MAGIC, Buffer.from([0x00, 0x00]));

  // 2. Encrypted RC4 key
  const keyPlain = Buffer.concat([Buffer.from('neteasecloudmusic', 'utf8'), rc4Key]);
  const keyEnc = aesEcbEncrypt(CORE_KEY, keyPlain);
  for (let i = 0; i < keyEnc.length; i++) keyEnc[i] ^= 0x64;
  const keyLenBuf = Buffer.alloc(4);
  keyLenBuf.writeUInt32LE(keyEnc.length, 0);
  parts.push(keyLenBuf, keyEnc);

  // 3. Metadata
  if (metadata) {
    const metaPlain = Buffer.from(`music:${JSON.stringify(metadata)}`, 'utf8');
    const metaEnc = aesEcbEncrypt(MODIFY_KEY, metaPlain);
    const b64 = Buffer.from(`163 key(Don't modify):${metaEnc.toString('base64')}`, 'utf8');
    for (let i = 0; i < b64.length; i++) b64[i] ^= 0x63;
    const metaLenBuf = Buffer.alloc(4);
    metaLenBuf.writeUInt32LE(b64.length, 0);
    parts.push(metaLenBuf, b64);
  } else {
    parts.push(Buffer.alloc(4)); // metaLen = 0
  }

  // 4. CRC32 (4 bytes) + image version (1 byte) + coverFrameLen (4) + imageLen (4) + cover + padding
  parts.push(Buffer.from([0x12, 0x34, 0x56, 0x78, 0x01]));
  const imageLen = coverData ? coverData.length : 0;
  const coverFrameLen = imageLen + extraCoverPadding;
  const frameHeader = Buffer.alloc(8);
  frameHeader.writeUInt32LE(coverFrameLen, 0);
  frameHeader.writeUInt32LE(imageLen, 4);
  parts.push(frameHeader);
  if (coverData && coverData.length > 0) {
    parts.push(coverData);
  }
  if (extraCoverPadding > 0) {
    parts.push(Buffer.alloc(extraCoverPadding, 0xaa));
  }

  // 5. Encrypted audio stream
  const keyStream = buildKeyStream(rc4Key);
  const encAudio = Buffer.from(audioData);
  for (let i = 0; i < encAudio.length; i++) {
    encAudio[i] ^= keyStream[i & 0xff];
  }
  parts.push(encAudio);

  return Buffer.concat(parts);
}

/**
 * Helper: parse ID3v2.3 frames from a decrypted MP3 buffer for assertions.
 */
function parseId3v23(buf) {
  assert.equal(buf.subarray(0, 3).toString('ascii'), 'ID3');
  assert.equal(buf[3], 3);
  const size = decodeSynchsafe(buf, 6);
  let cursor = 10;
  const end = 10 + size;
  const frames = {};
  while (cursor + 10 <= end && buf[cursor] !== 0) {
    const id = buf.subarray(cursor, cursor + 4).toString('ascii');
    const frameSize = buf.readUInt32BE(cursor + 4);
    const payload = buf.subarray(cursor + 10, cursor + 10 + frameSize);
    frames[id] = payload;
    cursor += 10 + frameSize;
  }
  return { frames, audioStart: end };
}

test('decrypts MP3 .ncm across multiple 32KiB chunks and writes ID3v2.3 tags + PNG cover', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncm-mp3-test-'));
  try {
    // Build an MP3 buffer with an existing ID3v2.3 TYER frame + > 70 KiB audio payload
    const tyerPayload = Buffer.concat([Buffer.from([0x00]), Buffer.from('2025', 'ascii')]);
    const tyerHeader = Buffer.alloc(10);
    tyerHeader.write('TYER', 0, 4, 'ascii');
    tyerHeader.writeUInt32BE(tyerPayload.length, 4);
    const origId3Frames = Buffer.concat([tyerHeader, tyerPayload]);
    const origId3Header = Buffer.concat([
      Buffer.from('ID3', 'ascii'),
      Buffer.from([0x03, 0x00, 0x00]),
      encodeSynchsafe(origId3Frames.length),
    ]);
    const rawAudioFrames = crypto.randomBytes(70000);
    rawAudioFrames[0] = 0xff;
    rawAudioFrames[1] = 0xfb;
    const origMp3 = Buffer.concat([origId3Header, origId3Frames, rawAudioFrames]);

    const pngCover = makeMinimalPng(128, 128);
    const ncmBuf = buildSyntheticNcm({
      metadata: {
        musicName: '晴天 🎵',
        album: '叶惠美',
        artist: [['周杰伦', 6452], ['合唱嘉宾', 100]],
        bitrate: 320000,
        duration: 269000,
        format: 'mp3',
      },
      coverData: pngCover,
      audioData: origMp3,
    });

    const inputPath = path.join(tmpDir, '周杰伦 - 晴天 🎵.ncm');
    fs.writeFileSync(inputPath, ncmBuf);

    const inspected = inspectNcmFile(inputPath);
    assert.equal(inspected.format, 'mp3');
    assert.equal(inspected.metadata.name, '晴天 🎵');
    assert.equal(inspected.metadata.artist, '周杰伦/合唱嘉宾');
    assert.equal(inspected.metadata.album, '叶惠美');
    assert.equal(inspected.imageMime, 'image/png');

    const result = await dumpNcmFile(inputPath);
    assert.equal(result.format, 'mp3');
    assert.equal(result.skipped, false);
    assert.equal(path.extname(result.outputPath), '.mp3');
    assert.ok(fs.existsSync(result.outputPath));

    const outBuf = fs.readFileSync(result.outputPath);
    const { frames, audioStart } = parseId3v23(outBuf);

    // Verify existing non-conflicting TYER frame was preserved
    assert.ok(frames.TYER);
    assert.equal(frames.TYER.subarray(1).toString('ascii'), '2025');

    // Verify UTF-16LE BOM text frames
    assert.equal(frames.TIT2[0], 0x01);
    assert.equal(frames.TIT2.subarray(3).toString('utf16le'), '晴天 🎵');
    assert.equal(frames.TPE1.subarray(3).toString('utf16le'), '周杰伦/合唱嘉宾');
    assert.equal(frames.TALB.subarray(3).toString('utf16le'), '叶惠美');

    // Verify APIC front cover PNG
    assert.ok(frames.APIC);
    assert.ok(frames.APIC.includes(Buffer.from('image/png\0', 'ascii')));
    assert.ok(frames.APIC.subarray(frames.APIC.length - pngCover.length).equals(pngCover));

    // Verify decrypted audio bytes match original MP3 audio frames byte-for-byte
    assert.ok(outBuf.subarray(audioStart).equals(rawAudioFrames));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('decrypts FLAC .ncm with extended cover frame padding and writes VorbisComment + PICTURE blocks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncm-flac-test-'));
  try {
    // Build minimal valid FLAC: "fLaC" + STREAMINFO (34 bytes, isLast=1) + audio frames
    const streamInfoPayload = Buffer.alloc(34, 0x11);
    const streamInfoHeader = Buffer.from([0x80, 0x00, 0x00, 34]); // last=1, type=0, len=34
    const flacAudioFrames = crypto.randomBytes(40000);
    const origFlac = Buffer.concat([
      Buffer.from('fLaC', 'ascii'),
      streamInfoHeader,
      streamInfoPayload,
      flacAudioFrames,
    ]);

    const jpegCover = makeMinimalJpeg();
    const ncmBuf = buildSyntheticNcm({
      metadata: {
        musicName: '夜に駆ける',
        album: 'THE BOOK',
        artist: [['YOASOBI', 12345]],
        bitrate: 999000,
        duration: 261000,
        format: 'flac',
      },
      coverData: jpegCover,
      extraCoverPadding: 19, // simulates NetEase 3.0+ cover_frame_len > imageLen
      audioData: origFlac,
    });

    const inputPath = path.join(tmpDir, 'YOASOBI - 夜に駆ける.ncm');
    fs.writeFileSync(inputPath, ncmBuf);

    const result = await dumpNcmFile(inputPath);
    assert.equal(result.format, 'flac');
    assert.equal(path.extname(result.outputPath), '.flac');

    const outBuf = fs.readFileSync(result.outputPath);
    assert.equal(outBuf.subarray(0, 4).toString('ascii'), 'fLaC');

    // Walk all FLAC metadata blocks
    let cursor = 4;
    const blocks = [];
    let isLast = false;
    while (!isLast) {
      const b0 = outBuf[cursor];
      isLast = (b0 & 0x80) !== 0;
      const type = b0 & 0x7f;
      const len = (outBuf[cursor + 1] << 16) | (outBuf[cursor + 2] << 8) | outBuf[cursor + 3];
      cursor += 4;
      blocks.push({ type, payload: outBuf.subarray(cursor, cursor + len), isLast });
      cursor += len;
    }

    // STREAMINFO first, VORBIS_COMMENT (4), PICTURE (6), and trailing audio intact
    assert.equal(blocks[0].type, 0);
    assert.equal(blocks[0].isLast, false);
    assert.ok(blocks[0].payload.equals(streamInfoPayload));

    const vorbis = blocks.find((b) => b.type === 4);
    assert.ok(vorbis);
    const vorbisStr = vorbis.payload.toString('utf8');
    assert.ok(vorbisStr.includes('TITLE=夜に駆ける'));
    assert.ok(vorbisStr.includes('ARTIST=YOASOBI'));
    assert.ok(vorbisStr.includes('ALBUM=THE BOOK'));

    const picture = blocks.find((b) => b.type === 6);
    assert.ok(picture);
    assert.equal(picture.payload.readUInt32BE(0), 3); // Front Cover
    assert.ok(picture.payload.includes(Buffer.from('image/jpeg', 'ascii')));
    assert.ok(picture.payload.subarray(picture.payload.length - jpegCover.length).equals(jpegCover));

    // Audio frames preserved byte-for-byte
    assert.ok(outBuf.subarray(cursor).equals(flacAudioFrames));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('handles missing metadata & cover gracefully and rejects invalid NCM files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncm-edge-test-'));
  try {
    const rawMp3 = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x55])]);
    const ncmBuf = buildSyntheticNcm({
      metadata: null,
      coverData: null,
      extraCoverPadding: 8,
      audioData: rawMp3,
    });
    const noMetaPath = path.join(tmpDir, 'no-meta.ncm');
    fs.writeFileSync(noMetaPath, ncmBuf);

    const res = await dumpNcmFile(noMetaPath);
    assert.equal(res.format, 'mp3');
    assert.equal(res.metadata, null);
    assert.equal(res.hasCover, false);
    assert.ok(res.warnings.length >= 2);
    assert.ok(fs.readFileSync(res.outputPath).equals(rawMp3));

    const badPath = path.join(tmpDir, 'invalid.ncm');
    fs.writeFileSync(badPath, Buffer.from('NOT_A_VALID_NCM_FILE'));
    await assert.rejects(() => dumpNcmFile(badPath), /不是有效的网易云音乐 NCM 文件/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('supports recursive folder collection, output directory structure preservation, and conflict modes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncm-batch-test-'));
  try {
    const srcRoot = path.join(tmpDir, 'src');
    const nestedDir = path.join(srcRoot, 'AlbumA', 'Disc1');
    const outRoot = path.join(tmpDir, 'out');
    fs.mkdirSync(nestedDir, { recursive: true });

    const sampleAudio = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), Buffer.from([0xff, 0xfb, 0x11, 0x22])]);
    const ncmBuf = buildSyntheticNcm({ audioData: sampleAudio });

    const file1 = path.join(srcRoot, 'root.ncm');
    const file2 = path.join(nestedDir, 'track.ncm');
    fs.writeFileSync(file1, ncmBuf);
    fs.writeFileSync(file2, ncmBuf);
    fs.writeFileSync(path.join(srcRoot, 'ignore.txt'), 'hello');

    const flat = collectNcmFiles([srcRoot], { recursive: false });
    assert.equal(flat.length, 1);

    const recursive = collectNcmFiles([srcRoot], { recursive: true });
    assert.equal(recursive.length, 2);

    // Output with preserved directory structure
    for (const item of recursive) {
      await dumpNcmFile(item.filePath, {
        outputDir: outRoot,
        baseDir: item.baseDir,
        preserveStructure: true,
        conflictMode: 'overwrite',
      });
    }
    const expectedNestedOut = path.join(outRoot, 'AlbumA', 'Disc1', 'track.mp3');
    assert.ok(fs.existsSync(path.join(outRoot, 'root.mp3')));
    assert.ok(fs.existsSync(expectedNestedOut));

    // Skip mode
    const skipRes = await dumpNcmFile(file1, {
      outputDir: outRoot,
      baseDir: srcRoot,
      conflictMode: 'skip',
    });
    assert.equal(skipRes.skipped, true);

    // Rename mode
    const renameRes = await dumpNcmFile(file1, {
      outputDir: outRoot,
      baseDir: srcRoot,
      conflictMode: 'rename',
    });
    assert.equal(renameRes.skipped, false);
    assert.equal(path.basename(renameRes.outputPath), 'root (1).mp3');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('plugin.json conforms to ZTools manifest specification and referenced files exist', () => {
  const pluginDir = path.resolve(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));

  assert.equal(typeof manifest.name, 'string');
  assert.ok(manifest.name.length > 0);
  assert.equal(typeof manifest.title, 'string');
  assert.ok(manifest.title.length > 0);
  assert.equal(manifest.main, 'index.html');
  assert.equal(manifest.preload, 'preload.js');
  assert.equal(manifest.logo, 'logo.png');
  assert.ok(Array.isArray(manifest.features) && manifest.features.length > 0);

  for (const rel of [manifest.main, manifest.preload, manifest.logo]) {
    assert.ok(fs.existsSync(path.join(pluginDir, rel)), `Missing file: ${rel}`);
  }

  // Verify logo.png is a real PNG image
  const logoHead = fs.readFileSync(path.join(pluginDir, manifest.logo)).subarray(0, 8);
  assert.ok(logoHead.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));

  // Verify files cmd matches .ncm extension
  const cmds = manifest.features[0].cmds;
  const ncmFileCmd = cmds.find((c) => typeof c === 'object' && c.type === 'files' && c.fileType === 'file');
  assert.ok(ncmFileCmd);
  assert.ok(ncmFileCmd.extensions.includes('ncm'));
});
