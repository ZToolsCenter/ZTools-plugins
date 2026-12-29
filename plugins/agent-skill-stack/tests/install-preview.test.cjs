'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');
const { createDirectoryClient } = require('../github-directory.cjs');
const { createInstallPlan } = require('../install-preview.cjs');

test('live GitHub preview counts only selected tree entries without doing network or filesystem writes', async t => {
  const tempRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skillstack-preview-test-')));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  const commit = 'a'.repeat(40);
  const tree = 'b'.repeat(40);
  const one = 'items/one';
  const two = 'items/two';
  const bad = 'items/bad';
  const content = '例稿';
  const size = Buffer.byteLength(content);
  const sha = createHash('sha1').update(`blob ${size}\0${content}`).digest('hex');
  const file = filePath => ({ path: filePath, type: 'blob', mode: '100644', size, sha });
  const folder = folderPath => ({ path: folderPath, type: 'tree', mode: '040000', sha: 'c'.repeat(40) });
  const routes = new Map([
    ['/repos/org/repo', { private: false, default_branch: 'main' }],
    ['/repos/org/repo/git/ref/heads/main', { ref: 'refs/heads/main', object: { sha: commit, type: 'commit' } }],
    [`/repos/org/repo/git/commits/${commit}`, { sha: commit, tree: { sha: tree } }],
    [`/repos/org/repo/git/trees/${tree}?recursive=1`, { sha: tree, truncated: false,
      tree: [folder('items'), folder(one), folder(two), folder(bad), file(`${one}/SKILL.md`), file(`${one}/data.txt`),
        file(`${two}/SKILL.md`), file(`${bad}/SKILL.md`), { ...file(`${bad}/unsafe`), mode: '120000' }] }],
    [`/repos/org/repo/git/blobs/${sha}`, { sha, size, encoding: 'base64', content: Buffer.from(content).toString('base64') }]
  ]);
  const requested = [];
  const client = createDirectoryClient({ tempRoot, get(url, options, callback) {
    const endpoint = url.slice('https://api.github.com'.length);
    requested.push(endpoint);
    assert.ok(routes.has(endpoint), endpoint);
    const req = new EventEmitter();
    req.destroy = () => {};
    queueMicrotask(() => {
      const response = new PassThrough();
      response.statusCode = 200;
      response.headers = {};
      callback(response);
      response.end(JSON.stringify(routes.get(endpoint)));
    });
    return req;
  } });
  const catalog = await client.list('org/repo');
  const saved = { catalog, names: new Map([['One display name', one], ['two', two], ['bad', bad]]) };
  const preloadOptions = { directoryClient: client, saved, resolveTarget: id => ({ baseDir: path.join(tempRoot, id), label: id }) };
  const preview = { catalogId: 'saved', skills: [] }; // Use saved server-side metadata, not paths supplied by the renderer.
  const estimate = await createInstallPlan(preview, ['One display name'], ['fresh'], preloadOptions);
  assert.deepEqual(estimate, { skillCount: 1, fileCount: 2, totalBytes: size * 2, source: 'github-tree',
    destinations: [{ skillName: 'one', label: 'fresh', destination: path.join(tempRoot, 'fresh', 'one'), willBackup: false }] });
  assert.deepEqual(await createInstallPlan(preview, ['One display name', 'two'], [], preloadOptions),
    { skillCount: 2, fileCount: 3, totalBytes: size * 3, source: 'github-tree', destinations: [] });
  assert.deepEqual(await createInstallPlan(preview, ['One display name'], ['fresh'], preloadOptions), estimate);
  await assert.rejects(createInstallPlan(preview, ['bad'], ['fresh'], preloadOptions), { code: 'UNSAFE_GITHUB_PATH' });
  assert.equal(requested.length, 4, 'reading estimates uses only tree data already cached by list');
  assert.deepEqual(await fs.readdir(tempRoot), [], 'no staging or target creation');

  const staged = await client.prepare(catalog, [one]);
  assert.equal(requested.length, 5, 'download starts only when prepare is called and reuses identical blobs');
  assert.equal(await fs.readFile(path.join(staged.cloneDir, one, 'data.txt'), 'utf8'), content);
});

test('local plan preserves canonical paths and flags current and in-plan replacements', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skillstack-target-test-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const staged = path.join(root, 'stage');
  const one = path.join(staged, 'one');
  const existingName = process.platform === 'win32' ? 'One' : 'one';
  const actual = path.join(root, 'actual');
  const alias = path.join(root, 'alias');
  const destination = path.join(actual, existingName);
  await fs.mkdir(path.join(one, '.git'), { recursive: true });
  await fs.writeFile(path.join(one, 'SKILL.md'), 'text');
  await fs.writeFile(path.join(one, '.git', 'ignored'), 'ignored');
  await fs.mkdir(destination, { recursive: true });
  await fs.symlink(actual, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const preview = { cloneDir: staged, skills: [{ name: 'one', path: 'one' }] };
  const opts = { resolveTarget: id => ({ label: id, baseDir: path.join(root, id) }) };
  const plan = await createInstallPlan(preview, ['one'], ['alias', path.join('alias', 'missing'), path.join('actual', 'missing')], opts);
  assert.deepEqual(plan, { skillCount: 1, fileCount: 1, totalBytes: 4, source: 'staged', destinations: [
    { skillName: 'one', label: 'alias', destination, willBackup: true },
    { skillName: 'one', label: path.join('alias', 'missing'), destination: path.join(actual, 'missing', 'one'), willBackup: false },
    { skillName: 'one', label: path.join('actual', 'missing'), destination: path.join(actual, 'missing', 'one'), willBackup: true }
  ] });
  assert.deepEqual(await fs.readdir(actual), [existingName]);
  await fs.mkdir(path.join(root, 'bad'));
  await fs.writeFile(path.join(root, 'bad', 'one'), 'untouched');
  await assert.rejects(createInstallPlan(preview, ['one'], ['bad'], opts), /安装目标必须是普通目录/);
  assert.equal(await fs.readFile(path.join(root, 'bad', 'one'), 'utf8'), 'untouched');
});

test('confirmation lists final destinations, exact estimated bytes and per-target backup warnings', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'install-preview-ui.js'), 'utf8');
  const preview = { catalogId: 'id' };
  const names = ['one'];
  const targets = ['codex'];
  const destination = 'C:\\Users\\tester\\.codex\\skills\\one';
  const plan = { skillCount: 1, fileCount: 3, totalBytes: 119, source: 'github-tree',
    destinations: [{ skillName: 'one', label: 'Codex', destination, willBackup: true }] };
  let options;
  const window = {
    preloadAPI: { estimateInstallFromPreview(...args) { assert.deepEqual(args, [preview, names, targets]); return plan; } },
    skillStackFeedback: { confirmAction(input) { options = input; return Promise.resolve(false); } }
  };
  vm.runInNewContext(script, { window });
  const { confirm, summary } = window.skillStackInstallPreview;
  assert.match(summary(plan, 1), /1 个 Skill · 3 个文件 · 119 字节.*1 项将备份后覆盖/);
  assert.match(summary({ ...plan, totalBytes: 348160 }, 1), /约 340 KB/);
  assert.equal(await confirm(preview, names, targets), false);
  assert.match(options.message, /确认后才下载所选 Skill 的文件/);
  assert.match(options.message, /旧目录将保留/);
  assert.equal(options.details[1].label, 'one · Codex');
  assert.equal(options.details[1].value, `${destination}（备份后覆盖）`);
  assert.equal(options.danger, true);
});
