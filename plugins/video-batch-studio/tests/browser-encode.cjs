// Exercise the actual packaged queue and encoding code, substituting only the file dialog transport.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createQueue } = require('../dist/preload/files');
const { systemBinary, engineInfo } = require('../dist/preload/ffmpeg');

async function smoke() {
  const binary = systemBinary();
  if (!binary) throw Error('本测试需要本机 FFmpeg');
  const working = await fs.mkdtemp(path.join(__dirname, 'run-'));
  let browser;
  try {
    const paths = ['海边日落 · 横屏.mp4', '城市夜景.mov', '旅行片段 03.mp4'].map(name => path.join(working, name));
    execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24',
      '-t', '2', '-c:v', 'libx264', '-crf', '14', paths[0]]);
    await fs.copyFile(paths[0], paths[1]);
    await fs.copyFile(paths[0], paths[2]);
    const storage = new Map();
    const host = { dbStorage: {
      setItem: (key, value) => storage.set(key, value),
      getItem: key => storage.get(key),
      removeItem: key => storage.delete(key)
    } };
    const jobs = createQueue(host);
    const custom = process.env.CUSTOM_FFMPEG || binary;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
    const page = await browser.newPage({ viewport: { width: 840, height: 620 } });
    await page.exposeFunction('chooseSamples', () => jobs.add(paths));
    await page.exposeFunction('encode', (id, recipe) => jobs.start(id, recipe, () => {}));
    await page.exposeFunction('pickEngine', () => jobs.setFFmpeg(custom));
    await page.exposeFunction('clearEngine', () => jobs.setFFmpeg());
    await page.addInitScript(initial => {
      window.videoStudio = {
        onImport() {},
        getFFmpeg: () => initial,
        chooseFFmpeg: async () => (initial = await window.pickEngine()),
        resetFFmpeg: async () => (initial = await window.clearEngine()),
        choose: window.chooseSamples,
        start: (id, recipe) => window.encode(id, recipe)
      };
    }, engineInfo(host));
    await page.goto(pathToFileURL(path.resolve(__dirname, '../dist/index.html')).href);
    await page.click('#openSettings');
    await page.click('#chooseEngine');
    await page.waitForSelector('#resetEngine:enabled', { timeout: 6500 });
    assert.equal(await page.textContent('#enginePath'), custom);
    assert.equal(engineInfo(host).custom, true);
    await page.click('#closeSettings');
    await page.click('#add');
    await page.waitForSelector('li[data-state=queued]');
    await page.selectOption('#width', '480');
    await page.selectOption('#quality', 'small');
    await page.click('#run');
    await page.waitForSelector('li:nth-child(3)[data-state=done]', { timeout: 15000 });
    assert.equal(await page.locator('li[data-state=done]').count(), 3);
    assert.equal((await fs.readdir(working)).filter(file => file.endsWith('-导出.mp4')).length, 3);
    if (process.env.SCREENSHOT_DIR) {
      await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'batch.png') });
    }
    await page.selectOption('#format', 'webm');
    await page.click('#run');
    await page.waitForSelector('li:nth-child(3)[data-state=done]', { timeout: 30000 });
    assert.equal(await page.locator('li[data-state=done]').count(), 3);
    assert.equal((await fs.readdir(working)).filter(file => file.endsWith('-导出.webm')).length, 3);
    await page.click('#openSettings');
    await page.click('#resetEngine');
    await page.waitForFunction(() => document.getElementById('engineMode').textContent === '自动检测');
    assert.equal(engineInfo(host).custom, false);
    console.log('Chrome → packaged video processor with custom FFmpeg → 3 MP4 and 3 WebM outputs passed');
  } finally {
    await browser?.close();
    await fs.rm(working, { recursive: true, force: true });
  }
}

smoke().catch(error => { console.error(error); process.exitCode = 1; });
