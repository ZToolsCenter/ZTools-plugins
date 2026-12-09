'use strict';
/**
 * output.js — output folder, file naming, and writing results.
 *
 * Rules (observed reference behaviour):
 *   - never overwrite an original; results go into a dated folder
 *     `图片批量处理_YYYYMMDD_HHMMSS` under Downloads or a user-chosen dir;
 *   - same-name results are deduplicated as `name(1).ext`, `name(2).ext`, …
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

function datedStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}_${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function defaultOutputRoot() {
  // Prefer the host's Downloads folder when available: the user may have
  // moved Downloads off C:, and a hardcoded ~/Downloads would ignore that
  // and keep writing to the default location. `window` exists in the
  // preload renderer; in plain-Node tests it does not, so fall back.
  try {
    const z = (typeof window !== 'undefined') ? window.ztools : null;
    if (z && typeof z.getPath === 'function') {
      const dl = z.getPath('downloads');
      if (dl && String(dl).trim()) return String(dl);
    }
  } catch { /* ignore */ }
  return path.join(os.homedir(), 'Downloads');
}

/** Create (or reuse) the dated output folder under `root`. Returns its path. */
function createOutputDir(root) {
  const base = root && String(root).trim() ? String(root).trim() : defaultOutputRoot();
  const dir = path.join(base, `图片批量处理_${datedStamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Split "photo.jpg" -> {base:"photo", ext:".jpg"} (ext includes the dot). */
function splitName(fileName) {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return { base: fileName, ext: '' };
  return { base: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

/** Pick a non-colliding file name inside `dir`. */
function dedupeName(dir, fileName) {
  let candidate = fileName;
  const { base, ext } = splitName(fileName);
  let i = 1;
  while (fs.existsSync(path.join(dir, candidate))) {
    candidate = `${base}(${i})${ext}`;
    i += 1;
  }
  return candidate;
}

/** Write a buffer to the output dir under a deduplicated name. Returns the full path. */
function writeOutput(dir, fileName, buffer) {
  const name = dedupeName(dir, fileName);
  const full = path.join(dir, name);
  fs.writeFileSync(full, buffer);
  return full;
}

/** Output file name for a processed single image. */
function outputNameFor(item, outExt) {
  const { base } = splitName(item.name);
  return `${base}.${outExt}`;
}

module.exports = { datedStamp, defaultOutputRoot, createOutputDir, splitName, dedupeName, writeOutput, outputNameFor };
