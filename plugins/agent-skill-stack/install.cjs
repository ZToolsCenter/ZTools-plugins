'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ensureBackupRootSync, assertBackupRootSync, isBackupStoragePath, assertOrdinaryInstallBaseSync } = require('./backup-paths.cjs');

function installFolder(sourcePath, baseDir, skillName, { fs: io = fs } = {}) {
  if (typeof skillName !== 'string' || !skillName || skillName === '.' || skillName === '..' ||
      /[<>:"/\\|?*\x00-\x1f]/.test(skillName) || /[. ]$/.test(skillName) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(skillName) ||
      (isBackupStoragePath(skillName) || /^\.skill-(?:install|backup|undo)-/i.test(skillName))) {
    throw new Error('技能名称必须是安全的文件夹名称，不能包含路径或系统保留名称。');
  }
  const originalDestination = path.resolve(baseDir, skillName);
  let destination = originalDestination;
  let stage;
  let backupPath;
  let storage;
  let movedOld = false;
  function statIfPresent(target) {
    try { return io.lstatSync(target); } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  function checkSource(target) {
    const stat = io.lstatSync(target);
    if (stat.isSymbolicLink()) throw new Error(`源目录不能包含符号链接或目录联接：${target}`);
    if (stat.isDirectory()) {
      for (const name of io.readdirSync(target)) { if (name.toLowerCase() !== '.git') checkSource(path.join(target, name)); }
    } else if (!stat.isFile()) {
      throw new Error(`源目录包含不支持的文件类型：${target}`);
    }
  }
  function checkDestination() {
    const stat = statIfPresent(destination);
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
      throw new Error(`安装目标必须是普通目录，不能是符号链接或目录联接：${destination}`);
    }
    return stat;
  }
  try {
    checkSource(sourcePath);
    if (!io.lstatSync(sourcePath).isDirectory()) throw new Error('安装源必须是文件夹。');
    const source = io.realpathSync(sourcePath);
    assertOrdinaryInstallBaseSync(path.dirname(originalDestination), io);
    io.mkdirSync(baseDir, { recursive: true });
    const base = io.realpathSync(baseDir);
    if (isBackupStoragePath(base)) throw new Error('不能将 Skill 安装到备份目录。');
    const relativeBase = path.relative(source, base);
    if (!relativeBase || (!relativeBase.startsWith(`..${path.sep}`) && relativeBase !== '..' && !path.isAbsolute(relativeBase))) {
      throw new Error('安装目录不能位于源文件夹内。');
    }
    let destinationName = skillName;
    if (process.platform === 'win32') {
      destinationName = io.readdirSync(base).find(name => name.toLowerCase() === skillName.toLowerCase()) || skillName;
    }
    destination = path.join(base, destinationName);
    checkDestination();
    stage = io.mkdtempSync(path.join(base, '.skill-install-'));
    io.cpSync(source, stage, { recursive: true, dereference: false, filter: target => {
      if (path.relative(source, target).split(path.sep).some(part => part.toLowerCase() === '.git')) return false;
      const stat = io.lstatSync(target);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
        throw new Error(`源目录包含不安全的文件：${target}`);
      }
      return true;
    } });
    const previous = checkDestination();
    if (previous) {
      storage = ensureBackupRootSync(base, io);
      backupPath = path.join(storage.path, `.skill-backup-${destinationName}-${randomUUID()}`);
      const current = checkDestination();
      if (!current || current.dev !== previous.dev || current.ino !== previous.ino || statIfPresent(backupPath)) {
        throw new Error('原安装目录或备份位置已发生变化，未替换。');
      }
      io.renameSync(destination, backupPath);
      movedOld = true;
    }
    if (statIfPresent(destination)) throw new Error(`安装目标已发生变化：${destination}`);
    io.renameSync(stage, destination);
    stage = undefined;
    return backupPath ? { destination, backupPath } : { destination };
  } catch (cause) {
    let rollbackError;
    if (movedOld) {
      try {
        assertBackupRootSync(storage, io);
        if (statIfPresent(destination)) throw new Error('目标已被其他程序创建，未覆盖该目标。');
        io.renameSync(backupPath, destination);
        movedOld = false;
      } catch (error) { rollbackError = error; }
    }
    const permission = ['EPERM', 'EBUSY', 'EACCES'].includes(cause.code);
    const error = new Error(`${permission ? '安装失败：目录被占用或无访问权限，请关闭占用程序并检查目录权限。' : '安装失败。'}\n实际目标：${destination}\n原始目标：${originalDestination}\n${cause.message}${rollbackError ? `\n恢复失败，旧目录保留于：${backupPath}\n${rollbackError.message}` : ''}`, { cause });
    if (cause.code) error.code = cause.code;
    if (movedOld) error.backupPath = backupPath;
    if (rollbackError) error.rollbackError = rollbackError;
    throw error;
  } finally {
    if (stage) {
      try { io.rmSync(stage, { recursive: true, force: true }); } catch { /* Only disposable staging content may be removed. */ }
    }
  }
}

