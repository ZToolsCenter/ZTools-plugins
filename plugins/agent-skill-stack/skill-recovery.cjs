'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { identifyTarget } = require('./skill-update.cjs');
const { forgetRestoredBackup } = require('./backup-retention.cjs');

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const MAX_METADATA = 1024 * 1024;
const equalPath = (a, b) => path.relative(a, b) === '';
const sameId = (a, b) => a?.dev === b?.dev && a?.ino === b?.ino;
const error = (code, message, cause) => Object.assign(new Error(message, { cause }), { code });
const changed = () => error('RECOVERY_TARGET_CHANGED', '技能目录或备份已发生变化，请刷新后重试。');

function stat(target) {
  try { return fs.lstatSync(target); }
  catch (cause) { if (cause.code === 'ENOENT') return null; throw cause; }
}

function assertDirectory(target, expected) {
  const actual = stat(target);
  if (!actual?.isDirectory() || actual.isSymbolicLink() || !sameId(actual, expected) || !equalPath(fs.realpathSync(target), target)) {
    throw changed();
  }
}

function requireVacant(target) {
  if (stat(target)) throw changed();
}

function skillFile(target) {
  return ['SKILL.md', 'skill.md'].map(name => path.join(target, name)).find(file => stat(file)?.isFile());
}

function readMetadata(dir, label = '备份版本') {
  const filename = path.join(dir, 'metadata.json');
  const expected = stat(filename);
  if (!expected) return { value: {}, bytes: Buffer.alloc(0) };
  const invalid = () => error('INVALID_BACKUP_METADATA', `${label}的元数据无效或不安全，未撤销更新。`);
  if (!expected.isFile() || expected.size > MAX_METADATA) throw invalid();
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!sameId(fs.fstatSync(fd), expected)) throw invalid();
    const buffer = Buffer.alloc(MAX_METADATA + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = fs.readSync(fd, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > MAX_METADATA) throw invalid();
    let value;
    try { value = JSON.parse(buffer.subarray(0, size).toString('utf8')); }
    catch { throw invalid(); }
    if (!value || Array.isArray(value) || typeof value !== 'object') throw invalid();
    return { value, bytes: buffer.subarray(0, size) };
  } finally { fs.closeSync(fd); }
}

function latestBackup(target) {
  const dir = path.dirname(target);
  // The installer uses the on-disk folder name (not the display name) and a UUID.
  const prefix = `.skill-backup-${path.basename(target)}-`;
  const match = process.platform === 'win32' ? prefix.toLowerCase() : prefix;
  const backups = [];
  for (const name of fs.readdirSync(dir)) {
    const comparison = process.platform === 'win32' ? name.toLowerCase() : name;
    if (!comparison.startsWith(match) || !UUID.test(name.slice(prefix.length))) continue;
    const filename = path.join(dir, name);
    const info = stat(filename);
    if (info?.isDirectory() && !info.isSymbolicLink() && skillFile(filename)) backups.push({ filename, info });
  }
  // Older installers used random UUIDs and did not log a timestamp. On local
  // filesystems the directory change time reflects the move into the backup name.
  backups.sort((a, b) => b.info.ctimeMs - a.info.ctimeMs);
  if (backups.length > 1 && backups[0].info.ctimeMs === backups[1].info.ctimeMs) {
    throw error('AMBIGUOUS_BACKUP', '无法安全确定最近一次备份，未撤销更新。');
  }
  return backups[0];
}

