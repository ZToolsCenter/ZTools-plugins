'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { gzipSync } = require('node:zlib');
const { createDirectoryClient } = require('../github-directory.cjs');
const { loadTrust } = require('../github-tls.cjs');

const api = 'https://api.github.com/repos/owner/repo';
const commit = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const treePath = `/git/trees/${tree}?recursive=1`;
const maxTree = 8 * 1024 * 1024;
const info = new Map([
  ['', { private: false, default_branch: 'main' }],
  ['/git/ref/heads/main', { ref: 'refs/heads/main', object: { type: 'commit', sha: commit } }],
  [`/git/commits/${commit}`, { sha: commit, tree: { sha: tree } }]
]);
const treeBody = Buffer.from(JSON.stringify({ sha: tree, truncated: false, tree: [
  { path: 'tools', mode: '040000', type: 'tree', sha: 'c'.repeat(40) },
  { path: 'tools/SKILL.md', mode: '100644', type: 'blob', sha: 'd'.repeat(40), size: 10 }
] }));

test.before(() => loadTrust());

function fixture(onTree, options = {}, create = createDirectoryClient) {
  const observed = {};
  const get = (url, config, callback) => {
    assert.ok(url.startsWith(api));
    assert.equal(config.rejectUnauthorized, true);
    assert.equal(config.headers.Authorization, undefined);
    assert.equal(config.agent, false);
    const route = url.slice(api.length);
    const request = new EventEmitter();
    request.destroy = () => { request.destroyed = true; };
    function open(statusCode = 200, headers = {}) {
      const response = Object.assign(new PassThrough(), { statusCode, headers });
      if (route === treePath) observed.response = response;
      callback(response);
      return response;
    }
    queueMicrotask(() => {
      if (request.destroyed) return;
      if (route === treePath) {
        assert.equal(config.headers['Accept-Encoding'], 'gzip');
        observed.request = request;
        onTree(open, request);
      } else {
        assert.equal(config.headers['Accept-Encoding'], 'identity');
        assert.ok(info.has(route), route);
        open().end(JSON.stringify(info.get(route)));
      }
    });
    return request;
  };
  return { observed, client: create({ get, ...options }) };
}

test('reads GitHub response bodies in a renderer with numeric global timeout handles', async t => {
  const filename = require.resolve('../github-directory.cjs');
  const handles = new Map();
  const module = { exports: {} };
  let id = 0;
  t.after(() => handles.forEach(clearTimeout));
  runInNewContext(readFileSync(filename, 'utf8'), {
    module, require: createRequire(filename), Buffer, AbortController, TextDecoder,
    setTimeout(callback, delay) {
      const number = ++id;
      handles.set(number, setTimeout(() => {
        handles.delete(number);
        callback();
      }, delay));
      return number;
    },
    clearTimeout(number) {
      clearTimeout(handles.get(number));
      handles.delete(number);
    }
  }, { filename });
  const { client } = fixture(open => {
    const body = gzipSync(treeBody);
    const response = open(200, { 'content-encoding': 'gzip' });
    response.write(body.subarray(0, 8));
    setImmediate(() => response.end(body.subarray(8)));
  }, { requestMs: 150, totalMs: 500 }, module.exports.createDirectoryClient);
  const catalog = await client.list('owner/repo');
  assert.deepEqual(Array.from(catalog.skills, skill => skill.path), ['tools']);
});

test('a stalled trust lookup respects the total deadline and never starts a late request', async () => {
  let finishTrust;
  let requested = false;
  const client = createDirectoryClient({ totalMs: 60, trustLoader: () => new Promise(resolve => { finishTrust = resolve; }),
    get() { requested = true; throw Error('unexpected late request'); }
  });
  await assert.rejects(client.list('owner/repo'), { code: 'TOTAL_TIMEOUT', message: /加载 HTTPS 证书/ });
  finishTrust([]);
  await new Promise(setImmediate);
  assert.equal(requested, false);
});

