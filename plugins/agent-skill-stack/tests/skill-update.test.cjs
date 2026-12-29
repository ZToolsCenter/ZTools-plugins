'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createSkillUpdater, fingerprint } = require('../skill-update.cjs');
const { installFolderAsync } = require('../install.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'skill-update-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const make = async (relative, text = 'same') => {
    const target = path.join(root, relative);
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(path.join(target, 'SKILL.md'), text);
    return target;
  };
  const cloneDir = path.join(root, 'source');
  const skillRoot = await make('source/chosen');
  const localPath = await make('local/original-name');
  const skill = { id: 'one', name: 'Display Name', localPath, sourcePath: 'chosen' };
  const read = directory => fs.readFile(path.join(directory, 'SKILL.md'), 'utf8');
  const siblings = () => fs.readdir(path.dirname(localPath));
  const options = { getSkills: async () => [skill], readOnlyRoots: () => [], getSource: async () => ({ cloneDir }), cleanup: () => {} };
  return { root, make, skill, skillRoot, read, siblings, options };
}

test('single and batch never fetch or write a read-only target, even when the registry flag is absent', async t => {
  const { root, skill, options, siblings } = await fixture(t);
  const updater = createSkillUpdater({ ...options, readOnlyRoots: () => [path.join(root, 'local')],
    getSource: async () => assert.fail('unexpected download'), replace: async () => assert.fail('unexpected write') });
  await assert.rejects(updater.update(skill.id), { code: 'READ_ONLY' });
  const batch = await updater.batch([skill.id]);
  assert.deepEqual(batch.success, []);
  assert.deepEqual(batch.failed, []);
  assert.equal(batch.skipped[0].id, skill.id);
  assert.deepEqual(await siblings(), ['original-name']);
});

test('a changed metadata file alone is a no-op for single and batch and leaves disk untouched', async t => {
  const { skill, skillRoot, options, siblings } = await fixture(t);
  const meta = path.join(skill.localPath, 'metadata.json');
  await fs.writeFile(meta, 'local metadata');
  await fs.writeFile(path.join(skillRoot, 'metadata.json'), 'other metadata');
  const updater = createSkillUpdater({ ...options, replace: async () => assert.fail('unnecessary write') });
  assert.deepEqual(await updater.update(skill.id), { status: 'current' });
  assert.deepEqual(await updater.batch([skill.id]), { success: [], current: [skill.id], skipped: [], failed: [] });
  assert.equal(await fs.readFile(meta, 'utf8'), 'local metadata');
  assert.deepEqual(await siblings(), ['original-name']);
});

test('unchanged upstream baseline preserves local edits', async t => {
  const { skill, skillRoot, options, read } = await fixture(t);
  skill.contentHash = await fingerprint(skillRoot);
  await fs.writeFile(path.join(skill.localPath, 'SKILL.md'), 'my edits');
  const updater = createSkillUpdater({ ...options, replace: async () => assert.fail('unexpected write'), confirmLocalChanges: () => assert.fail('unexpected prompt') });
  assert.deepEqual(await updater.update(skill.id), { status: 'current' });
  assert.equal(await read(skill.localPath), 'my edits');
});

test('missing exact relative path does not switch to a same-named Skill', async t => {
  const { skill, make, options } = await fixture(t);
  skill.sourcePath = 'old/chosen';
  await make('source/another/chosen', 'not the same source');
  const updater = createSkillUpdater({ ...options, replace: async () => assert.fail('unexpected write') });
  await assert.rejects(updater.update(skill.id), /重新关联/);
  assert.match((await updater.batch([skill.id])).skipped[0].error, /重新关联/);
});

test('does not replace a target directory recreated while downloading', async t => {
  const { root, skill, make, options, read } = await fixture(t);
  const getSource = async () => {
    await fs.rename(skill.localPath, path.join(root, 'previous'));
    await make('local/original-name', 'new directory');
    return options.getSource();
  };
  const updater = createSkillUpdater({ ...options, getSource, replace: async () => assert.fail('unexpected write') });
  await assert.rejects(updater.update(skill.id), /已发生变化/);
  assert.equal(await read(skill.localPath), 'new directory');
  assert.equal(await read(path.join(root, 'previous')), 'same');
});

