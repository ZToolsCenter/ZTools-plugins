import * as asar from '@electron/asar';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream, WriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import timers from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createBrotliDecompress } from 'node:zlib';
import test from 'node:test';
import {
  addZpxDownloadUrls,
  addZpxDownloadUrlsToPluginsJson,
  buildAssetPlan,
  buildZipTasks,
  collectReferencedZipAssets,
  downloadAndConvertAssets,
  formatCpuUsage,
  getLinuxCpuCapacity,
  normalizePluginForServer,
  packDirectoryAsZpx,
  resolvePlannedAssetPath,
  runAssetPipeline,
  runWithConcurrency,
  validateDistAssets,
} from './download-latest-assets.js';

test('CLI starts the build with the requested libuv pool and concurrency defaults', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ztools-build-env-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // 在导入构建脚本前记录进程环境，防止仅在脚本内部设置 UV 而未实际重启。
  const preload = join(root, 'fixtures.mjs');
  await writeFile(preload, `
    const initialPoolSize = process.env.UV_THREADPOOL_SIZE;
    globalThis.fetch = async url => {
      if (url.endsWith('/releases/latest')) {
        console.log('initialPoolSize=' + initialPoolSize);
        return Response.json({ assets: [{ name: 'plugins.json', browser_download_url: 'https://example.test/list' }] });
      }
      return Response.json([]);
    };
  `);
  const script = fileURLToPath(new URL('./download-latest-assets.js', import.meta.url));
  const env = { ...process.env, GITHUB_REPOSITORY: 'test/test', ZTOOLS_SERVER_TOKEN: '' };
  delete env.DOWNLOAD_CONCURRENCY;
  delete env.CONVERT_CONCURRENCY;
  delete env.UV_THREADPOOL_SIZE;
  const run = overrides => execFileSync(process.execPath, ['--import', pathToFileURL(preload).href, script], {
    cwd: root, env: { ...env, ...overrides }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const defaults = run({});
  assert.match(defaults, /initialPoolSize=8\b/);
  assert.match(defaults, /下载并发 8，转换并发 6，UV 线程池 8/);
  const overridden = run({ DOWNLOAD_CONCURRENCY: '5', CONVERT_CONCURRENCY: '3', UV_THREADPOOL_SIZE: '4' });
  assert.match(overridden, /initialPoolSize=4\b/);
  assert.match(overridden, /下载并发 5，转换并发 3，UV 线程池 4/);
});

test('CPU capacity respects cgroup quotas and falls back to available parallelism', () => {
  const read = files => path => {
    if (!(path in files)) throw new Error('not mounted');
    return files[path];
  };
  assert.equal(getLinuxCpuCapacity(16, read({ '/sys/fs/cgroup/cpu.max': '400000 100000\n' })), 4);
  assert.equal(getLinuxCpuCapacity(2, read({ '/sys/fs/cgroup/cpu.max': '800000 100000' })), 2);
  assert.equal(getLinuxCpuCapacity(8, read({
    '/sys/fs/cgroup/cpu/cpu.cfs_quota_us': '150000',
    '/sys/fs/cgroup/cpu/cpu.cfs_period_us': '100000',
  })), 1.5);
  assert.equal(getLinuxCpuCapacity(8, read({ '/sys/fs/cgroup/cpu.max': 'max 100000' })), 8);
  assert.equal(getLinuxCpuCapacity(8, read({})), 8);
});

test('CPU usage reports average cores and the share of available capacity', () => {
  assert.equal(formatCpuUsage(2500, 1000, 4), '62.5%（平均占用 2.50 核）');
  assert.equal(formatCpuUsage(0, 1000, 4), '0.0%（平均占用 0.00 核）');
  assert.equal(formatCpuUsage(0, 0, 4), '无任务');
});

test('conversion CPU time counts overlapping workers once and excludes idle gaps', async t => {
  let user = 0;
  let system = 0;
  t.mock.method(process, 'cpuUsage', () => ({ user, system }));
  const timing = await runAssetPipeline([1, 2, 3], {
    downloadConcurrency: 1,
    convertConcurrency: 2,
    async download(item) {
      if (item === 3) {
        await timers.setImmediate();
        user += 100000; // 前两个转换都已结束，等待第三个 ZIP 时不计入转换。
      }
    },
    async convert(item) {
      if (item === 1) await timers.setImmediate();
      user += 2000;
      system += 1000;
    },
  });
  assert.equal(timing.conversionCpuMs, 9);
  assert.ok(timing.conversionActiveMs > 0);
  assert.ok(timing.conversionActiveMs <= timing.conversionMs);
});

test('runWithConcurrency limits active tasks and preserves result order', async () => {
  let activeTasks = 0;
  let maxActiveTasks = 0;

  const results = await runWithConcurrency([1, 2, 3, 4, 5], async value => {
    activeTasks += 1;
    maxActiveTasks = Math.max(maxActiveTasks, activeTasks);
    await new Promise(resolve => setTimeout(resolve, 5));
    activeTasks -= 1;
    return value * 2;
  }, 2);

  assert.equal(maxActiveTasks, 2);
  assert.deepEqual(results, [2, 4, 6, 8, 10]);
});

test('downloads continue while both conversion slots are busy', async () => {
  const items = [1, 2, 3, 4, 5, 6];
  const downloaded = [];
  const converted = [];
  let downloads = 0;
  let peakDownloads = 0;
  let conversions = 0;
  let peakConversions = 0;
  let firstConversionAfter;
  let release;
  const gate = new Promise(resolve => { release = resolve; });

  const pipelineResult = runAssetPipeline(items, {
    downloadConcurrency: 3,
    convertConcurrency: 2,
    async download(item) {
      downloads++;
      peakDownloads = Math.max(peakDownloads, downloads);
      await Promise.resolve();
      downloaded.push(item);
      downloads--;
    },
    async convert(item) {
      assert.ok(downloaded.includes(item));
      firstConversionAfter ??= downloaded.length;
      conversions++;
      peakConversions = Math.max(peakConversions, conversions);
      await gate;
      converted.push(item);
      conversions--;
    },
  });

  await timers.setImmediate();
  try {
    assert.ok(firstConversionAfter < items.length);
    assert.deepEqual(downloaded, items);
    assert.equal(conversions, 2);
    assert.deepEqual(converted, []);
  } finally {
    release();
  }
  const timing = await pipelineResult;
  assert.equal(peakDownloads, 3);
  assert.equal(peakConversions, 2);
  assert.deepEqual(converted, items);
  assert.ok(timing.overlapMs > 0);
  assert.ok(timing.overlapMs <= Math.min(timing.downloadMs, timing.conversionMs));
  assert.equal(timing.peakQueueSize, 4);
  assert.ok(timing.firstConversionWaitMs <= timing.downloadMs);
  assert.ok(timing.conversionTailMs > 0);
});

test('an empty queue restarts on later downloads and handles removal of all plugins', async () => {
  const converted = [];
  const options = {
    downloadConcurrency: 1,
    convertConcurrency: 1,
    async download() { await timers.setImmediate(); },
    async convert(item) { converted.push(item); },
  };
  assert.deepEqual(await runAssetPipeline([], options), {
    downloadMs: 0, conversionMs: 0, conversionActiveMs: 0, conversionCpuMs: 0, overlapMs: 0,
    firstConversionWaitMs: 0, conversionTailMs: 0, peakQueueSize: 0,
  });
  await runAssetPipeline([1, 2, 3], options);
  assert.deepEqual(converted, [1, 2, 3]);
});

test('a conversion failure cancels pending downloads and stops taking new work', async () => {
  const started = [];
  const converted = [];
  let cancelled = false;
  await assert.rejects(runAssetPipeline([1, 2, 3], {
    downloadConcurrency: 1,
    convertConcurrency: 1,
    async download(item, signal) {
      started.push(item);
      if (item === 2) {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        cancelled = true;
        signal.throwIfAborted();
      }
    },
    async convert(item) {
      converted.push(item);
      await timers.setImmediate();
      throw new Error('broken ZIP');
    },
  }), /broken ZIP/);
  assert.equal(cancelled, true);
  assert.deepEqual(started, [1, 2]);
  assert.deepEqual(converted, [1]);
});

test('a failed download waits for active conversion cleanup and discards queued ZIPs', async () => {
  const events = [];
  await assert.rejects(runAssetPipeline([1, 2, 3, 4], {
    downloadConcurrency: 1,
    convertConcurrency: 1,
    async download(item) {
      events.push(`download ${item}`);
      if (item === 3) throw new Error('download failed');
    },
    async convert(item) {
      events.push(`convert ${item}`);
      await timers.setImmediate();
      events.push('cleaned');
    },
  }), /download failed/);
  assert.deepEqual(events, ['download 1', 'convert 1', 'download 2', 'download 3', 'cleaned']);
});

test('collectReferencedZipAssets groups entries by their ZIP asset', () => {
  const pluginsJson = [
    {
      name: 'demo',
      version: '1.0.0',
      downloadUrl: 'https://github.com/ZToolsCenter/ZTools-plugins/releases/download/v1/demo-1.0.0.zip',
    },
    {
      name: 'demo',
      version: '1.0.0',
      platform: ['win32'],
      downloadUrl: 'https://github.com/ZToolsCenter/ZTools-plugins/releases/download/v1/demo-1.0.0.zip',
    },
  ];

  const assets = collectReferencedZipAssets(pluginsJson);

  assert.equal(assets.size, 1);
  assert.equal(assets.get('demo-1.0.0.zip').length, 2);
});

function zipEntry(name, sizeMiB) {
  return { name, size: sizeMiB * 1024 * 1024, downloadUrl: `https://example.test/v1/${name}.zip` };
}

test('mixed first batch reserves four largest ZIPs and four slow medium ZIPs, then resumes size order', () => {
  const entries = [
    zipEntry('small', 0.5), zipEntry('unknown', 1), zipEntry('swap-file', 3.34),
    zipEntry('domain-helper', 3.14), zipEntry('oss-drive', 3.46), zipEntry('ibox-wallpaper', 2.23),
    zipEntry('redis-client', 3.88), { name: 'unknown-size', downloadUrl: 'https://example.test/v1/unknown-size.zip' },
    ...[6, 8, 10, 9, 7, 5].map(size => zipEntry(`big-${size}`, size)),
  ];
  const plan = buildAssetPlan([...entries, { ...entries[2], platform: ['linux'] }], []);
  const original = plan.entries.slice();
  const tasks = buildZipTasks(plan, 8);
  assert.deepEqual(tasks.map(task => task.references[0].name), [
    'big-10', 'big-9', 'big-8', 'big-7', 'oss-drive', 'swap-file', 'ibox-wallpaper', 'domain-helper',
    'big-6', 'big-5', 'redis-client', 'unknown', 'small', 'unknown-size',
  ]);
  assert.equal(tasks[5].references.length, 2);
  assert.deepEqual(plan.entries, original);
});

test('mixed order handles odd concurrency, missing history and too few medium ZIPs', () => {
  const entries = [10, 9, 8, 7, 6, 5, 4, 1, 0.1].map(size => zipEntry(`new-${size}`, size));
  const order = (plugins, slots) => buildZipTasks(buildAssetPlan(plugins, []), slots)
    .map(task => task.references[0].name);
  assert.deepEqual(order(entries, 5), [
    'new-10', 'new-9', 'new-8', 'new-1', 'new-4', 'new-7', 'new-6', 'new-5', 'new-0.1',
  ]);
  assert.deepEqual(order(entries, 8), [
    'new-10', 'new-9', 'new-8', 'new-7', 'new-1', 'new-4', 'new-6', 'new-5', 'new-0.1',
  ]);
  for (const slots of [1, entries.length, 12]) {
    assert.deepEqual(order(entries, slots), entries.map(entry => entry.name));
  }
});

test('ZIP tasks put large downloads first without reordering the output manifest', () => {
  const small = { name: 'small', size: 10, downloadUrl: 'https://example.test/v1/small.zip' };
  const large = { name: 'large', size: 20, downloadUrl: 'https://example.test/v1/large.zip' };
  const unknown = { name: 'unknown', downloadUrl: 'https://example.test/v1/unknown.zip' };
  const plan = buildAssetPlan([unknown, small, large, { ...large, platform: ['linux'] }], []);
  const tasks = buildZipTasks(plan);

  assert.deepEqual(tasks.map(task => task.zipFileName), ['large.zip', 'small.zip', 'unknown.zip']);
  assert.equal(tasks[0].references.length, 2);
  assert.deepEqual(plan.entries.map(plugin => plugin.name), ['unknown', 'small', 'large', 'large']);
  assert.throws(() => buildZipTasks(buildAssetPlan([
    small, { ...small, downloadUrl: 'https://example.test/v2/small.zip' },
  ], [])), /同名 ZIP/);
  assert.throws(() => buildZipTasks(buildAssetPlan([
    small, { ...small, downloadUrl: 'https://example.test/v1/small.ZIP' },
  ], [])), /同一 ZPX/);
});

// 只包含 plugin.json（demo 1.0.0）的未压缩 ZIP，测试无需联网或调用系统压缩工具。
const demoZip = Buffer.from(
  'UEsDBBQAAAAAAAAAIQDx8f1QIQAAACEAAAALAAAAcGx1Z2luLmpzb257Im5hbWUiOiJkZW1vIiwidmVyc2lvbiI6IjEuMC4wIn1QSwECFAMUAAAAAAAAACEA8fH9UCEAAAAhAAAACwAAAAAAAAAAAAAAgAEAAAAAcGx1Z2luLmpzb25QSwUGAAAAAAEAAQA5AAAASgAAAAAA',
  'base64',
);

test('a shared ZIP retries EdgeOne then falls back once and produces one valid ZPX', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ztools-pipeline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plugin = { name: 'demo', version: '1.0.0', downloadUrl: 'https://example.test/v1/demo.zip' };
  const previous = buildAssetPlan([plugin], []).entries;
  const plan = buildAssetPlan([plugin, { ...plugin, platform: ['linux'] }], previous);
  const urls = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(timers, 'setTimeout', async () => {});
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    return url === plugin.downloadUrl ? new Response(demoZip) : new Response(null, { status: 503 });
  });

  const { convertedAssets, stats } = await downloadAndConvertAssets(plan, root);
  assert.deepEqual(urls, [...Array(5).fill(previous[0].downloadUrl), plugin.downloadUrl]);
  assert.equal(stats.retries, 4);
  assert.equal(stats.fallbacks, 1);
  assert.equal(stats.zipBytes, demoZip.length);
  assert.equal(stats.zpxBytes, (await readFile(join(root, 'demo.zpx'))).length);
  assert.equal(convertedAssets.size, 1);
  assert.equal(convertedAssets.get('demo.zip').pluginConfig.name, 'demo');
  const manifest = addZpxDownloadUrls(plan.entries, convertedAssets);
  assert.equal(manifest.length, 2);
  validateDistAssets(manifest, root);
});

