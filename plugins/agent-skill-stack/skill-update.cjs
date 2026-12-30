'use strict';

const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { isBackupStoragePath } = require('./backup-paths.cjs');

function key(value) {
  const normalized = path.resolve(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}
function inside(root, value) {
  const relative = path.relative(key(root), key(value));
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}
function blocked(message, code) { return Object.assign(new Error(message), { code }); }
function isContentFingerprint(value) { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); }

async function identifyTarget(skill, managedRoots = () => [], { allowRedirect = false, allowLeafLink = true, allowBackupStorage = false } = {}) {
  const isRoot = () => blocked('不能将扫描根目录或包含扫描根目录的目录作为单个 Skill 修改。', 'SCAN_ROOT_PROTECTED');
  const isBackup = () => blocked('不能将备份目录作为已安装的 Skill 修改。', 'BACKUP_STORAGE_PROTECTED');
  const target = skill.localPath;
  if (typeof target !== 'string' || !path.isAbsolute(target) || target !== path.normalize(target) || target === path.parse(target).root) {
    throw new Error('原安装目录无效，请刷新后重试。');
  }
  if (!allowBackupStorage && isBackupStoragePath(target)) throw isBackup();
  const roots = managedRoots();
  if (roots.some(root => inside(target, root))) throw isRoot();
  const link = await fs.lstat(target);
  const leafLink = link.isSymbolicLink();
  if (leafLink && !allowLeafLink) throw blocked('Skill 本身是符号链接或目录联接，不能通过卸载删除它指向的目录。', 'SKILL_IS_LINK');
  if (!leafLink && !link.isDirectory()) throw new Error('原安装位置不是有效的目录，未更新。');
  const real = await fs.realpath(target);
  if (!allowBackupStorage && isBackupStoragePath(real)) throw isBackup();
  const redirected = leafLink || key(real) !== key(target);
  if (key(real) === key(path.parse(real).root)) throw new Error('实际目录不能是磁盘根目录，未更新。');
  for (const root of roots) {
    const resolved = await fs.realpath(root).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (resolved && inside(real, resolved)) throw isRoot();
  }
  if (redirected && !allowRedirect) throw new Error('原安装路径已重定向，未进行此操作。');
  const stat = await fs.lstat(real);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('实际安装位置不是普通目录，未更新。');
  await requireSkillFile(real);
  const current = allowLeafLink ? await fs.stat(target) : await fs.lstat(target);
  if (!current.isDirectory() || key(await fs.realpath(target)) !== key(real) || current.dev !== stat.dev || current.ino !== stat.ino) {
    throw new Error('原安装目录已发生变化，未更新。');
  }
  return { real, redirected, dev: stat.dev, ino: stat.ino };
}

