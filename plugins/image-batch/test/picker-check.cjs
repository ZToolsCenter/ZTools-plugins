'use strict';
/* Overlay picker page checks (dist/picker.html) — the real page, not a stub.
 * Serves dist with the harness stub server, seeds a picker session
 * (quadrant capture) via localStorage-backed dbStorage, then drives the
 * overlay with real mouse/keyboard events and asserts the picked colour
 * flows back through dbStorage and the plugin window is restored.
 * The overlay shows a FROZEN capture (the plugin window was hidden
 * before it was taken), so there is no mask any more — every pixel on
 * screen is pickable. Run: node test/picker-check.cjs
 */
const { chromium } = require('playwright-core');
const { startStubServer, makeQuadrantPngDataUrl } = require('./helpers.cjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log('PASS ', name, detail); }
  else { fail++; console.log('FAIL ', name, detail); }
}

const DISPLAY = { bounds: { x: 0, y: 0, width: 1280, height: 860 }, size: { width: 1280, height: 860 }, scaleFactor: 1 };

function makeSession() {
  return {
    token: 'test-token-' + Math.random().toString(36).slice(2, 8),
    field: 'padding.color',
    image: makeQuadrantPngDataUrl(), // 200x100: TL red, TR green, BL blue, BR yellow
    frame: DISPLAY.bounds,
    target: DISPLAY.bounds,
    primary: DISPLAY,
    displays: [DISPLAY],
    createdAt: Date.now(),
  };
}

async function loadPicker(browser, pickerUrl, session) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  await page.goto(pickerUrl, { waitUntil: 'domcontentloaded' });
  // Seed the session; the overlay polls dbStorage for it (<=5s).
  await page.evaluate((s) => {
    localStorage.setItem('imgbatch:picker-session', JSON.stringify(s));
  }, session);
  await page.waitForSelector('#bar:not([hidden])', { timeout: 8000 });
  await page.waitForTimeout(200);
  return { ctx, page, errors };
}

async function readResult(page) {
  return page.evaluate(() => {
    const s = localStorage.getItem('imgbatch:picker-result');
    return s ? JSON.parse(s) : null;
  });
}

async function readStub(page) {
  return page.evaluate(() => window.__pickerStub || {});
}

