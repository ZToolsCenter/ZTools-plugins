'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { createSkillRecovery } = require('../skill-recovery.cjs');
const { installFolderAsync } = require('../install.cjs');

async function fixture(t, { registered = true } = {}) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'skill-recovery-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const make = async (relative, text, metadata) => {
    const target = path.join(root, relative);
    await fs.mkdir(target, { recursive: true });
    if (text !== undefined) await fs.writeFile(path.join(target, 'SKILL.md'), text);
    if (metadata !== undefined) await fs.writeFile(path.join(target, 'metadata.json'), JSON.stringify(metadata));
    return target;
  };
  const localPath = await make('local/exact-name', 'current');
  const skill = { id: 'test-skill', name: 'Current Display Name', localPath, agent: 'codex', gitSource: { ref: 'new' }, release: { tag: 'v2' }, contentHash: 'v2' };
  let registry = registered ? [{ ...skill }] : [];
  let invalidations = 0;
  const settings = { getSkills: async () => [skill], readOnlyRoots: () => [], readRegistry: () => registry,
    writeRegistry: next => { registry = next; }, invalidate: () => { invalidations++; } };
  const read = filename => fs.readFile(path.join(filename, 'SKILL.md'), 'utf8');
  const backup = (text, metadata) => make(`local/.skill-backup-exact-name-${randomUUID()}`, text, metadata);
  return { root, make, skill, localPath, read, backup, settings, registry: () => registry, invalidations: () => invalidations };
}

test('uses the real installer backup, preserves current, and restores version metadata and registry identity', async t => {
  const { localPath, make, skill, settings, read, registry, invalidations } = await fixture(t);
  const old = { name: 'Old Name', description: 'old description', release: { tag: 'v1' }, git_source: null,
    source_url: 'https://github.com/example/repo', source_path: 'skills/original', content_hash: 'v1',
    installed_at: '2025-01-01T00:00:00.000Z', local_import: null };
  await fs.writeFile(path.join(localPath, 'SKILL.md'), 'old');
  await fs.writeFile(path.join(localPath, 'metadata.json'), JSON.stringify(old));
  const source = await make('source', 'updated');
  const { backupPath } = await installFolderAsync(source, path.dirname(localPath), path.basename(localPath), { updateOnly: true,
    prepareStage: stage => fs.writeFile(path.join(stage, 'metadata.json'), JSON.stringify({ release: { tag: 'v2' } })) });
  await make(`local/.skill-backup-exact-name-elsewhere-${randomUUID()}`, 'unrelated');
  const recovery = createSkillRecovery({ ...settings, confirmUndo: options => {
    assert.equal(options.backupPath, backupPath);
    assert.equal(options.targetPath, localPath);
    return true;
  } });
  assert.equal((await recovery.getUndoInfo(skill.id)).backupPath, backupPath);
  const restored = await recovery.undo(skill.id);
  assert.equal(restored.status, 'restored');
  assert.equal(restored.targetPath, localPath);
  assert.match(path.basename(restored.preservedPath), /^\.skill-undo-/);
  assert.equal(await read(localPath), 'old');
  assert.equal(await read(restored.preservedPath), 'updated');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(localPath, 'metadata.json'), 'utf8')), old);
  assert.deepEqual(registry()[0], { ...skill, name: old.name, description: old.description, release: old.release, gitSource: null,
    sourceUrl: old.source_url, sourcePath: old.source_path, contentHash: old.content_hash, localImport: null, associationPending: false,
    installedAt: old.installed_at, updatedAt: (await fs.stat(path.join(localPath, 'SKILL.md'))).mtime.toISOString() });
  assert.equal(await recovery.getUndoInfo(skill.id), null);
  assert.equal(invalidations(), 1);
});