test('can abort a directory check while reading shared trust', async () => {
  let cancelledWhilstLoading;
  const abort = new AbortController();
  const client = createDirectoryClient({ trustLoader: () => new Promise(resolve => {
    cancelledWhilstLoading = resolve;
    abort.abort();
  }), get: () => assert.fail('unexpected request') });
  await assert.rejects(client.list('owner/repo', { signal: abort.signal }), { code: 'CANCELLED' });
  cancelledWhilstLoading([]);
});

test('accepts a gzip tree that takes longer than the read-idle interval while data arrives', async t => {
  const compressed = gzipSync(treeBody);
  const { client } = fixture(open => {
    const response = open(200, { 'content-encoding': 'gzip', 'content-length': compressed.length });
    let offset = 0;
    const timer = setInterval(() => {
      const end = Math.min(compressed.length, offset + Math.ceil(compressed.length / 7));
      response.write(compressed.subarray(offset, end));
      offset = end;
      if (offset === compressed.length) response.end();
    }, 40);
    response.on('close', () => clearInterval(timer));
    t.after(() => clearInterval(timer));
  }, { requestMs: 180, totalMs: 3000 });
  const catalog = await client.list('owner/repo');
  assert.deepEqual(catalog.skills.map(skill => skill.path), ['tools']);
});

test('names the hanging tree phase, destroys hung connections, and distinguishes HTTP 404', async () => {
  for (const [onTree, match] of [
    [() => {}, /递归目录树：等待响应头/],
    [open => open().write(treeBody.subarray(0, 14)), /递归目录树：读取响应体/]
  ]) {
    const { client, observed } = fixture(onTree, { requestMs: 75, totalMs: 2000 });
    await assert.rejects(client.list('owner/repo'), { code: 'ATTEMPT_TIMEOUT', message: match });
    assert.equal(observed.request.destroyed, true);
    if (observed.response) assert.equal(observed.response.destroyed, true);
  }
  const { client, observed } = fixture(open => open(404));
  await assert.rejects(client.list('owner/repo'), { code: 'AUTH_OR_NOT_FOUND', message: /未找到资源.*递归目录树.*HTTP 404/ });
  assert.equal(observed.request.destroyed, true);
  assert.equal(observed.response.destroyed, true);
});

test('still stops a progressing tree when the operation reaches its total deadline', async t => {
  const { client, observed } = fixture(open => {
    const res = open();
    const timer = setInterval(() => res.write(' '), 25);
    res.on('close', () => clearInterval(timer));
    t.after(() => clearInterval(timer));
  }, { requestMs: 180, totalMs: 350 });
  await assert.rejects(client.list('owner/repo'), { code: 'TOTAL_TIMEOUT', message: /总时间限制.*递归目录树/ });
  assert.equal(observed.request.destroyed, true);
  assert.equal(observed.response.destroyed, true);
});

test('keeps encoded and inflated limits and rejects malformed gzip or invalid JSON bytes', async () => {
  const inflated = gzipSync(Buffer.alloc(maxTree + 1, 32));
  const zipped = gzipSync(treeBody);
  for (const [headers, body, code] of [
    [{ 'content-encoding': 'gzip', 'content-length': maxTree + 1 }, undefined, 'DIRECTORY_LIMIT'],
    [{ 'content-encoding': 'gzip' }, Buffer.alloc(maxTree + 1), 'DIRECTORY_LIMIT'],
    [{ 'content-encoding': 'gzip' }, inflated, 'DIRECTORY_LIMIT'],
    [{ 'content-encoding': 'gzip' }, zipped.subarray(0, zipped.length - 4), 'INVALID_RESPONSE'],
    [{ 'content-encoding': 'gzip' }, gzipSync(Buffer.from([0xff])), 'INVALID_RESPONSE'],
    [{ 'content-encoding': 'br' }, treeBody, 'INVALID_RESPONSE']
  ]) {
    const { client, observed } = fixture(open => open(200, headers).end(body));
    await assert.rejects(client.list('owner/repo'), { code });
    assert.equal(observed.request.destroyed, true);
    assert.equal(observed.response.destroyed, true);
  }
});
