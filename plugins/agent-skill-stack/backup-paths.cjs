'use strict';

const fs = require('node:fs');
const path = require('node:path');

const STORAGE_NAME = '.skillstack-backups';
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const equalPath = (a, b) => path.relative(a, b) === '';
const sameId = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;

function isBackupStoragePath(filename) {
  return typeof filename === 'string' && path.normalize(filename).split(path.sep).some(part =>
    (process.platform === 'win32' ? part.replace(/[. ]+$/, '').toLowerCase() : part) === STORAGE_NAME);
}

function matchesBackupName(destination, filename) {
  const prefix = `.skill-backup-${path.basename(destination)}-`;
  const part = filename.slice(0, prefix.length);
  return UUID.test(filename.slice(prefix.length)) && (process.platform === 'win32' ? part.toLowerCase() === prefix.toLowerCase() : part === prefix);
}

const backupRoot = parent => path.join(parent, STORAGE_NAME);

function assertOrdinaryInstallBaseSync(parent, io = fs) {
  const invalid = () => new Error('不能将 Skill 安装到备份目录。');
  if (isBackupStoragePath(parent)) throw invalid();
  // Find a canonical existing ancestor before a recursive mkdir can create
  // directories through a junction that points into backup storage.
  for (let current = parent;; current = path.dirname(current)) {
    try {
      if (isBackupStoragePath(io.realpathSync(current))) throw invalid();
      return;
    } catch (error) {
      if (error.code !== 'ENOENT' || current === path.dirname(current)) throw error;
    }
  }
}

function unsafe(filename) {
  return Object.assign(new Error(`备份目录不安全或已发生变化，未替换 Skill：${filename}`), { code: 'BACKUP_STORAGE_UNSAFE' });
}

function inspectBackupRootSync(parent, io = fs) {
  const filename = backupRoot(parent);
  if (isBackupStoragePath(parent)) throw unsafe(filename);
  const parentInfo = io.lstatSync(parent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink() || !equalPath(io.realpathSync(parent), parent)) throw unsafe(filename);
  let info;
  try { info = io.lstatSync(filename); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!info.isDirectory() || info.isSymbolicLink() || !info.ino || !equalPath(io.realpathSync(filename), filename) ||
      !sameId(parentInfo, io.lstatSync(parent)) || !sameId(info, io.lstatSync(filename))) throw unsafe(filename);
  return { path: filename, info, parentInfo };
}

function assertBackupRootSync(root, io = fs) {
  const actual = inspectBackupRootSync(path.dirname(root.path), io);
  if (!actual || !equalPath(actual.path, root.path) || !sameId(actual.info, root.info) ||
      (root.parentInfo && !sameId(actual.parentInfo, root.parentInfo))) throw unsafe(root.path);
  return actual;
}

function ensureBackupRootSync(parent, io = fs) {
  const existing = inspectBackupRootSync(parent, io);
  if (existing) return existing;
  const filename = backupRoot(parent);
  try { io.mkdirSync(filename); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const created = inspectBackupRootSync(parent, io);
  if (!created) throw unsafe(filename);
  return created;
}

module.exports = { backupRoot, inspectBackupRootSync, assertBackupRootSync, ensureBackupRootSync, matchesBackupName, isBackupStoragePath, assertOrdinaryInstallBaseSync };