test('real file replacement keeps the original directory name and saves one backup', async t => {
  const { skill, skillRoot, options, read, siblings } = await fixture(t);
  skill.contentHash = await fingerprint(skill.localPath);
  await fs.writeFile(path.join(skillRoot, 'extra.txt'), 'new payload');
  const replace = ({ source, verify, verifyContents }) => installFolderAsync(source, path.dirname(skill.localPath), path.basename(skill.localPath), {
    updateOnly: true, beforeSwap: verify, beforeReplace: verifyContents, prepareStage: stage => fs.writeFile(path.join(stage, 'metadata.json'), 'new metadata')
  });
  const updater = createSkillUpdater({ ...options, replace, confirmLocalChanges: () => assert.fail('clean local version needs no confirmation') });
  const result = await updater.update(skill.id);
  assert.equal(result.status, 'updated');
  assert.equal(await fs.readFile(path.join(skill.localPath, 'extra.txt'), 'utf8'), 'new payload');
  assert.equal(await fs.readFile(path.join(skill.localPath, 'metadata.json'), 'utf8'), 'new metadata');
  const listing = await siblings();
  assert.equal(listing.length, 2);
  const backup = listing.find(name => name.startsWith('.skill-backup-original-name-'));
  assert.equal(result.backupPath, path.join(path.dirname(skill.localPath), backup));
  assert.equal(await read(path.join(path.dirname(skill.localPath), backup)), 'same');
  assert.deepEqual(await updater.update(skill.id), { status: 'current' });
  assert.deepEqual(await siblings(), listing);
});

test('diverged local content is kept by default and batch reports the conflict without prompting', async t => {
  const { skill, skillRoot, options, read, siblings } = await fixture(t);
  skill.contentHash = await fingerprint(skill.localPath);
  await fs.writeFile(path.join(skill.localPath, 'SKILL.md'), 'edited locally');
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), 'new upstream');
  let confirmations = 0;
  const updater = createSkillUpdater({ ...options, replace: () => assert.fail('must not replace'), confirmLocalChanges: details => {
    confirmations++;
    assert.deepEqual(details, { name: skill.name, originalPath: skill.localPath, actualPath: skill.localPath, redirected: false, hasBaseline: true });
    return false;
  } });
  assert.match((await updater.update(skill.id)).reason, /本地文件也有修改，已保留本地文件/);
  const events = [];
  const batch = await updater.batch([skill.id], event => events.push(event));
  assert.deepEqual(batch, { success: [], current: [], failed: [], skipped: [{ id: skill.id, name: skill.name, error: '本地文件也有修改。请单独检查更新，确认后再替换。' }] });
  assert.ok(events.some(event => event.text.includes('请单独检查更新')));
  assert.equal(confirmations, 1);
  assert.equal(await read(skill.localPath), 'edited locally');
  assert.deepEqual(await siblings(), ['original-name']);
});

test('a batch continues to update clean skills after skipping a conflict', async t => {
  const { skill, skillRoot, make, options, read } = await fixture(t);
  skill.contentHash = await fingerprint(skill.localPath);
  const clean = { id: 'clean', name: 'Clean skill', localPath: await make('other/clean'), sourcePath: 'chosen' };
  clean.contentHash = await fingerprint(clean.localPath);
  await fs.writeFile(path.join(skill.localPath, 'SKILL.md'), 'local changes');
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), 'upstream changes');
  const updater = createSkillUpdater({ ...options, getSkills: () => [skill, clean], confirmLocalChanges: () => assert.fail('no batch prompt'),
    replace: ({ source, targetPath, verify, verifyContents }) => installFolderAsync(source, path.dirname(targetPath), path.basename(targetPath), {
      updateOnly: true, beforeSwap: verify, beforeReplace: verifyContents
    }) });
  const result = await updater.batch([skill.id, clean.id]);
  assert.equal(result.skipped[0].id, skill.id);
  assert.deepEqual(result.success, [clean.id]);
  assert.deepEqual(result.failed, []);
  assert.equal(await read(skill.localPath), 'local changes');
  assert.equal(await read(clean.localPath), 'upstream changes');
});

test('a missing or invalid baseline requires explicit approval, unless local and upstream are identical', async t => {
  const { skill, skillRoot, options, read, siblings } = await fixture(t);
  skill.contentHash = 'not-a-baseline';
  const replace = ({ source, verify, verifyContents }) => installFolderAsync(source, path.dirname(skill.localPath), path.basename(skill.localPath), {
    updateOnly: true, beforeSwap: verify, beforeReplace: verifyContents
  });
  const withoutPrompt = createSkillUpdater({ ...options, replace: () => assert.fail('must not replace') });
  assert.deepEqual(await withoutPrompt.update(skill.id), { status: 'current' });
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), 'new upstream');
  assert.match((await withoutPrompt.update(skill.id)).reason, /没有已安装版本的校验记录/);
  assert.match((await withoutPrompt.batch([skill.id])).skipped[0].error, /没有已安装版本的校验记录/);
  assert.deepEqual(await siblings(), ['original-name']);
  const updater = createSkillUpdater({ ...options, replace, confirmLocalChanges: details => {
    assert.equal(details.hasBaseline, false);
    return true;
  } });
  const result = await updater.update(skill.id);
  assert.equal(result.status, 'updated');
  assert.equal(await read(result.backupPath), 'same');
  assert.equal(await read(skill.localPath), 'new upstream');
});

