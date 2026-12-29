'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { createDirectoryClient } = require('../github-directory.cjs');
const { loadTrust } = require('../github-tls.cjs');

const prefix = '/repos/owner/repo';
const commitSha = 'a'.repeat(40);
const rootSha = 'b'.repeat(40);
const skillsSha = 'c'.repeat(40);
const firstSha = 'd'.repeat(40);
const secondSha = 'e'.repeat(40);
const firstPath = 'skills/first';
const secondPath = 'skills/second';
const ref = (kind, name) => `/git/ref/${kind}/${name}`;

function file(name, text, mode = '100644') {
  const bytes = Buffer.from(text);
  const sha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  const entry = { path: name, type: 'blob', mode, sha, size: bytes.length };
  return { entry, response: { sha, size: bytes.length, encoding: 'base64', content: `${bytes.toString('base64')}\n` } };
}
const firstMarker = file(`${firstPath}/SKILL.md`, '---\ndescription: >-\n  First selected\n  Skill\n---\n# Skill');
const secondMarker = file(`${secondPath}/SKILL.md`, '# Another skill');
const firstData = file(`${firstPath}/readme.txt`, 'selected support data');
const secondData = file(`${secondPath}/secret.txt`, 'unselected support data');
const unrelated = file('unrelated.txt', 'not a package');
const rootMarker = file('SKILL.md', '# Root package');
const blobPath = ({ entry }) => `/git/blobs/${entry.sha}`;
const dir = (name, sha) => ({ path: name, type: 'tree', mode: '040000', sha });
const tree = (sha, items, truncated = false) => ({ sha, tree: items, truncated });
const exact = (kind, name, sha = commitSha, type = 'commit') => ({ ref: `refs/${kind}/${name}`, object: { sha, type } });
const rootEntries = [dir('skills', skillsSha), dir(firstPath, firstSha), dir(secondPath, secondSha), firstMarker.entry,
  secondMarker.entry, firstData.entry, secondData.entry, unrelated.entry];

let expectedTrust;
test.before(async () => {
  expectedTrust = await loadTrust();
  assert.ok(expectedTrust.length > 0);
});

function fixture({ entries = rootEntries, extra = {}, onRequest, requestMs, totalMs, tempRoot } = {}) {
  const routes = {
    '': { private: false, visibility: 'public', default_branch: 'main' },
    [ref('heads', 'main')]: exact('heads', 'main'),
    [`/git/commits/${commitSha}`]: { sha: commitSha, tree: { sha: rootSha } },
    [`/git/trees/${rootSha}?recursive=1`]: tree(rootSha, entries),
    [`/git/trees/${rootSha}`]: tree(rootSha, [dir('skills', skillsSha)]),
    [`/git/trees/${skillsSha}`]: tree(skillsSha, [dir('first', firstSha), dir('second', secondSha)]),
    [`/git/trees/${firstSha}?recursive=1`]: tree(firstSha, [firstMarker.entry, firstData.entry].map(entry => ({ ...entry, path: path.posix.basename(entry.path) }))),
    ...Object.fromEntries([firstMarker, firstData, secondMarker, secondData, unrelated, rootMarker].map(item => [blobPath(item), item.response])),
    ...extra
  };
  const calls = [];
  const get = (url, options, callback) => {
    assert.ok(url.startsWith(`https://api.github.com${prefix}`));
    assert.equal(options.rejectUnauthorized, true);
    assert.deepEqual(options.ca, expectedTrust);
    assert.equal(options.headers.authorization, undefined);
    assert.equal(options.auth, undefined);
    const endpoint = url.slice(`https://api.github.com${prefix}`.length);
    calls.push(endpoint);
    const req = new EventEmitter();
    req.destroy = () => { req.destroyed = true; };
    queueMicrotask(() => {
      if (req.destroyed) return;
      if (onRequest?.(endpoint, req, callback)) return;
      const route = routes[endpoint];
      const res = new PassThrough();
      res.statusCode = route?.status || (route ? 200 : 404);
      res.headers = route?.headers || {};
      callback(res);
      if (!res.destroyed) res.end(JSON.stringify(route ?? {}));
    });
    return req;
  };
  return { calls, client: createDirectoryClient({ get, requestMs, totalMs, tempRoot }) };
}