test('latest backups are consumed in order; old backups without metadata clear current version provenance', async t => {
  const { localPath, backup, skill, settings, read, registry } = await fixture(t);
  const older = await backup('oldest');
  // Backup generation uses ctime; ensure the directory creations differ on this filesystem.
  await new Promise(resolve => setTimeout(resolve, 25));
  const newer = await backup('previous', { git_source: { ref: 'old' }, content_hash: 'old' });
  const recovery = createSkillRecovery({ ...settings, describe: async target => `description of ${await read(target)}` });
  assert.equal((await recovery.getUndoInfo(skill.id)).backupPath, newer);
  await recovery.undo(skill.id);
  assert.equal(await read(localPath), 'previous');
  assert.equal((await recovery.getUndoInfo(skill.id)).backupPath, older);
  await recovery.undo(skill.id);
  assert.equal(await read(localPath), 'oldest');
  assert.equal(await recovery.getUndoInfo(skill.id), null);
  assert.equal(registry()[0].name, 'exact-name');
  assert.equal(registry()[0].description, 'description of oldest');
  assert.equal(registry()[0].sourceUrl, '未注册');
  for (const key of ['release', 'gitSource', 'contentHash', 'sourcePath']) assert.equal(registry()[0][key], null);
});

test('failed registry write during undo restores both original directory names and leaves the record intact', async t => {
  const { localPath, backup, skill, settings, read, registry } = await fixture(t);
  const backupPath = await backup('old');
  const recovery = createSkillRecovery({ ...settings, writeRegistry: () => { throw new Error('test registry failure'); } });
  await assert.rejects(recovery.undo(skill.id), { code: 'SKILL_UNDO_FAILED' });
  assert.equal(await read(localPath), 'current');
  assert.equal(await read(backupPath), 'old');
  assert.equal(registry()[0].contentHash, 'v2');
  assert.equal((await fs.readdir(path.dirname(localPath))).length, 2);
});

test('explicitly removed source requires separate rollback approval with both source labels', async t => {
  const { localPath, backup, skill, settings, read, registry } = await fixture(t);
  const gitSource = { gitUrl: 'https://github.com/example/repo.git', ref: 'main', kind: 'branch' };
  await backup('old', { source_url: 'https://github.com/example/repo', source_path: '.', git_source: gitSource });
  const metadata = path.join(localPath, 'metadata.json');
  await fs.writeFile(metadata, JSON.stringify({ type: 'local', source_url: '未注册', source_path: null, git_source: null, release: null }));
  const noPrompt = createSkillRecovery(settings);
  assert.equal(await noPrompt.getUndoInfo(skill.id), null);
  assert.deepEqual(await noPrompt.undo(skill.id), { status: 'cancelled' });
  assert.equal(await read(localPath), 'current');
  const confirmed = createSkillRecovery({ ...settings, confirmUndo: info => {
    assert.equal(info.changesSource, true);
    assert.equal(info.explicitlyChangedSource, true);
    assert.equal(info.currentSource, '未注册');
    assert.equal(info.backupSource, 'https://github.com/example/repo (main)');
    return true;
  } });
  assert.equal((await confirmed.undo(skill.id)).status, 'restored');
  assert.deepEqual(registry()[0].gitSource, gitSource);
});

test('undo rejects source metadata edits between the confirmation and swap', async t => {
  const { localPath, backup, skill, settings, read } = await fixture(t);
  await backup('old');
  const recovery = createSkillRecovery({ ...settings, confirmUndo: async () => {
    await fs.writeFile(path.join(localPath, 'metadata.json'), JSON.stringify({ type: 'local', source_url: '未注册' }));
    return true;
  } });
  await assert.rejects(recovery.undo(skill.id), { code: 'RECOVERY_TARGET_CHANGED' });
  assert.equal(await read(localPath), 'current');
});

