'use strict';

const fs = require('node:fs/promises');
const { constants, lstatSync, realpathSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { backupRoot, inspectBackupRootSync, assertBackupRootSync, matchesBackupName, isBackupStoragePath } = require('./backup-paths.cjs');
const { fingerprint, identifyTarget, isContentFingerprint } = require('./skill-update.cjs');

const LIMIT = 2;
const SUFFIX = '.skillstack.json';
const MAX_MARKER = 4096;
const equalPath = (a, b) => path.relative(a, b) === '';
const absolute = value => typeof value === 'string' && path.isAbsolute(value) && value === path.resolve(value);
const sameId = (a, b) => a && b && a.ino && b.ino && String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino);
const sameMarker = (a, b) => b.isFile() && sameId(a, b) && a.size === b.size && a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs;

function backupLocation(destination, backupPath) {
  if (!absolute(destination) || destination === path.parse(destination).root || !absolute(backupPath) || isBackupStoragePath(destination)) return null;
  const filename = path.basename(backupPath);
  if (!matchesBackupName(destination, filename)) return null;
  const parentPath = path.dirname(destination);
  const directory = path.dirname(backupPath);
  const nested = equalPath(directory, backupRoot(parentPath));
  return nested || equalPath(directory, parentPath) ? { filename, parentPath, nested } : null;
}

function assertDirectory(directory, expected) {
  const info = lstatSync(directory);
  if (!info.isDirectory() || !equalPath(realpathSync(directory), directory) ||
      !sameId(info, lstatSync(directory)) || (expected && !sameId(info, expected))) {
    throw new Error('备份目录路径已变化。');
  }
  return info;
}

function checkStorage(parentPath, expected) {
  if (!expected) return inspectBackupRootSync(parentPath);
  if (!absolute(expected.path) || !equalPath(backupRoot(parentPath), expected.path)) throw new Error('备份存放目录已变化。');
  return assertBackupRootSync(expected);
}

function isAbsent(filename) {
  try { lstatSync(filename); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}

async function readMarker(filename) {
  const expected = await fs.lstat(filename);
  if (!expected.isFile() || expected.size > MAX_MARKER) return null;
  const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    if (!sameMarker(expected, await handle.stat())) return null;
    const buffer = Buffer.alloc(MAX_MARKER + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > MAX_MARKER || !sameMarker(expected, await handle.stat())) return null;
    return { marker: JSON.parse(buffer.toString('utf8', 0, size)), stat: expected };
  } finally { await handle.close(); }
}

function matchesMarker(data, filename, destination) {
  return data?.schema === 1 && data.filename === filename && absolute(data.destination) && equalPath(data.destination, destination) &&
    typeof data.dev === 'string' && typeof data.ino === 'string';
}

// Undo consumes the backup directory, not the separate classification marker.
async function forgetRestoredBackup(backupPath, destination, backupInfo, storage) {
  try {
    const location = backupLocation(destination, backupPath);
    if (!location || !backupInfo?.ino || (storage && !location.nested)) return;
    const { parentPath, filename, nested } = location;
    const parent = assertDirectory(parentPath);
    const vault = nested ? checkStorage(parentPath, storage) : null;
    if (nested && !vault) return;
    const stillRestored = () => {
      assertDirectory(parentPath, parent);
      assertDirectory(destination, backupInfo);
      if (vault) assertBackupRootSync(vault);
      return isAbsent(backupPath);
    };
    if (!stillRestored()) return;
    const markerPath = backupPath + SUFFIX;
    const saved = await readMarker(markerPath);
    const data = saved?.marker;
    if (matchesMarker(data, filename, destination) && sameId(data, backupInfo) && stillRestored() &&
        sameMarker(saved.stat, lstatSync(markerPath))) unlinkSync(markerPath);
  } catch { /* A missing, invalid, or locked marker cannot invalidate a restore. */ }
}

