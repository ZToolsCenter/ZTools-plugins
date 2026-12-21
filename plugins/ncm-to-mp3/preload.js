'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  collectNcmFiles,
  inspectNcmFile,
  dumpNcmFile,
  resolveOutputPath,
} = require('./preload/ncm-decoder');

/**
 * Expose readable, local Node.js NCM decryption APIs to the ZTools renderer page.
 */
const ncmBridge = {
  /**
   * Scan one or more file/folder paths and return all discovered .ncm entries.
   */
  collectFiles(inputPaths, options = {}) {
    return collectNcmFiles(inputPaths, options);
  },

  /**
   * Inspect an .ncm file header quickly to extract title, artist, album, format, and cover preview.
   */
  inspectFile(filePath) {
    const info = inspectNcmFile(filePath);
    return {
      filePath: info.filePath,
      fileSize: info.fileSize,
      format: info.format,
      metadata: info.metadata,
      hasCover: Boolean(info.imageData),
      coverDataUrl: info.imageData
        ? `data:${info.imageMime};base64,${info.imageData.toString('base64')}`
        : null,
      warnings: info.warnings,
    };
  },

  /**
   * Decrypt a single .ncm file to its original .mp3 or .flac format and restore tags/cover.
   */
  async convertFile(filePath, options = {}) {
    return dumpNcmFile(filePath, options);
  },

  /**
   * Resolve output path for a given extension and conflict strategy.
   */
  resolveOutputPath(inputPath, ext, options = {}) {
    return resolveOutputPath(inputPath, ext, options);
  },

  /**
   * Move/rename a file (used for finalizing transcoded MP3 temp files).
   */
  renameFile(fromPath, toPath) {
    fs.renameSync(fromPath, toPath);
    return true;
  },

  /**
   * Delete a file if it exists (used for optional source removal or temp cleanup).
   */
  deleteFile(filePath) {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
    return false;
  },

  /**
   * Check whether a local path exists and get its basic stats.
   */
  statPath(targetPath) {
    if (!targetPath || !fs.existsSync(targetPath)) {
      return { exists: false, isFile: false, isDirectory: false, size: 0 };
    }
    const stat = fs.statSync(targetPath);
    return {
      exists: true,
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory(),
      size: stat.size,
    };
  },

  /**
   * Helper for path parsing and joining in renderer.
   */
  parsePath(filePath) {
    return path.parse(filePath);
  },

  joinPath(...segments) {
    return path.join(...segments);
  },
};

if (typeof window !== 'undefined') {
  window.ncmBridge = ncmBridge;
}

module.exports = ncmBridge;
