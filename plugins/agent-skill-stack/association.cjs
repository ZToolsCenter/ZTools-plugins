'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseGitHubSource, displayGitSource } = require('./git-source.cjs');
const MAX_METADATA = 1024 * 1024;
const TTL = 10 * 60 * 1000;

function repository(value) {
  if (typeof value !== 'string') throw new Error('请输入 HTTPS GitHub 仓库、分支或标签链接。');
  const input = value.trim();
  const normalized = /^[\w.-]+\/[\w.-]+$/.test(input) ? `https://github.com/${input}` : input;
  if (!/^https:\/\/github\.com\//i.test(normalized)) throw new Error('请输入 HTTPS GitHub 仓库、分支或标签链接。');
  parseGitHubSource(normalized);
  return normalized;
}
function samePath(a, b) { return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b; }
async function identity(localPath) {
  const realPath = await fs.realpath(localPath);
  const stat = await fs.stat(realPath);
  if (!stat.isDirectory()) throw new Error('Skill root is not a directory');
  if (!samePath(await fs.realpath(localPath), realPath)) throw new Error('Skill root changed');
  return { realPath, dev: stat.dev, ino: stat.ino };
}
async function verifyRoot(localPath, expected) {
  const actual = await identity(localPath);
  if (!samePath(actual.realPath, expected.realPath) || actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error('Skill root changed');
}
async function readMetadata(file) {
  let before;
  try { before = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (before.isSymbolicLink() || !before.isFile()) throw new Error('Metadata must be a direct regular file');
  if (before.size > MAX_METADATA) throw new Error('Metadata exceeds 1 MiB');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) throw new Error('Metadata changed');
    if (stat.size > MAX_METADATA) throw new Error('Metadata exceeds 1 MiB');
    const data = Buffer.alloc(MAX_METADATA + 1);
    let size = 0;
    while (size < data.length) {
      const result = await handle.read(data, size, data.length - size, null);
      if (!result.bytesRead) break;
      size += result.bytesRead;
    }
    if (size > MAX_METADATA) throw new Error('Metadata exceeds 1 MiB');
    const after = await fs.lstat(file);
    if (after.isSymbolicLink() || after.dev !== stat.dev || after.ino !== stat.ino) throw new Error('Metadata changed');
    return data.subarray(0, size);
  } finally { await handle.close(); }
}
async function atomicWrite(file, content, validate = async () => {}) {
  const temporary = path.join(path.dirname(file), `.association-${randomUUID()}.tmp`);
  try {
    await validate();
    await fs.writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
    await validate();
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}
function candidate(skill) {
  if (!skill || typeof skill.path !== 'string' || !skill.path || skill.path.includes('\\') || skill.path.includes('\0') || (skill.path !== '.' && skill.path.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':')))) throw new Error('Invalid repository skill path');
  return { name: skill.name, path: skill.path, description: skill.description };
}

