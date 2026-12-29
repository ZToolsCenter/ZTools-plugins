'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const JSZip = require('../vendor/jszip.js');
const { fingerprint } = require('../skill-update.cjs');

test('Release update lists metadata, previews one verified ZIP, and only changes the confirmed Skill', async t => {
  const home = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'skillstack-release-update-'));
  const modulePath = require.resolve('../preload.js');
  const previous = { home: process.env.USERPROFILE, window: global.window, module: require.cache[modulePath] };
  process.env.USERPROFILE = home;
  global.window = new EventTarget();
  t.after(async () => {
    if (previous.home === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previous.home;
    if (previous.window === undefined) delete global.window; else global.window = previous.window;
    if (previous.module) require.cache[modulePath] = previous.module; else delete require.cache[modulePath];
    await fs.rm(home, { recursive: true, force: true });
  });
  const repo = 'https://github.com/org/repo';
  const local = path.join(home, '.codex', 'skills', 'local-name');
  const file = path.join(local, 'SKILL.md');
  const registry = path.join(home, '.ai-skills-manager', 'registry.json');
  await fs.mkdir(local, { recursive: true });
  await fs.mkdir(path.dirname(registry), { recursive: true });
  await fs.writeFile(file, '# Installed');
  const record = { id: 'installed-skill', name: 'Installed Skill', localPath: local, sourceUrl: repo, sourcePath: 'old-skill',
    release: { kind: 'asset', repo: 'org/repo', tag: 'v1.0.0', assetId: 1, assetName: 'skill-v1.0.0.zip' }, contentHash: await fingerprint(local) };
  const readRegistry = async () => JSON.parse(await fs.readFile(registry, 'utf8'));
  await fs.writeFile(registry, JSON.stringify([record]));

  async function build(id, tag, entries) {
    const zip = new JSZip();
    Object.entries(entries).forEach(([name, content]) => zip.file(name, content));
    const data = await zip.generateAsync({ type: 'nodebuffer' });
    const name = `skill-${tag}.zip`;
    const url = `${repo}/releases/download/${tag}/${name}`;
    const release = { tag_name: tag, name: tag, assets: [{ id, name, size: data.length, browser_download_url: url,
      digest: 'sha256:' + createHash('sha256').update(data).digest('hex') }] };
    return { data, url, release };
  }
  const changed = await build(3, 'v1.2.0', { 'renamed/SKILL.md': '# Updated', 'second/SKILL.md': '# Wrong skill' });
  const identical = await build(2, 'v1.1.0', { 'SKILL.md': '# Installed' });
  const requests = [], downloads = [], stages = [];
  let failing = false;
  const releaseModule = require('../release.cjs');
  const actualClient = releaseModule.createReleaseClient;
  t.mock.method(releaseModule, 'createReleaseClient', () => {
    const client = actualClient({
      async requestJSON(url) { requests.push(url); return [changed.release, identical.release]; },
      async download(url) {
        downloads.push(url);
        if (failing) throw Object.assign(new Error('Timed out'), { code: 'NETWORK_TIMEOUT' });
        return [changed, identical].find(entry => entry.url === url).data;
      }
    });
    return { ...client, async prepare(...args) { const result = await client.prepare(...args); stages.push(result.tempDir); return result; } };
  });
  t.mock.method(require('../github-directory.cjs'), 'createDirectoryClient', () => ({ list() { assert.fail('No directory scan in Release flow'); } }));
  t.mock.method(require('../download.cjs'), 'createDownloader', () => ({ clone() { assert.fail('No clone in Release flow'); } }));
  delete require.cache[modulePath];
  require(modulePath);
  const api = window.preloadAPI;
  const prompts = [];
  let approve = false;
  window.skillStackFeedback = { async confirmAction(details) { prompts.push(details); return approve; } };

  const result = await api.updateSkill(record.id);
  assert.equal(result.status, 'release-choice');
  assert.equal(result.allowGit, false);
  assert.deepEqual(result.catalog.releases.map(r => [r.tag, r.assets[0].name]), [['v1.2.0', 'skill-v1.2.0.zip'], ['v1.1.0', 'skill-v1.1.0.zip']]);
  assert.deepEqual(await api.listSkillReleaseOptions(`${repo}/releases/tag/v1.2.0`), result.catalog);
  const batch = await api.batchUpdateSkills([record.id]);
  assert.equal(batch.skipped[0].id, record.id);
  assert.equal(requests.length, 2);
  assert.deepEqual(downloads, []);

  failing = true;
  await assert.rejects(api.previewSkillRelease(local, 'org/repo', 3), { code: 'NETWORK_TIMEOUT' });
  assert.deepEqual(downloads, [changed.url]);
  assert.deepEqual(stages, []);
  assert.deepEqual(await readRegistry(), [record]);
  failing = false;

  const preview = () => api.previewSkillRelease(local, 'org/repo', 3);
  const assertClean = async () => assert.rejects(fs.stat(stages.at(-1)), { code: 'ENOENT' });
  const first = await preview();
  assert.deepEqual(first.skills.map(s => s.path), ['renamed', 'second']);
  assert.equal(await fs.readFile(file, 'utf8'), '# Installed');
  assert.equal(prompts.length, 0);
  await assert.rejects(api.applySkillRelease(first.token, '../not-selected'), /已下载的 ZIP/);
  await assertClean();
  const cancelled = await preview();
  await api.cancelSkillRelease(cancelled.token);
  await assert.rejects(api.applySkillRelease(cancelled.token, 'renamed'), /预览已失效/);
  await assertClean();
  const declined = await preview();
  assert.equal((await api.applySkillRelease(declined.token, 'renamed')).status, 'skipped');
  await assertClean();
  assert.equal(prompts[0].details.find(row => row.label === '实际目录').value, await fs.realpath(local));
  assert.deepEqual(await readRegistry(), [record]);

  const stale = await preview();
  await fs.writeFile(registry, JSON.stringify([{ ...record, sourcePath: 'changed-elsewhere' }]));
  await assert.rejects(api.applySkillRelease(stale.token, 'renamed'), /来源已变化/);
  await assertClean();
  await fs.writeFile(registry, JSON.stringify([record]));
  approve = true;
  const same = await api.previewSkillRelease(local, repo, 2);
  const before = await fs.stat(file);
  assert.deepEqual(await api.applySkillRelease(same.token, '.'), { status: 'current', sourceSaved: true });
  await assertClean();
  assert.equal((await fs.stat(file)).mtimeMs, before.mtimeMs);
  assert.deepEqual(await fs.readdir(path.dirname(local)), ['local-name']);
  assert.equal((await readRegistry())[0].release.assetName, 'skill-v1.1.0.zip');

  await fs.writeFile(file, '# Local edit');
  const old = await api.previewSkillRelease(local, repo, 2);
  assert.deepEqual(await api.applySkillRelease(old.token, '.'), { status: 'current' });
  assert.equal(await fs.readFile(file, 'utf8'), '# Local edit');
  const staged = await preview();
  const racePrompt = window.skillStackFeedback.confirmAction;
  window.skillStackFeedback.confirmAction = async () => { await fs.writeFile(file, '# Edit during confirmation'); return true; };
  assert.equal((await api.applySkillRelease(staged.token, 'renamed')).status, 'skipped');
  await assertClean();
  assert.equal(await fs.readFile(file, 'utf8'), '# Edit during confirmation');
  assert.deepEqual(await fs.readdir(path.dirname(local)), ['local-name']);
  window.skillStackFeedback.confirmAction = racePrompt;
  const accepted = await preview();
  const updated = await api.applySkillRelease(accepted.token, 'renamed');
  assert.equal(updated.status, 'updated');
  assert.match(prompts.at(-1).message, /检测到本地修改/);
  assert.equal(await fs.readFile(file, 'utf8'), '# Updated');
  assert.equal(await fs.readFile(path.join(updated.backupPath, 'SKILL.md'), 'utf8'), '# Edit during confirmation');
  assert.equal(JSON.parse(await fs.readFile(updated.backupPath + '.skillstack.json', 'utf8')).kind, 'local');
  assert.equal((await readRegistry())[0].sourcePath, 'renamed');
  assert.equal((await readRegistry())[0].release.assetName, 'skill-v1.2.0.zip');
  await assertClean();
});