test('lists metadata only and stages exactly the selected package from pinned blobs', async t => {
  const { calls, client } = fixture();
  const catalog = await client.list('owner/repo');
  assert.deepEqual(catalog, { gitUrl: 'https://github.com/owner/repo.git',
    gitSource: { gitUrl: 'https://github.com/owner/repo.git', ref: 'main', kind: 'branch' },
    skills: [{ name: 'first', path: firstPath, description: '' }, { name: 'second', path: secondPath, description: '' }] });
  assert.ok(Object.isFrozen(catalog.skills[0]));
  assert.deepEqual(calls, ['', ref('heads', 'main'), `/git/commits/${commitSha}`, `/git/trees/${rootSha}?recursive=1`]);
  await assert.rejects(client.prepare({ ...catalog }, [firstPath]), { code: 'INVALID_CATALOG' });
  await assert.rejects(client.prepare(catalog, ['../outside']), { code: 'INVALID_SELECTION' });
  const progress = [];
  const staged = await client.prepare(catalog, [firstPath], entry => progress.push(entry));
  t.after(() => fs.rm(staged.tempDir, { recursive: true, force: true }));
  assert.deepEqual(calls.slice(4).sort(), [blobPath(firstMarker), blobPath(firstData)].sort());
  assert.deepEqual(staged.skills, [{ name: 'first', path: firstPath, description: 'First selected Skill' }]);
  assert.deepEqual(await fs.readdir(path.join(staged.cloneDir, 'skills')), ['first']);
  assert.equal(await fs.readFile(path.join(staged.cloneDir, firstPath, 'readme.txt'), 'utf8'), 'selected support data');
  assert.deepEqual(progress.map(event => [event.current, event.total]), [[0, 2], [1, 2], [2, 2]]);
});

test('resolves slash refs exactly, peels annotated tags and scopes locked update metadata', async () => {
  const tagSha = '1'.repeat(40);
  const { calls, client } = fixture({ extra: {
    [ref('tags', 'release/v1')]: exact('tags', 'release/v1', tagSha, 'tag'),
    [`/git/tags/${tagSha}`]: { sha: tagSha, object: { sha: commitSha, type: 'commit' } }
  } });
  const listed = await client.list('https://github.com/owner/repo/tree/release%2Fv1/skills/first');
  assert.deepEqual(listed.skills.map(skill => skill.path), [firstPath]);
  assert.equal(listed.gitSource.ref, 'release/v1');
  assert.equal(listed.gitSource.kind, 'tag');
  assert.deepEqual(calls, ['', ref('heads', 'release/v1'), ref('tags', 'release/v1'), `/git/tags/${tagSha}`,
    `/git/commits/${commitSha}`, `/git/trees/${rootSha}`, `/git/trees/${skillsSha}`, `/git/trees/${firstSha}?recursive=1`]);
  calls.length = 0;
  const locked = await client.list(listed.gitUrl, { locked: { ...listed.gitSource, downloadMode: 'directory' }, skillPath: firstPath });
  assert.deepEqual(locked, listed);
  assert.ok(!calls.includes(ref('heads', 'release/v1')));
  await assert.rejects(client.list(listed.gitUrl, { locked: listed.gitSource, skillPath: 'skills/missing' }), { code: 'PATH_NOT_FOUND' });
  await assert.rejects(client.list(listed.gitUrl, { locked: { ...listed.gitSource, ref: 'missing' }, skillPath: firstPath }), { code: 'REF_NOT_FOUND' });
});

