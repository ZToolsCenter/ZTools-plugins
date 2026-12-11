'use strict';
/**
 * service.js — the plugin's business logic, bridge-independent.
 *
 * A `Service` is constructed with a Sharp factory (dependency injection, so
 * the smoke test can pass the Linux Sharp while the packaged plugin passes
 * its bundled Windows Sharp). All methods are plain async functions the
 * preload entry exposes to the frontend.
 */
const fs = require('fs');
const path = require('path');
const { inspectImage, readInputBuffer } = require('./input');
const { processImage } = require('./pipeline');
const { mergeToImage, mergeToPdf, mergeToGif } = require('./merge');
const { createOutputDir, writeOutput, outputNameFor, defaultOutputRoot, dedupeName, splitName } = require('./output');
const { runBatch } = require('./queue');
const { isImageFile, extOf, normalizeExt } = require('./formats');
const { localizeError } = require('./errors');

const PERFORMANCE_PROFILES = {
  compatible: { sharpConcurrency: 1, cacheMemory: 32, cacheItems: 20, batchConcurrency: 2 },
  balanced: { sharpConcurrency: 0, cacheMemory: 128, cacheItems: 100, batchConcurrency: 4 },
  max: { sharpConcurrency: 0, cacheMemory: 256, cacheItems: 200, batchConcurrency: 8 },
};

