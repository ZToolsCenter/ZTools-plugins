'use strict';
/* Visual review pass for the Element Plus frontend.
 * Screenshots main UI, panels, crop overlay, ratio menu and settings
 * dialog in light + dark, at 1280x860, with a stubbed imgbatch bridge.
 * Run: node test/shots.cjs   (writes /tmp/shots/*.png)
 */
const fs = require('fs');
const { chromium } = require('playwright-core');
const { startStubServer, newPage, dropFiles } = require('./helpers.cjs');

const OUT = '/tmp/shots';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const { url, close } = await startStubServer();
  const browser = await chromium.launch();
  const shot = async (page, name) => {
    const errs = await page.evaluate(() => document.documentElement.scrollWidth + 'x' + document.documentElement.scrollHeight);
    console.log(name, 'scroll:', errs);
    await page.screenshot({ path: `${OUT}/${name}.png` });
  };
  try {
    // ---- light ----
    const { page, errors } = await newPage(browser, url);
    await dropFiles(page, ['/tmp/a.png', '/tmp/b.jpg']);
    const nav = page.locator('#navList > li > div:not(.nav-divider)');
    await shot(page, 'light-main');
    await nav.nth(3).click(); await page.waitForTimeout(200); await shot(page, 'light-watermark');
    await nav.nth(9).click(); await page.waitForTimeout(200); await shot(page, 'light-merge-image');
    await nav.nth(6).click(); await page.waitForTimeout(200); await shot(page, 'light-crop-panel');
    await nav.nth(7).click(); await page.waitForTimeout(200); await shot(page, 'light-rotate');
    await nav.nth(1).click(); await page.waitForTimeout(200); await shot(page, 'light-format');
    await nav.nth(10).click(); await page.waitForTimeout(200); await shot(page, 'light-merge-pdf');
    await nav.nth(11).click(); await page.waitForTimeout(200); await shot(page, 'light-merge-gif');
    await page.locator('#settingsBtn').click();
    await page.locator('.el-dialog').waitFor({ state: 'visible' });
    await shot(page, 'light-settings');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await nav.nth(12).click(); await page.waitForTimeout(200);
    await page.locator('#manualCropStartBtn').click();
    await page.locator('#cropSheet').waitFor({ state: 'visible' });
    await page.waitForTimeout(800);
    await shot(page, 'light-crop-overlay');
    await page.locator('#cropRatioBtn').click();
    await page.locator('#cropRatioMenu').waitFor({ state: 'visible' });
    await shot(page, 'light-crop-ratio-menu');
    console.log('light errors:', JSON.stringify(errors));
    await page.close();

    // ---- dark ----
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark' });
    const dpage = await ctx.newPage();
    const derrs = [];
    dpage.on('console', (m) => { if (m.type() === 'error') derrs.push(m.text()); });
    dpage.on('pageerror', (e) => derrs.push('PAGEERROR: ' + e.message));
    await dpage.goto(url, { waitUntil: 'networkidle' });
    await dpage.waitForSelector('#navList li');
    await dropFiles(dpage, ['/tmp/a.png', '/tmp/b.jpg']);
    const dnav = dpage.locator('#navList > li > div:not(.nav-divider)');
    await shot(dpage, 'dark-main');
    await dnav.nth(3).click(); await dpage.waitForTimeout(200); await shot(dpage, 'dark-watermark');
    await dpage.locator('#settingsBtn').click();
    await dpage.locator('.el-dialog').waitFor({ state: 'visible' });
    await shot(dpage, 'dark-settings');
    await dpage.keyboard.press('Escape');
    await dpage.waitForTimeout(400);
    await dnav.nth(12).click(); await dpage.waitForTimeout(200);
    await dpage.locator('#manualCropStartBtn').click();
    await dpage.locator('#cropSheet').waitFor({ state: 'visible' });
    await dpage.waitForTimeout(800);
    await shot(dpage, 'dark-crop-overlay');
    console.log('dark errors:', JSON.stringify(derrs));
    await ctx.close();
  } finally {
    await browser.close();
    close();
  }
  console.log('done');
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
