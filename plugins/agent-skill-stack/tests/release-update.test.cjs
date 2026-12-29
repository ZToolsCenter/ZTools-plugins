'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createReleaseClient, selectReleaseUpdate } = require('../release.cjs');

const repoUrl = 'https://github.com/example/skills';
const source = tag => ({ kind: 'source', tag });
const asset = (tag, assetName = 'skills.zip') => ({ kind: 'asset', tag, assetId: 11, assetName });
const release = (tag, extras = {}) => ({ tag, source: { tag }, assets: [], ...extras });
const catalog = (...releases) => ({ releases });
const fail = (code, message) => ({ code, message });

test('stable release catalog selects the latest snapshot or the exact named ZIP', async () => {
  const row = (tag_name, fields = {}) => ({
    tag_name, zipball_url: `https://api.github.com/repos/example/skills/zipball/${tag_name}`, ...fields
  });
  const zip = (id, name) => ({ id, name, size: 10, browser_download_url: `https://github.com/example/skills/releases/download/v1.10.0/${name}` });
  const client = createReleaseClient({ requestJSON: async url => {
    assert.equal(url, 'https://api.github.com/repos/example/skills/releases?per_page=10');
    return [
      row('v3.0.0', { draft: true }),
      row('v2.0.0-rc.1', { prerelease: true }),
      row('v1.10.0', { assets: [zip(12, 'Skills.zip'), zip(13, 'skills.zip')] }),
      row('v1.9.0')
    ];
  } });
  const result = await client.list(repoUrl);
  assert.deepEqual(result.releases.map(r => r.tag), ['v1.10.0', 'v1.9.0']);
  assert.deepEqual(selectReleaseUpdate(result, source('1.9.0')), { selection: source('v1.10.0') });
  assert.deepEqual(selectReleaseUpdate(result, asset('v1.9.0')), { selection: 13 });
});

test('an identical tag can be prepared again so the caller can detect changed content', () => {
  const result = catalog(release('stable', { assets: [{ name: 'skills.zip', id: 13 }] }));
  assert.deepEqual(selectReleaseUpdate(result, source('stable')), { selection: source('stable') });
  assert.deepEqual(selectReleaseUpdate(result, asset('stable')), { selection: 13 });
});

test('never uses an older release, differently cased filename or alternate artifact kind', () => {
  const result = catalog(
    release('v2.0.0', { source: undefined, assets: [{ name: 'Skills.zip', id: 13 }] }),
    release('v1.0.0', { assets: [{ name: 'skills.zip', id: 11 }] })
  );
  assert.throws(() => selectReleaseUpdate(result, source('v1.0.0')), fail('RELEASE_ASSET_UNAVAILABLE', /源码 ZIP 快照/));
  assert.throws(() => selectReleaseUpdate(result, asset('v1.0.0')), fail('RELEASE_ASSET_UNAVAILABLE', /同名 ZIP 附件「skills\.zip」/));
  assert.throws(() => selectReleaseUpdate(catalog(release('v2.0.0')), asset('v1.0.0')), fail('RELEASE_ASSET_UNAVAILABLE', /同名 ZIP 附件/));
});

test('refuses to downgrade to the first stable release even if a higher tag is listed later', () => {
  const result = catalog(release('v1.9.0'), release('v1.10.0'));
  assert.throws(() => selectReleaseUpdate(result, source('v1.10.0')), fail('RELEASE_DOWNGRADE', /阻止降级/));
});

test('refuses changed tags with invalid SemVer or equal precedence', () => {
  for (const [installed, latest] of [
    ['v1.0.0', 'stable'],
    ['release-1.0', 'v2.0.0'],
    ['v1.0.0', 'v02.0.0'],
    ['v1.0.0', 'v2.0.0-rc.01'],
    ['v1.0.0', 'v2.0.0\n'],
    ['v1.0.0', '1.0.0'],
    ['v1.0.0+first', 'v1.0.0+second']
  ]) {
    assert.throws(() => selectReleaseUpdate(catalog(release(latest)), source(installed)), fail('UNCERTAIN_RELEASE_TAG', /无法确认/), `${installed} → ${latest}`);
  }
});

test('orders valid SemVer tags with prerelease identifiers and large numbers', () => {
  const tags = ['v1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta',
    '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', 'v1.0.0+stable',
    'v9007199254740992.0.0', 'v9007199254740993.0.0'];
  for (let i = 1; i < tags.length; i++) {
    assert.deepEqual(selectReleaseUpdate(catalog(release(tags[i])), source(tags[i - 1])), { selection: source(tags[i]) });
    assert.throws(() => selectReleaseUpdate(catalog(release(tags[i - 1])), source(tags[i])), fail('RELEASE_DOWNGRADE', /阻止降级/));
  }
});

test('reports absent stable releases, missing tags and invalid source metadata', () => {
  assert.throws(() => selectReleaseUpdate(catalog(), source('v1.0.0')), fail('NO_STABLE_RELEASE', /未找到.*稳定 Release/));
  assert.throws(() => selectReleaseUpdate(catalog(release('v1.0.0')), source('')), fail('UNCERTAIN_RELEASE_TAG', /缺少.*标签/));
  assert.throws(() => selectReleaseUpdate(catalog(release('v1.0.0')), {}), fail('INVALID_RELEASE_SOURCE', /来源类型/));
  assert.throws(() => selectReleaseUpdate(catalog(release('v1.0.0')), asset('v1.0.0', '')), fail('INVALID_RELEASE_SOURCE', /附件文件名/));
});
