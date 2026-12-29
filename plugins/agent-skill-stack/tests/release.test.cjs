'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const manifest = require('../plugin.json');
const { copyLegacyRegistry } = require('../registry-migration.cjs');
const root = path.join(__dirname, '..');

test('manifest entries and local UI assets resolve, with consistent branding', async () => {
  assert.equal(manifest.name, 'agent-skill-stack');
  assert.equal(manifest.author, 'Joel');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(new Set(manifest.features.map(feature => feature.code)).size, manifest.features.length);
  const html = await fs.readFile(path.join(root, manifest.main), 'utf8');
  assert.ok(html.includes(`<title>${manifest.title}</title>`));
  const references = [...html.matchAll(/(?:href|src)="\.\/([^"]+)"/g)].map(match => match[1]);
  assert.ok(references.includes(manifest.logo));
  for (const entry of [manifest.preload, ...references]) {
    assert.ok((await fs.stat(path.join(root, entry))).isFile(), entry);
  }
  const appScript = references.find(entry => entry.startsWith('assets/') && entry.endsWith('.js'));
  const renderer = await fs.readFile(path.join(root, appScript), 'utf8');
  assert.ok(renderer.includes(manifest.title));
  assert.ok(!renderer.includes('SkillHub'));
});

test('preload exposes manifest metadata and uses the host save dialog', async () => {
  const selected = path.resolve('skillstack-backup.json');
  const observed = [];
  let answer = selected;
  global.window = { ztools: { showSaveDialog(options) { observed.push(options); return answer; } } };
  try {
    require('../preload.js');
    const api = window.preloadAPI;
    assert.deepEqual(api.pluginMetadata, { title: manifest.title, author: manifest.author, version: manifest.version });
    assert.equal(await api.selectSavePath(), selected);
    assert.equal(observed[0].defaultPath, 'skillstack-backup.json');
    assert.deepEqual(observed[0].filters, [{ name: 'JSON', extensions: ['json'] }]);
    answer = undefined;
    assert.equal(await api.selectSavePath(), undefined);
  } finally {
    delete global.window;
  }
});

test('legacy registry copies once and never deletes or overwrites a record', async () => {
  const temp = await fs.mkdtemp(path.join(root, '.test-registry-'));
  const source = path.join(temp, 'legacy.json');
  const target = path.join(temp, 'current', 'registry.json');
  try {
    assert.equal(await copyLegacyRegistry(source, target), false);
    await fs.writeFile(source, '[{"id":"old"}]');
    assert.equal(await copyLegacyRegistry(source, target), true);
    assert.equal(await fs.readFile(target, 'utf8'), '[{"id":"old"}]');
    await fs.writeFile(target, '[{"id":"new"}]');
    assert.equal(await copyLegacyRegistry(source, target), false);
    assert.equal(await fs.readFile(target, 'utf8'), '[{"id":"new"}]');
    assert.equal(await fs.readFile(source, 'utf8'), '[{"id":"old"}]');
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});
