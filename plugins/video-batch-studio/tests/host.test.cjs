const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const vm = require('node:vm');
const path = require('node:path');
const { createRequire } = require('node:module');

async function mount(t) {
  const folder = await fs.mkdtemp(path.join(__dirname, 'run-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, '源文件.mov');
  await fs.writeFile(file, 'video');
  const state = { selection: [], events: [] };
  const window = {
    ztools: {
      showOpenDialog: () => state.selection,
      onPluginEnter: enter => { state.enter = enter; },
      onPluginOut: out => { state.out = out; },
      getPathForFile: dropped => dropped.simulatedPath
    },
    addEventListener: () => {}
  };
  const entry = path.resolve(__dirname, '../preload/services.js');
  const localRequire = createRequire(entry);
  vm.runInNewContext(await fs.readFile(entry, 'utf8'), {
    window, require: name => name === 'electron' ? { shell: {}, webUtils: {} } : localRequire(name)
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
