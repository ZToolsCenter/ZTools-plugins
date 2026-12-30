'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { inspectArchive } = require('../release.cjs');
const JSZip = require('../vendor/jszip.js');

async function archive(entries) {
  const zip = new JSZip();
  for (const [name, data, options] of entries) zip.file(name, data, options);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
}

async function isolate(t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'skillstack-release-archive-test-'));
  t.mock.method(os, 'tmpdir', () => scratch);
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  return scratch;
}

test('ZIP contents preview makes no files and exact chosen paths are staged without siblings', async t => {
  const scratch = await isolate(t);
  const bytes = await archive([
    ['wrapper/skills/ppt-master/SKILL.md', '---\nname: Slides\ndescription: Sample\n---\n'],
    ['wrapper/skills/ppt-master/data/examples.txt', 'keep this'],
    ['wrapper/skills/ppt-master2/SKILL.md', '# Unselected'],
    ['wrapper/node_modules/bundled/SKILL.md', '# Not a candidate'],
    ['wrapper/notes.txt', 'not selected']
  ]);
  const events = [];
  const preview = await inspectArchive(bytes, { onProgress: event => events.push(event) });
  assert.deepEqual(await fs.readdir(scratch), []);
  assert.deepEqual(preview.skills, [
    { name: 'Slides', description: 'Sample', path: 'skills/ppt-master' },
    { name: 'ppt-master2', description: '', path: 'skills/ppt-master2' }
  ]);
  assert.ok(events.length && events.every(event => event.stage === 'preview'));
  await assert.rejects(preview.extract(['../outside']), { code: 'SKILL_SOURCE_PATH_UNAVAILABLE' });
  assert.deepEqual(await fs.readdir(scratch), []);
  const extracted = [];
  const staged = await preview.extract(['skills/ppt-master'], { onProgress: event => extracted.push(event) });
  assert.deepEqual(await fs.readdir(staged.cloneDir), ['skills']);
  assert.deepEqual(await fs.readdir(path.join(staged.cloneDir, 'skills')), ['ppt-master']);
  assert.equal(await fs.readFile(path.join(staged.cloneDir, 'skills', 'ppt-master', 'data', 'examples.txt'), 'utf8'), 'keep this');
  assert.equal(extracted[0].current, 0);
  assert.equal(extracted.at(-1).current, 2);
  assert.ok(extracted.every(event => event.total === 2));
});

test('a root Skill retains its entire subtree', async t => {
  await isolate(t);
  const preview = await inspectArchive(await archive([['wrap/SKILL.md', '# root'], ['wrap/assets/help.txt', 'root dependency']]));
  assert.equal(preview.skills[0].path, '.');
  const staged = await preview.extract(['.']);
  assert.equal(await fs.readFile(path.join(staged.cloneDir, 'assets', 'help.txt'), 'utf8'), 'root dependency');
});

test('ZIP preview still refuses traversal or links outside the selected Skill before any writes', async t => {
  const scratch = await isolate(t);
  await assert.rejects(inspectArchive(await archive([['good/SKILL.md', '# Skill'], ['other/../elsewhere.txt', 'bad']])), { code: 'UNSAFE_ARCHIVE' });
  await assert.rejects(inspectArchive(await archive([['good/SKILL.md', '# Skill'], ['other/link', 'target', { unixPermissions: 0o120777 }]])), { code: 'UNSAFE_ARCHIVE' });
  assert.deepEqual(await fs.readdir(scratch), []);
});

test('cancelling a stalled entry stream pauses it instead of waiting for its end event', { timeout: 2000 }, async t => {
  const scratch = await isolate(t);
  const bytes = await archive([['SKILL.md', '# Skill']]);
  const entry = (await JSZip.loadAsync(bytes)).file('SKILL.md');
  const controller = new AbortController();
  const handlers = new Map();
  let paused = 0;
  t.mock.method(Object.getPrototypeOf(entry), 'internalStream', () => ({
    on(name, fn) { handlers.set(name, fn); },
    resume() { controller.abort(); },
    pause() { paused++; }
  }));
  await assert.rejects(inspectArchive(bytes, { signal: controller.signal }), { code: 'CANCELLED' });
  assert.equal(paused, 1);
  handlers.get('error')(new Error('late inflate error'));
  assert.equal(paused, 1);
  assert.deepEqual(await fs.readdir(scratch), []);
});

test('stages nested Unicode paths one directory at a time, even for concurrent siblings', async t => {
  await isolate(t);
  const skill = 'skills/ppt-master';
  const nested = 'templates/decks/中汽研';
  const preview = await inspectArchive(await archive([
    ['README.md', 'outside the selected Skill'],
    [`${skill}/SKILL.md`, '# Slides'],
    [`${skill}/${nested}/images/右上角 logo.png`, 'one'],
    [`${skill}/${nested}/images/大型 logo.png`, 'two'],
    [`${skill}/${nested}/templates/01_cover.svg`, 'three']
  ]));
  const mkdir = fs.mkdir;
  const seen = new Set();
  t.mock.method(fs, 'mkdir', async (dir, options) => {
    assert.notEqual(options?.recursive, true);
    assert.ok(!seen.has(dir), `duplicate mkdir: ${dir}`);
    seen.add(dir);
    return mkdir(dir, options);
  });
  const staged = await preview.extract([skill]);
  const dest = path.join(staged.cloneDir, skill, nested);
  assert.ok(seen.has(path.join(dest, 'images')));
  assert.ok(seen.has(path.join(dest, 'templates')));
  assert.equal(await fs.readFile(path.join(dest, 'images', '右上角 logo.png'), 'utf8'), 'one');
  assert.equal(await fs.readFile(path.join(dest, 'images', '大型 logo.png'), 'utf8'), 'two');
  assert.equal(await fs.readFile(path.join(dest, 'templates', '01_cover.svg'), 'utf8'), 'three');
});

test('cancelling during parallel writes waits for writers and cleans the temporary tree', async t => {
  const scratch = await isolate(t);
  const preview = await inspectArchive(await archive([['skill/SKILL.md', '# Skill'],
    ...Array.from({ length: 20 }, (_, i) => [`skill/support/${i}.txt`, String(i)])]));
  const controller = new AbortController();
  const writeFile = fs.writeFile;
  const requests = [];
  let inflight = 0;
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const timer = setTimeout(release, 1000);
  t.after(() => clearTimeout(timer));
  const writes = t.mock.method(fs, 'writeFile', async (...args) => {
    requests.push(args[0]);
    inflight++;
    if (requests.length === 2) { controller.abort(); release(); }
    try { await barrier; return await writeFile(...args); }
    finally { inflight--; }
  });
  await assert.rejects(preview.extract(['.'], { signal: controller.signal }), { code: 'CANCELLED' });
  assert.equal(inflight, 0);
  assert.ok(writes.mock.callCount() >= 2 && writes.mock.callCount() <= 4);
  assert.deepEqual(await fs.readdir(scratch), []);
});