test('a new ZIP is checked against every reference before publishing the ZPX', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ztools-pipeline-invalid-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plugin = { name: 'demo', version: '1.0.0', downloadUrl: 'https://example.test/v1/demo.zip' };
  const plan = buildAssetPlan([plugin, { ...plugin, version: '2.0.0' }], []);
  t.mock.method(console, 'log', () => {});
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(demoZip));
  await assert.rejects(downloadAndConvertAssets(plan, root), /插件版本不一致/);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(mock.mock.calls[0].arguments[0], plugin.downloadUrl);
  await assert.rejects(readFile(join(root, 'demo.zpx')), { code: 'ENOENT' });
});

test('buildAssetPlan reuses unchanged EdgeOne assets by source URL', () => {
  const sourceUrl = 'https://github.com/ZToolsCenter/ZTools-plugins/releases/download/v2026.09.04/demo-1.0.0.zip';
  const current = [{
    name: 'demo',
    version: '1.0.0',
    downloadUrl: sourceUrl,
    logo: 'data:image/png;base64,ZmFrZQ==',
  }];
  const previous = [{
    name: 'demo',
    version: '1.0.0',
    sourceDownloadUrl: sourceUrl,
    downloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zip',
    zpxDownloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zpx',
    logo: 'https://ztools.zosen.link/images/logo/demo-1.0.0.png',
  }];

  const plan = buildAssetPlan(current, previous);

  assert.equal(plan.changedPlugins.length, 0);
  assert.equal(plan.reusedPlugins.length, 1);
  assert.equal(plan.entries[0].downloadUrl, 'https://ztools.zosen.link/demo-1.0.0.zip');
  assert.equal(plan.entries[0].zpxDownloadUrl, 'https://ztools.zosen.link/demo-1.0.0.zpx');
  assert.equal(plan.entries[0].logo, current[0].logo);
  assert.equal(plan.entries[0].sourceDownloadUrl, sourceUrl);
});