async function installFolderAsync(sourcePath, baseDir, skillName, { onProgress, beforeSwap, beforeReplace, prepareStage, commit, updateOnly = false, expectedDestination, expectedBackup } = {}) {
  if (typeof skillName !== 'string' || !skillName || skillName === '.' || skillName === '..' ||
      /[<>:"/\\|?*\x00-\x1f]/.test(skillName) || /[. ]$/.test(skillName) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(skillName) ||
      (isBackupStoragePath(skillName) || /^\.skill-(?:install|backup|undo)-/i.test(skillName))) {
    throw new Error('技能名称必须是安全的文件夹名称，不能包含路径或系统保留名称。');
  }
  const io = fs.promises;
  const originalDestination = path.resolve(baseDir, skillName);
  let destination = originalDestination;
  let stage;
  let backupPath;
  let backupInfo;
  let storage;
  let movedOld = false;
  async function statIfPresent(target) {
    try { return await io.lstat(target); } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  async function checkDestination() {
    const stat = await statIfPresent(destination);
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
      throw new Error(`安装目标必须是普通目录，不能是符号链接或目录联接：${destination}`);
    }
    if (typeof expectedBackup === 'boolean' && !!stat !== expectedBackup) {
      throw new Error('安装目标的备份状态已变化，请重新预览并确认。');
    }
    return stat;
  }
  const entries = [];
  let total = 0;
  let totalBytes = 0;
  async function collect(target, relative = '') {
    const stat = await io.lstat(target);
    if (stat.isSymbolicLink()) throw new Error(`源目录不能包含符号链接或目录联接：${target}`);
    if (!stat.isDirectory() && !stat.isFile()) throw new Error(`源目录包含不支持的文件类型：${target}`);
    entries.push({ relative, directory: stat.isDirectory(), size: stat.size });
    if (stat.isDirectory()) {
      for (const name of await io.readdir(target)) {
        if (name.toLowerCase() !== '.git' && !(updateOnly && !relative && name.toLowerCase() === 'metadata.json')) {
          await collect(path.join(target, name), path.join(relative, name));
        }
      }
    } else {
      total++;
      totalBytes += stat.size;
    }
  }
  try {
    await collect(sourcePath);
    if (!entries[0].directory) throw new Error('安装源必须是文件夹。');
    const source = await io.realpath(sourcePath);
    assertOrdinaryInstallBaseSync(path.dirname(originalDestination));
    if (!updateOnly) await io.mkdir(baseDir, { recursive: true });
    const base = await io.realpath(baseDir);
    if (isBackupStoragePath(base)) throw new Error('不能将 Skill 安装到备份目录。');
    const relativeBase = path.relative(source, base);
    if (!relativeBase || (!relativeBase.startsWith(`..${path.sep}`) && relativeBase !== '..' && !path.isAbsolute(relativeBase))) {
      throw new Error('安装目录不能位于源文件夹内。');
    }
    let destinationName = skillName;
    if (process.platform === 'win32') {
      destinationName = (await io.readdir(base)).find(name => name.toLowerCase() === skillName.toLowerCase()) || skillName;
    }
    destination = path.join(base, destinationName);
    if (expectedDestination && path.relative(expectedDestination, destination) !== '') {
      throw new Error('实际安装目录与确认的目标不一致，未替换。');
    }
    if (updateOnly && !(await checkDestination())) throw new Error('原安装目录不存在，未更新。');
    if (!updateOnly) await checkDestination();
    if (beforeSwap) await beforeSwap();
    stage = await io.mkdtemp(path.join(base, '.skill-install-'));
    let current = 0;
    let bytes = 0;
    const progress = () => { if (onProgress) onProgress({ stage: 'install', current, total, bytes, totalBytes }); };
    progress();
    for (const entry of entries) {
      const from = path.join(source, entry.relative);
      const to = path.join(stage, entry.relative);
      const stat = await io.lstat(from);
      if (stat.isSymbolicLink() || (entry.directory ? !stat.isDirectory() : !stat.isFile())) {
        throw new Error(`源目录包含不安全的文件：${from}`);
      }
      if (entry.directory) {
        // The stage root already exists, and collect() visits parents first.
        if (entry.relative) await io.mkdir(to);
      } else {
        await io.copyFile(from, to);
        current++;
        bytes += entry.size;
        progress();
      }
    }
    if (prepareStage) await prepareStage(stage);
    if (beforeSwap) await beforeSwap();
    if (expectedDestination && path.relative(base, await io.realpath(baseDir)) !== '') {
      throw new Error('实际安装目录与确认的目标不一致，未替换。');
    }
    const previous = await checkDestination();
    if (previous) {
      if (beforeReplace) await beforeReplace();
      backupInfo = await checkDestination();
      if (!backupInfo || backupInfo.dev !== previous.dev || backupInfo.ino !== previous.ino) {
        throw new Error('原安装目录已发生变化，未替换。');
      }
      storage = ensureBackupRootSync(base);
      backupPath = path.join(storage.path, `.skill-backup-${destinationName}-${randomUUID()}`);
      try {
        fs.lstatSync(backupPath);
        throw new Error('备份位置已被占用，未替换。');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      assertBackupRootSync(storage);
      await io.rename(destination, backupPath);
      movedOld = true;
    } else if (updateOnly) throw new Error('原安装目录已消失，未更新。');
    if (await statIfPresent(destination)) throw new Error(`安装目标已发生变化：${destination}`);
    await io.rename(stage, destination);
    if (commit) {
      try { commit(); }
      catch (error) {
        try { await io.rename(destination, stage); }
        catch { stage = undefined; }
        throw error;
      }
    }
    stage = undefined;
    return backupPath ? { destination, backupPath, backupInfo, storage } : { destination };
  } catch (cause) {
    let rollbackError;
    if (movedOld) {
      try {
        if (await statIfPresent(destination)) throw new Error('目标已被其他程序创建，未覆盖该目标。');
        assertBackupRootSync(storage);
        const saved = await io.lstat(backupPath);
        if (!saved.isDirectory() || saved.dev !== backupInfo.dev || saved.ino !== backupInfo.ino) throw new Error('旧目录的备份已发生变化。');
        assertBackupRootSync(storage);
        await io.rename(backupPath, destination);
        movedOld = false;
      } catch (error) { rollbackError = error; }
    }
    const permission = ['EPERM', 'EBUSY', 'EACCES'].includes(cause.code);
    const error = new Error(`${permission ? '安装失败：目录被占用或无访问权限，请关闭占用程序并检查目录权限。' : '安装失败。'}\n实际目标：${destination}\n原始目标：${originalDestination}\n${cause.message}${rollbackError ? `\n恢复失败，旧目录保留于：${backupPath}\n${rollbackError.message}` : ''}`, { cause });
    if (cause.code) error.code = cause.code;
    if (movedOld) error.backupPath = backupPath;
    if (rollbackError) error.rollbackError = rollbackError;
    throw error;
  } finally {
    if (stage) {
      try { await io.rm(stage, { recursive: true, force: true }); } catch { /* Only disposable staging content may be removed. */ }
    }
  }
}

module.exports = { installFolder, installFolderAsync };