function createService(getSharp, settings = {}) {
  let sharpConfigured = false;
  let lastProfile = '';

  function sharp() {
    const lib = getSharp();
    if (!lib) throw new Error('图片处理引擎（Sharp）未加载，请检查插件的 runtime-packages 是否完整');
    const profile = PERFORMANCE_PROFILES[settings.performanceMode] || PERFORMANCE_PROFILES.balanced;
    if (!sharpConfigured || lastProfile !== settings.performanceMode) {
      try {
        if (profile.sharpConcurrency > 0) lib.concurrency(profile.sharpConcurrency);
        lib.cache({ memory: profile.cacheMemory, items: profile.cacheItems, files: 0 });
      } catch { /* older Sharp: ignore */ }
      sharpConfigured = true;
      lastProfile = settings.performanceMode;
    }
    return lib;
  }

  const cancelledRuns = new Set();
  const cancelRun = (runId) => { if (runId) cancelledRuns.add(String(runId)); };
  const isCancelled = (runId) => !runId || cancelledRuns.has(String(runId));

  /** Inspect files -> item descriptors (skips unreadable files, reports them).
   *  Metadata reads are I/O-bound, so inspect in parallel (bounded) instead
   *  of one file at a time — adding a folder of many images was needlessly
   *  serial. Order of the returned items matches the input order. */
  async function inspectFiles(filePaths) {
    const lib = sharp();
    const settled = await runBatch(filePaths, async (p) => {
      try {
        return { item: await inspectImage(p, lib) };
      } catch (e) {
        return { error: { path: p, error: localizeError(e) } };
      }
    }, { concurrency: 8 });
    const items = [];
    const errors = [];
    for (const s of settled) {
      if (s.item) items.push(s.item);
      else if (s.error) errors.push(s.error);
    }
    return { items, errors };
  }

  /** Recursively scan a folder for image files. */
  async function scanFolder(dirPath, onCount) {
    const found = [];
    async function walk(dir) {
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) await walk(full);
        else if (e.isFile() && isImageFile(full)) {
          found.push(full);
          if (onCount) { try { onCount(found.length); } catch { /* ignore */ } }
        }
      }
    }
    await walk(dirPath);
    return found;
  }

  /** Small thumbnail (data URL) for the queue list, via Sharp fast path. */
  async function thumbnail(filePath, maxDimension = 128) {
    const lib = sharp();
    const ext = extOf(filePath);
    const buf = ext === 'ico'
      ? await readInputBuffer(filePath, lib)
      : await fs.promises.readFile(filePath);
    const out = await lib(buf, { limitInputPixels: false })
      .resize(maxDimension, maxDimension, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 72 }).toBuffer();
    return `data:image/jpeg;base64,${out.toString('base64')}`;
  }

  /**
   * Run one operation over a batch. onProgress(done, total, result) is called
   * after each file. Returns { runId, outputDir, results: [{item, outputPath, width, height, size, error}] }.
   */
  async function runOperation(op, items, params, opts = {}) {
    const lib = sharp();
    const runId = opts.runId || `run-${Date.now()}`;
    const outputDir = createOutputDir(opts.outputDir || settings.outputDir || defaultOutputRoot());
    const results = await runBatch(items, async (item) => {
      const res = await processImage(lib, item, op, params);
      const name = outputNameFor(item, res.outExt);
      const outputPath = writeOutput(outputDir, name, res.buffer);
      const stat = await fs.promises.stat(outputPath);
      return { item, outputPath, width: res.width, height: res.height, size: stat.size };
    }, {
      concurrency: (PERFORMANCE_PROFILES[settings.performanceMode] || PERFORMANCE_PROFILES.balanced).batchConcurrency,
      isCancelled: () => isCancelled(runId),
      onProgress: opts.onProgress,
    });
    cancelledRuns.delete(runId);
    return { runId, outputDir, results };
  }

  /** Merge operations. Each returns { outputDir, outputPath, ... }. */
  async function runMerge(kind, items, params, opts = {}) {
    const lib = sharp();
    if (!items || items.length < 2) throw new Error('合并至少需要 2 张图片');
    const outputDir = createOutputDir(opts.outputDir || settings.outputDir || defaultOutputRoot());
    const stamp = Date.now();
    if (kind === 'merge-image') {
      const res = await mergeToImage(lib, items, params);
      const outputPath = writeOutput(outputDir, `${stamp}.png`, res.buffer);
      return { outputDir, outputPath, width: res.width, height: res.height };
    }
    if (kind === 'merge-pdf') {
      const res = await mergeToPdf(lib, items, params);
      const outputPath = writeOutput(outputDir, `${stamp}.pdf`, res.buffer);
      return { outputDir, outputPath, pageCount: res.pageCount };
    }
    if (kind === 'merge-gif') {
      const res = await mergeToGif(lib, items, params);
      const outputPath = writeOutput(outputDir, `${stamp}.gif`, res.buffer);
      return { outputDir, outputPath };
    }
    throw new Error(`未知合并类型：${kind}`);
  }

  /**
   * Manual crop session: one dated output folder shared by every image
   * cropped in this session. Previously writeManualCrop created a fresh
   * dated folder per image, so a multi-image crop scattered each result
   * into its own folder.
   */
  function beginManualCropSession() {
    return { outputDir: createOutputDir(settings.outputDir || defaultOutputRoot()) };
  }

  /**
   * Manual crop: the frontend sends the cropped image as a base64 data URL
   * (canvas result) plus the source item; we re-encode it with Sharp so the
   * output format/quality rules stay consistent.
   * opts.sessionDir (from beginManualCropSession) is used as-is so all
   * crops in one session land in the same folder; without it, fall back
   * to creating a fresh dated folder (old behaviour).
   */
  async function writeManualCrop(item, dataUrl, opts = {}) {
    const lib = sharp();
    const m = String(dataUrl || '').match(/^data:image\/([a-z]+);base64,(.+)$/);
    if (!m) throw new Error('裁剪结果数据无效');
    const buf = Buffer.from(m[2], 'base64');
    const sessionDir = opts.sessionDir && String(opts.sessionDir).trim();
    let outputDir;
    if (sessionDir) {
      fs.mkdirSync(sessionDir, { recursive: true });
      outputDir = sessionDir;
    } else {
      outputDir = createOutputDir(opts.outputDir || settings.outputDir || defaultOutputRoot());
    }
    const outExt = item.ext === 'bmp' ? 'jpeg' : item.ext === 'ico' ? 'png' : item.ext;
    const res = await lib(buf, { limitInputPixels: false }).toFormat(outExt === 'jpeg' ? 'jpeg' : outExt).toBuffer({ resolveWithObject: true });
    const outputPath = writeOutput(outputDir, outputNameFor(item, outExt), res.data);
    return { outputDir, outputPath, width: res.info.width, height: res.info.height, size: res.data.length };
  }

  /**
   * Replace originals: copy each processed output back over its source file.
   * Only called after the user confirms in the end dialog (uTools parity).
   * pairs: [{ item, outputPath }]. Failed files are reported, never abort the batch.
   * Returns { results, okCount, failCount }.
   */
  async function replaceOriginals(pairs) {
    const results = [];
    const outputDirs = new Set();
    for (const p of Array.isArray(pairs) ? pairs : []) {
      const src = p && p.item && (p.item.inputPath || p.item.path);
      const out = p && p.outputPath;
      if (!src || !out) { results.push({ inputPath: src || '', ok: false, error: '缺少原图或处理结果路径' }); continue; }
      try {
        await fs.promises.stat(src); // 原图必须存在，写回不能凭空创建文件
        const srcExt = extOf(src); // e.g. 'jpg' (no dot)
        const outExt = extOf(out); // e.g. 'bmp'
        let dest = src;
        // Format changed (e.g. JPG -> BMP): the file must carry the new
        // extension, or it becomes a mislabeled file the reader cannot
        // sniff (BMP in a .jpg name is unreadable — libvips cannot sniff
        // BMP from a buffer, see input.js). jpg/jpeg and tif/tiff count
        // as the same format, so a compress that re-encodes JPG as .jpeg
        // does NOT rename the file. If the target name already exists,
        // dedupe instead of clobbering a different file.
        if (outExt && srcExt && normalizeExt(outExt) !== normalizeExt(srcExt)) {
          const { base } = splitName(path.basename(src));
          const dir = path.dirname(src);
          dest = path.join(dir, dedupeName(dir, `${base}.${outExt}`));
        }
        await fs.promises.copyFile(out, dest);
        if (dest !== src) await fs.promises.unlink(src).catch(() => {});
        // The processed file now lives at the original's location, so the
        // copy in the dated output folder is a redundant duplicate — remove
        // it (the user asked: after choosing replace, there should be no
        // output folder left). Only a successfully replaced output is
        // removed; a failed pair keeps its output as the only copy.
        await fs.promises.unlink(out).catch(() => {});
        outputDirs.add(path.dirname(out));
        results.push({ inputPath: src, outputPath: dest, newPath: dest, ok: true });
      } catch (e) {
        // ENOENT keeps its context-specific message (the original is
        // gone); anything else goes through localizeError so no raw
        // Sharp / system English reaches the user.
        results.push({ inputPath: src, ok: false, error: e.code === 'ENOENT' ? '原图不存在' : localizeError(e) });
      }
    }
    // Remove each output folder that is now empty (a run's dated folder).
    // rmdir only succeeds on an empty directory, so a folder that still
    // holds other files (a failed pair's output, another run's output in
    // the same second) is left alone.
    let cleanedDirs = 0;
    for (const dir of outputDirs) {
      try { await fs.promises.rmdir(dir); cleanedDirs += 1; } catch { /* not empty or gone */ }
    }
    return { results, okCount: results.filter((r) => r.ok).length, failCount: results.filter((r) => !r.ok).length, cleanedDirs };
  }

  /**
   * Preview one operation on one file, in memory (no output written).
   * Returns { dataUrl, width, height, size }.
   */
  async function previewOperation(op, item, params) {
    const lib = sharp();
    const res = await processImage(lib, item, op, params);
    const mime = res.outExt === 'jpeg' ? 'image/jpeg' : res.outExt === 'svg' ? 'image/svg+xml' : `image/${res.outExt}`;
    return { dataUrl: `data:${mime};base64,${res.buffer.toString('base64')}`, width: res.width, height: res.height, size: res.buffer.length };
  }

  /** Read a file as a data URL (for the manual-crop canvas and previews). */
  async function imageDataUrl(filePath) {
    const buf = await fs.promises.readFile(filePath);
    const ext = extOf(filePath);
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : `image/${ext}`;
    return `data:${mime};base64,${buf.toString('base64')}`;
  }

  function setSettings(next) { Object.assign(settings, next || {}); }
  function getSettings() { return { ...settings }; }

  return {
    inspectFiles, scanFolder, thumbnail, previewOperation, imageDataUrl,
    runOperation, runMerge, writeManualCrop, beginManualCropSession, replaceOriginals,
    cancelRun, setSettings, getSettings,
    defaultOutputRoot,
  };
}

module.exports = { createService, PERFORMANCE_PROFILES };