test('undo rejects lookalike backup prefixes, junctions, malformed metadata, and changes after confirmation', async t => {
  const { root, localPath, make, backup, skill, settings, read } = await fixture(t);
  const unrelated = await make('other', 'some other skill');
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(unrelated, path.join(path.dirname(localPath), `.skill-backup-exact-name-${randomUUID()}`), kind);
  await make(`local/.skill-backup-exact-name-other-${randomUUID()}`, 'some other skill');
  const recovery = createSkillRecovery(settings);
  assert.equal(await recovery.getUndoInfo(skill.id), null);
  await assert.rejects(recovery.undo(skill.id), { code: 'NO_SKILL_BACKUP' });
  const malformed = await backup('old', 'not a metadata object');
  await assert.rejects(recovery.undo(skill.id), { code: 'INVALID_BACKUP_METADATA' });
  assert.equal(await read(localPath), 'current');
  await fs.rm(malformed, { recursive: true });
  const expected = await backup('old');
  const changed = createSkillRecovery({ ...settings, confirmUndo: async () => {
    await fs.rename(expected, path.join(root, 'moved-away'));
    await fs.mkdir(expected);
    await fs.writeFile(path.join(expected, 'SKILL.md'), 'replacement');
    return true;
  } });
  await assert.rejects(changed.undo(skill.id), { code: 'RECOVERY_TARGET_CHANGED' });
  assert.equal(await read(localPath), 'current');
  assert.equal(await read(expected), 'replacement');
});

test('root, stale skill ID, readonly, and non-Skill candidates do not reach trash or confirmation', async t => {
  const { root, make, skill, settings } = await fixture(t);
  const trash = () => assert.fail('uninstall must not reach trash');
  const rejectConfirm = () => assert.fail('must not reach confirmation');
  const readOnly = createSkillRecovery({ ...settings, readOnlyRoots: () => [path.join(root, 'local')], getTrashItem: trash, confirmUndo: rejectConfirm });
  await assert.rejects(readOnly.undo(skill.id), { code: 'READ_ONLY' });
  await assert.rejects(readOnly.uninstall(skill.id), { code: 'READ_ONLY' });
  const recovery = createSkillRecovery({ ...settings, getTrashItem: trash, confirmPermanent: rejectConfirm });
  await assert.rejects(recovery.uninstall('not-that-skill'), { code: 'UNKNOWN_SKILL' });
  skill.localPath = path.parse(root).root;
  await assert.rejects(recovery.uninstall(skill.id), /原安装目录无效/);
  skill.localPath = await make('local/not-a-skill');
  await assert.rejects(recovery.uninstall(skill.id, { permanent: true }), /缺少有效的 SKILL.md/);
  skill.scanOnly = true;
  await assert.rejects(recovery.uninstall(skill.id), { code: 'READ_ONLY' });
});

test('redirected undo requires explicit confirmation; uninstall does not follow a junction', async t => {
  const { root, localPath, backup, skill, settings, read } = await fixture(t, { registered: false });
  await backup('old');
  skill.localPath = path.join(root, 'link');
  await fs.symlink(localPath, skill.localPath, process.platform === 'win32' ? 'junction' : 'dir');
  const recovery = createSkillRecovery(settings);
  assert.equal(await recovery.getUndoInfo(skill.id), null);
  assert.deepEqual(await recovery.undo(skill.id), { status: 'cancelled' });
  await assert.rejects(recovery.uninstall(skill.id), { code: 'SKILL_IS_LINK' });
  const approved = createSkillRecovery({ ...settings, confirmUndo: ({ redirected, localPath: alias, targetPath }) => {
    assert.equal(redirected, true);
    assert.equal(alias, skill.localPath);
    assert.equal(targetPath, localPath);
    return true;
  } });
  assert.equal((await approved.undo(skill.id)).status, 'restored');
  assert.equal(await read(skill.localPath), 'old');
  assert.equal((await fs.lstat(skill.localPath)).isSymbolicLink(), true);
});