test('buildAssetPlan rebuilds changed, new, and legacy entries', () => {
  const oldSource = 'https://github.com/ZToolsCenter/ZTools-plugins/releases/download/v1/demo-1.0.0.zip';
  const newSource = 'https://github.com/ZToolsCenter/ZTools-plugins/releases/download/v2/demo-1.0.1.zip';
  const plan = buildAssetPlan([
    { name: 'demo', version: '1.0.1', downloadUrl: newSource, logo: 'data:image/png;base64,ZmFrZQ==' },
    { name: 'new-plugin', version: '1.0.0', downloadUrl: 'https://github.com/ZToolsCenter/ZTools-plugins/releases/download/v2/new-plugin-1.0.0.zip' },
  ], [
    {
      name: 'demo',
      version: '1.0.0',
      sourceDownloadUrl: oldSource,
      downloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zip',
      zpxDownloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zpx',
      logo: 'https://ztools.zosen.link/images/logo/demo-1.0.0.png',
    },
    {
      name: 'legacy',
      version: '1.0.0',
      downloadUrl: 'https://ztools.zosen.link/legacy-1.0.0.zip',
      zpxDownloadUrl: 'https://ztools.zosen.link/legacy-1.0.0.zpx',
      logo: 'https://ztools.zosen.link/images/logo/legacy-1.0.0.png',
    },
  ]);

  assert.equal(plan.changedPlugins.length, 2);
  assert.equal(plan.reusedPlugins.length, 0);
  assert.deepEqual(plan.changedPlugins.map(item => item.zipFileName), ['demo-1.0.1.zip', 'new-plugin-1.0.0.zip']);
  assert.equal(plan.entries[0].downloadUrl, 'https://ztools.zosen.link/demo-1.0.1.zip');
  assert.equal(plan.entries[1].downloadUrl, 'https://ztools.zosen.link/new-plugin-1.0.0.zip');
});

