'use strict';

const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');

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

async function identifyTarget(skill, readOnlyRoots, { allowRedirect = false } = {}) {
  const readOnly = () => blocked('该 Skill 位于只读扫描目录，不会更新。', 'READ_ONLY');
  if (skill.scanOnly) throw readOnly();
  const target = skill.localPath;
  if (typeof target !== 'string' || !path.isAbsolute(target) || target !== path.normalize(target) || target === path.parse(target).root) {
    throw new Error('原安装目录无效，请刷新后重试。');
  }
  const roots = readOnlyRoots();
  if (roots.some(root => inside(root, target) || inside(target, root))) throw readOnly();
  const link = await fs.lstat(target);
  if (!link.isSymbolicLink() && !link.isDirectory()) throw new Error('原安装位置不是有效的目录，未更新。');
  const real = await fs.realpath(target);
  const redirected = link.isSymbolicLink() || key(real) !== key(target);
  if (key(real) === key(path.parse(real).root)) throw new Error('实际目录不能是磁盘根目录，未更新。');
  for (const root of roots) {
    const resolved = await fs.realpath(root).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (resolved && (inside(resolved, real) || inside(real, resolved))) throw readOnly();
  }
  if (redirected && !allowRedirect) throw new Error('原安装路径已重定向，未进行此操作。');
  const stat = await fs.lstat(real);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('实际安装位置不是普通目录，未更新。');
  await requireSkillFile(real);
  const current = await fs.stat(target);
  if (key(await fs.realpath(target)) !== key(real) || current.dev !== stat.dev || current.ino !== stat.ino) {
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

async function fingerprint(root) {
  const hash = createHash('sha256');
  async function walk(directory, prefix = '') {
    for (const name of (await fs.readdir(directory)).sort()) {
      if (name.toLowerCase() === '.git' || (!prefix && name.toLowerCase() === 'metadata.json')) continue;
      const full = path.join(directory, name);
      const relative = prefix + name;
      const info = await fs.lstat(full);
      if (info.isDirectory() && !info.isSymbolicLink()) {
        hash.update(JSON.stringify(['dir', relative]));
        await walk(full, relative + '/');
      } else if (info.isFile() && !info.isSymbolicLink()) {
        const contents = createHash('sha256');
        for await (const chunk of createReadStream(full)) contents.update(chunk);
        hash.update(JSON.stringify(['file', relative, contents.digest('hex')]));
      } else throw new Error('技能目录包含符号链接、目录联接或其他不支持的文件，未更新。');
    }
  }
  await walk(root);
  return hash.digest('hex');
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

function createSkillUpdater({ getSkills, readOnlyRoots, getSource, replace, cleanup, confirmRedirect, confirmLocalChanges }) {
  let queue = Promise.resolve();
  function enqueue(run) {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }
  async function runOne(skill, onProgress, previews, { inline = false, batch = false } = {}) {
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
    const inspect = () => identifyTarget(skill, readOnlyRoots, { allowRedirect: true });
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
      data = await getSource(skill, previews, onProgress, original.real, inline);
    }
    catch (error) {
      if (error.code === 'SOURCE_DOWNLOAD_DECLINED') return { status: 'skipped', reason: error.message };
      throw error;
    }
    if (data.current) return current();
    let source;
    try { source = await locateSource(data.cloneDir, skill.sourcePath); }
    catch (error) {
      if (!skill.release && error.code === 'SKILL_SOURCE_PATH_UNAVAILABLE') error.code = 'UPDATE_SOURCE_REQUIRED';
      throw error;
    }
    await verify();
    report(`${skill.name}：正在核对已获取内容，尚未修改本地文件…`);
    const remote = await fingerprint(source);
    // Compare with the installed upstream baseline first, so local edits alone never trigger a rewrite.
    const baseline = isContentFingerprint(skill.contentHash) ? skill.contentHash : null;
    if (remote === baseline) return current();
    const local = await fingerprint(original.real);
    if (remote === local) return current();
    const needsApproval = !baseline || local !== baseline;
    if (needsApproval) {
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
    // Approval is for the inspected files only. Check again at the actual swap,
    // since the local directory can be edited while the incoming copy is staged.
    const verifyContents = async () => {
      await verify();
      if (await fingerprint(original.real) !== local) {
        throw blocked('检查后本地文件又发生了变化，已保留本地文件。请重新检查更新。', 'LOCAL_CHANGED_DURING_UPDATE');
      }
      await verify();
    };
    await verify();
    report(`${skill.name}：正在准备新版本，校验本地文件后再备份并替换…`, 'install');
    try {
      const installed = await replace({ skill, data, source, targetPath: original.real, contentHash: remote, verify, verifyContents, onProgress, inline });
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
    update(id, onProgress, { inline = false } = {}) {
      return enqueue(() => withPreviews(async previews => runOne((await getSkills()).find(skill => skill.id === id), onProgress, previews, { inline })));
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
            const skipped = ['READ_ONLY', 'CANCELLED', 'UPDATE_SOURCE_REQUIRED', 'SOURCE_DOWNLOAD_DECLINED'].includes(error.code);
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