test('trash supports registered and unregistered scanned skills; changes registry only after a confirmed move', async t => {
  for (const registered of [true, false]) {
    const { root, localPath, skill, settings, registry, invalidations, read } = await fixture(t, { registered });
    const destination = path.join(root, 'fake-recycle-bin-entry');
    const recovery = createSkillRecovery({ ...settings, getTrashItem: () => async target => {
      assert.equal(target, localPath);
      assert.equal(registry().length, Number(registered));
      await fs.rename(target, destination);
    } });
    assert.deepEqual(await recovery.uninstall(skill.id), { status: 'uninstalled', mode: 'trash' });
    assert.equal(await read(destination), 'current');
    await assert.rejects(fs.stat(localPath), { code: 'ENOENT' });
    assert.deepEqual(registry(), []);
    assert.equal(invalidations(), 1);
  }
});

test('uninstall through a parent junction asks for the actual path and trashes only the ordinary Skill', async t => {
  const { root, localPath, make, skill, backup, settings, read, registry } = await fixture(t, { registered: false });
  const link = path.join(root, 'skills-alias');
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  const shared = path.dirname(localPath);
  await fs.symlink(shared, link, kind);
  skill.localPath = path.join(link, 'exact-name');
  const sibling = await make('local/another', 'untouched');
  const old = await backup('backup');
  const trash = path.join(root, 'trashed');
  let approved = false;
  let prompted = 0;
  const recovery = createSkillRecovery({ ...settings, confirmUninstallRedirect: details => {
    prompted++;
    assert.deepEqual(details, { name: skill.name, localPath: skill.localPath, targetPath: localPath });
    return approved;
  }, getTrashItem: () => async target => {
    assert.equal(target, localPath);
    await fs.rename(target, trash);
  } });
  assert.deepEqual(await recovery.uninstall(skill.id), { status: 'cancelled' });
  assert.equal(await read(localPath), 'current');
  approved = true;
  assert.deepEqual(await recovery.uninstall(skill.id), { status: 'uninstalled', mode: 'trash' });
  assert.equal(prompted, 2);
  assert.equal(await read(trash), 'current');
  assert.equal(await read(sibling), 'untouched');
  assert.equal(await read(old), 'backup');
  assert.equal(await fs.realpath(link), shared);
  assert.deepEqual(registry(), []);
});

test('redirected uninstall refuses read-only targets and does not fall back to permanent deletion', async t => {
  const { root, localPath, skill, settings, read } = await fixture(t, { registered: false });
  const link = path.join(root, 'skills-alias');
  await fs.symlink(path.dirname(localPath), link, process.platform === 'win32' ? 'junction' : 'dir');
  skill.localPath = path.join(link, 'exact-name');
  const noApproval = () => assert.fail('must not offer approval');
  const unavailable = createSkillRecovery({ ...settings, confirmPermanent: noApproval, confirmUninstallRedirect: noApproval });
  await assert.rejects(unavailable.uninstall(skill.id), { code: 'REDIRECTED_TRASH_REQUIRED' });
  await assert.rejects(unavailable.uninstall(skill.id, { permanent: true }), { code: 'REDIRECTED_TRASH_REQUIRED' });
  const protectedRecovery = createSkillRecovery({ ...settings, confirmUninstallRedirect: noApproval,
    readOnlyRoots: () => [path.dirname(localPath)], getTrashItem: noApproval });
  await assert.rejects(protectedRecovery.uninstall(skill.id), { code: 'READ_ONLY' });
  assert.equal(await read(localPath), 'current');
});

test('uninstall refuses an alias pointing at a different Skill after confirmation', async t => {
  const { root, localPath, make, skill, settings, read } = await fixture(t, { registered: false });
  const link = path.join(root, 'skills-alias');
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  const other = await make('other/exact-name', 'do not touch');
  await fs.symlink(path.dirname(localPath), link, kind);
  skill.localPath = path.join(link, 'exact-name');
  const recovery = createSkillRecovery({ ...settings, getTrashItem: () => () => assert.fail('must not invoke trash'),
    confirmUninstallRedirect: async () => {
      await fs.unlink(link);
      await fs.symlink(path.dirname(other), link, kind);
      return true;
    } });
  await assert.rejects(recovery.uninstall(skill.id), { code: 'RECOVERY_TARGET_CHANGED' });
  assert.equal(await read(localPath), 'current');
  assert.equal(await read(other), 'do not touch');
});