test('buildAssetPlan treats a legacy entry without sourceDownloadUrl as changed', () => {
  const sourceUrl = 'https://github.com/ZToolsCenter/ZTools-plugins/releases/download/v1/demo-1.0.0.zip';
  const plan = buildAssetPlan(
    [{ name: 'demo', version: '1.0.0', downloadUrl: sourceUrl }],
    [{
      name: 'demo',
      version: '1.0.0',
      downloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zip',
      zpxDownloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zpx',
      logo: 'https://ztools.zosen.link/images/logo/demo-1.0.0.png',
    }],
  );

  assert.equal(plan.changedPlugins.length, 1);
  assert.equal(plan.reusedPlugins.length, 0);
});

test('buildAssetPlan rejects non-base64 logos for ZIP-only builds', () => {
  assert.throws(
    () => buildAssetPlan([{
      name: 'demo',
      version: '1.0.0',
      downloadUrl: 'https://github.com/ZToolsCenter/ZTools-plugins/releases/download/v1/demo-1.0.0.zip',
      logo: 'https://example.test/demo.png',
    }], null),
    /logo 不是 Base64 图片/,
  );
});

test('validateDistAssets checks the complete ZIP, ZPX, and logo output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ztools-dist-assets-test-'));
  try {
    await mkdir(join(root, 'images', 'logo'), { recursive: true });
    await writeFile(join(root, 'demo-1.0.0.zip'), 'zip');
    await writeFile(join(root, 'demo-1.0.0.zpx'), 'zpx');
    await writeFile(join(root, 'images', 'logo', 'demo-1.0.0.png'), 'png');

    validateDistAssets([{
      name: 'demo',
      downloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zip',
      zpxDownloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zpx',
      logo: 'https://ztools.zosen.link/images/logo/demo-1.0.0.png',
    }], root);

    await rm(join(root, 'demo-1.0.0.zpx'));
    assert.throws(
      () => validateDistAssets([{
        name: 'demo',
        downloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zip',
        zpxDownloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zpx',
      }], root),
      /缺少插件 ZPX/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolvePlannedAssetPath keeps GitHub Release prefixes out of dist', () => {
  const githubUrl = 'https://github.com/ZToolsCenter/ZTools-plugins/releases/download/v1/demo-1.0.0.zip';
  const edgeLogoUrl = 'https://ztools.zosen.link/images/logo/demo-1.0.0.png';

  assert.equal(resolvePlannedAssetPath(githubUrl, 'demo-1.0.0.zip', false), 'demo-1.0.0.zip');
  assert.equal(resolvePlannedAssetPath(edgeLogoUrl, 'demo-1.0.0.png'), 'images/logo/demo-1.0.0.png');
});