function restoredEntry(previous, skill, backup, target, metadata, description) {
  const file = skillFile(backup);
  if (!file) throw changed();
  const gitSource = metadata.git_source ?? null;
  return {
    ...(previous || skill),
    id: skill.id, localPath: skill.localPath,
    name: typeof metadata.name === 'string' && metadata.name ? metadata.name : path.basename(target),
    description: typeof metadata.description === 'string' && metadata.description ? metadata.description : description || '',
    sourceUrl: typeof metadata.source_url === 'string' && metadata.source_url ? metadata.source_url : '未注册',
    sourcePath: typeof metadata.source_path === 'string' && metadata.source_path ? metadata.source_path : null,
    release: metadata.release ?? null, gitSource, contentHash: metadata.content_hash ?? null,
    localImport: metadata.local_import ?? null,
    associationPending: Boolean(metadata.associated_at && gitSource && !metadata.content_hash),
    installedAt: typeof metadata.installed_at === 'string' && metadata.installed_at ? metadata.installed_at : stat(backup).birthtime.toISOString(),
    updatedAt: stat(file).mtime.toISOString()
  };
}

async function assertRegularTree(root) {
  for (const name of await fs.promises.readdir(root)) {
    const file = path.join(root, name);
    const info = await fs.promises.lstat(file);
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
      throw error('UNSAFE_RECOVERY_PATH', `技能目录包含链接或其他不受支持的文件，未执行操作：${file}`);
    }
    if (info.isDirectory()) await assertRegularTree(file);
  }
}

function describeSource(metadata) {
  const git = metadata.git_source;
  const release = metadata.release;
  const url = typeof metadata.source_url === 'string' ? metadata.source_url : '未注册';
  const key = JSON.stringify([url, metadata.source_path ?? null, git?.gitUrl ?? null, git?.kind ?? null, git?.ref ?? null,
    release?.repo ?? null, release?.kind ?? null, release?.assetName ?? null]);
  const label = url + (typeof git?.ref === 'string' && git.ref ? ` (${git.ref})` : '');
  return { key, label };
}

function sourceChange(current, backup) {
  const source = describeSource(current.value);
  const previous = describeSource(backup.value);
  const changesSource = source.key !== previous.key;
  const changedExplicitly = Boolean(current.value.associated_at) || (current.value.type === 'local' && current.value.source_url === '未注册' &&
    !current.value.git_source && !current.value.release && !current.value.source_path);
  return { changesSource, explicitlyChangedSource: changesSource && changedExplicitly, currentSource: source.label, backupSource: previous.label };
}

