'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { createBackupRetention } = require('../backup-retention.cjs');
const { installFolderAsync } = require('../install.cjs');
const { fingerprint } = require('../skill-update.cjs');
const { createSkillRecovery } = require('../skill-recovery.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'skillstack-retention-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const base = path.join(root, 'skills');
  const localPath = path.join(base, 'demo');
  const source = path.join(root, 'source');
  const bin = path.join(root, 'bin');
  const marker = file => file + '.skillstack.json';
  const make = async (dir, text) => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'SKILL.md'), text);
    return dir;
  };
  const read = dir => fs.readFile(path.join(dir, 'SKILL.md'), 'utf8');
  const missing = file => assert.rejects(fs.lstat(file), { code: 'ENOENT' });
  await make(localPath, 'original');
  await fs.mkdir(bin);
  const legacy = await make(path.join(base, `.skill-backup-demo-${randomUUID()}`), 'legacy');
  const independent = await make(path.join(base, `.skill-backup-other-${randomUUID()}`), 'different skill');
  const undo = await make(path.join(base, `.skill-undo-${randomUUID()}`), 'before undo');
  let tick = 0;
  const moved = [];
  let mode = 'trash';
  const rotation = createBackupRetention({ now: () => ++tick, getTrashItem: () => mode === 'none' ? null : async file => {
    if (mode === 'error') throw new Error('Recycle denied');
    moved.push(file);
    await fs.rename(file, path.join(bin, path.basename(file)));
  } });
  async function replace(content, options = {}) {
    const baseline = options.unknown ? null : await fingerprint(localPath);
    if (options.edit) await make(localPath, options.edit);
    if (options.git) await make(path.join(localPath, '.git'), 'git data');
    await make(source, content);
    let committed = false;
    const installed = await installFolderAsync(source, base, 'demo', { updateOnly: true, commit: () => {
      if (options.fail) throw new Error('registry failed');
      committed = true;
    } });
    assert.equal(committed, true);
    return { ...installed, rotation: await rotation.recordAndTrim(installed, baseline) };
  }
  return { base, localPath, bin, legacy, independent, undo, marker, make, read, missing, replace, moved, setMode: value => { mode = value; } };
}

test('rotates only excess verified ordinary backups and keeps edited, unknown, legacy and unrelated backups', async t => {
  const { localPath, bin, legacy, independent, undo, marker, make, read, missing, replace, moved } = await fixture(t);
  const one = await replace('v1');
  assert.equal(one.rotation.kind, 'ordinary');
  const edited = await replace('v2', { edit: 'my local work' });
  assert.equal(edited.rotation.kind, 'local');
  const unknown = await replace('v3', { unknown: true });
  assert.equal(unknown.rotation.kind, 'unknown');
  const git = await replace('v4', { git: true });
  assert.equal(git.rotation.kind, 'unknown');
  const changed = await replace('v5');
  await make(changed.backupPath, 'edited after backup');
  const latestOne = await replace('v6');
  const latestTwo = await replace('v7');
  assert.equal(latestTwo.rotation.recycled, 1);
  assert.deepEqual(moved, [one.backupPath]);
  await missing(marker(one.backupPath));
  assert.equal(await read(path.join(bin, path.basename(one.backupPath))), 'original');
  assert.equal(await read(localPath), 'v7');
  assert.equal(await read(latestTwo.backupPath), 'v6');
  assert.equal(await read(latestOne.backupPath), 'v5');
  assert.equal(await read(changed.backupPath), 'edited after backup');
  assert.equal(await read(edited.backupPath), 'my local work');
  assert.equal(await read(unknown.backupPath), 'v2');
  assert.equal(await read(git.backupPath), 'v3');
  assert.equal(await read(legacy), 'legacy');
  assert.equal(await read(independent), 'different skill');
  assert.equal(await read(undo), 'before undo');
});

test('failed registry commits, unavailable trash and failed recycle never permanently delete a backup', async t => {
  const { base, localPath, marker, read, replace, moved, setMode } = await fixture(t);
  const one = await replace('v1');
  await replace('v2');
  const before = await fs.readdir(base);
  await assert.rejects(replace('not committed', { fail: true }), /registry failed/);
  assert.equal(await read(localPath), 'v2');
  assert.deepEqual(await fs.readdir(base), before);
  assert.deepEqual(moved, []);
  setMode('none');
  const three = await replace('v3');
  assert.match(three.rotation.warning, /不支持系统回收站/);
  setMode('error');
  const four = await replace('v4');
  assert.match(four.rotation.warning, /未移入回收站/);
  assert.deepEqual(moved, []);
  assert.equal(await read(one.backupPath), 'original');
  assert.equal(await read(localPath), 'v4');
  assert.equal(JSON.parse(await fs.readFile(marker(one.backupPath), 'utf8')).kind, 'ordinary');
});

test('restoring a managed backup consumes only its marker and preserves current files independently', async t => {
  const { localPath, marker, read, missing, replace } = await fixture(t);
  const latest = await replace('v1');
  const skill = { id: 'demo', localPath };
  let registry = [skill];
  const recovery = createSkillRecovery({ getSkills: async () => [skill], readOnlyRoots: () => [], readRegistry: () => registry,
    writeRegistry: value => { registry = value; } });
  assert.equal((await recovery.getUndoInfo('demo')).backupPath, latest.backupPath);
  const restored = await recovery.undo('demo');
  assert.equal(await read(localPath), 'original');
  assert.equal(await read(restored.preservedPath), 'v1');
  await missing(marker(latest.backupPath));
});