function createBackupRetention({ managedRoots, getTrashItem, now = Date.now } = {}) {
  const inspect = (filename, nested = false) => identifyTarget({ localPath: filename }, managedRoots, { allowLeafLink: false, allowBackupStorage: nested });

  async function recordAndTrim({ destination, backupPath, backupInfo, storage }, baseline) {
    if (!backupPath) return {};
    const retained = { kind: 'unknown', recycled: 0 };
    try {
      const location = backupLocation(destination, backupPath);
      if (!location || (storage && !location.nested)) return retained;
      const { parentPath, filename, nested } = location;
      const parent = assertDirectory(parentPath);
      const target = await inspect(destination);
      const vault = checkStorage(parentPath, storage);
      if (nested && !vault) return retained;
      const assertScope = () => {
        assertDirectory(parentPath, parent);
        assertDirectory(destination, target);
        if (vault) assertBackupRootSync(vault);
        else if (inspectBackupRootSync(parentPath)) throw new Error('备份存放目录已变化。');
      };
      const inspectBackup = async (item, inVault, expected) => {
        assertScope();
        const stat = assertDirectory(item, expected);
        if (!sameId(stat, await inspect(item, inVault))) throw new Error('备份目录已变化。');
        assertScope();
        return assertDirectory(item, stat);
      };
      if (!backupInfo?.ino) return retained;
      const backup = await inspectBackup(backupPath, nested, backupInfo);
      let digest = null;
      let kind = 'unknown';
      if (isContentFingerprint(baseline)) {
        try {
          const { content, snapshot } = await fingerprint(backupPath, { backup: true });
          if (content !== baseline) kind = 'local';
          else { kind = 'ordinary'; digest = snapshot; }
        } catch { /* Unverifiable content is never rotated. */ }
      }
      const marker = { schema: 1, filename, destination, kind, createdAt: now(),
        dev: String(backup.dev), ino: String(backup.ino), digest };
      await inspectBackup(backupPath, nested, backup);
      assertScope();
      assertDirectory(backupPath, backup);
      writeFileSync(backupPath + SUFFIX, JSON.stringify(marker), { flag: 'wx' });
      retained.kind = kind;
      const trash = getTrashItem?.();

      const candidates = [];
      for (const directory of vault ? [parentPath, vault.path] : [parentPath]) {
        assertScope();
        const inVault = directory !== parentPath;
        for (const entry of await fs.readdir(directory)) {
          if (!matchesBackupName(destination, entry)) continue;
          const targetPath = path.join(directory, entry);
          try {
            assertScope();
            const saved = await readMarker(targetPath + SUFFIX);
            const data = saved?.marker;
            if (!matchesMarker(data, entry, destination) || data.kind !== 'ordinary' ||
                !Number.isSafeInteger(data.createdAt) || !isContentFingerprint(data.digest)) continue;
            const stat = await inspectBackup(targetPath, inVault, data);
            if ((await fingerprint(targetPath, { backup: true })).snapshot !== data.digest) continue;
            assertScope();
            assertDirectory(targetPath, stat);
            if (!sameMarker(saved.stat, lstatSync(targetPath + SUFFIX))) continue;
            candidates.push({ targetPath, inVault, stat, saved, data });
          } catch { /* Unmarked, tampered, or inaccessible backups are kept. */ }
        }
      }
      assertScope();
      candidates.sort((a, b) => b.data.createdAt - a.data.createdAt);
      if (candidates.length <= LIMIT) return retained;
      if (typeof trash !== 'function') return { ...retained, warning: '当前宿主不支持系统回收站，未清理较早的普通备份。' };
      const cutoff = candidates[LIMIT - 1]?.data.createdAt;
      for (const { targetPath, inVault, stat, saved, data } of candidates.slice(LIMIT)) {
        if (equalPath(targetPath, backupPath) || data.createdAt >= cutoff) continue;
        try {
          if (!sameId(target, await inspect(destination))) continue;
          await inspectBackup(targetPath, inVault, stat);
          if ((await fingerprint(targetPath, { backup: true })).snapshot !== data.digest) continue;
          assertScope();
          const markerPath = targetPath + SUFFIX;
          const fresh = await readMarker(markerPath);
          if (!fresh || !sameMarker(saved.stat, fresh.stat) || JSON.stringify(fresh.marker) !== JSON.stringify(data)) continue;
          assertScope();
          assertDirectory(targetPath, stat);
          if (!sameMarker(fresh.stat, lstatSync(markerPath))) continue;
          await trash(targetPath);
          assertScope();
          if (!isAbsent(targetPath)) throw new Error('备份未移入回收站。');
          retained.recycled++;
          if (sameMarker(saved.stat, lstatSync(markerPath))) unlinkSync(markerPath);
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
