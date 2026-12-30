'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

async function statIfPresent(target) {
  try { return await fs.lstat(target); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

// Resolve existing linked ancestors without creating any missing directories.
async function resolveBase(baseDir) {
  try {
    const actual = await fs.realpath(baseDir);
    if (!(await fs.stat(actual)).isDirectory()) throw new Error(`安装根路径不是目录：${baseDir}`);
    return { actual, exists: true };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (await statIfPresent(baseDir)) throw new Error(`安装根目录的链接目标不存在：${baseDir}`);
    const parent = path.dirname(baseDir);
    if (parent === baseDir) throw error;
    const resolved = await resolveBase(parent);
    return { actual: path.join(resolved.actual, path.basename(baseDir)), exists: false };
  }
}

async function stagedStats(cloneDir, skills) {
  const root = path.resolve(cloneDir);
  let fileCount = 0;
  let totalBytes = 0;
  async function visit(target, skillRoot) {
    const stat = await fs.lstat(target);
    if (stat.isDirectory()) {
      for (const name of await fs.readdir(target)) {
        if (name.toLowerCase() !== '.git') await visit(path.join(target, name), false);
      }
    } else if (!skillRoot && stat.isFile()) {
      fileCount++;
      totalBytes += stat.size;
    } else throw new Error(`安装源包含不安全的文件或不是普通目录：${target}`);
  }
  for (const skill of skills) {
    const folder = path.resolve(root, ...skill.path.split('/'));
    const relative = path.relative(root, folder);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error('安装源路径不在预览目录内。');
    }
    await visit(folder, true);
  }
  return { skillCount: skills.length, fileCount, totalBytes };
}

async function createInstallPlan(previewData, selectedSkillNames, targetPaths, { directoryClient, saved, resolveTarget, verifyDestination }) {
  if (!Array.isArray(selectedSkillNames) || !selectedSkillNames.length || !Array.isArray(targetPaths)) {
    throw new Error('请选择预览结果中的 Skill 和安装目标。');
  }
  const names = new Set(selectedSkillNames);
  let skills;
  let counts;
  let source;
  if (previewData?.catalogId) {
    if (!saved) throw new Error('目录预览已失效，请重新读取仓库。');
    const selected = [...names].map(name => saved.names.get(name));
    if (selected.some(item => !item)) throw new Error('请选择预览结果中的 Skill。');
    const paths = new Set(selected);
    skills = saved.catalog.skills.filter(skill => paths.has(skill.path));
    if (new Set(skills.map(skill => skill.name.normalize('NFC').toLowerCase())).size !== skills.length) {
      throw new Error('所选 Skill 中有同名目录，会写入同一个安装位置。请分开安装并选择不同目标。');
    }
    counts = directoryClient.estimate(saved.catalog, selected);
    source = 'github-tree';
  } else {
    skills = previewData?.skills?.filter(skill => names.has(skill.name));
    if (!skills?.length || ![...names].every(name => skills.some(skill => skill.name === name))) {
      throw new Error('请选择预览结果中的 Skill。');
    }
    counts = await stagedStats(previewData.cloneDir, skills);
    source = 'staged';
  }

  const targets = [];
  const caseInsensitive = process.platform === 'win32';
  for (const id of targetPaths) {
    const { baseDir, label } = resolveTarget(id);
    const { actual, exists } = await resolveBase(path.resolve(baseDir));
    const entries = caseInsensitive && exists ? await fs.readdir(actual) : [];
    targets.push({ label, baseDir, actual, entries });
  }
  const destinations = [];
  const planned = new Map();
  // Match installFromPreview's skill-first order. Several agent IDs can share a directory.
  for (const skill of skills) {
    const name = path.basename(skill.name);
    if (!name || name === '.' || name === '..') continue;
    for (const { label, baseDir, actual, entries } of targets) {
      const folder = entries.find(item => item.toLowerCase() === name.toLowerCase()) || name;
      await verifyDestination?.(baseDir, folder);
      const requested = path.join(actual, folder);
      const key = caseInsensitive ? requested.toLowerCase() : requested;
      const previous = planned.get(key);
      const destination = previous || requested;
      const stat = previous ? null : await statIfPresent(destination);
      if (stat && !stat.isDirectory()) throw new Error(`安装目标必须是普通目录，不能是符号链接或目录联接：${destination}`);
      planned.set(key, destination);
      destinations.push({ skillName: skill.name, label, destination, willBackup: !!(stat || previous) });
    }
  }
  return { ...counts, source, destinations };
}

module.exports = { createInstallPlan };