test('affirmative conflict approval backs up the actual modified files before replacing', async t => {
  const { skill, skillRoot, options, read, siblings } = await fixture(t);
  skill.contentHash = await fingerprint(skill.localPath);
  await fs.writeFile(path.join(skill.localPath, 'SKILL.md'), 'my changes');
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), 'upstream changes');
  const updater = createSkillUpdater({ ...options, confirmLocalChanges: () => true,
    replace: ({ source, verify, verifyContents }) => installFolderAsync(source, path.dirname(skill.localPath), path.basename(skill.localPath), {
      updateOnly: true, beforeSwap: verify, beforeReplace: verifyContents
    }) });
  const result = await updater.update(skill.id);
  assert.equal(result.status, 'updated');
  assert.equal(await read(skill.localPath), 'upstream changes');
  assert.equal(await read(result.backupPath), 'my changes');
  assert.equal((await siblings()).length, 2);
});

for (const editingTime of ['during the prompt', 'during staging of a previously clean update']) {
  test(`an edit ${editingTime} stops the swap without a backup or metadata write`, async t => {
    const { skill, skillRoot, options, read, siblings } = await fixture(t);
    const localFile = path.join(skill.localPath, 'SKILL.md');
    const edit = () => fs.writeFile(localFile, 'new local edits');
    const prompt = editingTime === 'during the prompt';
    skill.contentHash = await fingerprint(skill.localPath);
    if (prompt) await fs.writeFile(localFile, 'first local edits');
    await fs.writeFile(path.join(skillRoot, 'SKILL.md'), 'new upstream');
    const updater = createSkillUpdater({ ...options,
      confirmLocalChanges: async () => { assert.equal(prompt, true); await edit(); return true; },
      replace: ({ source, verify, verifyContents }) => installFolderAsync(source, path.dirname(skill.localPath), path.basename(skill.localPath), {
        updateOnly: true, beforeSwap: verify, beforeReplace: verifyContents,
        prepareStage: prompt ? undefined : edit,
        commit: () => assert.fail('must not write metadata')
      }) });
    const result = await updater.update(skill.id);
    assert.equal(result.status, 'skipped');
    assert.match(result.reason, /本地文件又发生了变化/);
    assert.equal(await read(skill.localPath), 'new local edits');
    assert.deepEqual(await siblings(), ['original-name']);
  });
}

test('registry commit failure after swap restores the original directory', async t => {
  const { skill, skillRoot, read, siblings } = await fixture(t);
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), 'changed');
  await assert.rejects(installFolderAsync(skillRoot, path.dirname(skill.localPath), path.basename(skill.localPath), {
    updateOnly: true, commit: () => { throw new Error('test registry error'); }
  }), /test registry error/);
  assert.equal(await read(skill.localPath), 'same');
  assert.deepEqual(await siblings(), ['original-name']);
});

test('a read-only resolved destination cannot be overridden by confirmation', async t => {
  const { root, make, skill, options } = await fixture(t);
  const alias = path.join(root, 'alias');
  const real = await make('read-only/chosen');
  await fs.symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
  skill.localPath = alias;
  const updater = createSkillUpdater({ ...options, readOnlyRoots: () => [path.dirname(real)],
    getSource: async () => assert.fail('unexpected download'), replace: async () => assert.fail('unexpected write'),
    confirmRedirect: () => assert.fail('unexpected prompt') });
  await assert.rejects(updater.update(skill.id), { code: 'READ_ONLY' });
  assert.equal((await updater.batch([skill.id])).skipped.length, 1);
});

test('parent junctions are detected and a new actual path must not inherit approval', async t => {
  const { root, make, skill, skillRoot, options, read } = await fixture(t);
  const alias = path.join(root, 'redirected-parent');
  const real = await make('first/child', 'original');
  const other = await make('second/child', 'unrelated');
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(path.dirname(real), alias, kind);
  skill.localPath = path.join(alias, 'child');
  skill.contentHash = await fingerprint(real);
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), 'changed');
  const updater = createSkillUpdater({ ...options, replace: async () => assert.fail('unexpected write'),
    confirmRedirect: async ({ actualPath }) => {
      assert.equal(actualPath, real);
      await fs.rename(alias, path.join(root, 'old-link'));
      await fs.symlink(path.dirname(other), alias, kind);
      return true;
    } });
  await assert.rejects(updater.update(skill.id), /已发生变化/);
  assert.equal(await read(real), 'original');
  assert.equal(await read(other), 'unrelated');
});