test('rejects ambiguous refs rather than guessing a matching branch or tag', async () => {
  const { client } = fixture({ extra: { [ref('tags', 'main')]: exact('tags', 'main') } });
  await assert.rejects(client.list('https://github.com/owner/repo/tree/main/skills'), { code: 'AMBIGUOUS_REF' });
});

test('uses the exact known Skill tree to skip the recursive listing and all blobs', async () => {
  const { client, calls } = fixture();
  const catalog = await client.list('owner/repo');
  const identity = client.identify(catalog, firstPath);
  assert.equal(identity.treeSha, firstSha);
  assert.match(identity.key, /^[0-9a-f]{64}$/);
  assert.deepEqual(identity.manifest.map(([name]) => name), ['SKILL.md', 'readme.txt']);
  calls.length = 0;
  const locked = { locked: catalog.gitSource, skillPath: firstPath, knownTree: identity.treeSha };
  assert.deepEqual(await client.list(catalog.gitUrl, locked), { unchangedTree: true });
  assert.ok(!calls.some(call => call.includes('?recursive=1') || call.includes('/blobs/')));
  const changed = await client.list(catalog.gitUrl, { ...locked, knownTree: secondSha });
  assert.deepEqual(changed.skills.map(item => item.path), [firstPath]);
  assert.ok(calls.includes(`/git/trees/${firstSha}?recursive=1`));
});

test('lists large Skills but refuses a download that cannot fit the public API quota before fetching any files', async () => {
  const extra = Array.from({ length: 60 }, (_, i) => file(`${firstPath}/file-${i}`, `different file ${i}`).entry);
  const { client, calls } = fixture({ entries: rootEntries.concat(extra) });
  const catalog = await client.list('owner/repo');
  assert.equal(client.estimate(catalog, [firstPath]).fileCount, 62);
  await assert.rejects(client.prepare(catalog, [firstPath]), { code: 'DIRECTORY_DOWNLOAD_LIMIT' });
  assert.ok(!calls.some(call => call.includes('/blobs/')));
});

test('root is listed but cannot be staged without explicit confirmation', async t => {
  const { calls, client } = fixture({ entries: [rootMarker.entry, unrelated.entry] });
  const catalog = await client.list('owner/repo');
  assert.deepEqual(catalog.skills, [{ name: 'repo', path: '.', description: '' }]);
  await assert.rejects(client.prepare(catalog, ['.']), { code: 'ROOT_SKILL_REQUIRES_CONFIRMATION' });
  assert.ok(!calls.some(call => call.includes('/blobs/')));
  const staged = await client.prepare(catalog, ['.'], undefined, { allowRepositoryRoot: true });
  t.after(() => fs.rm(staged.tempDir, { recursive: true, force: true }));
  assert.deepEqual((await fs.readdir(staged.cloneDir)).sort(), ['SKILL.md', 'unrelated.txt']);
});

test('selected symlinks, submodules, unsafe paths and case collisions fail before any blob', async () => {
  const forbidden = [
    [{ ...firstData.entry, mode: '120000' }],
    [{ ...firstData.entry, mode: '160000', type: 'commit' }],
    [{ ...firstData.entry, path: `${firstPath}/../escape` }],
    [{ ...firstData.entry, path: `${firstPath}/nul.txt` }],
    [firstData.entry, { ...firstData.entry, path: `${firstPath}/README.TXT` }]
  ];
  for (const entries of forbidden) {
    const { calls, client } = fixture({ entries: rootEntries.filter(entry => entry !== firstData.entry).concat(entries) });
    const catalog = await client.list('owner/repo');
    await assert.rejects(client.prepare(catalog, [firstPath]), { code: 'UNSAFE_GITHUB_PATH' });
    assert.ok(!calls.some(call => call.includes('/blobs/')));
  }
  const { calls, client } = fixture({ entries: rootEntries.concat({ ...firstData.entry, path: `${firstPath}/big.bin`, size: 11 * 1024 * 1024 }) });
  const catalog = await client.list('owner/repo');
  await assert.rejects(client.prepare(catalog, [firstPath]), { code: 'DIRECTORY_LIMIT' });
  assert.ok(!calls.some(call => call.includes('/blobs/')));
});

