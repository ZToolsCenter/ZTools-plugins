'use strict';

const { spawn, execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDownloader } = require('../download.cjs');
const { parseGitHubSource, getGitHubTreeCandidates, readGitSource, displayGitSource } = require('../git-source.cjs');

const gitUrl = 'https://github.com/owner/repo.git';

test('parses GitHub repo inputs, refs and paths without changing other HTTP clone URLs', () => {
  const root = { gitUrl, ref: null, subPath: null };
  assert.deepEqual(parseGitHubSource(' owner/repo '), root);
  assert.deepEqual(parseGitHubSource('http://GitHub.com/owner/repo.git/'), root);
  assert.deepEqual(parseGitHubSource('https://git.example/team/repo.git'), {
    gitUrl: 'https://git.example/team/repo.git', ref: null, subPath: null
  });
  const sourceUrl = 'https://github.com/owner/repo/tree/release%2Fpreview/skills/my%20skill';
  const source = { gitUrl, ref: 'release/preview', subPath: 'skills/my skill' };
  assert.deepEqual(parseGitHubSource(sourceUrl), source);
  assert.deepEqual(getGitHubTreeCandidates(sourceUrl), [{ ref: source.ref, subPath: source.subPath }]);
  assert.equal(displayGitSource(source, source.subPath), sourceUrl);
  assert.equal(displayGitSource(source, '.'), 'https://github.com/owner/repo/tree/release%2Fpreview');
  assert.deepEqual(getGitHubTreeCandidates('https://github.com/owner/repo/tree/release/preview/skill'), [
    { ref: 'release', subPath: 'preview/skill' },
    { ref: 'release/preview', subPath: 'skill' },
    { ref: 'release/preview/skill', subPath: null }
  ]);
  assert.equal(getGitHubTreeCandidates(gitUrl), null);
});

test('rejects malformed refs, credentials, unsupported GitHub pages and unsafe paths', () => {
  for (const input of [
    'https://username:passwd@github.com/owner/repo',
    'https://github.com/owner/repo/issues',
    'https://github.com/owner/repo/tree/main/%2e%2e',
    'https://github.com/owner/repo/tree/main/%2eGiT/HEAD',
    'https://github.com/owner/repo/tree/main/a%2Fb',
    'https://github.com/owner/repo/tree/main/c%3Atemp',
    'https://github.com/owner/repo/tree/main/%ff',
    'https://github.com/owner/repo/tree/--help',
    'https://github.com/owner/repo/tree/main%5E'
  ]) assert.throws(() => parseGitHubSource(input), { code: 'INVALID_URL' });
});

function installedGit() {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; }
  catch { return false; }
}

