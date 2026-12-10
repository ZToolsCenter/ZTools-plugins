'use strict';
/**
 * verify-service.cjs — full createService verification with real files and
 * real Sharp. settings.outputDir points at a mkdtemp temp dir.
 * Usage: node test/verify-service.cjs
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { PDFDocument } = require('pdf-lib');
const { createService } = require('../src-ztools/preload/lib/service');
const { localizeError } = require('../src-ztools/preload/lib/errors');
const { makeQuadrantPngDataUrl } = require('./helpers.cjs');

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log('PASS ', name, detail); }
  else { failed++; console.log('FAIL ', name, detail); }
}
async function throws(name, fn, pattern) {
  try {
    await fn();
    check(name, false, 'expected throw, got success');
  } catch (e) {
    check(name, pattern ? pattern.test(e.message) : true, `threw: ${e.message}`);
  }
}

async function pixels(buf) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => {
    const i = (y * info.width + x) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };
  return { w: info.width, h: info.height, at };
}
function eq(a, b) { return a[0] === b[0] && a[1] === b[1] && a[2] === b[2]; }
const RED = [255, 0, 0];

/** Count GIF frames by parsing block structure (not byte counting). */
function countGifFrames(buf) {
  if (buf.slice(0, 3).toString() !== 'GIF') return -1;
  let pos = 6;
  const lsdPacked = buf[pos + 4];
  pos += 7;
  if (lsdPacked & 0x80) pos += 3 * (2 ** ((lsdPacked & 0x07) + 1));
  let frames = 0;
  const skipSubBlocks = () => { while (pos < buf.length) { const n = buf[pos++]; if (n === 0) break; pos += n; } };
  while (pos < buf.length) {
    const b = buf[pos++];
    if (b === 0x3b) break;
    if (b === 0x21) { pos++; skipSubBlocks(); continue; } // extension
    if (b === 0x2c) {
      frames++;
      const packed = buf[pos + 8];
      pos += 9;
      if (packed & 0x80) pos += 3 * (2 ** ((packed & 0x07) + 1));
      pos++; // LZW minimum code size
      skipSubBlocks();
      continue;
    }
    return -2; // unknown block
  }
  return frames;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imgbatch-verify-svc-'));
  const outRoot = path.join(tmp, 'out');
  fs.mkdirSync(outRoot, { recursive: true });
  const svc = createService(() => sharp, { outputDir: outRoot });

  const quadBuf = Buffer.from(makeQuadrantPngDataUrl().split(',')[1], 'base64');
  const quadPath = path.join(tmp, 'quad.png');
  fs.writeFileSync(quadPath, quadBuf);
  const quad2Path = path.join(tmp, 'quad2.png');
  fs.writeFileSync(quad2Path, quadBuf);
  const quad3Path = path.join(tmp, 'quad3.png');
  fs.writeFileSync(quad3Path, quadBuf);

  // ================= inspectFiles =================
  const insp = await svc.inspectFiles([quadPath, path.join(tmp, 'missing.png')]);
  check('inspectFiles: good file inspected', insp.items.length === 1 && insp.items[0].width === 200 && insp.items[0].height === 100 && insp.items[0].ext === 'png', `items=${insp.items.length} ${insp.items[0] ? `${insp.items[0].width}x${insp.items[0].height}` : ''}`);
  check('inspectFiles: missing file recorded in errors, no throw', insp.errors.length === 1 && insp.errors[0].path === path.join(tmp, 'missing.png') && !!insp.errors[0].error, `errors=${JSON.stringify(insp.errors)}`);
  check('inspectFiles: missing file error is Chinese (文件不存在)', insp.errors[0].error === '文件不存在', insp.errors[0].error);

  // ================= error localisation (v1.0.34) =================
  // Raw Sharp / system English must never reach the UI: every surfaced
  // error is Chinese, with no Latin letters in it.
  const noLatin = (s) => typeof s === 'string' && !/[A-Za-z]/.test(s);
  check('localizeError: Sharp unsupported-format message translated',
    localizeError(new Error('Input buffer contains unsupported image format')) === '不支持的图片格式或文件已损坏');
  check('localizeError: ENOENT code translated',
    localizeError(Object.assign(new Error("ENOENT: no such file or directory, stat 'x'"), { code: 'ENOENT' })) === '文件不存在');
  check('localizeError: permission denied translated',
    localizeError(new Error('EACCES: permission denied, open x')) === '没有权限访问该文件');
  check('localizeError: already-Chinese message passes through',
    localizeError(new Error('不是有效的图片文件')) === '不是有效的图片文件');
  check('localizeError: unknown English falls back to generic Chinese, no Latin letters',
    noLatin(localizeError(new Error('Something completely unexpected happened'))), localizeError(new Error('Something completely unexpected happened')));
  const corruptPath = path.join(tmp, 'corrupt.png');
  fs.writeFileSync(corruptPath, Buffer.from('this is not an image at all, just garbage bytes 0123456789'));
  const corruptInsp = await svc.inspectFiles([corruptPath]);
  check('inspectFiles: corrupt file error is Chinese, no Latin letters',
    corruptInsp.errors.length === 1 && noLatin(corruptInsp.errors[0].error), JSON.stringify(corruptInsp.errors));
  const corruptRun = await svc.runOperation('compress', [{ path: corruptPath, ext: 'png', width: 200, height: 100, animated: false }], { quality: 80 });
  check('runOperation: corrupt file result error is Chinese, no Latin letters',
    corruptRun.results.length === 1 && !!corruptRun.results[0].error && noLatin(corruptRun.results[0].error), JSON.stringify(corruptRun.results[0] && corruptRun.results[0].error));

  // ================= scanFolder =================
  const scanDir = path.join(tmp, 'scan');
  const subDir = path.join(scanDir, 'sub');
  fs.mkdirSync(subDir, { recursive: true });
  const jpgPath = path.join(scanDir, 'photo.jpg');
  await sharp(quadBuf).jpeg({ quality: 90 }).toFile(jpgPath);
  fs.writeFileSync(path.join(scanDir, 'a.png'), quadBuf);
  fs.writeFileSync(path.join(subDir, 'c.png'), quadBuf);
  fs.writeFileSync(path.join(scanDir, 'note.txt'), 'not an image');
  fs.writeFileSync(path.join(subDir, 'readme.md'), 'not an image');
  const found = await svc.scanFolder(scanDir);
  const relFound = found.map((f) => path.relative(scanDir, f)).sort();
  check('scanFolder: only images incl. subdir', found.length === 3 && relFound.join(',') === 'a.png,c.png,photo.jpg'.split(',').map((s) => (s === 'c.png' ? path.join('sub', 'c.png') : s)).sort().join(','), `found=${relFound.join(',')}`);

  // ================= thumbnail =================
  const thumb = await svc.thumbnail(quadPath);
  check('thumbnail: data:image/jpeg;base64 prefix', typeof thumb === 'string' && thumb.startsWith('data:image/jpeg;base64,'), thumb.slice(0, 30));
  const thumbMeta = await sharp(Buffer.from(thumb.split(',')[1], 'base64')).metadata();
  check('thumbnail: decodes, within 128px', thumbMeta.format === 'jpeg' && thumbMeta.width <= 128 && thumbMeta.height <= 128, `${thumbMeta.format} ${thumbMeta.width}x${thumbMeta.height}`);

  // ================= runOperation =================
  const { items } = await svc.inspectFiles([quadPath, quad2Path, quad3Path]);
  let progressCalls = 0;
  const progressSeen = [];
  const run = await svc.runOperation('compress', items, { quality: 80 }, {
    onProgress: (done, total, result) => { progressCalls++; progressSeen.push(done); },
  });
  check('runOperation: outputDir is a new dated folder under settings.outputDir', run.outputDir.startsWith(outRoot) && /图片批量处理_\d{8}_\d{6}$/.test(run.outputDir), run.outputDir);
  check('runOperation: 3 results, no errors', run.results.length === 3 && run.results.every((r) => !r.error), `results=${run.results.length} errors=${run.results.map((r) => r.error || '').join('|')}`);
  const allExist = run.results.every((r) => r.outputPath && fs.existsSync(r.outputPath) && fs.statSync(r.outputPath).size > 0);
  check('runOperation: every outputPath exists and non-empty', allExist, run.results.map((r) => r.outputPath).join(' | '));
  check('runOperation: onProgress called 3 times', progressCalls === 3, `calls=${progressCalls} seen=${progressSeen.join(',')}`);

  // ================= previewOperation =================
  const prev = await svc.previewOperation('resize', items[0], { width: '50%' });
  check('previewOperation: dataUrl prefix', typeof prev.dataUrl === 'string' && prev.dataUrl.startsWith('data:image/png;base64,'), prev.dataUrl.slice(0, 30));
  const prevMeta = await sharp(Buffer.from(prev.dataUrl.split(',')[1], 'base64')).metadata();
  check('previewOperation: decodes to 100x50', prevMeta.width === 100 && prevMeta.height === 50 && prev.width === 100 && prev.height === 50, `${prevMeta.width}x${prevMeta.height} reported ${prev.width}x${prev.height}`);
  await throws('previewOperation: crop out of bounds rejects', () => svc.previewOperation('crop', items[0], { left: 150, top: 0, width: 100, height: 50 }), /截取超出图片尺寸/);

  // ================= runMerge =================
  const two = items.slice(0, 2);
  const mv = await svc.runMerge('merge-image', two, { direction: 'vertical', width: 400, paddingTop: 10, paddingLeft: 10, margin: 10 });
  const mvMeta = await sharp(mv.outputPath).metadata();
  const mvPx = await pixels(await fs.promises.readFile(mv.outputPath));
  check('runMerge merge-image vertical 400x230', mv.width === 400 && mv.height === 230 && mvMeta.width === 400 && mvMeta.height === 230, `${mv.width}x${mv.height} -> ${mv.outputPath}`);
  check('runMerge merge-image vertical content centred', eq(mvPx.at(110, 15), RED), `pixel(110,15)=${mvPx.at(110, 15).slice(0, 3)}`);
  const mh = await svc.runMerge('merge-image', two, { direction: 'horizontal', height: 200, paddingTop: 10, paddingLeft: 10, margin: 10 });
  const mhMeta = await sharp(mh.outputPath).metadata();
  const mhPx = await pixels(await fs.promises.readFile(mh.outputPath));
  check('runMerge merge-image horizontal 430x200', mh.width === 430 && mh.height === 200 && mhMeta.width === 430 && mhMeta.height === 200, `${mh.width}x${mh.height}`);
  check('runMerge merge-image horizontal content placed', eq(mhPx.at(15, 55), RED), `pixel(15,55)=${mhPx.at(15, 55).slice(0, 3)}`);
  const pdf = await svc.runMerge('merge-pdf', two, { pageSize: 'auto', padding: 0 });
  const pdfBuf = await fs.promises.readFile(pdf.outputPath);
  const pdfDoc = await PDFDocument.load(pdfBuf);
  check('runMerge merge-pdf: %PDF header, 2 pages', pdfBuf.slice(0, 4).toString() === '%PDF' && pdf.pageCount === 2 && pdfDoc.getPageCount() === 2, `pageCount=${pdf.pageCount} pdf-lib=${pdfDoc.getPageCount()} ${pdf.outputPath}`);
  const gif = await svc.runMerge('merge-gif', two, { width: 100, height: 50, delay: 0.5 });
  const gifBuf = await fs.promises.readFile(gif.outputPath);
  const gifFrames = countGifFrames(gifBuf);
  check('runMerge merge-gif: GIF header, 2 frames', (gifBuf.slice(0, 6).toString() === 'GIF89a' || gifBuf.slice(0, 6).toString() === 'GIF87a') && gifFrames === 2, `header=${gifBuf.slice(0, 6).toString()} frames=${gifFrames} ${gif.outputPath}`);
  await throws('runMerge with <2 images throws', () => svc.runMerge('merge-image', items.slice(0, 1), {}), /合并至少需要 2 张图片/);

  // ================= manual crop session =================
  const session = svc.beginManualCropSession();
  check('beginManualCropSession: dated folder under settings.outputDir', session.outputDir.startsWith(outRoot) && /图片批量处理_\d{8}_\d{6}$/.test(session.outputDir), session.outputDir);
  const quadDataUrl = makeQuadrantPngDataUrl();
  const crop1 = await svc.writeManualCrop(items[0], quadDataUrl, { sessionDir: session.outputDir });
  const crop2 = await svc.writeManualCrop(items[1], quadDataUrl, { sessionDir: session.outputDir });
  check('writeManualCrop same session: both in the session folder', crop1.outputPath.startsWith(session.outputDir) && crop2.outputPath.startsWith(session.outputDir) && fs.existsSync(crop1.outputPath) && fs.existsSync(crop2.outputPath), `${crop1.outputPath} | ${crop2.outputPath}`);
  const cropA = await svc.writeManualCrop(items[0], quadDataUrl, {});
  // Dated folders have 1-second resolution: wait so the second call lands
  // in a different second and really gets a fresh folder.
  await new Promise((r) => setTimeout(r, 1200));
  const cropB = await svc.writeManualCrop(items[1], quadDataUrl, {});
  check('writeManualCrop without sessionDir: separate folders (old behaviour)', cropA.outputDir !== cropB.outputDir && fs.existsSync(cropA.outputPath) && fs.existsSync(cropB.outputPath), `${cropA.outputDir} vs ${cropB.outputDir}`);
  await throws('writeManualCrop illegal dataUrl throws', () => svc.writeManualCrop(items[0], 'not-a-data-url', {}), /裁剪结果数据无效/);

  // ================= replaceOriginals =================
  // Production shape: items from inspectFiles carry `path` (see src/store.ts
  // QueueItem + replaceOriginals(): pairs are built from run.results[].item).
  const orig1 = path.join(tmp, 'orig1.png');
  fs.writeFileSync(orig1, quadBuf);
  const proc1 = path.join(tmp, 'proc1.png');
  await sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 0, g: 0, b: 255 } } }).png().toFile(proc1);
  const proc1Buf = await fs.promises.readFile(proc1);
  // NOTE: a successful replace deletes its output file (no duplicate copy),
  // so each replace call below gets a freshly re-written proc1.
  const { items: origItems } = await svc.inspectFiles([orig1]);
  const rep = await svc.replaceOriginals([{ item: origItems[0], outputPath: proc1 }]);
  const orig1Now = await fs.promises.readFile(orig1);
  check('replaceOriginals (inspectFiles item shape): original content replaced', rep.okCount === 1 && rep.failCount === 0 && orig1Now.equals(proc1Buf), `ok=${rep.okCount} fail=${rep.failCount} results=${JSON.stringify(rep.results)}`);
  // Isolation: with an explicit inputPath the same call works.
  const orig2 = path.join(tmp, 'orig2.png');
  fs.writeFileSync(orig2, quadBuf);
  await fs.promises.writeFile(proc1, proc1Buf);
  const rep2 = await svc.replaceOriginals([{ item: { inputPath: orig2 }, outputPath: proc1 }]);
  check('replaceOriginals (inputPath shape): works', rep2.okCount === 1 && (await fs.promises.readFile(orig2)).equals(proc1Buf), `ok=${rep2.okCount} fail=${rep2.failCount}`);
  await fs.promises.writeFile(proc1, proc1Buf);
  const rep3 = await svc.replaceOriginals([
    { item: { inputPath: path.join(tmp, 'gone.png') }, outputPath: proc1 },
    { item: { inputPath: orig2 }, outputPath: proc1 },
  ]);
  check('replaceOriginals: missing original reports 原图不存在, other pair still ok', rep3.okCount === 1 && rep3.failCount === 1 && rep3.results[0].error === '原图不存在' && rep3.results[1].ok === true, `ok=${rep3.okCount} fail=${rep3.failCount} results=${JSON.stringify(rep3.results)}`);
  const repEmpty = await svc.replaceOriginals([]);
  check('replaceOriginals: empty pairs no error', repEmpty.okCount === 0 && repEmpty.failCount === 0 && repEmpty.results.length === 0, JSON.stringify(repEmpty));
  // Format change renames (user report 2026-12-09: JPG -> BMP replace left
  // BMP data in a .jpg name, which the reader then could not sniff):
  // the original is replaced by photo.bmp and photo.jpg is removed.
  const fmtOrig = path.join(tmp, 'fmt.jpg');
  await sharp({ create: { width: 120, height: 80, channels: 3, background: { r: 10, g: 200, b: 30 } } }).jpeg({ quality: 90 }).toFile(fmtOrig);
  // Dedicated output root for this case: dated folders are per-second, so a
  // run on the shared svc could share its folder with another test's output
  // in the same second, and the "folder removed" check below would be
  // meaningless. An isolated root makes the folder this run's alone.
  const svcFmt = createService(() => sharp, { outputDir: path.join(tmp, 'fmt-out') });
  const { items: fmtItems } = await svcFmt.inspectFiles([fmtOrig]);
  const fmtRun = await svcFmt.runOperation('convert', fmtItems, { format: 'bmp' }, {});
  check('convert JPG->BMP produces a .bmp output', !fmtRun.results[0].error && fmtRun.results[0].outputPath.endsWith('.bmp'), JSON.stringify(fmtRun.results[0]));
  // Capture the BMP bytes before the replace below deletes the output file.
  const fmtBmpBuf = await fs.promises.readFile(fmtRun.results[0].outputPath);
  const fmtPairs = fmtRun.results.filter((r) => !r.error && r.outputPath).map((r) => ({ item: r.item, outputPath: r.outputPath }));
  const fmtRep = await svcFmt.replaceOriginals(fmtPairs);
  const fmtNew = path.join(tmp, 'fmt.bmp');
  check('replaceOriginals (format change): renames to .bmp, old .jpg removed, new file is the BMP output',
    fmtRep.okCount === 1 && fmtRep.results[0].newPath === fmtNew && !fs.existsSync(fmtOrig) && fs.existsSync(fmtNew) &&
    (await fs.promises.readFile(fmtNew)).equals(fmtBmpBuf),
    `ok=${fmtRep.okCount} newPath=${fmtRep.results[0] && fmtRep.results[0].newPath} origGone=${!fs.existsSync(fmtOrig)}`);
  const fmtRe = await svcFmt.inspectFiles([fmtNew]);
  check('replaceOriginals (format change): renamed file re-inspects cleanly', fmtRe.items.length === 1 && fmtRe.errors.length === 0, JSON.stringify(fmtRe.errors));
  // Replace cleans up its own output (user request 2026-12-09: after choosing
  // replace, there should be no output folder left — no duplicate copies).
  // Check immediately after this replace: a later run in the same second
  // reuses the same dated folder name and would recreate it.
  const fmtOutDir = path.dirname(fmtRun.results[0].outputPath);
  check('replaceOriginals: replaced output file is removed', !fs.existsSync(fmtRun.results[0].outputPath), fmtRun.results[0].outputPath);
  check('replaceOriginals: now-empty output folder is removed', !fs.existsSync(fmtOutDir), fmtOutDir);
  // Same format does NOT rename: compressing a JPG re-encodes it as .jpeg
  // (normalizeExt jpg==jpeg), so photo.jpg stays photo.jpg.
  const sameOrig = path.join(tmp, 'same.jpg');
  await sharp({ create: { width: 120, height: 80, channels: 3, background: { r: 200, g: 30, b: 30 } } }).jpeg({ quality: 90 }).toFile(sameOrig);
  const { items: sameItems } = await svc.inspectFiles([sameOrig]);
  const sameRun = await svc.runOperation('compress', sameItems, { quality: 80 }, {});
  const sameRep = await svc.replaceOriginals(sameRun.results.filter((r) => !r.error && r.outputPath).map((r) => ({ item: r.item, outputPath: r.outputPath })));
  check('replaceOriginals (same format): no rename, original path kept',
    sameRep.okCount === 1 && sameRep.results[0].newPath === sameOrig && fs.existsSync(sameOrig), `newPath=${sameRep.results[0] && sameRep.results[0].newPath}`);
  // Mislabeled file (BMP data in a .jpg name, as left by the old replace):
  // the reader now sniffs the 'BM' magic and decodes it instead of failing.
  const misOrig = path.join(tmp, 'mis.jpg');
  fs.writeFileSync(misOrig, fmtBmpBuf);
  const misRe = await svc.inspectFiles([misOrig]);
  check('inspectFiles: BMP data in a .jpg name is readable (content sniffing)', misRe.items.length === 1 && misRe.errors.length === 0 && misRe.items[0].width === 120, JSON.stringify(misRe.errors));
  // A failed pair keeps its output (the only copy), and the folder stays.
  const keepA = path.join(tmp, 'keepA.jpg');
  const keepB = path.join(tmp, 'keepB.jpg');
  await sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 1, g: 2, b: 3 } } }).jpeg().toFile(keepA);
  await sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 4, g: 5, b: 6 } } }).jpeg().toFile(keepB);
  const { items: keepItems } = await svc.inspectFiles([keepA, keepB]);
  const keepRun = await svc.runOperation('compress', keepItems, { quality: 80 }, {});
  const keepOutDir = path.dirname(keepRun.results[0].outputPath);
  await fs.promises.unlink(keepB); // second original disappears before replace
  const keepRep = await svc.replaceOriginals(keepRun.results.filter((r) => !r.error && r.outputPath).map((r) => ({ item: r.item, outputPath: r.outputPath })));
  check('replaceOriginals: partial failure keeps the failed output, removes the replaced one',
    keepRep.okCount === 1 && keepRep.failCount === 1 &&
    !fs.existsSync(keepRun.results[0].outputPath) && fs.existsSync(keepRun.results[1].outputPath),
    `ok=${keepRep.okCount} fail=${keepRep.failCount} outA_gone=${!fs.existsSync(keepRun.results[0].outputPath)} outB_kept=${fs.existsSync(keepRun.results[1].outputPath)}`);
  check('replaceOriginals: output folder with a kept file is NOT removed', fs.existsSync(keepOutDir), keepOutDir);

  // ================= ICO / BMP input (format symmetry) =================
  // The plugin can OUTPUT bmp/ico, so it must also READ them (user report
  // 2026-12-09: a DIB-based .ico imported fine but every operation failed
  // with "Input buffer contains unsupported image format"). Root cause:
  // icoToPngBuffer handed the wrapped BMP to Sharp, which cannot sniff BMP
  // from a buffer; it now decodes via the pure-JS decoder instead.
  // Build a DIB-based ICO (BITMAPINFOHEADER + pixels + AND mask).
  function makeDibIco(width, height, bitCount, paint) {
    const bytesPerPixel = bitCount / 8;
    const rowSize = Math.floor((bitCount * width + 31) / 32) * 4;
    const xorSize = rowSize * height;
    const andRowSize = Math.floor((width + 31) / 32) * 4;
    const andSize = andRowSize * height;
    const palette = bitCount === 8 ? Buffer.alloc(256 * 4) : Buffer.alloc(0);
    if (bitCount === 8) { palette[4] = 0; palette[5] = 0; palette[6] = 255; palette[7] = 0; palette[8] = 0; palette[9] = 255; palette[10] = 0; palette[11] = 0; }
    const dib = Buffer.alloc(40 + palette.length + xorSize + andSize);
    dib.writeUInt32LE(40, 0);
    dib.writeInt32LE(width, 4);
    dib.writeInt32LE(height * 2, 8); // doubled: image + AND mask
    dib.writeUInt16LE(1, 12);
    dib.writeUInt16LE(bitCount, 14);
    dib.writeUInt32LE(0, 16);
    dib.writeUInt32LE(xorSize + andSize, 20);
    palette.copy(dib, 40);
    const pxOff = 40 + palette.length;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const off = pxOff + (height - 1 - y) * rowSize + x * bytesPerPixel;
        paint(dib, off, x, y);
      }
    }
    const header = 6 + 16;
    const out = Buffer.alloc(header + dib.length);
    out.writeUInt16LE(0, 0); out.writeUInt16LE(1, 2); out.writeUInt16LE(1, 4);
    out[6] = width >= 256 ? 0 : width; out[7] = height >= 256 ? 0 : height;
    out.writeUInt16LE(1, 10); out.writeUInt16LE(bitCount, 12);
    out.writeUInt32LE(dib.length, 14); out.writeUInt32LE(header, 18);
    dib.copy(out, header);
    return out;
  }
  async function icoPixels(icoBuf, name) {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, icoBuf);
    const { items, errors } = await svc.inspectFiles([p]);
    if (!items.length) return { error: (errors[0] || {}).error || 'inspect failed' };
    const run = await svc.runOperation('convert', items, { format: 'png' }, {});
    const r = run.results[0];
    if (r.error) return { error: r.error };
    const { data, info } = await sharp(r.outputPath).raw().toBuffer({ resolveWithObject: true });
    const px = (x, y) => { const o = (y * info.width + x) * info.channels; return [...data.subarray(o, o + info.channels)]; };
    return { width: info.width, height: info.height, channels: info.channels, px };
  }
  // PNG-entry ICO (the plugin's own encoder output).
  const pngIcoBuf = await (async () => {
    const { encodeIco } = require('../src-ztools/preload/lib/bmp-ico');
    const png = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 9, g: 8, b: 7, alpha: 1 } } }).png().toBuffer();
    return encodeIco([{ size: 32, png }]);
  })();
  const pngIco = await icoPixels(pngIcoBuf, 'png-entry.ico');
  check('ICO input: PNG-entry ICO converts', !pngIco.error && pngIco.width === 32, JSON.stringify(pngIco.error || ''));
  // 32-bit DIB ICO, solid red, opaque. (A fully opaque PNG is written as RGB,
  // so the alpha channel may be absent — accept 3 channels as opaque.)
  const dib32 = await icoPixels(makeDibIco(16, 16, 32, (b, o) => { b[o] = 0; b[o + 1] = 0; b[o + 2] = 255; b[o + 3] = 255; }), 'dib32.ico');
  check('ICO input: 32-bit DIB ICO converts with correct red pixels',
    !dib32.error && dib32.px(0, 0).slice(0, 3).join(',') === '255,0,0' && (dib32.channels === 3 || dib32.px(0, 0)[3] === 255),
    JSON.stringify(dib32.error || dib32.px(0, 0)));
  // 24-bit DIB ICO, solid green.
  const dib24 = await icoPixels(makeDibIco(16, 16, 24, (b, o) => { b[o] = 0; b[o + 1] = 255; b[o + 2] = 0; }), 'dib24.ico');
  check('ICO input: 24-bit DIB ICO converts with correct green pixels',
    !dib24.error && dib24.px(0, 0).slice(0, 3).join(',') === '0,255,0',
    JSON.stringify(dib24.error || dib24.px(0, 0)));
  // 8-bit paletted DIB ICO, palette index 1 = red.
  const dib8 = await icoPixels(makeDibIco(16, 16, 8, (b, o) => { b[o] = 1; }), 'dib8.ico');
  check('ICO input: 8-bit paletted DIB ICO converts with correct palette colour',
    !dib8.error && dib8.px(0, 0).slice(0, 3).join(',') === '255,0,0',
    JSON.stringify(dib8.error || dib8.px(0, 0)));
  // Standalone paletted BMP (decodeBmp palette support).
  const palBmp = path.join(tmp, 'pal8.bmp');
  {
    const w = 4, h = 4, paletteSize = 256 * 4, rowSize = 4, pxSize = rowSize * h;
    const fileSize = 54 + paletteSize + pxSize;
    const bmp = Buffer.alloc(fileSize);
    bmp.write('BM', 0, 'ascii');
    bmp.writeUInt32LE(fileSize, 2);
    bmp.writeUInt32LE(54 + paletteSize, 10);
    bmp.writeUInt32LE(40, 14);
    bmp.writeInt32LE(w, 18); bmp.writeInt32LE(h, 22);
    bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(8, 28);
    bmp.writeUInt32LE(0, 30); bmp.writeUInt32LE(pxSize, 34);
    bmp.writeUInt32LE(256, 46);
    bmp[54 + 4 + 2] = 255; // palette index 1 = red
    const dataOff = 54 + paletteSize;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bmp[dataOff + (h - 1 - y) * rowSize + x] = 1;
    fs.writeFileSync(palBmp, bmp);
  }
  const palInsp = await svc.inspectFiles([palBmp]);
  const palRun = palInsp.items.length ? await svc.runOperation('convert', palInsp.items, { format: 'png' }, {}) : null;
  let palOk = false;
  if (palRun && !palRun.results[0].error) {
    const { data, info } = await sharp(palRun.results[0].outputPath).raw().toBuffer({ resolveWithObject: true });
    palOk = data[0] === 255 && data[1] === 0 && data[2] === 0;
  }
  check('BMP input: 8-bit paletted BMP converts with correct palette colour', palOk, palRun ? JSON.stringify(palRun.results[0].error || '') : 'inspect failed');

  // ================= inspectFiles: parallel, order preserved =================
  // inspectFiles inspects in parallel (bounded) — adding a folder of many
  // images was needlessly serial. Order must still match the input order.
  const manyPaths = [];
  for (let i = 0; i < 12; i++) {
    const p = path.join(tmp, `ord${String(i).padStart(2, '0')}.png`);
    fs.writeFileSync(p, await sharp({ create: { width: 10 + i, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer());
    manyPaths.push(p);
  }
  const ordInsp = await svc.inspectFiles(manyPaths);
  check('inspectFiles: parallel inspect returns items in input order',
    ordInsp.items.length === 12 && ordInsp.items.every((it, idx) => it.path === manyPaths[idx] && it.width === 10 + idx),
    ordInsp.items.map((it) => it.width).join(','));
  const ordInspBad = await svc.inspectFiles([...manyPaths.slice(0, 3), path.join(tmp, 'nope.png'), ...manyPaths.slice(3, 6)]);
  check('inspectFiles: unreadable file reported, rest kept in order',
    ordInspBad.items.length === 6 && ordInspBad.errors.length === 1 && ordInspBad.items[3].width === 13,
    `items=${ordInspBad.items.length} errors=${ordInspBad.errors.length}`);

  // ================= imageDataUrl =================
  const dataUrl = await svc.imageDataUrl(quadPath);
  check('imageDataUrl: correct data URL, bytes equal file', dataUrl === `data:image/png;base64,${quadBuf.toString('base64')}`, dataUrl.slice(0, 30) + `... len=${dataUrl.length}`);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