test('does not follow redirects, use unsafe source URLs or continue after API limits', async () => {
  for (const [data, code] of [
    [{ status: 302, headers: { location: 'https://elsewhere.example/' } }, 'GITHUB_REDIRECT'],
    [{ status: 403, headers: { 'x-ratelimit-remaining': '0' } }, 'GITHUB_RATE_LIMIT'],
    [{ status: 429 }, 'GITHUB_RATE_LIMIT'],
    [{ private: true }, 'AUTH_OR_NOT_FOUND']
  ]) {
    const { client, calls } = fixture({ extra: { '': data } });
    await assert.rejects(client.list('owner/repo'), { code });
    assert.deepEqual(calls, ['']);
  }
  const { client, calls } = fixture({ extra: { [`/git/trees/${rootSha}?recursive=1`]: tree(rootSha, rootEntries, true) } });
  await assert.rejects(client.list('https://user:password@github.com/owner/repo'), { code: 'INVALID_URL' });
  await assert.rejects(client.list('https://example.com/owner/repo'), { code: 'INVALID_URL' });
  assert.deepEqual(calls, []);
  await assert.rejects(client.list('owner/repo'), { code: 'DIRECTORY_LIMIT' });
  assert.ok(!calls.some(call => call.includes('/blobs/')));
});

test('distinguishes certificate validation failures from incomplete responses', async () => {
  for (const [socketCode, expected] of [
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERTIFICATE_ERROR'],
    ['SELF_SIGNED_CERT_IN_CHAIN', 'CERTIFICATE_ERROR'],
    ['ECONNRESET', 'NETWORK_ERROR']
  ]) {
    const { client } = fixture({ onRequest(endpoint, req) {
      req.emit('error', Object.assign(new Error(socketCode), { code: socketCode }));
      return true;
    } });
    await assert.rejects(client.list('owner/repo'), { code: expected });
  }
});

test('malformed blob bytes or active cancellation abort and clean their staging directories', async t => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'skillstack-test-'));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  const current = () => fs.readdir(tempRoot);
  let stage;
  const { client } = fixture({ tempRoot,
    onRequest: (endpoint, req, callback) => {
      if (endpoint !== blobPath(firstData)) return false;
      current().then(items => {
        [stage] = items;
        const res = new PassThrough();
        res.statusCode = 200;
        res.headers = {};
        callback(res);
        res.end(JSON.stringify({ ...firstData.response, content: Buffer.alloc(firstData.entry.size).toString('base64') }));
      });
      return true;
    } });
  await assert.rejects(client.prepare(await client.list('owner/repo'), [firstPath]), { code: 'INVALID_RESPONSE' });
  assert.ok(stage, 'a staging directory existed during the request');
  assert.deepEqual(await current(), []);

  let pending;
  const controller = new AbortController();
  const second = fixture({ tempRoot, onRequest(endpoint, req) {
    if (!endpoint.includes('/blobs/')) return false;
    pending = req;
    current().then(items => {
      [stage] = items;
      controller.abort();
    });
    return true;
  } });
  await assert.rejects(second.client.prepare(await second.client.list('owner/repo'), [firstPath], null,
    { signal: controller.signal }), { code: 'CANCELLED' });
  assert.equal(pending.destroyed, true);
  assert.ok(stage, 'a staging directory existed during the canceled request');
  assert.deepEqual(await current(), []);
});

test('aborts hung requests within the request or operation timeout', async () => {
  for (const [requestMs, totalMs, code] of [[20, 200, 'ATTEMPT_TIMEOUT'], [200, 20, 'TOTAL_TIMEOUT']]) {
    let pending;
    const { client } = fixture({ requestMs, totalMs, onRequest(endpoint, req) { pending = req; return true; } });
    await assert.rejects(client.list('owner/repo'), { code });
    assert.equal(pending.destroyed, true);
  }
});
