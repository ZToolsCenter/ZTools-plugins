'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs/promises');
const { PassThrough } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { createReleaseClient } = require('../release.cjs');
const JSZip = require('../vendor/jszip.js');

const repo = 'https://github.com/owner/repo';
const browser = `${repo}/releases/download/v1/skill.zip`;
const cdn = 'https://release-assets.githubusercontent.com/asset?sig=not-for-errors';

async function fixture(t, route, limits = {}) {
  const zip = new JSZip();
  zip.file('SKILL.md', '---\nname: test-archive\n---\nTest');
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  const metadata = [{ tag_name: 'v1', assets: [{ id: 1, name: 'skill.zip', browser_download_url: browser, size: bytes.length,
    digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }] }];
  const requests = [];
  const powers = new EventEmitter();
  let connection;
  const client = createReleaseClient({ limits: { headerMs: 180, idleMs: 180, catalogMs: 500, archiveMs: 1000, ...limits }, trustLoader: async () => [],
    get(url, options, callback) {
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(options.headers['Accept-Encoding'], 'identity');
      const req = new EventEmitter();
      req.destroy = () => { req.destroyed = true; };
      const open = (statusCode, headers = {}) => {
        const res = Object.assign(new PassThrough(), { statusCode, headers });
        callback(res);
        return res;
      };
      requests.push(url.href);
      queueMicrotask(() => {
        if (req.destroyed) return;
        if (url.hostname === 'api.github.com') {
          assert.equal(options.headers.Accept, 'application/vnd.github+json');
          open(200).end(JSON.stringify(metadata));
          return;
        }
        assert.equal(options.headers.Accept, 'application/octet-stream');
        if (url.href === browser) { open(302, { location: cdn }); return; }
        assert.equal(url.href, cdn);
        connection = { req, open, bytes };
        powers.emit('start', connection);
        route(connection);
      });
      return req;
    }
  });
  t.after(() => client.cancelAll());
  return { client, requests, powers, connection: () => connection };
}

test('Release ZIP stays active as bytes arrive, follows the trusted redirect and verifies the ZIP', async t => {
  let producer;
  const { client, requests } = await fixture(t, ({ open, bytes }) => {
    const res = open(200, { 'content-length': bytes.length });
    producer = (async () => {
      for (let i = 0; i < 6; i++) {
        await delay(40);
        if (!res.destroyed) res.write(bytes.subarray(i, i + 1));
      }
      if (!res.destroyed) res.end(bytes.subarray(6));
    })();
  });
  t.after(() => producer);
  const events = [];
  const result = await client.prepare(repo, 1, event => events.push(event));
  t.after(() => fs.rm(result.tempDir, { recursive: true, force: true }));
  assert.deepEqual(requests.slice(-2), [browser, cdn]);
  assert.equal(result.skills[0].name, 'test-archive');
  assert.equal(events[0].unit, 'bytes');
  const last = events.findLast(event => event.stage === 'download');
  assert.equal(last.current, last.total);
});

test('Release downloader differentiates waiting for headers from a stalled body', async t => {
  const waiting = await fixture(t, () => {}, { headerMs: 50 });
  await assert.rejects(waiting.client.prepare(repo, 1), error => {
    assert.equal(error.code, 'NETWORK_TIMEOUT');
    assert.match(error.message, /release-assets\.githubusercontent\.com：等待服务器响应/);
    assert.doesNotMatch(error.message, /not-for-errors/);
    return true;
  });
  assert.equal(waiting.connection().req.destroyed, true);
  let response;
  const stalled = await fixture(t, ({ open, bytes }) => {
    response = open(200, { 'content-length': bytes.length });
    response.write(bytes.subarray(0, 1));
  }, { idleMs: 50 });
  await assert.rejects(stalled.client.prepare(repo, 1), { code: 'NETWORK_TIMEOUT', message: /连接建立后长时间未收到数据/ });
  assert.equal(response.destroyed, true);
  assert.equal(stalled.connection().req.destroyed, true);
});

test('overall archive deadline still stops an active trickle', async t => {
  let tick;
  const { client } = await fixture(t, ({ open, bytes }) => {
    const res = open(200, { 'content-length': bytes.length });
    tick = setInterval(() => { if (!res.destroyed) res.write(bytes.subarray(0, 1)); }, 15);
  }, { archiveMs: 110 });
  t.after(() => clearInterval(tick));
  await assert.rejects(client.prepare(repo, 1), { code: 'NETWORK_TIMEOUT', message: /^下载 Release ZIP 超过总时限/ });
});

test('cancelling a single Release preview aborts its socket and leaves other jobs intact', async t => {
  let count = 0;
  let response;
  const { client, powers } = await fixture(t, ({ open, bytes }) => {
    if (++count === 1) response = open(200);
    else open(200, { 'content-length': bytes.length }).end(bytes);
  });
  const controller = new AbortController();
  const started = once(powers, 'start');
  const stopped = client.prepare(repo, 1, undefined, { signal: controller.signal });
  const [{ req }] = await started;
  const sibling = client.prepare(repo, 1);
  controller.abort();
  await assert.rejects(stopped, { code: 'CANCELLED' });
  const result = await sibling;
  t.after(() => fs.rm(result.tempDir, { recursive: true, force: true }));
  assert.equal(req.destroyed, true);
  assert.equal(response.destroyed, true);
  assert.equal(result.skills[0].name, 'test-archive');
});

test('rejects an untrusted redirect and a response above the ZIP limit before reading bytes', async t => {
  const redirect = await fixture(t, ({ open }) => open(302, { location: 'https://example.org/skill.zip' }));
  await assert.rejects(redirect.client.prepare(repo, 1), { code: 'UNSAFE_URL' });
  assert.deepEqual(redirect.requests.slice(-2), [browser, cdn]);
  let response;
  const large = await fixture(t, ({ open }) => { response = open(200, { 'content-length': 51 * 1024 * 1024 }); });
  await assert.rejects(large.client.prepare(repo, 1), { code: 'DOWNLOAD_TOO_LARGE' });
  assert.equal(response.destroyed, true);
});