test('local Git clones preserve default branch, slash branches and exact tag kind; never substitute a ref', { skip: !installedGit() }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai_skills_preview_git_fixture_'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const remote = path.join(tmp, 'remote');
  fs.mkdirSync(remote);
  const git = (...args) => execFileSync('git', ['-C', remote, ...args], { stdio: 'ignore' });
  git('init', '--initial-branch=trunk');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'initial');
  git('branch', 'release/preview');
  git('branch', '版本/更新');
  git('tag', 'trunk');
  git('tag', 'release');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'tag.gpgSign=false', 'tag', '-a', 'v1', '-m', 'release');
  const calls = [];
  const downloader = createDownloader({ spawn: (cmd, args, options) => {
    calls.push(args.slice());
    const localArgs = args.map(arg => arg === gitUrl ? pathToFileURL(remote).href : arg);
    return spawn(cmd, localArgs, options);
  } });
  const target = label => {
    const parent = path.join(tmp, `ai_skills_preview_${label}`);
    fs.mkdirSync(parent);
    return path.join(parent, 'repo');
  };

  const defaultClone = target('default');
  assert.equal(await downloader.clone(gitUrl, defaultClone), undefined);
  const lockedSource = readGitSource(defaultClone, gitUrl);
  assert.deepEqual(lockedSource, { gitUrl, ref: 'trunk', kind: 'branch' });
  git('switch', '-c', 'new-default');
  const oldDefault = target('old-default');
  await downloader.clone(gitUrl, oldDefault, null, lockedSource);
  assert.deepEqual(readGitSource(oldDefault, gitUrl, lockedSource.ref), lockedSource);

  const slashClone = target('slash');
  assert.equal(await downloader.clone(gitUrl, slashClone, null, { ref: 'release/preview', kind: 'branch' }), undefined);
  assert.deepEqual(readGitSource(slashClone, gitUrl, 'release/preview'), { gitUrl, ref: 'release/preview', kind: 'branch' });
  assert.deepEqual(calls.at(-1).slice(5, 7), ['--branch', 'release/preview']);

  const tagClone = target('tag');
  await downloader.clone(gitUrl, tagClone, null, { ref: 'v1', kind: 'tag' });
  assert.deepEqual(readGitSource(tagClone, gitUrl, 'v1'), { gitUrl, ref: 'v1', kind: 'tag' });
  assert.throws(() => readGitSource(tagClone, gitUrl, 'absent'), { code: 'REF_MISMATCH' });

  const wrongKind = target('collision');
  await assert.rejects(downloader.clone(gitUrl, wrongKind, null, { ref: 'trunk', kind: 'tag' }), { code: 'REF_MISMATCH' });
  assert.equal(fs.existsSync(wrongKind), false);
  const missing = target('missing');
  await assert.rejects(downloader.clone(gitUrl, missing, null, { ref: 'absent', kind: 'branch' }), { code: 'REF_NOT_FOUND' });
  assert.equal(fs.existsSync(missing), false);

  const ambiguous = target('ambiguous');
  const ambiguousUrl = 'https://github.com/owner/repo/tree/release/preview/skills/example';
  await assert.rejects(downloader.clone(gitUrl, ambiguous, null, { treeCandidates: getGitHubTreeCandidates(ambiguousUrl) }), { code: 'AMBIGUOUS_REF' });
  assert.equal(calls.at(-1)[0], 'ls-remote');
  assert.equal(fs.existsSync(ambiguous), false);

  const resolved = target('resolved');
  for (const [url, ref, cloneDir] of [
    ['https://github.com/owner/repo/tree/release%2Fpreview/skills/example', 'release/preview', resolved],
    ['https://github.com/owner/repo/tree/%E7%89%88%E6%9C%AC/%E6%9B%B4%E6%96%B0/skills/example', '版本/更新', target('unicode')]
  ]) {
    assert.deepEqual(await downloader.clone(gitUrl, cloneDir, null, { treeCandidates: getGitHubTreeCandidates(url) }), {
      ref, kind: 'branch', subPath: 'skills/example'
    });
  }
  git('branch', '-D', 'trunk');
  const replacedBranch = target('replaced-branch');
  await assert.rejects(downloader.clone(gitUrl, replacedBranch, null, lockedSource), { code: 'REF_MISMATCH' });
  assert.equal(fs.existsSync(replacedBranch), false);
});

test('cancelling ref lookup kills the active child and never starts a clone', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai_skills_preview_git_cancel_'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  let count = 0;
  let killed = false;
  const downloader = createDownloader({ spawn: (_cmd, args) => {
    count++;
    assert.equal(args[0], 'ls-remote');
    const child = new EventEmitter();
    child.kill = () => {
      killed = true;
      setImmediate(() => child.emit('close', 1));
    };
    return child;
  } });
  const clone = downloader.clone(gitUrl, path.join(tmp, 'repo'), null, { treeCandidates: [{ ref: 'main', subPath: null }] });
  const cancelled = downloader.cancelAll();
  await assert.rejects(clone, { code: 'CANCELLED' });
  assert.equal((await cancelled)[0].status, 'rejected');
  assert.equal(killed, true);
  assert.equal(count, 1);
});