// Registry adapters must be synchronous. writeRegistry must atomically publish a
// new registry and must not update the in-memory registry if persistence fails.
function createSkillRecovery({ getSkills, readOnlyRoots, readRegistry, writeRegistry, invalidate = () => {},
  describe, getTrashItem, confirmUndo, confirmUninstallRedirect, confirmPermanent }) {
  let queue = Promise.resolve();
  function enqueue(work) {
    const operation = queue.then(work);
    queue = operation.catch(() => {});
    return operation;
  }

  async function resolve(id) {
    const skills = await getSkills();
    const matches = skills.filter(item => item.id === id);
    if (typeof id !== 'string' || !id || matches.length !== 1) {
      throw error('UNKNOWN_SKILL', '找不到唯一的技能记录，请刷新后重试。');
    }
    return matches[0];
  }

  function registryFor(skill) {
    const registry = readRegistry();
    if (!Array.isArray(registry) || registry.some(item => !item || typeof item.localPath !== 'string')) {
      throw error('INVALID_REGISTRY', '技能注册记录无效，未执行操作。');
    }
    const matches = registry.map((item, index) => ({ item, index })).filter(({ item }) =>
      item.id === skill.id || equalPath(item.localPath, skill.localPath));
    if (matches.length > 1 || (matches.length && (matches[0].item.id !== skill.id || !equalPath(matches[0].item.localPath, skill.localPath)))) {
      throw error('REGISTRY_CHANGED', '技能注册记录已变化，请刷新后重试。');
    }
    return { registry, index: matches[0]?.index ?? -1 };
  }

  async function inspect(skill, { allowLeafLink = true } = {}) {
    const target = await identifyTarget(skill, readOnlyRoots, { allowRedirect: true, allowLeafLink });
    if (/^\.skill-(?:install|backup|undo)-/i.test(path.basename(skill.localPath)) ||
        /^\.skill-(?:install|backup|undo)-/i.test(path.basename(target.real))) throw changed();
    const parentPath = path.dirname(target.real);
    const parent = stat(parentPath);
    assertDirectory(parentPath, parent);
    return { ...target, parent, parentPath };
  }

  async function recheck(skill, expected, options) {
    const current = await resolve(skill.id);
    if (current.localPath !== skill.localPath) throw changed();
    const target = await inspect(current, options);
    if (!equalPath(target.real, expected.real) || target.redirected !== expected.redirected || !sameId(target, expected) || !sameId(target.parent, expected.parent)) throw changed();
    return target;
  }

  function verifyImmediately(target) {
    assertDirectory(target.parentPath, target.parent);
    assertDirectory(target.real, target);
  }

  async function identifyBackup(backup) {
    await identifyTarget({ localPath: backup.filename }, readOnlyRoots);
    assertDirectory(backup.filename, backup.info);
  }

  function details(skill, target, backup, source) {
    return { name: skill.name, localPath: skill.localPath, targetPath: target.real,
      ...(backup ? { backupPath: backup.filename, backedUpAt: backup.info.ctime.toISOString(), redirected: target.redirected, ...source } : {}) };
  }

  async function undo(id) {
    const skill = await resolve(id);
    const initial = await inspect(skill);
    const backup = latestBackup(initial.real);
    if (!backup) throw error('NO_SKILL_BACKUP', '没有找到此技能的上一版本备份。');
    await identifyBackup(backup);
    const initialMetadata = readMetadata(initial.real, '当前版本');
    const backupMetadata = readMetadata(backup.filename);
    const source = sourceChange(initialMetadata, backupMetadata);
    if (confirmUndo || initial.redirected || source.explicitlyChangedSource) {
      if (await confirmUndo?.(details(skill, initial, backup, source)) !== true) return { status: 'cancelled' };
    }
    // Verify the selected backup after the prompt and all asynchronous reads.
    await identifyBackup(backup);
    await assertRegularTree(backup.filename);
    const description = await describe?.(backup.filename);
    await identifyBackup(backup);
    const target = await recheck(skill, initial);
    const currentBackup = latestBackup(target.real);
    if (!currentBackup || currentBackup.filename !== backup.filename || !sameId(currentBackup.info, backup.info) || currentBackup.info.ctimeMs !== backup.info.ctimeMs) throw changed();
    verifyImmediately(target);
    assertDirectory(backup.filename, backup.info);
    const metadata = readMetadata(backup.filename);
    const currentMetadata = readMetadata(target.real, '当前版本');
    if (!metadata.bytes.equals(backupMetadata.bytes) || !currentMetadata.bytes.equals(initialMetadata.bytes)) throw changed();
    const { registry, index } = registryFor(skill);
    const entry = restoredEntry(registry[index], skill, backup.filename, target.real, metadata.value, description);
    const next = [...registry];
    if (index < 0) next.push(entry); else next[index] = entry;
    // Keep the current version outside the `.skill-backup-` sequence so that
    // another undo can go backward rather than alternating between versions.
    const preservedPath = path.join(target.parentPath, `.skill-undo-${randomUUID()}`);
    requireVacant(preservedPath);
    fs.renameSync(target.real, preservedPath);
    let restored = false;
    try {
      requireVacant(target.real);
      fs.renameSync(backup.filename, target.real);
      restored = true;
      writeRegistry(next);
    } catch (cause) {
      try {
        assertDirectory(target.parentPath, target.parent);
        assertDirectory(preservedPath, target);
        if (restored) {
          assertDirectory(target.real, backup.info);
          requireVacant(backup.filename);
          fs.renameSync(target.real, backup.filename);
          restored = false;
        }
        requireVacant(target.real);
        fs.renameSync(preservedPath, target.real);
      } catch (rollbackError) {
        throw error('RECOVERY_ROLLBACK_FAILED', `撤销更新未完成，自动复原失败。当前版本保留位置：${preservedPath}\n上一版本位置：${restored ? target.real : backup.filename}`, new AggregateError([cause, rollbackError]));
      }
      throw error('SKILL_UNDO_FAILED', `撤销更新失败，已恢复原目录：${cause.message}`, cause);
    } finally { invalidate(); }
    await forgetRestoredBackup(backup.filename, target.real, backup.info);
    return { status: 'restored', targetPath: target.real, preservedPath };
  }

  async function uninstall(id, options) {
    const skill = await resolve(id);
    const policy = { allowLeafLink: false };
    const initial = await inspect(skill, policy);
    const permanent = options?.permanent === true;
    let trash;
    if (permanent) {
      if (initial.redirected) throw error('REDIRECTED_TRASH_REQUIRED', '通过目录联接访问的 Skill 只允许移入回收站，不能永久删除。');
      if (typeof confirmPermanent !== 'function') throw error('PERMANENT_UNINSTALL_UNAVAILABLE', '未启用永久卸载，未删除任何文件。');
      if (await confirmPermanent(details(skill, initial)) !== true) return { status: 'cancelled' };
    } else {
      try { trash = getTrashItem?.(); } catch { /* Some Electron renderers cannot access shell. */ }
      if (typeof trash !== 'function') {
        if (initial.redirected) throw error('REDIRECTED_TRASH_REQUIRED', '通过目录联接访问的 Skill 只允许移入回收站；当前环境不支持，未删除任何文件。');
        throw error('TRASH_UNAVAILABLE', '当前环境不支持移入回收站，未删除任何文件。');
      }
      if (initial.redirected && await confirmUninstallRedirect?.(details(skill, initial)) !== true) return { status: 'cancelled' };
    }
    await assertRegularTree(initial.real);
    const target = await recheck(skill, initial, policy);
    registryFor(skill);
    verifyImmediately(target);
    const alias = stat(skill.localPath);
    if (!alias?.isDirectory() || !sameId(alias, target) || !equalPath(fs.realpathSync(skill.localPath), target.real)) throw changed();
    try {
      if (permanent) fs.rmSync(target.real, { recursive: true });
      else await trash(target.real);
      if (stat(target.real)) throw changed();
    } catch (cause) {
      invalidate();
      if (permanent) throw error('PERMANENT_UNINSTALL_FAILED', `永久卸载未完成：${cause.message}`, cause);
      throw error('TRASH_FAILED', `移入回收站未完成，未尝试永久删除：${cause.message}`, cause);
    }
    try {
      // Re-read after the asynchronous shell operation to preserve other writes.
      const { registry, index } = registryFor(skill);
      if (index >= 0) writeRegistry(registry.filter((_item, i) => i !== index));
    } catch (cause) {
      throw error('UNINSTALL_REGISTRY_FAILED', `${permanent ? '本地文件已永久删除' : '本地文件已移入回收站'}，但更新技能注册记录失败：${cause.message}`, cause);
    } finally { invalidate(); }
    return { status: 'uninstalled', mode: permanent ? 'permanent' : 'trash' };
  }

  return {
    async getUndoInfo(id) {
      try {
        const skill = await resolve(id);
        const target = await inspect(skill);
        if (target.redirected && !confirmUndo) return null;
        const backup = latestBackup(target.real);
        if (!backup) return null;
        await identifyBackup(backup);
        const source = sourceChange(readMetadata(target.real, '当前版本'), readMetadata(backup.filename));
        if (source.explicitlyChangedSource && !confirmUndo) return null;
        return details(skill, target, backup, source);
      } catch { return null; }
    },
    undo: id => enqueue(() => undo(id)),
    uninstall: (id, options) => enqueue(() => uninstall(id, options))
  };
}

module.exports = { createSkillRecovery };
