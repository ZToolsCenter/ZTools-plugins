const assert = require('node:assert/strict');
const { test } = require('node:test');
const { promises: fs } = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { systemBinary, monitor, runEngine } = require('../preload/engine');
const { convert, createQueue } = require('../preload/files');
const { normalize, command, VIDEO_EXTENSIONS } = require('../preload/recipe');

const binary = systemBinary();
async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(__dirname, 'run-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const source = path.join(temp, '特写 空格; $ (2) %.mp4');
  const signal = new AbortController().signal;
  return { source, temp, signal, report: () => {} };
}

test('manifest and dialog use identical extensions', () => {
  const { features } = require('../plugin.json');
  assert.deepEqual(features[0].cmds.find(item => item.type === 'files').extensions, VIDEO_EXTENSIONS);
});

test('reject malformed settings and paths injected as filter options', () => {
  for (const payload of [
    { format: 'mp4 -y' }, { crop: 'constructor' }, { position: '../' }, { fps: -1 }, { width: 9 },
    { duration: -2 }, { start: NaN }, { format: 'gif', duration: 61 }, { watermark: '1' }
  ]) assert.throws(() => normalize({ format: 'mp4', ...payload }));
  const args = command(normalize({ format: 'mp4', crop: '9:16' }), '/a b;bad.mp4', '/b.mp4');
  assert.equal(args[args.indexOf('-i') + 1], '/a b;bad.mp4');
  assert.ok(args.includes('-n'));
  assert.ok(!args.includes('-y'));
});

test('WebM uses VP8 on Apple Silicon and preserves VP9 on other targets', () => {
  for (const [platform, arch, expected] of [
    ['darwin', 'arm64', 'libvpx'], ['darwin', 'x64', 'libvpx-vp9'],
    ['linux', 'arm64', 'libvpx-vp9'], ['win32', 'x64', 'libvpx-vp9']
  ]) {
    const args = command(normalize({ format: 'webm' }), 'source.mp4', 'output.webm', null, { platform, arch });
    assert.equal(args[args.indexOf('-c:v') + 1], expected);
    assert.equal(args[args.indexOf('-c:a') + 1], 'libopus');
  }
});

test('progress measures the selected interval and is monotone, reserving completion for saving', () => {
  const observed = [];
  const log = monitor({ start: 1, duration: 0 }, value => observed.push(value));
  log('Duration: 00:00:05.00, start: 0.000');
  log('time=00:00:01.00'); log('time=00:00:00.80'); log('time=00:00:04');
  assert.deepEqual(observed, [25, 99]);
});

test('failed jobs and cancellation leave no output or partial files, preserve source', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.source, 'original');
  const abort = new AbortController();
  for (const cancel of [false, true]) {
    await assert.rejects(convert({ ...f, signal: abort.signal, settings: { format: 'mp4' },
      async run(args) {
        await fs.writeFile(args.at(-1), 'incomplete');
        if (cancel) abort.abort();
        else throw Error('bad codec');
      } }), cancel ? /abort/i : /bad codec/);
    assert.deepEqual(await fs.readdir(f.temp), [path.basename(f.source)]);
  }
  assert.equal(await fs.readFile(f.source, 'utf8'), 'original');
});

test('queue only processes granted files and blocks duplicate / wrong formats', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.source, 'test');
  const queue = createQueue();
  const batch = await queue.add([f.source, f.source, 'relative.mp4', f.source + '.txt', f.temp]);
  assert.equal(batch.added.length, 1);
  assert.equal(batch.skipped, 4);
  const id = batch.added[0].id;
  await assert.rejects(queue.start(f.source, {}), /重新添加/);
  await assert.rejects(queue.setLogo(f.source), /不支持/);
  queue.remove(id);
  await assert.rejects(queue.start(id, {}), /重新添加/);
});

test('FFmpeg encodes all modes, handles a second input and preserves collisions', { skip: !binary }, async t => {
  const f = await fixture(t);
  const logo = path.join(f.temp, '图标 10%.png');
  const ff = args => execFileSync(binary, ['-v', 'error', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i',
    'sine=frequency=1000', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', f.source]);
  ff(['-f', 'lavfi', '-i', 'color=c=red:s=80x40', '-frames:v', '1', '-update', '1', logo]);
  const sourceHash = await fs.readFile(f.source);
  for (const format of ['mp4', 'mov', 'mkv', 'webm', 'gif', 'jpg']) {
    const settings = { format, crop: '1:1', start: 0.2, duration: 1, watermark: true, position: 'br' };
    const result = await convert({ ...f, logo, settings });
    assert.equal(path.extname(result.path), '.' + format);
    assert.ok(result.size > 100);
    if (format === 'webm') {
      const encoded = await fs.readFile(result.path);
      const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64';
      assert.ok(encoded.includes(appleSilicon ? 'V_VP8' : 'V_VP9'));
      assert.ok(encoded.includes('A_OPUS'));
    }
    const pixels = ff(['-i', result.path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    assert.equal(pixels.length, 180 * 180 * 3);
    const red = 3 * (160 * 180 + 150);
    assert.ok(pixels[red] > 175 && pixels[red + 1] < 90, format + ' watermark');
  }
  await assert.rejects(convert({ ...f, settings: { format: 'mp4', start: 3600 } }));
  const queue = createQueue();
  const second = path.join(f.temp, '另一段.mp4');
  await fs.copyFile(f.source, second);
  const { added } = await queue.add([f.source, second]);
  for (const item of added) {
    const output = await queue.start(item.id, { format: 'mp4', quality: 'small' }, () => {});
    assert.equal(queue.output(item.id), output.path);
    assert.ok(output.size > 0);
  }
  assert.match(queue.output(added[0].id), /\(1\)\.mp4$/);
  assert.deepEqual(await fs.readFile(f.source), sourceHash);
});

test('real FFmpeg can be interrupted while encoding, and the queue accepts a retry', { skip: !binary }, async t => {
  const f = await fixture(t);
  let checks = 0;
  const ctrl = new AbortController();
  const task = runEngine(['-hide_banner', '-re', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10',
    '-t', '4', '-f', 'null', '-'], { start: 0, duration: 4 }, () => {
    checks++;
    ctrl.abort();
  }, ctrl.signal);
  await assert.rejects(task);
  assert.ok(checks);
  await fs.writeFile(f.source, 'invalid video');
  const queue = createQueue();
  const { added: [video] } = await queue.add([f.source]);
  const first = queue.start(video.id, { format: 'mp4' }, () => {});
  await assert.rejects(queue.start(video.id, { format: 'mp4' }, () => {}), /等待/);
  queue.cancel();
  await assert.rejects(first, /已取消/);
  execFileSync(binary, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=128x96',
    '-t', '0.4', '-c:v', 'libx264', f.source]);
  const retry = await queue.start(video.id, { format: 'jpg' }, () => {});
  assert.ok(retry.size > 0);
});