test('addZpxDownloadUrls preserves ZIP fields and adds the ZPX URL', () => {
  const pluginsJson = [
    {
      name: 'demo',
      version: '1.0.0',
      downloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zip',
      size: 100,
    },
  ];
  const convertedAssets = new Map([
    ['demo-1.0.0.zip', { fileName: 'demo-1.0.0.zpx', size: 80 }],
  ]);

  const updatedPluginsJson = addZpxDownloadUrls(pluginsJson, convertedAssets);

  assert.equal(pluginsJson[0].downloadUrl, 'https://ztools.zosen.link/demo-1.0.0.zip');
  assert.equal(pluginsJson[0].size, 100);
  assert.equal(pluginsJson[0].zpxDownloadUrl, undefined);
  assert.equal(updatedPluginsJson[0].downloadUrl, 'https://ztools.zosen.link/demo-1.0.0.zip');
  assert.equal(updatedPluginsJson[0].zpxDownloadUrl, 'https://ztools.zosen.link/demo-1.0.0.zpx');
  assert.equal(updatedPluginsJson[0].size, 100);
});

test('normalizePluginForServer includes both download URLs', () => {
  const plugin = normalizePluginForServer({
    name: 'demo',
    version: '1.0.0',
    downloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zip',
    zpxDownloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zpx',
  });

  assert.equal(plugin.downloadUrl, 'https://ztools.zosen.link/demo-1.0.0.zip');
  assert.equal(plugin.zpxDownloadUrl, 'https://ztools.zosen.link/demo-1.0.0.zpx');
});