async function requireSkillFile(dir) {
  for (const name of ['SKILL.md', 'skill.md']) {
    const stat = await fs.lstat(path.join(dir, name)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (stat?.isFile()) return;
  }
  throw new Error('目标目录缺少有效的 SKILL.md，未更新。');
}

async function locateSource(cloneDir, relative) {
  const invalid = message => blocked(message, 'SKILL_SOURCE_PATH_UNAVAILABLE');
  const root = await fs.realpath(cloneDir);
  let current = root;
  const segments = relative === '.' ? [] : typeof relative === 'string' ? relative.split('/') : [''];
  for (const part of segments) {
    if (!part || part === '.' || part === '..' || /[\\:\x00]/.test(part)) throw invalid('缺少有效的原始技能路径，请重新关联来源。');
    current = path.join(current, part);
    const entries = await fs.readdir(path.dirname(current));
    if (!entries.includes(part)) throw invalid('原来源中已找不到该技能路径，请重新关联来源。');
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw invalid('原来源路径不再是普通目录，请重新关联来源。');
  }
  try { await requireSkillFile(current); }
  catch { throw invalid('原来源中已找不到该技能，请重新关联来源。'); }
  return current;
}

async function fingerprint(root, { backup = false } = {}) {
  const hash = createHash('sha256');
  const full = backup ? createHash('sha256') : null;
  function add(entry, metadata) {
    const value = JSON.stringify(entry);
    full?.update(value);
    if (!metadata) hash.update(value);
  }
  async function walk(directory, prefix = '', inMetadata = false) {
    for (const name of (await fs.readdir(directory)).sort()) {
      if (name.toLowerCase() === '.git') {
        if (backup) throw new Error('备份包含 Git 数据，不会自动清理。');
        continue;
      }
      const metadata = inMetadata || (!prefix && name.toLowerCase() === 'metadata.json');
      if (metadata && !backup) continue;
      const full = path.join(directory, name);
      const relative = prefix + name;
      const info = await fs.lstat(full);
      if (info.isDirectory() && !info.isSymbolicLink()) {
        add(['dir', relative], metadata);
        await walk(full, relative + '/', metadata);
      } else if (info.isFile() && !info.isSymbolicLink()) {
        const contents = createHash('sha256');
        for await (const chunk of createReadStream(full)) contents.update(chunk);
        add(['file', relative, contents.digest('hex')], metadata);
      } else throw new Error('技能目录包含符号链接、目录联接或其他不支持的文件，未更新。');
    }
  }
  await walk(root);
  const content = hash.digest('hex');
  return backup ? { content, snapshot: full.digest('hex') } : content;
}

async function matchesDirectoryManifest(root, manifest) {
  const expected = new Map(manifest.map(entry => [entry[0], entry]));
  async function walk(dir, prefix = '') {
    for (const name of await fs.readdir(dir)) {
      if (name.toLowerCase() === '.git' || (!prefix && name.toLowerCase() === 'metadata.json')) continue;
      const relative = prefix + name;
      const entry = expected.get(relative);
      if (!entry) return false;
      expected.delete(relative);
      const file = path.join(dir, name);
      const info = await fs.lstat(file);
      if (entry[1] === 'dir' && info.isDirectory()) {
        if (!await walk(file, `${relative}/`)) return false;
      } else if (entry[1] === 'blob' && info.isFile() && info.size === entry[2]) {
        const hash = createHash('sha1').update(`blob ${info.size}\0`);
        for await (const chunk of createReadStream(file)) hash.update(chunk);
        if (hash.digest('hex') !== entry[3]) return false;
      } else return false;
    }
    return true;
  }
  return await walk(root) && expected.size === 0;
}

function createSkillUpdater({ getSkills, managedRoots, getSource, replace, cleanup, confirmRedirect, confirmLocalChanges, confirmRelease, recordRelease }) {
  let queue = Promise.resolve();
  function enqueue(run) {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }
  async function runOne(skill, onProgress, previews, { inline = false, batch = false, useGit = false, selectedRelease } = {}) {
    if (!skill) throw new Error('找不到该技能记录。');
    const report = (text, stage = 'check') => onProgress?.({ type: 'info', stage, text: text + '\n' });
    const current = async () => {
      await verify();
      report(`${skill.name}：内容未变化，无需更新。`);
      return { status: 'current' };
    };
    const skip = reason => {
      report(`${skill.name}：${reason}`);
      return { status: 'skipped', reason };
    };
    const inspect = () => identifyTarget(skill, managedRoots, { allowRedirect: true });
    const original = await inspect();
    const verify = async () => {
      const current = await inspect();
      if (key(current.real) !== key(original.real) || current.redirected !== original.redirected || current.dev !== original.dev || current.ino !== original.ino) {
        throw new Error('原安装目录已发生变化，未更新。');
      }
    };
    let data;
    try {
      report(`${skill.name}：正在检查上游是否有更新…`);
      data = selectedRelease?.data ?? await getSource(skill, previews, onProgress, original.real, inline, { useGit, batch });
    }
    catch (error) {
      if (error.code === 'SOURCE_DOWNLOAD_DECLINED') return { status: 'skipped', reason: error.message };
      throw error;
    }
    if (data.choice) return data.choice;
    if (data.current) return current();
    if (selectedRelease) {
      const expected = selectedRelease.target;
      if (key(expected.real) !== key(original.real) || expected.dev !== original.dev || expected.ino !== original.ino || expected.redirected !== original.redirected) {
        throw new Error('原安装目录已发生变化，请重新选择发行包。');
      }
    }
    const sourcePath = selectedRelease?.sourcePath ?? skill.sourcePath;
    let source;
    try { source = await locateSource(data.cloneDir, sourcePath); }
    catch (error) {
      if (!selectedRelease && !skill.release && error.code === 'SKILL_SOURCE_PATH_UNAVAILABLE') error.code = 'UPDATE_SOURCE_REQUIRED';
      throw error;
    }
    await verify();
    report(`${skill.name}：正在核对已获取内容，尚未修改本地文件…`);
    const remote = await fingerprint(source);
    // Compare with the installed upstream baseline first, so local edits alone never trigger a rewrite.
    const baseline = isContentFingerprint(skill.contentHash) ? skill.contentHash : null;
    if (!selectedRelease && remote === baseline) return current();
    const local = await fingerprint(original.real);
    if (!selectedRelease && remote === local) return current();
    if (remote === baseline && remote !== local) return current();
    const needsApproval = !baseline || local !== baseline;
    const verifyContents = async () => {
      await verify();
      if (await fingerprint(original.real) !== local) {
        throw blocked('检查后本地文件又发生了变化，已保留本地文件。请重新检查更新。', 'LOCAL_CHANGED_DURING_UPDATE');
      }
      await verify();
    };
    if (selectedRelease) {
      if (remote === local && skill.release?.repo === data.release.repo && skill.release?.tag === data.release.tag &&
          skill.release?.assetId === data.release.assetId && skill.release?.digest === data.release.digest &&
          skill.sourcePath === sourcePath && baseline === remote) return current();
      await verify();
      const approved = await confirmRelease?.({ skill, target: original, data, sourcePath, needsApproval, hasBaseline: !!baseline, identical: remote === local });
      if (approved !== true) return skip('未确认使用所选 Release，已保留本地文件和来源。');
      if (remote === local) {
        try { await recordRelease({ skill, data, sourcePath, target: original, contentHash: remote, verifyContents }); }
        catch (error) {
          if (error.code === 'LOCAL_CHANGED_DURING_UPDATE') return skip(error.message);
          throw error;
        }
        return { status: 'current', sourceSaved: true };
      }
    } else if (needsApproval) {
      const reason = baseline ? '本地文件也有修改' : '没有已安装版本的校验记录，无法判断本地是否改过';
      if (batch) return skip(`${reason}。请单独检查更新，确认后再替换。`);
      await verify();
      const approved = await confirmLocalChanges?.({
        name: skill.name, originalPath: skill.localPath, actualPath: original.real, redirected: original.redirected, hasBaseline: !!baseline
      });
      if (approved !== true) return skip(`${reason}，已保留本地文件。`);
    } else if (original.redirected) {
      await verify();
      const approved = await confirmRedirect?.({ name: skill.name, originalPath: skill.localPath, actualPath: original.real });
      if (approved !== true) return skip('未确认更新实际目录，已取消该 Skill 的更新。');
    }
    await verify();
    report(`${skill.name}：正在准备新版本，校验本地文件后再备份并替换…`, 'install');
    try {
      const installed = await replace({ skill, data, source, sourcePath, targetPath: original.real, contentHash: remote, backupBaseline: baseline, verify, verifyContents, onProgress, inline });
      return { status: 'updated', ...(installed?.backupPath ? { backupPath: installed.backupPath } : {}) };
    } catch (error) {
      if (error.code === 'LOCAL_CHANGED_DURING_UPDATE' && !error.rollbackError) return skip(error.cause?.message || error.message);
      throw error;
    }
  }
  async function withPreviews(run) {
    const previews = new Map();
    try { return await run(previews); }
    finally {
      for (const pending of previews.values()) {
        const data = await pending.catch(() => null);
        if (data?.tempDir) cleanup(data.tempDir);
      }
    }
  }
  return {
    update(id, onProgress, { inline = false, useGit = false, selectedRelease } = {}) {
      return enqueue(() => withPreviews(async previews => runOne((await getSkills()).find(skill => skill.id === id), onProgress, previews, { inline, useGit, selectedRelease })));
    },
    batch(ids, onProgress) {
      return enqueue(() => withPreviews(async previews => {
        const skills = new Map((await getSkills()).map(skill => [skill.id, skill]));
        const results = { success: [], current: [], skipped: [], failed: [] };
        const uniqueIds = [...new Set(ids)];
        for (const [index, id] of uniqueIds.entries()) {
          const skill = skills.get(id);
          try {
            const result = await runOne(skill, onProgress, previews, { batch: true });
            if (result.status === 'skipped') results.skipped.push({ id, name: skill?.name, error: result.reason });
            else results[result.status === 'current' ? 'current' : 'success'].push(id);
          } catch (error) {
            const skipped = ['SCAN_ROOT_PROTECTED', 'CANCELLED', 'UPDATE_SOURCE_REQUIRED', 'SOURCE_DOWNLOAD_DECLINED'].includes(error.code);
            results[skipped ? 'skipped' : 'failed'].push({ id, name: skill?.name, error: error.message });
            onProgress?.({ type: 'batch', text: `${skill?.name || id}：${error.message}\n` });
            if (error.code === 'CANCELLED' || error.code === 'PROCESS_STILL_RUNNING') {
              results.skipped.push(...uniqueIds.slice(index + 1).map(id => ({ id, name: skills.get(id)?.name, error: '本次更新已停止，未处理。' })));
              break;
            }
          }
        }
        return results;
      }));
    }
  };
}

module.exports = { createSkillUpdater, identifyTarget, fingerprint, isContentFingerprint, matchesDirectoryManifest };