(async () => {
  const { url, close } = await startStubServer();
  const pickerUrl = url.replace('index.html', 'picker.html');
  const browser = await chromium.launch();
  try {
    // --- pick a colour from the red quadrant; window restored after ---
    {
      const session = makeSession();
      const { ctx, page, errors } = await loadPicker(browser, pickerUrl, session);
      try {
        await page.mouse.move(320, 215); // image (50,25) -> TL red
        await page.waitForTimeout(200);
        check('magnifier shows #FF0000 over the red quadrant',
          (await page.locator('#hex').innerText()) === '#FF0000');
        check('bottom bar says the image is frozen',
          (await page.locator('#hint').innerText()).includes('冻结'));
        check('diagnostic shows image and canvas sizes (200x100 -> 200x100)',
          (await page.locator('#diag').innerText()) === '200x100 -> 200x100',
          await page.locator('#diag').innerText());
        check('frozen screenshot is displayed as a plain <img> (not a canvas)',
          (await page.locator('#shotImg').count()) === 1 &&
          (await page.evaluate(() => { const im = document.getElementById('shotImg'); return im && im.complete && im.naturalWidth === 200 && im.naturalHeight === 100; })) === true &&
          (await page.locator('#shot').count()) === 0);
        check('no mask element exists any more (frozen capture, window hidden)',
          (await page.locator('#mask').count()) === 0);
        await page.mouse.click(320, 215);
        await page.waitForTimeout(300);
        const res = await readResult(page);
        check('click writes the picked hex to dbStorage',
          !!(res && res.hex === '#FF0000' && res.token === session.token), JSON.stringify(res));
        const stub = await readStub(page);
        check('pick restores the plugin window via showMainWindow',
          stub.showMainWindowCalls === 1 && stub.redirectCalls.length === 0, JSON.stringify(stub));
        check('result records how the window was restored',
          res && res.restored === 'shown', res ? res.restored : 'no result');
        check('no window errors (pick)', errors.length === 0, errors.join(' | '));
        await page.screenshot({ path: '/tmp/picker-overlay.png' });
      } finally { await ctx.close(); }
    }
    // --- the whole screen is pickable now (no mask): top-right green ---
    {
      const session = makeSession();
      const { ctx, page, errors } = await loadPicker(browser, pickerUrl, session);
      try {
        await page.mouse.move(960, 215); // image (150,25) -> TR green
        await page.waitForTimeout(200);
        check('magnifier shows #00FF00 over the green quadrant (was masked before)',
          (await page.locator('#hex').innerText()) === '#00FF00');
        await page.mouse.click(960, 215);
        await page.waitForTimeout(300);
        const res = await readResult(page);
        check('click on the previously masked half writes the green hex',
          !!(res && res.hex === '#00FF00' && res.token === session.token), JSON.stringify(res));
        check('no window errors (green)', errors.length === 0, errors.join(' | '));
      } finally { await ctx.close(); }
    }
    // --- bottom-left blue quadrant ---
    {
      const session = makeSession();
      const { ctx, page, errors } = await loadPicker(browser, pickerUrl, session);
      try {
        await page.mouse.move(320, 645); // image (50,75) -> BL blue
        await page.waitForTimeout(200);
        check('magnifier shows #0000FF over the blue quadrant',
          (await page.locator('#hex').innerText()) === '#0000FF');
        check('no window errors (blue)', errors.length === 0, errors.join(' | '));
      } finally { await ctx.close(); }
    }
    // --- arrow keys nudge the sampling point by 1 image pixel ---
    {
      const session = makeSession();
      const { ctx, page, errors } = await loadPicker(browser, pickerUrl, session);
      try {
        // Mouse to image (98,25) — red, 2px left of the red/green edge.
        // Screen x 630 -> image x 98.4 -> floored to pixel 98.
        await page.mouse.move(630, 215);
        await page.waitForTimeout(200);
        check('nudge start: magnifier shows #FF0000',
          (await page.locator('#hex').innerText()) === '#FF0000');
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(150);
        check('one ArrowRight stays red (98 -> 99)',
          (await page.locator('#hex').innerText()) === '#FF0000');
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(150);
        check('second ArrowRight crosses into green (99 -> 100)',
          (await page.locator('#hex').innerText()) === '#00FF00');
        await page.keyboard.press('ArrowLeft');
        await page.waitForTimeout(150);
        check('ArrowLeft steps back to red (100 -> 99)',
          (await page.locator('#hex').innerText()) === '#FF0000');
        // Mouse to image (50,48) — red, 2px above the red/blue edge.
        // Screen y 415 -> image y 48.3 -> floored to pixel 48.
        await page.mouse.move(320, 415);
        await page.waitForTimeout(200);
        check('nudge start 2: magnifier shows #FF0000',
          (await page.locator('#hex').innerText()) === '#FF0000');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.waitForTimeout(150);
        check('two ArrowDown cross into blue (48 -> 50)',
          (await page.locator('#hex').innerText()) === '#0000FF');
        // Enter confirms at the nudged point.
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
        const res = await readResult(page);
        check('Enter confirms the nudged colour (#0000FF)',
          !!(res && res.hex === '#0000FF' && res.token === session.token), JSON.stringify(res));
        check('hint mentions arrow-key fine-tuning',
          (await page.locator('#hint').innerText()).includes('方向键'));
        check('no window errors (arrow nudge)', errors.length === 0, errors.join(' | '));
      } finally { await ctx.close(); }
    }
    // --- Shift+arrow jumps 10 pixels ---
    {
      const session = makeSession();
      const { ctx, page, errors } = await loadPicker(browser, pickerUrl, session);
      try {
        // Mouse to image (95,25) — red, 5px left of the red/green edge.
        // Screen x 610 -> image x 95.3 -> floored to pixel 95.
        await page.mouse.move(610, 215);
        await page.waitForTimeout(200);
        check('shift-nudge start: magnifier shows #FF0000',
          (await page.locator('#hex').innerText()) === '#FF0000');
        await page.keyboard.down('Shift');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.up('Shift');
        await page.waitForTimeout(150);
        check('Shift+ArrowRight jumps 10px into green (95 -> 105)',
          (await page.locator('#hex').innerText()) === '#00FF00');
        check('no window errors (shift nudge)', errors.length === 0, errors.join(' | '));
      } finally { await ctx.close(); }
    }
    // --- Esc cancels without changing anything, window still restored ---
    {
      const session = makeSession();
      const { ctx, page, errors } = await loadPicker(browser, pickerUrl, session);
      try {
        await page.mouse.move(320, 215);
        await page.waitForTimeout(150);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        const res = await readResult(page);
        check('Esc writes a cancelled result',
          !!(res && res.cancelled === true && res.token === session.token), JSON.stringify(res));
        const stub = await readStub(page);
        check('cancel also restores the plugin window',
          stub.showMainWindowCalls === 1 && stub.redirectCalls.length === 0, JSON.stringify(stub));
        check('no window errors (cancel)', errors.length === 0, errors.join(' | '));
      } finally { await ctx.close(); }
    }
    // --- showMainWindow missing: overlay falls back to redirect ---
    {
      const session = makeSession();
      const { ctx, page, errors } = await loadPicker(browser, pickerUrl, session);
      try {
        await page.mouse.move(320, 215);
        await page.waitForTimeout(150);
        await page.evaluate(() => { delete window.ztools.showMainWindow; });
        await page.mouse.click(320, 215);
        await page.waitForTimeout(300);
        const res = await readResult(page);
        check('pick still writes the hex when showMainWindow is missing',
          !!(res && res.hex === '#FF0000' && res.token === session.token), JSON.stringify(res));
        const stub = await readStub(page);
        check('missing showMainWindow falls back to redirect to this plugin',
          stub.showMainWindowCalls === 0 && stub.redirectCalls.length === 1 &&
          stub.redirectCalls[0].label === 'image-batch' &&
          String(stub.redirectCalls[0].payload && stub.redirectCalls[0].payload.data || '').startsWith('picker-restore:'),
          JSON.stringify(stub));
        check('result records the redirect restore',
          res && res.restored === 'redirected', res ? res.restored : 'no result');
        check('no window errors (redirect fallback)', errors.length === 0, errors.join(' | '));
      } finally { await ctx.close(); }
    }
  } finally {
    await browser.close();
    close();
  }
  console.log(`\n${pass} passed, ${fail} failed.`);
  process.exit(fail ? 1 : 0);
})();