test('addZpxDownloadUrlsToPluginsJson updates the original manifest and removes the legacy one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ztools-zpx-manifest-test-'));
  const pluginsJsonPath = join(root, 'plugins.json');
  const legacyPluginsJsonPath = join(root, 'plugins-zpx.json');
  const convertedAssets = new Map([
    ['demo-1.0.0.zip', { fileName: 'demo-1.0.0.zpx', size: 80 }],
  ]);

  try {
    await writeFile(pluginsJsonPath, JSON.stringify([{
      name: 'demo',
      version: '1.0.0',
      downloadUrl: 'https://ztools.zosen.link/demo-1.0.0.zip',
      size: 100,
    }]));
    await writeFile(legacyPluginsJsonPath, '[]');

    await addZpxDownloadUrlsToPluginsJson(convertedAssets, root);

    const pluginsJson = JSON.parse(await readFile(pluginsJsonPath, 'utf-8'));
    assert.equal(pluginsJson[0].downloadUrl, 'https://ztools.zosen.link/demo-1.0.0.zip');
    assert.equal(pluginsJson[0].zpxDownloadUrl, 'https://ztools.zosen.link/demo-1.0.0.zpx');
    await assert.rejects(readFile(legacyPluginsJsonPath), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('ZPX compression waits for the last ASAR write even when the disk is slow', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ztools-zpx-slow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'plugin');
  const config = { name: 'slow', version: '1.0.0' };
  const data = Buffer.from(JSON.stringify(config));
  await mkdir(source);
  await writeFile(join(source, 'plugin.json'), data);

  // 让 ASAR 头部正常写入，延后唯一文件 plugin.json 的落盘。
  const write = WriteStream.prototype._write;
  let delayed = false;
  t.mock.method(WriteStream.prototype, '_write', function (chunk, encoding, callback) {
    if (this.path.endsWith('plugin.asar') && chunk.equals(data)) {
      delayed = true;
      setTimeout(() => write.call(this, chunk, encoding, callback), 30);
      return;
    }
    write.call(this, chunk, encoding, callback);
  });

  const result = await packDirectoryAsZpx(source, join(root, 'slow.zpx'), [config]);
  assert.ok(delayed);
  assert.deepEqual(result.pluginConfig, config);
});

