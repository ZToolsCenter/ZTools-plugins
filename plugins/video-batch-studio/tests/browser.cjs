// Optional smoke test. Provide Playwright via NODE_PATH; no browser runtime ships with the plugin.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

async function main() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 620 } });
    const exceptions = [];
    page.on('pageerror', error => exceptions.push(error.message));
    await page.addInitScript(() => {
      const a = { id: 'a', size: 1024, name: '录屏片段.mp4', path: '/videos/录屏片段.mp4' };
      const b = { id: 'b', size: 6185290, name: '<b>街景</b>.mov', path: '/videos/街景.mov' };
      let stop;
      let fail = true;
      window.calls = [];
      const auto = { custom: false, path: 'ZTools 内置引擎' };
      let engine = auto;
      window.videoStudio = {
        getFFmpeg: () => engine,
        chooseFFmpeg: async () => {
          if (window.pick === 'cancel') return;
          if (window.pick === 'fail') throw Error('无法运行 FFmpeg');
          engine = { custom: true, path: '/Users/test/' + 'long path/'.repeat(10) + 'ffmpeg', version: '7.1' };
          return engine;
        },
        resetFFmpeg: async () => (engine = auto),
        onImport: cb => { window.addBatch = cb; },
        choose: async () => ({ added: [a, b], skipped: 1 }),
        chooseDirectory: () => '/Volumes/a/very/long/folder/with/long/path/and/names/for/video',
        resetDirectory() {},
        chooseLogo: async () => '标志.png',
        clearLogo() {},
        remove() {},
        cancel() { stop?.(); },
        reveal: id => { window.revealed = id; },
        async start(id, settings, progress) {
          window.calls.push({ id, settings });
          progress(35);
          if (window.waitForCancel) return new Promise((_, reject) => { stop = () => reject(Error('已取消')); });
          if (id === 'a' && fail) { fail = false; throw Error('视频损坏'); }
          return { path: '/videos/已导出.mp4', size: 512 };
        }
      };
    });
    const url = pathToFileURL(path.resolve(__dirname, '../dist/index.html')).href;
    await page.goto(url);
    const click = selector => page.locator(selector).first().click({ timeout: 3000 });
    const wait = selector => page.waitForSelector(selector, { timeout: 3000 });
    const capture = async name => {
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, name + '.png') });
    };
    await capture('empty');
    await click('#openSettings');
    await wait('#engineSettings[open]');
    assert.equal(await page.locator('#resetEngine').isDisabled(), true);
    assert.equal(await page.textContent('#enginePath'), 'ZTools 内置引擎');
    await click('#chooseEngine');
    assert.match(await page.textContent('#engineStatus'), /7.1/);
    await capture('settings');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog').isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'openSettings');
    await click('#openSettings');
    await page.evaluate(() => { window.pick = 'fail'; });
    await click('#chooseEngine');
    assert.match(await page.textContent('#engineStatus'), /无法运行/);
    assert.equal(await page.textContent('#engineMode'), '自定义');
    await page.evaluate(() => { window.pick = 'cancel'; });
    await click('#chooseEngine');
    assert.match(await page.textContent('#engineStatus'), /7.1/);
    await click('#closeSettings');
    assert.equal(await page.locator('#run').isDisabled(), true);
    await page.locator('#empty').press('Enter');
    await wait('li[data-state=queued]');
    assert.equal(await page.locator('#count').textContent(), '2');
    assert.equal(await page.locator('#list b').count(), 0);
    await click('[data-mode=gif]');
    await click('#folder');
    await click('#logo');
    await page.locator('#duration').fill('63');
    await click('#run');
    assert.equal(await page.evaluate(() => window.calls.length), 0);
    await page.locator('#duration').fill('3.5');
    await click('#run');
    await wait('li[data-state=error]');
    assert.equal(await page.locator('li[data-state=done]').count(), 1);
    assert.equal(await page.evaluate(() => window.calls[1].settings.duration), 3.5);
    assert.equal(await page.evaluate(() => window.calls[1].settings.watermark), true);
    await click('li[data-state=error] .action');
    assert.equal(await page.locator('li[data-state=done]').count(), 2);
    await click('li[data-state=done] .action');
    assert.equal(await page.evaluate(() => window.revealed), 'a');
    await page.evaluate(() => { window.waitForCancel = true; });
    await click('[data-mode=jpg]');
    await click('#run');
    await wait('li[data-state=running]');
    assert.equal(await page.locator('#openSettings').isDisabled(), true);
    await capture('running');
    await click('#stop');
    await wait('li[data-state=canceled]');
    assert.equal(await page.locator('li[data-state=canceled]').count(), 2);
    await click('#clearLogo');
    await click('[data-mode=video]');
    for (const width of [375, 680, 700, 800, 1024, 1440]) {
      await page.setViewportSize({ width, height: 620 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal overflow ' + width);
      await page.emulateMedia({ colorScheme: width === 800 ? 'dark' : 'light' });
      if (width === 375 || width === 800) await capture('queue-' + width);
      await click('#openSettings');
      assert.ok(await page.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth), 'dialog overflow ' + width);
      if (width === 375 || width === 800) await capture('settings-' + width);
      await click('#closeSettings');
    }
    await click('#openSettings');
    await click('#resetEngine');
    assert.equal(await page.textContent('#engineMode'), '自动检测');
    await click('#closeSettings');
    await click('#reset');
    await click('#clear');
    await wait('#empty');
    assert.deepEqual(exceptions, []);
    console.log('UI passed: FFmpeg selection, failure, cancel, reset, input, validation, retry, cancel, reveal, dark mode and six widths');
  } finally { await browser.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
