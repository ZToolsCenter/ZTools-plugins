'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { fingerprint, identifyTarget, isContentFingerprint } = require('./skill-update.cjs');

const LIMIT = 2;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const SUFFIX = '.skillstack.json';
const MAX_MARKER = 4096;
const equalPath = (a, b) => path.relative(a, b) === '';
const sameId = (a, b) => a && b && String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino);

function belongsTo(destination, filename) {
  const prefix = `.skill-backup-${path.basename(destination)}-`;
  const part = filename.slice(0, prefix.length);
  return (process.platform === 'win32' ? part.toLowerCase() === prefix.toLowerCase() : part === prefix) && UUID.test(filename.slice(prefix.length));
}

async function readMarker(filename) {
  const expected = await fs.lstat(filename);
  if (!expected.isFile() || expected.size > MAX_MARKER) return null;
  const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!sameId(expected, await handle.stat())) return null;
    const buffer = Buffer.alloc(MAX_MARKER + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > MAX_MARKER) return null;
    return { marker: JSON.parse(buffer.toString('utf8', 0, size)), stat: expected };
  } finally { await handle.close(); }
}

// Undo consumes the backup directory, not the separate classification marker.
async function forgetRestoredBackup(backupPath, destination, backupInfo) {
  const markerPath = backupPath + SUFFIX;
  try {
    const saved = await readMarker(markerPath);
    const data = saved?.marker;
    if (data?.schema === 1 && data.filename === path.basename(backupPath) && equalPath(data.destination, destination) &&
        sameId(data, backupInfo) && sameId(saved.stat, await fs.lstat(markerPath))) await fs.unlink(markerPath);
  } catch { /* A missing, invalid, or locked marker cannot invalidate a restore. */ }
}

function createBackupRetention({ readOnlyRoots = () => [], getTrashItem, now = Date.now } = {}) {
  const inspect = filename => identifyTarget({ localPath: filename }, readOnlyRoots);

  async function recordAndTrim({ destination, backupPath, backupInfo }, baseline) {
    if (!backupPath) return {};
    const retained = { kind: 'unknown', recycled: 0 };
    const parentPath = path.dirname(destination);
    const filename = path.basename(backupPath);
    try {
      if (!equalPath(path.dirname(backupPath), parentPath) || !belongsTo(destination, filename)) return retained;
      const parent = await fs.lstat(parentPath);
      if (!parent.isDirectory() || !equalPath(await fs.realpath(parentPath), parentPath)) return retained;
      const target = await inspect(destination);
      const backup = await inspect(backupPath);
      if (!sameId(backup, backupInfo) || !backup.ino) return retained;
      const currentParentAndTarget = async () => sameId(parent, await fs.lstat(parentPath)) && sameId(target, await inspect(destination));
      const currentBackup = async (item, expected) => sameId(expected, await inspect(item));
      let digest = null;
      if (isContentFingerprint(baseline)) {
        try {
          const { content, snapshot } = await fingerprint(backupPath, { backup: true });
          if (content !== baseline) retained.kind = 'local';
          else { retained.kind = 'ordinary'; digest = snapshot; }
        } catch { /* Unverifiable content is never rotated. */ }
      }
      if (!await currentParentAndTarget() || !await currentBackup(backupPath, backup)) return { ...retained, kind: 'unknown' };
      const marker = { schema: 1, filename, destination, kind: retained.kind, createdAt: now(),
        dev: String(backup.dev), ino: String(backup.ino), digest };
      await fs.writeFile(backupPath + SUFFIX, JSON.stringify(marker), { flag: 'wx' });
      const trash = getTrashItem?.();

      const candidates = [];
      for (const entry of await fs.readdir(parentPath)) {
        if (!belongsTo(destination, entry)) continue;
        const targetPath = path.join(parentPath, entry);
        try {
          const saved = await readMarker(targetPath + SUFFIX);
          const data = saved?.marker;
          if (data?.schema !== 1 || data.kind !== 'ordinary' || data.filename !== entry || typeof data.destination !== 'string' ||
              !equalPath(data.destination, destination) || !Number.isSafeInteger(data.createdAt) || !isContentFingerprint(data.digest)) continue;
          const stat = await inspect(targetPath);
          if (!sameId(data, stat) || (await fingerprint(targetPath, { backup: true })).snapshot !== data.digest || !await currentBackup(targetPath, stat)) continue;
          candidates.push({ targetPath, stat, saved, data });
        } catch { /* Legacy, tampered, or inaccessible backups are kept. */ }
      }
      candidates.sort((a, b) => b.data.createdAt - a.data.createdAt);
      if (candidates.length <= LIMIT) return retained;
      if (typeof trash !== 'function') return { ...retained, warning: '当前宿主不支持系统回收站，未清理较早的普通备份。' };
      const cutoff = candidates[LIMIT - 1]?.data.createdAt;
      for (const { targetPath, stat, saved, data } of candidates.slice(LIMIT)) {
        if (targetPath === backupPath || data.createdAt >= cutoff) continue;
        try {
          const markerPath = targetPath + SUFFIX;
          const fresh = await readMarker(markerPath);
          if (!sameId(saved.stat, fresh?.stat) || JSON.stringify(fresh?.marker) !== JSON.stringify(data) ||
              (await fingerprint(targetPath, { backup: true })).snapshot !== data.digest ||
              !await currentParentAndTarget() || !await currentBackup(targetPath, stat)) continue;
          await trash(targetPath);
          const stillPresent = await fs.lstat(targetPath).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
          if (stillPresent) throw new Error('备份未移入回收站。');
          retained.recycled++;
          const remaining = await fs.lstat(markerPath);
          if (await currentParentAndTarget() && sameId(saved.stat, remaining)) await fs.unlink(markerPath);
        } catch { retained.warning = '部分较早的普通备份未移入回收站，或备份标记未清理；新版已保存。'; }
      }
      return retained;
    } catch {
      return { ...retained, warning: '备份分类或轮换未完成，未尝试永久删除；新版已保存。' };
    }
  }

  return { recordAndTrim };
}

module.exports = { createBackupRetention, forgetRestoredBackup };