test('packDirectoryAsZpx creates a Brotli-compressed readable ASAR', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ztools-zpx-test-'));
  const sourceDir = join(root, 'plugin');
  const outputPath = join(root, 'demo-1.0.0.zpx');
  const extractedAsarPath = join(root, 'result.asar');
  const pluginConfig = {
    name: 'demo',
    version: '1.0.0',
    main: 'index.html',
    unpack: '*.exe',
  };

  try {
    await mkdir(sourceDir, { recursive: true });
    await writeFile(join(sourceDir, 'plugin.json'), JSON.stringify(pluginConfig));
    await writeFile(join(sourceDir, 'index.html'), '<h1>demo</h1>');
    await writeFile(join(sourceDir, 'tool.exe'), 'binary');

    const result = await packDirectoryAsZpx(sourceDir, outputPath, [pluginConfig]);

    assert.equal(result.fileName, 'demo-1.0.0.zpx');
    assert.ok(result.size > 0);

    // 独立解压产物，确认不是只通过了打包函数内部的验证。
    await pipeline(
      createReadStream(outputPath),
      createBrotliDecompress(),
      createWriteStream(extractedAsarPath),
    );
    const packedConfig = JSON.parse(asar.extractFile(extractedAsarPath, 'plugin.json').toString('utf-8'));
    assert.deepEqual(packedConfig, pluginConfig);
    assert.equal(asar.extractFile(extractedAsarPath, 'tool.exe').toString('utf-8'), 'binary');
    assert.equal(await readFile(outputPath).then(buffer => buffer.length), result.size);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
