'use strict';
/* Playwright interaction checks for the manual-crop overlay.
 * Replaces the old jsdom crop-check.cjs: the Vue overlay renders
 * client-side, so these run against the built dist in headless
 * Chromium with a stubbed window.imgbatch (see helpers.cjs).
 * Run: node test/crop-check.cjs   (exit 0 = all pass)
 */
const { chromium } = require('playwright-core');
const { startStubServer, newPage, dropFiles, makeQuadrantPngDataUrl } = require('./helpers.cjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log('PASS ', name, detail); }
  else { fail++; console.log('FAIL ', name, detail); }
}

async function waitCounter(page, text, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const t = (await page.locator('#cropIndex').innerText().catch(() => '')).trim();
    if (t === text) return t;
    await page.waitForTimeout(100);
  }
  return (await page.locator('#cropIndex').innerText().catch(() => '')).trim();
}

/** PNG width/height from a data URL (IHDR at bytes 16/20). */
function pngSize(dataUrl) {
  const b = Buffer.from(String(dataUrl || '').split(',')[1] || '', 'base64');
  return { w: b.length >= 24 ? b.readUInt32BE(16) : -1, h: b.length >= 24 ? b.readUInt32BE(20) : -1 };
}

/** Decode a PNG data URL in the page and sample RGB pixels.
 * Guards against dimension-only tests: a rotated crop must contain the
 * rotated view's pixels, not just swapped dimensions. */
async function samplePixels(page, dataUrl, points) {
  return page.evaluate(async ({ url, pts }) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return pts.map(([x, y]) => { const d = ctx.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; });
  }, { url: dataUrl, pts: points });
}