test('missing, rejected, and ineffective shell trash never fall back to permanent delete', async t => {
  const { localPath, skill, settings, registry, read } = await fixture(t);
  const unsupported = createSkillRecovery({ ...settings, confirmPermanent: () => assert.fail('no silent fallback') });
  await assert.rejects(unsupported.uninstall(skill.id), { code: 'TRASH_UNAVAILABLE' });
  for (const trash of [async () => { throw new Error('trash not supported on volume'); }, async () => {}]) {
    const recovery = createSkillRecovery({ ...settings, getTrashItem: () => trash, confirmPermanent: () => assert.fail('no silent fallback') });
    await assert.rejects(recovery.uninstall(skill.id), { code: 'TRASH_FAILED' });
  }
  assert.equal(registry().length, 1);
  assert.equal(await read(localPath), 'current');
});

test('permanent removal requires its own strict approval and refuses target replacement during prompt', async t => {
  const { root, localPath, make, skill, settings, registry, read } = await fixture(t);
  const noPermanent = createSkillRecovery(settings);
  await assert.rejects(noPermanent.uninstall(skill.id, { permanent: true }), { code: 'PERMANENT_UNINSTALL_UNAVAILABLE' });
  const declined = createSkillRecovery({ ...settings, confirmPermanent: async () => 'yes' });
  assert.deepEqual(await declined.uninstall(skill.id, { permanent: true }), { status: 'cancelled' });
  const switched = createSkillRecovery({ ...settings, confirmPermanent: async () => {
    await fs.rename(localPath, path.join(root, 'old'));
    await make('local/exact-name', 'another skill');
    return true;
  } });
  await assert.rejects(switched.uninstall(skill.id, { permanent: true }), { code: 'RECOVERY_TARGET_CHANGED' });
  assert.equal(await read(localPath), 'another skill');
  assert.equal(registry().length, 1);
  const approved = createSkillRecovery({ ...settings, confirmPermanent: ({ targetPath }) => {
    assert.equal(targetPath, localPath);
    return true;
  } });
  assert.deepEqual(await approved.uninstall(skill.id, { permanent: true }), { status: 'uninstalled', mode: 'permanent' });
  await assert.rejects(fs.stat(localPath), { code: 'ENOENT' });
  assert.deepEqual(registry(), []);
});

test('uninstall refuses nested junctions and registry conflicts; reports registry persistence errors after trash', async t => {
  const { root, localPath, make, skill, settings, registry, read } = await fixture(t);
  const other = await make('other', 'outside');
  const link = path.join(localPath, 'nested');
  await fs.symlink(other, link, process.platform === 'win32' ? 'junction' : 'dir');
  const getTrashItem = () => async () => assert.fail('must not invoke trash');
  const unsafe = createSkillRecovery({ ...settings, getTrashItem });
  await assert.rejects(unsafe.uninstall(skill.id), { code: 'UNSAFE_RECOVERY_PATH' });
  await fs.unlink(link);
  const conflict = createSkillRecovery({ ...settings, getTrashItem, readRegistry: () => [{ ...skill, id: 'conflict' }] });
  await assert.rejects(conflict.uninstall(skill.id), { code: 'REGISTRY_CHANGED' });
  const trashed = path.join(root, 'trashed');
  const persistence = createSkillRecovery({ ...settings, getTrashItem: () => target => fs.rename(target, trashed),
    writeRegistry: () => { throw new Error('test write failure'); } });
  await assert.rejects(persistence.uninstall(skill.id), { code: 'UNINSTALL_REGISTRY_FAILED' });
  assert.equal(registry().length, 1);
  assert.equal(await read(trashed), 'current');
});