function createAssociations({ getSkills, previewRepo, loadRegistry, saveRegistry, checkWritable = async () => {}, confirmRedirect, invalidate = () => {}, cleanup = tempDir => fs.rm(tempDir, { recursive: true, force: true }) }) {
  const pending = new Map();
  let commits = Promise.resolve();
  async function resolveSkill(skillPath) {
    if (typeof skillPath !== 'string' || !path.isAbsolute(skillPath)) throw new Error('Unknown skill');
    const skills = await getSkills();
    const skill = skills.find(item => item.localPath === skillPath);
    if (!skill) throw new Error('Unknown skill');
    return skill;
  }
  async function preview(skillPath, repo, onProgress) {
    const skill = await resolveSkill(skillPath);
    await checkWritable(skill);
    const root = await identity(skill.localPath);
    const normalizedRepo = repository(repo);
    let result;
    let token;
    try {
      result = await previewRepo(normalizedRepo, onProgress);
      if (!result.gitSource?.ref) throw new Error('无法确认仓库分支或标签，关联没有保存。');
      const skills = result.skills.map(candidate);
      if (!skills.length) throw new Error('No repository skills found');
      await verifyRoot(skill.localPath, root);
      for (const [key, record] of pending) if (record.expires <= Date.now()) pending.delete(key);
      token = randomUUID();
      pending.set(token, { localPath: skill.localPath, id: skill.id, root, gitSource: result.gitSource, skills, expires: Date.now() + TTL });
      return { token, skills: skills.map(item => ({ ...item })), repo: normalizedRepo, ref: result.gitSource.ref, kind: result.gitSource.kind };
    } finally {
      if (result && result.tempDir) {
        try { await cleanup(result.tempDir); } catch {}
      }
    }
  }
  async function commit(token, selectedPath) {
    const record = pending.get(token);
    if (!record || record.expires <= Date.now()) { pending.delete(token); throw new Error('Unknown or expired association token'); }
    if (!record.skills.some(skill => skill.path === selectedPath)) throw new Error('Unknown selected repository path');
    pending.delete(token);
    const skill = await resolveSkill(record.localPath);
    if (skill.id !== record.id) throw new Error('Skill identity changed');
    const sourceUrl = displayGitSource(record.gitSource, selectedPath);
    const gitSource = { ...record.gitSource, downloadMode: selectedPath === '.' ? 'repository' : 'directory' };
    return writeSource(skill, record.root, { sourceUrl, release: null, sourcePath: selectedPath, gitSource, contentHash: null, associationPending: true });
  }
  async function unlink(skillPath) {
    const skill = await resolveSkill(skillPath);
    const root = await identity(skill.localPath);
    if (!skill.release && !skill.gitSource && !/^https:\/\/github\.com\//i.test(skill.sourceUrl || '')) return { changed: false };
    const result = await writeSource(skill, root, { sourceUrl: '未注册', release: null, sourcePath: null, gitSource: null, contentHash: null, associationPending: false });
    return result === false ? { changed: false, cancelled: true } : { changed: true };
  }
  async function writeSource(skill, root, source, { confirmed = false, verifyContents } = {}) {
    const validate = async () => {
      const target = await checkWritable(skill);
      await verifyRoot(skill.localPath, root);
      return target;
    };
    const target = await validate();
    if (!confirmed && target?.redirected && await confirmRedirect?.({ name: skill.name, originalPath: skill.localPath, actualPath: target.real }) !== true) return false;
    await validate();
    const file = path.join(root.realPath, 'metadata.json');
    const backup = await readMetadata(file);
    const metadata = backup === null ? {} : JSON.parse(backup.toString('utf8'));
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('Invalid skill metadata');
    const registry = await loadRegistry();
    const redirectedRegistry = item => typeof item.localPath === 'string' && samePath(item.localPath, skill.localPath);
    const index = registry.findIndex(redirectedRegistry);
    const entry = { ...(index < 0 ? skill : registry[index]), id: (index < 0 ? skill.id : registry[index].id) || randomUUID(), ...source };
    const nextRegistry = registry.map(item => ({ ...item }));
    if (index < 0) nextRegistry.push(entry); else nextRegistry[index] = entry;
    const updated = { ...metadata, source_url: source.sourceUrl, type: source.release ? 'release' : source.gitSource ? 'git' : 'local', release: source.release, source_path: source.sourcePath, git_source: source.gitSource, content_hash: source.contentHash };
    if (Object.hasOwn(source, 'localImport')) updated.local_import = source.localImport;
    if (source.gitSource || source.release) updated.associated_at = new Date().toISOString();
    else delete updated.associated_at;
    await verifyContents?.();
    await atomicWrite(file, JSON.stringify(updated, null, 2), validate);
    try { await validate(); await saveRegistry(nextRegistry); }
    catch (error) {
      try {
        if (backup === null) { await validate(); await fs.unlink(file); }
        else await atomicWrite(file, backup, validate);
      } catch (rollbackError) { throw new AggregateError([error, rollbackError], '保存来源失败，且无法恢复原元数据。'); }
      throw error;
    }
    await invalidate();
    return entry;
  }
  function serialize(operation) {
    const result = commits.then(operation);
    commits = result.catch(() => {});
    return result;
  }
  return {
    preview,
    commit: (token, selectedPath) => serialize(() => commit(token, selectedPath)),
    recordRelease: (skill, target, source, verifyContents) => serialize(() => writeSource(skill,
      { realPath: target.real, dev: target.dev, ino: target.ino }, { ...source, associationPending: false }, { confirmed: true, verifyContents })),
    unlink: skillPath => serialize(() => unlink(skillPath))
  };
}

module.exports = { createAssociations };
