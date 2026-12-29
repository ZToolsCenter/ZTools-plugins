'use strict';

const assert = require('node:assert/strict');
const tls = require('node:tls');
const test = require('node:test');
const { createTrustLoader } = require('../github-tls.cjs');

test('modern Node uses built-in and system roots without invoking Windows PowerShell', async () => {
  let calls = 0;
  const load = createTrustLoader({ platform: 'win32', getSystem(store) {
    assert.equal(store, 'system');
    calls++;
    return ['system-root', tls.rootCertificates[0]];
  }, readWindows: () => assert.fail('unexpected legacy lookup') });
  const ca = await load();
  assert.deepEqual(ca, [...tls.rootCertificates, 'system-root']);
  assert.strictEqual(await load(), ca);
  assert.equal(calls, 1);
});

test('legacy Windows shares the trust lookup and retries transient store failures', async () => {
  let calls = 0;
  const load = createTrustLoader({ platform: 'win32', getSystem: null, async readWindows() {
    if (++calls === 1) throw new Error('store unavailable');
    return [...tls.rootCertificates, 'system-root'];
  } });
  assert.deepEqual(await load(), tls.rootCertificates);
  const first = load();
  assert.strictEqual(load(), first);
  assert.ok((await first).includes('system-root'));
  assert.equal(calls, 2);
});
