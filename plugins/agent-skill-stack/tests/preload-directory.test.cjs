'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { createHash } = require('node:crypto');
const { test } = require('node:test');

test('GitHub preview offers Releases first, then downloads only confirmed Skill directories', async t => {
  const home = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'skillstack-directory-test-'));
  const originalHome = process.env.USERPROFILE;
  const originalWindow = global.window;
  const preload = require.resolve('../preload.js');
  const originalModule = require.cache[preload];
  t.after(async () => {
    if (originalHome === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalHome;
    if (originalWindow === undefined) delete global.window;
    else global.window = originalWindow;
    if (originalModule) require.cache[preload] = originalModule;
    else delete require.cache[preload];
    await fs.rm(home, { recursive: true, force: true });
  });
  process.env.USERPROFILE = home;
  global.window = new EventTarget();
  const repo = 'https://github.com/owner/repo';
  const gitSource = { gitUrl: `${repo}.git`, ref: 'main', kind: 'branch' };
  const items = [ { name: 'repo', path: '.', description: '' }, { name: 'one', path: 'skills/one', description: '' }, { name: 'two', path: 'skills/two', description: '' } ];
  const log = [];
  const recycled = [];
  const originalLoad = Module._load;
  let expectedCommittedHash;
  const recycleBin = path.join(home, 'mock-recycle-bin');
  await fs.mkdir(recycleBin);
  t.mock.method(Module, '_load', function (request, ...args) {
    if (request !== 'electron') return originalLoad.call(this, request, ...args);
    return { shell: { async trashItem(file) {
      const [entry] = JSON.parse(await fs.readFile(path.join(home, '.ai-skills-manager', 'registry.json'), 'utf8'));
      assert.equal(entry.contentHash, expectedCommittedHash);
      await fs.rename(file, path.join(recycleBin, path.basename(file)));
      recycled.push(file);
    } } };
  });
  let upstream = 'first';
  const identify = () => {
    const size = Buffer.byteLength(upstream);
    const sha = createHash('sha1').update(`blob ${size}\0${upstream}`).digest('hex');
    return { key: createHash('sha256').update(upstream).digest('hex'), manifest: [['SKILL.md', 'blob', size, sha]] };
  };
  let directoryUnavailable = false;
  let exceedsQuota = false;
  t.mock.method(require('../release.cjs'), 'createReleaseClient', () => ({
    async list(url) { log.push(['releases', url]); return { repo: 'owner/repo', releases: [{ tag: 'v1.0.0', assets: [{ id: 42, name: 'one.zip', size: 1024 }] }] }; },
    async prepare(url, selection) { log.push(['release-download', url, selection]); return { skills: [] }; }
  }));
  t.mock.method(require('../download.cjs'), 'createDownloader', () => ({ clone() { assert.fail('Never clone the whole repository implicitly'); } }));
  t.mock.method(require('../github-directory.cjs'), 'createDirectoryClient', () => ({
    identify,
    estimate(catalog, selected) {
      assert.deepEqual(selected, ['skills/one']);
      return { skillCount: 1, fileCount: 1, totalBytes: Buffer.byteLength(upstream) };
    },
    async list(url, { signal, locked, skillPath } = {}) {
      assert.equal(signal.aborted, false);
      log.push(['list', url, locked?.ref, skillPath]);
      if (directoryUnavailable) throw Object.assign(new Error('GitHub 请求已达限额'), { code: 'GITHUB_RATE_LIMIT' });
      return { gitUrl: gitSource.gitUrl, gitSource, skills: skillPath ? items.filter(item => item.path === skillPath) : items };
    },
    async prepare(catalog, selected, progress, { signal }) {
      assert.equal(signal.aborted, false);
      log.push(['prepare', ...selected]);
      if (exceedsQuota) throw Object.assign(new Error('超过公开 API 额度。'), { code: 'DIRECTORY_DOWNLOAD_LIMIT' });
      const tempDir = await fs.mkdtemp(path.join(home, 'download-'));
      const cloneDir = path.join(tempDir, 'repo');
      const skills = catalog.skills.filter(item => selected.includes(item.path));
      for (const skill of skills) {
        const destination = path.join(cloneDir, ...skill.path.split('/'));
        await fs.mkdir(destination, { recursive: true });
        await fs.writeFile(path.join(destination, 'SKILL.md'), upstream);
      }
      return { tempDir, cloneDir, skills, gitSource, gitUrl: gitSource.gitUrl, directoryKeys: new Map(selected.map(item => [item, identify()])) };
    }
  }));
  delete require.cache[preload];
  require(preload);
  const api = window.preloadAPI;
  function preview(choice) {
    window.addEventListener('skill-release-choice', event => {
      assert.equal(event.detail.canBrowse, true);
      assert.equal(event.detail.releases[0].assets[0].name, 'one.zip');
      api.resolveReleaseChoice(choice);
    }, { once: true });
    return api.previewSkills(repo);
  }

  await preview({ type: 'release', assetId: 42 });
  assert.deepEqual(log.splice(0), [['releases', repo], ['release-download', repo, 42]]);
  await assert.rejects(preview({ type: 'release', assetId: 99 }), /下载方式已失效/);
  assert.deepEqual(log.splice(0), [['releases', repo]]);
  await assert.rejects(preview({ type: 'cancel' }), { code: 'CANCELLED' });
  assert.deepEqual(log.splice(0), [['releases', repo]]);
  directoryUnavailable = true;
  await assert.rejects(preview({ type: 'directories' }), { code: 'GITHUB_RATE_LIMIT' });
  assert.deepEqual(log.splice(0), [['releases', repo], ['list', repo, undefined, undefined]]);
  directoryUnavailable = false;

  const discarded = await preview({ type: 'directories' });
  assert.deepEqual(discarded.skills.map(item => item.name), ['one', 'two']);
  assert.equal(discarded.tempDir, undefined);
  assert.deepEqual(log.splice(0), [['releases', repo], ['list', repo, undefined, undefined]]);
  api.discardDirectoryCatalog(discarded.catalogId);
  await assert.rejects(api.installFromPreview(discarded, ['one'], ['codex'], repo), /目录预览已失效/);
  assert.deepEqual(log, []);

  const chosen = await preview({ type: 'directories' });
  const plan = await api.estimateInstallFromPreview(chosen, ['one'], ['codex']);
  const installRoot = path.join(home, '.codex', 'skills');
  assert.equal(plan.totalBytes, 5);
  assert.equal(plan.destinations[0].destination, path.join(installRoot, 'one'));
  assert.equal(plan.destinations[0].willBackup, false);
  await assert.rejects(fs.lstat(installRoot), { code: 'ENOENT' });
  await fs.mkdir(path.join(installRoot, 'one'), { recursive: true });
  await fs.writeFile(path.join(installRoot, 'one', 'SKILL.md'), 'occupied after confirmation');
  await assert.rejects(api.installConfirmedPreview(chosen, ['one'], ['codex'], repo, plan), /安装目标或备份状态已变化/);
  assert.equal(await fs.readFile(path.join(installRoot, 'one', 'SKILL.md'), 'utf8'), 'occupied after confirmation');
  assert.deepEqual(log, [['releases', repo], ['list', repo, undefined, undefined]]);
  await fs.rm(path.join(installRoot, 'one'), { recursive: true });
  await api.installConfirmedPreview(chosen, ['one'], ['codex'], repo, plan);
  assert.deepEqual(log.splice(0), [['releases', repo], ['list', repo, undefined, undefined], ['prepare', 'skills/one']]);
  assert.deepEqual(await fs.readdir(installRoot), ['one']);
  const [skill] = await api.getSkillsList();
  assert.equal(skill.gitSource.downloadMode, 'directory');
  assert.equal(skill.gitSource.directoryKey, identify().key);
  const metadata = path.join(installRoot, 'one', 'SKILL.md');
  assert.equal(await fs.readFile(metadata, 'utf8'), 'first');
  const release = await api.updateSkill(skill.id);
  assert.equal(release.status, 'release-choice');
  assert.equal(release.catalog.releases[0].assets[0].id, 42);
  assert.deepEqual(log.splice(0), [['releases', repo]]);
  const updateWithGit = () => api.updateSkill(skill.id, undefined, { useGit: true });
  assert.deepEqual(await updateWithGit(), { status: 'current' });
  assert.deepEqual(log.splice(0), [['list', gitSource.gitUrl, 'main', 'skills/one']]);
  upstream = 'second';
  exceedsQuota = true;
  const prompts = [];
  window.skillStackFeedback = { confirmAction: async details => { prompts.push(details); return false; } };
  assert.equal((await updateWithGit()).status, 'skipped');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].confirmLabel, '用 Git 下载整仓');
  assert.equal(await fs.readFile(metadata, 'utf8'), 'first');
  assert.deepEqual(await fs.readdir(installRoot), ['one']);
  assert.deepEqual(log.splice(0), [['list', gitSource.gitUrl, 'main', 'skills/one'], ['prepare', 'skills/one']]);
  exceedsQuota = false;
  const firstBackup = await updateWithGit();
  assert.equal(firstBackup.status, 'updated');
  assert.deepEqual(log, [['list', gitSource.gitUrl, 'main', 'skills/one'], ['prepare', 'skills/one']]);
  assert.equal(await fs.readFile(metadata, 'utf8'), 'second');
  upstream = 'third';
  const secondBackup = await updateWithGit();
  assert.equal(secondBackup.status, 'updated');
  assert.deepEqual(recycled, []);
  upstream = 'fourth';
  const { fingerprint } = require('../skill-update.cjs');
  const known = path.join(home, 'known');
  await fs.mkdir(known);
  await fs.writeFile(path.join(known, 'SKILL.md'), upstream);
  expectedCommittedHash = await fingerprint(known);
  const thirdBackup = await updateWithGit();
  assert.equal(thirdBackup.status, 'updated');
  assert.deepEqual(recycled, [firstBackup.backupPath]);
  assert.equal(await fs.readFile(path.join(recycleBin, path.basename(firstBackup.backupPath), 'SKILL.md'), 'utf8'), 'first');
  assert.equal(await fs.readFile(path.join(secondBackup.backupPath, 'SKILL.md'), 'utf8'), 'second');
  assert.equal(await fs.readFile(path.join(thirdBackup.backupPath, 'SKILL.md'), 'utf8'), 'third');
});
