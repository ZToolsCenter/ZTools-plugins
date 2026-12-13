const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const vm = require('node:vm');
const path = require('node:path');
const { createRequire } = require('node:module');

const { systemBinary } = require('../preload/ffmpeg');

async function mount(t, storage = new Map(), device = 'local') {
  const folder = await fs.mkdtemp(path.join(__dirname, 'run-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, '源文件.mov');
  await fs.writeFile(file, 'video');
  const state = { selection: [], events: [] };
  const window = {
    ztools: {
      getNativeId: () => device,
      dbStorage: {
        getItem: key => structuredClone(storage.get(key)),
        setItem: (key, value) => storage.set(key, structuredClone(value)),
        removeItem: key => storage.delete(key)
      },
      showOpenDialog: options => { state.options = options; return state.selection; },
      onPluginEnter: enter => { state.enter = enter; },
      onPluginOut: out => { state.out = out; },
      getPathForFile: dropped => dropped.simulatedPath
    },
    addEventListener: () => {}
  };
  const entry = path.resolve(__dirname, '../preload/services.js');
  const localRequire = createRequire(entry);
  vm.runInNewContext(await fs.readFile(entry, 'utf8'), {
    window, process: { platform: process.platform }, require: name => name === 'electron' ? { shell: {}, webUtils: {} } : localRequire(name)
  });
  return { folder, file, state, api: window.videoStudio };
}

test('preload replays host payload received before UI loads and limits public surface', async t => {
  const { file, state, api } = await mount(t);
  assert.equal(api.convert, undefined);
  assert.equal(api.output, undefined);
  assert.ok(Object.isFrozen(api));
  await state.enter({ type: 'files', payload: [{ path: file }, { path: file + '.txt' }] });
  api.onImport(batch => state.events.push(batch));
  const [batch] = state.events;
  assert.equal(batch.added[0].name, '源文件.mov');
  assert.equal(batch.skipped, 1);
  await state.enter({ code: 'gif', type: 'text' });
  assert.equal(state.events.at(-1).mode, 'gif');
  await state.enter({ code: 'cover', type: 'text' });
  assert.equal(state.events.at(-1).mode, 'jpg');
  await state.enter({ code: 'video-batch', type: 'text' });
  assert.equal(state.events.at(-1).mode, 'video');
});

test('cancelled file picker, repeated imports, unsupported drag payload and mark removal', async t => {
  const { file, state, api } = await mount(t);
  assert.equal((await api.choose()).added.length, 0);
  assert.equal(api.chooseDirectory(), undefined);
  state.selection = [file];
  const { added } = await api.choose();
  assert.equal(added.length, 1);
  assert.equal((await api.drop([{ simulatedPath: file }])).skipped, 1);
  api.remove(added[0].id);
  assert.equal((await api.drop([{ simulatedPath: file }])).added.length, 1);
  assert.equal((await api.drop([{ path: file }])).skipped, 1);
  await assert.rejects(api.chooseLogo(), /不支持/);
  await api.clearLogo();
  state.out(true);
});

test('FFmpeg can be granted only via the host picker, and cancel preserves auto detection', async t => {
  const { api, state, file } = await mount(t);
  assert.equal(api.setFFmpeg, undefined);
  assert.equal(api.chooseFFmpeg(file), undefined);
  assert.equal(state.options.properties.join(','), 'openFile');
  state.selection = [file];
  await assert.rejects(api.chooseFFmpeg(), /可执行文件/);
  state.selection = ['ffmpeg'];
  await assert.rejects(api.chooseFFmpeg(), /可执行文件/);
  assert.equal(api.getFFmpeg().custom, false);
});

test('named directory, non-executable and wrong version output are refused', { skip: process.platform === 'win32' }, async t => {
  const { api, state, folder } = await mount(t);
  const target = path.join(folder, 'ffmpeg');
  state.selection = [target];
  await fs.mkdir(target);
  await assert.rejects(api.chooseFFmpeg(), /无法执行/);
  await fs.rmdir(target);
  await fs.writeFile(target, '#!/bin/sh\necho "not ffmpeg version 99"\n', { mode: 0o600 });
  await assert.rejects(api.chooseFFmpeg(), /无法执行/);
  await fs.chmod(target, 0o700);
  await assert.rejects(api.chooseFFmpeg(), /未检测到/);
  assert.equal(api.getFFmpeg().custom, false);
});

test('custom engine survives reload, stays per device, and failed replacement or cancel preserves it',
  { skip: !systemBinary() }, async t => {
    const storage = new Map();
    const { api, state, file } = await mount(t, storage);
    state.selection = [systemBinary()];
    const verifying = api.chooseFFmpeg();
    await assert.rejects(api.resetFFmpeg(), /正在验证/);
    const info = await verifying;
    assert.equal(info.custom, true);
    assert.ok(info.version);
    assert.equal(info.path, systemBinary());
    state.selection = [];
    assert.equal(api.chooseFFmpeg(), undefined);
    state.selection = [file];
    await assert.rejects(api.chooseFFmpeg(), /可执行文件/);
    assert.deepEqual(api.getFFmpeg(), info);
    const other = await mount(t, storage, 'another-machine');
    assert.equal(other.api.getFFmpeg().custom, false);
    const reopened = await mount(t, storage);
    assert.deepEqual(reopened.api.getFFmpeg(), info);
    assert.equal((await reopened.api.resetFFmpeg()).custom, false);
    assert.equal(api.getFFmpeg().custom, false);
    assert.equal(storage.size, 0);
  });

test('queue uses selected binary ahead of system, locks changes, and never falls back on replacement',
  { skip: process.platform === 'win32' }, async t => {
    const { api, state, folder, file } = await mount(t);
    const dir = path.join(folder, '引擎 ; 空格');
    await fs.mkdir(dir);
    const binary = path.join(dir, 'ffmpeg');
    await fs.writeFile(binary, [
      '#!/bin/sh',
      'if [ "$1" = "-version" ]; then echo "ffmpeg version 7.1"; exit; fi',
      'for output do :; done',
      'echo "custom" > "$output"'
    ].join('\n'), { mode: 0o700 });
    state.selection = [binary];
    assert.equal((await api.chooseFFmpeg()).version, '7.1');
    state.selection = [file];
    const { added: [video] } = await api.choose();
    const run = () => api.start(video.id, { format: 'mp4' }, () => {});
    const task = run();
    await assert.rejects(api.resetFFmpeg(), /等待当前任务/);
    assert.equal(await fs.readFile((await task).path, 'utf8'), 'custom\n');
    await fs.appendFile(binary, '\n# updated');
    assert.match(api.getFFmpeg().error, /已变更/);
    await assert.rejects(run(), /已变更/);
    await fs.unlink(binary);
    await assert.rejects(run(), /重新选择/);
    assert.equal((await api.resetFFmpeg()).custom, false);
  });