(async () => {
  const { url, close } = await startStubServer();
  const browser = await chromium.launch();
  try {
    const { page, errors } = await newPage(browser, url);
    const navItems = page.locator('#navList > li > div:not(.nav-divider)');

    // --- open overlay with 2 items ---
    await dropFiles(page, ['/tmp/a.png', '/tmp/b.png']);
    await navItems.nth(6).click();
    await page.locator('#manualCropStartBtn').click();
    await page.locator('#cropSheet').waitFor({ state: 'visible', timeout: 5000 });
    check('crop sheet opens', await page.locator('#cropSheet').isVisible());
    check('crop empty state hidden with items', !(await page.locator('#cropEmpty').isVisible()));
    const counter = await waitCounter(page, '1 / 2');
    check('counter pill is "1 / 2" only', counter === '1 / 2', counter);
    check('next label 裁剪并下一张', (await page.locator('#cropNextLabel').innerText()) === '裁剪并下一张');
    const toolbarIds = await page.locator('.crop-btns button').evaluateAll((els) => els.map((el) => el.id));
    check('toolbar order ratio/rotL/rotR/flipV/flipH/skip/next',
      JSON.stringify(toolbarIds) === JSON.stringify(['cropRatioBtn', 'cropRotateL', 'cropRotateR', 'cropFlipV', 'cropFlipH', 'cropSkipBtn', 'cropNextBtn']),
      toolbarIds.join(','));
    check('no separate cropDoneBtn', (await page.locator('#cropDoneBtn').count()) === 0);
    check('no top ratio select', (await page.locator('#cropRatio').count()) === 0);
    const toolbarText = await page.locator('.crop-btns').innerText();
    check('no 选择文件 in toolbar', !toolbarText.includes('选择文件'));
    const closeText = (await page.locator('#cropCloseBtn').innerText()).trim();
    check('close button icon-only', closeText === '' && (await page.locator('#cropCloseBtn svg').count()) === 1);
    // crop box rendered with a real size
    const box = await page.locator('#cropBox').boundingBox();
    check('crop box has size', !!box && box.width > 50 && box.height > 50, box ? `${Math.round(box.width)}x${Math.round(box.height)}` : 'no box');

    // --- tooltip on hover ---
    await page.locator('#cropRotateL').hover();
    await page.waitForTimeout(400);
    const tip = page.locator('.el-popper.el-tooltip', { hasText: '图片向左旋转' });
    check('hover shows tooltip 图片向左旋转', await tip.isVisible());

    // --- ratio menu ---
    await page.locator('#cropRatioBtn').click();
    await page.locator('#cropRatioMenu').waitFor({ state: 'visible', timeout: 5000 });
    check('ratio menu opens', await page.locator('#cropRatioMenu').isVisible());
    check('ratio menu has 6 options', (await page.locator('#cropRatioMenu button').count()) === 6);
    await page.locator('#cropRatioMenu button[data-ratio="1.778"]').click();
    await page.waitForTimeout(300);
    check('ratio menu closes after pick', !(await page.locator('#cropRatioMenu').isVisible()));
    const bw = await page.locator('#cropBox').evaluate((el) => parseFloat(el.style.width));
    const bh = await page.locator('#cropBox').evaluate((el) => parseFloat(el.style.height));
    check('ratio pick resizes box to 16:9', Math.abs(bw / bh - 16 / 9) < 0.05, `${bw}x${bh}`);

    // --- skip to last ---
    await page.locator('#cropSkipBtn').click();
    const counter2 = await waitCounter(page, '2 / 2');
    check('skip advances counter to 2 / 2', counter2 === '2 / 2', counter2);
    check('next label switches to 裁剪并完成 on last', (await page.locator('#cropNextLabel').innerText()) === '裁剪并完成');

    // --- next on last crops + finishes ---
    await page.locator('#cropNextBtn').click();
    await page.waitForTimeout(500);
    const writeCalls = await page.evaluate(() => window.__stub.writeCalls);
    check('writeManualCrop called on finish', writeCalls === 1, `calls=${writeCalls}`);
    check('sheet closes after finish', !(await page.locator('#cropSheet').isVisible()));
    const doneRow = await page.locator('.image-files-item', { hasText: 'b.png' }).innerText();
    check('onDone marks last item done', doneRow.includes('已处理'), doneRow.replace(/\n/g, ' '));
    check('beginManualCropSession called once', (await page.evaluate(() => window.__stub.cropSessionCalls)) === 1);
    const endTitle1 = await page.locator('.el-dialog', { hasText: '批量处理完成' }).innerText().catch(() => '');
    check('end dialog opens after finishing crops (1 success)', endTitle1.includes('1 张成功，0 张失败'), endTitle1.replace(/\n/g, ' '));
    await page.locator('#endContinueBtn').click();
    await page.waitForTimeout(200);

    // --- rotate preview + output mapping + shared session folder (fresh page) ---
    const ctx3 = await newPage(browser, url);
    const page3 = ctx3.page;
    errors.push(...ctx3.errors);
    // quadrant image (TL red, TR green, BL blue, BR yellow) so the test
    // checks output CONTENT, not just dimensions
    const QUAD = makeQuadrantPngDataUrl();
    await page3.evaluate((q) => { window.imgbatch.imageDataUrl = () => Promise.resolve(q); }, QUAD);
    await dropFiles(page3, ['/tmp/a.png', '/tmp/b.png']);
    await page3.locator('#navList > li > div:not(.nav-divider)').nth(6).click();
    await page3.locator('#manualCropStartBtn').click();
    await page3.locator('#cropSheet').waitFor({ state: 'visible', timeout: 5000 });
    await waitCounter(page3, '1 / 2');
    // rotate right: the preview image itself must rotate, stage swaps dims
    await page3.locator('#cropRotateR').click();
    await page3.waitForTimeout(300);
    const imgTransform = await page3.locator('#cropImg').evaluate((el) => el.style.transform);
    check('rotate right rotates the preview image', imgTransform.includes('rotate(90deg)'), imgTransform);
    const stageBox = await page3.locator('#cropStage').boundingBox();
    check('rotated stage is taller than wide (200x100 image)', !!(stageBox && stageBox.height > stageBox.width), stageBox ? `${Math.round(stageBox.width)}x${Math.round(stageBox.height)}` : 'no box');
    // crop image 1 (rotated): output is the region seen inside the box.
    // Default box 320x160 (display) clamps to the 200x400 rotated stage as
    // 200x160, so the output is 200/2 x 160/2 = 100x80 — the box AS SEEN,
    // with the source region drawn rotated (an earlier build drew the
    // mapped rect upright, giving swapped dimensions but unrotated content).
    await page3.locator('#cropNextBtn').click();
    const counter5 = await waitCounter(page3, '2 / 2');
    check('crop+next advances to 2 / 2', counter5 === '2 / 2', counter5);
    const write1 = await page3.evaluate(() => window.__stub.cropWrites[0]);
    const size1 = pngSize(write1.dataUrl);
    check('rotated crop output is 100x80 (box as seen)', size1.w === 100 && size1.h === 80, `${size1.w}x${size1.h}`);
    const px1 = await samplePixels(page3, write1.dataUrl, [[5, 5], [95, 5], [5, 75], [95, 75]]);
    check('rotated crop content is the rotated view (blue/red/blue/red)',
      JSON.stringify(px1) === JSON.stringify([[0, 0, 255], [255, 0, 0], [0, 0, 255], [255, 0, 0]]),
      JSON.stringify(px1));
    check('crop 1 uses the session folder', write1.sessionDir === '/tmp/dl/crop-session', write1.sessionDir);
    // finish image 2 unrotated: default box 160x80, same session folder
    await page3.locator('#cropNextBtn').click();
    await page3.waitForTimeout(500);
    const writes = await page3.evaluate(() => window.__stub.cropWrites);
    check('both crops written', writes.length === 2, `writes=${writes.length}`);
    const size2 = pngSize(writes[1].dataUrl);
    check('unrotated crop output is 160x80', size2.w === 160 && size2.h === 80, `${size2.w}x${size2.h}`);
    const px2 = await samplePixels(page3, writes[1].dataUrl, [[5, 5], [155, 5], [5, 75], [155, 75]]);
    check('unrotated crop content is the original quadrants (red/green/blue/yellow)',
      JSON.stringify(px2) === JSON.stringify([[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]]),
      JSON.stringify(px2));
    check('one session folder for both crops', writes.every((w) => w.sessionDir === '/tmp/dl/crop-session'));
    check('beginManualCropSession called once', (await page3.evaluate(() => window.__stub.cropSessionCalls)) === 1);
    check('sheet closes after finish', !(await page3.locator('#cropSheet').isVisible()));
    const endTitle3 = await page3.locator('.el-dialog', { hasText: '批量处理完成' }).innerText().catch(() => '');
    check('end dialog opens after finishing all crops (2 success)', endTitle3.includes('2 张成功，0 张失败'), endTitle3.replace(/\n/g, ' '));

    // --- empty state (fresh page) ---
    const ctx2 = await newPage(browser, url);
    const page2 = ctx2.page;
    const errors2 = ctx2.errors;
    errors.push(...errors2);
    await page2.locator('#navList > li > div:not(.nav-divider)').nth(6).click();
    await page2.locator('#manualCropStartBtn').click();
    await page2.locator('#cropSheet').waitFor({ state: 'visible', timeout: 5000 });
    check('empty state shows with no items', await page2.locator('#cropEmpty').isVisible());
    check('empty text present', (await page2.locator('#cropEmpty').innerText()).includes('还没有图片，添加后即可批量手动裁剪'));
    check('empty state has 选择文件 button', (await page2.locator('#cropAddBtn').innerText()).includes('选择文件'));
    await page2.evaluate(() => { window.__stub.pickFilesResult = ['/tmp/a.png', '/tmp/b.png']; });
    await page2.locator('#cropAddBtn').click();
    const counter3 = await waitCounter(page2, '1 / 2');
    check('empty 选择文件 loads first image', counter3 === '1 / 2', counter3);

    // --- Esc closes ---
    await page2.keyboard.press('Escape');
    await page2.waitForTimeout(300);
    check('Esc closes crop overlay', !(await page2.locator('#cropSheet').isVisible()));

    // --- error dialog ---
    await page2.evaluate(() => { window.__stub.imageDataUrlError = true; });
    await page2.locator('#manualCropStartBtn').click();
    await page2.locator('#cropSheet').waitFor({ state: 'visible', timeout: 5000 });
    await page2.locator('#cropErrorDialog .el-dialog').waitFor({ state: 'visible', timeout: 5000 });
    check('error dialog shows on load failure', await page2.locator('#cropErrorDialog .el-dialog').isVisible());
    const errText = await page2.locator('#cropErrorDialog').innerText();
    check('error dialog title 出错了', errText.includes('出错了'));
    check('error dialog has 忽略，继续', (await page2.locator('#cropErrorNextBtn').innerText()).includes('忽略，继续'));
    check('error dialog has 关闭', (await page2.locator('#cropErrorCloseBtn').innerText()).includes('关闭'));
    await page2.evaluate(() => { window.__stub.imageDataUrlError = false; });
    await page2.locator('#cropErrorNextBtn').click();
    await page2.waitForTimeout(500);
    check('忽略，继续 advances past failed image', !(await page2.locator('#cropErrorDialog .el-dialog').isVisible()));
    const counter4 = await waitCounter(page2, '2 / 2');
    check('ignore advanced to image 2', counter4 === '2 / 2', counter4);

    check('no window errors', errors.length === 0, errors.join(' | '));
    console.log(`\n${pass} passed, ${fail} failed.`);
    process.exit(fail ? 1 : 0);
  } finally {
    await browser.close();
    close();
  }
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
