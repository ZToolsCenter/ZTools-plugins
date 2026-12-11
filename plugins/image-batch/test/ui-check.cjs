'use strict';
/* Playwright interaction checks for the Vue 3 + Element Plus frontend.
 * Replaces the old jsdom dom-check.cjs / dom-flow-check.cjs: the Vue
 * bundle renders client-side, so these run against the built dist in
 * headless Chromium with a stubbed window.imgbatch (see helpers.cjs).
 * Run: node test/ui-check.cjs   (exit 0 = all pass)
 */
const { chromium } = require('playwright-core');
const { startStubServer, newPage, dropFiles, makeQuadrantPngDataUrl } = require('./helpers.cjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log('PASS ', name, detail); }
  else { fail++; console.log('FAIL ', name, detail); }
}

/** WCAG contrast ratio between two computed rgb()/rgba() colours.
 * Composites a translucent foreground over the background first. */
function contrastRatio(fg, bg) {
  const parse = (s) => {
    const m = String(s || '').match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(',').map(Number);
    return [r, g, b, a];
  };
  const lum = ([r, g, b]) => {
    const f = (c) => {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const F = parse(fg), B = parse(bg);
  if (!F || !B) return 0;
  const comp = compositeOver(F, B);
  const l1 = lum(comp), l2 = lum([B[0], B[1], B[2]]);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Composite an [r,g,b,a] layer over an [r,g,b,a] background. Returns opaque [r,g,b]. */
function compositeOver(fg, bg) {
  return [0, 1, 2].map((i) => Math.round(fg[i] * fg[3] + bg[i] * (1 - fg[3])));
}

/** Parse a computed rgb()/rgba() string into [r,g,b,a]. */
function parseRgba(s) {
  const m = String(s || '').match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const [r, g, b, a = 1] = m[1].split(',').map(Number);
  return [r, g, b, a];
}

(async () => {
  const { url, close } = await startStubServer();
  const browser = await chromium.launch();
  try {
    const { page, errors } = await newPage(browser, url);

    // --- nav ---
    const navItems = page.locator('#navList > li > div:not(.nav-divider)');
    check('nav has 11 tool items', (await navItems.count()) === 11, `got ${await navItems.count()}`);
    const navText = await page.locator('#navList').innerText();
    for (const label of ['图片压缩', '格式转换', '修改尺寸', '添加水印', '添加圆角', '补边留白', '裁剪', '旋转及翻转', '合并为图片', '合并为 PDF', '合并为 GIF']) {
      check('nav label: ' + label, navText.includes(label));
    }
    const first = await navItems.first().innerText();
    const last = await navItems.last().innerText();
    check('nav order: compress first, merge-gif last', first.includes('图片压缩') && last.includes('合并为 GIF'));

    // --- default state ---
    check('compress panel visible by default', await page.locator('[data-tool="compress"]').isVisible());
    check('run button shows 开始处理（0）', (await page.locator('#runBtn').innerText()).includes('开始处理'));
    check('run button disabled when empty', await page.locator('#runBtn').isDisabled());
    check('empty state text 拖放图片到这里', (await page.locator('#emptyState').innerText()).includes('拖放图片到这里'));
    check('bottom bar text 图片读取 absent when empty', (await page.locator('#queueCount').innerText()) === '');

    // --- watermark panel ---
    await navItems.nth(3).click();
    check('click 添加水印 switches panel',
      (await page.locator('[data-tool="watermark"]').isVisible()) && !(await page.locator('[data-tool="compress"]').isVisible()));
    const wmText = await page.locator('[data-tool="watermark"]').innerText();
    check('watermark panel has 水印文本/字体大小/水印透明度/水印位置/平铺水印',
      ['水印文本', '字体大小', '水印透明度', '水印位置', '平铺水印'].every((t) => wmText.includes(t)));
    check('watermark 9-grid has 9 cells', (await page.locator('#wmPosGrid [data-pos]').count()) === 9);
    check('colour row has exactly ONE el-color-picker trigger (no double swatch)',
      (await page.locator('[data-tool="watermark"] .el-color-picker__trigger').count()) === 1);
    check('watermark panel uses SegmentedField for kind',
      (await page.locator('[data-tool="watermark"] .seg-field').count()) >= 1);
    check('watermark panel uses el-slider + el-input-number pairs',
      (await page.locator('[data-tool="watermark"] .el-slider').count()) >= 2 &&
      (await page.locator('[data-tool="watermark"] .el-input-number').count()) >= 2);
    check('watermark font colour defaults to white',
      (await page.locator('[data-tool="watermark"] .color-hex').first().innerText()) === '#FFFFFF');

    // --- screen colour picker (ColorField): screenshot-overlay picker
    // first (the uTools way), then EyeDropper-after-hide, then the host
    // picker, then the in-window EyeDropper, then the built-in panel.
    // The overlay display is a plain <img> now (the overlay window's
    // canvas did not composite in the real client in v1.0.12–v1.0.15). ---
    // Overlay picker (stub resolves #123456): colour set, nothing else runs.
    await page.evaluate(() => { window.__stub.pickOverlayMode = 'resolve'; window.__stub.pickOverlayHex = '#123456'; });
    await page.locator('[data-tool="watermark"] .color-row .el-button', { hasText: '屏幕取色' }).first().click();
    await page.waitForTimeout(300);
    check('overlay picker sets colour to #123456',
      (await page.locator('[data-tool="watermark"] .color-hex').first().innerText()) === '#123456');
    check('overlay picker receives the field id for re-entry apply',
      (await page.evaluate(() => window.__stub.pickOverlayField)) === 'watermark.fontColor');
    check('pick diagnostic line shows the method and the picked colour',
      (await page.locator('[data-tool="watermark"] .form-hint').first().innerText()).includes('浮层取色') &&
      (await page.locator('[data-tool="watermark"] .form-hint').first().innerText()).includes('#123456'),
      await page.locator('[data-tool="watermark"] .form-hint').first().innerText());
    // Overlay cancelled (resolves null): colour unchanged, no fall-through
    // to the EyeDropper or host picker — a cancel stops silently.
    await page.evaluate(() => { window.__stub.pickOverlayMode = 'cancel'; window.EyeDropper = class { open() { return Promise.resolve({ sRGBHex: '#0000ff' }); } }; });
    await page.locator('[data-tool="watermark"] .color-row .el-button', { hasText: '屏幕取色' }).first().click();
    await page.waitForTimeout(300);
    check('overlay cancelled: colour unchanged, no EyeDropper/host fallback',
      (await page.locator('[data-tool="watermark"] .color-hex').first().innerText()) === '#123456');
    // Overlay unavailable: EyeDropper-after-hide runs next.
    await page.evaluate(() => { window.__stub.pickOverlayMode = 'reject'; window.__stub.hideForPickCalls = 0; window.__stub.restoreAfterPickCalls = 0; });
    await page.locator('[data-tool="watermark"] .color-row .el-button', { hasText: '屏幕取色' }).first().click();
    await page.waitForTimeout(300);
    check('no overlay: EyeDropper-after-hide sets colour to #0000FF',
      (await page.locator('[data-tool="watermark"] .color-hex').first().innerText()) === '#0000FF');
    check('EyeDropper-after-hide hides the window and restores it',
      (await page.evaluate(() => ({ hide: window.__stub.hideForPickCalls, restore: window.__stub.restoreAfterPickCalls }))).hide === 1 &&
      (await page.evaluate(() => window.__stub.restoreAfterPickCalls)) === 1,
      JSON.stringify(await page.evaluate(() => ({ hide: window.__stub.hideForPickCalls, restore: window.__stub.restoreAfterPickCalls }))));
    // EyeDropper unavailable: falls through to the host picker (stub
    // resolves #00ff00), which sets the colour.
    await page.evaluate(() => { window.EyeDropper = undefined; window.imgbatch.screenColorPick = function(){ window.__stub.hostPickCalls = (window.__stub.hostPickCalls || 0) + 1; return Promise.resolve('#00ff00'); }; });
    await page.locator('[data-tool="watermark"] .color-row .el-button', { hasText: '屏幕取色' }).first().click();
    await page.waitForTimeout(300);
    check('no overlay, no EyeDropper: host screenColorPick sets colour to #00FF00',
      (await page.locator('[data-tool="watermark"] .color-hex').first().innerText()) === '#00FF00');
    // host picker unavailable too, and the hide/restore bridge is missing:
    // EyeDropper-after-hide returns false, so it falls through to the
    // in-window EyeDropper, which picks next.
    await page.evaluate(() => { window.imgbatch.screenColorPick = () => Promise.reject(new Error('no host picker')); window.imgbatch.hideWindowForPick = undefined; window.EyeDropper = class { open() { return Promise.resolve({ sRGBHex: '#ff0000' }); } }; });
    await page.locator('[data-tool="watermark"] .color-row .el-button', { hasText: '屏幕取色' }).first().click();
    await page.waitForTimeout(300);
    check('no overlay, no host picker: in-window EyeDropper pick sets colour to #FF0000',
      (await page.locator('[data-tool="watermark"] .color-hex').first().innerText()) === '#FF0000');
    // neither available: falls back to the built-in panel (+ toast), no error
    await page.evaluate(() => { window.EyeDropper = undefined; });
    await page.locator('[data-tool="watermark"] .color-row .el-button', { hasText: '屏幕取色' }).first().click();
    await page.waitForTimeout(400);
    check('no host picker, no EyeDropper: built-in colour panel opens (fallback)',
      await page.locator('.el-color-picker__panel:visible').isVisible());
    check('no host picker, no EyeDropper: toast explains the fallback',
      await page.locator('.el-message', { hasText: '不支持屏幕取色' }).isVisible());
    // the screenshot overlay is gone for good: no .screen-picker element
    // may ever appear, whatever the host picker does
    check('no screenshot picker overlay exists anywhere',
      (await page.locator('.screen-picker').count()) === 0);
    // the toast must actually render on screen: ElMessage styles are
    // imported explicitly (programmatic use), otherwise the message is a
    // static block at the end of <body>, invisible below the app
    const toastBox = await page.evaluate(() => {
      const m = document.querySelector('.el-message');
      if (!m) return null;
      const cs = getComputedStyle(m);
      const r = m.getBoundingClientRect();
      return { position: cs.position, top: Math.round(r.top), inViewport: r.top >= 0 && r.top < window.innerHeight };
    });
    check('toast renders fixed at the top of the viewport (message CSS loaded)',
      !!toastBox && toastBox.position === 'fixed' && toastBox.inViewport,
      JSON.stringify(toastBox));

    // --- merge-image panel ---
    await navItems.nth(8).click();
    await page.waitForTimeout(200);
    check('click 合并为图片 switches panel', await page.locator('[data-tool="merge-image"]').isVisible());
    const mgText = await page.locator('[data-tool="merge-image"]').innerText();
    check('merge panel has 竖向/横向/页面背景色/图片间距',
      ['竖向', '横向', '页面背景色', '图片间距'].every((t) => mgText.includes(t)));
    check('run button in merge mode shows 开始合并', (await page.locator('#runBtn').innerText()).includes('开始合并'));

    // --- merge minimum hint (user report 2026-12-09) ---
    // A greyed-out button alone does not say why merging is unavailable;
    // a visible hint must explain that merging needs >= 2 images. The hint
    // sits ABOVE the bottom bar, in the list area (which is never full when
    // the condition is unmet), so it never squeezes the queue count or the
    // run button — the bottom-bar placement did squeeze them.
    check('merge mode, 0 images: hint says merging needs at least 2 images',
      (await page.locator('#runHint').innerText()).includes('合并至少需要 2 张图片'));
    check('merge mode, 0 images: run button disabled', await page.locator('#runBtn').isDisabled());
    const hintPos = await page.evaluate(() => {
      const hint = document.querySelector('#runHint');
      const bar = document.querySelector('.app-right-bottom');
      const btn = document.querySelector('#runBtn');
      if (!hint || !bar || !btn) return null;
      const h = hint.getBoundingClientRect(), b = bar.getBoundingClientRect(), r = btn.getBoundingClientRect();
      return { hintAboveBar: h.bottom <= b.top + 1, btnFullyVisible: r.right <= window.innerWidth && r.width > 80 };
    });
    check('merge hint sits above the bottom bar and the run button is fully visible',
      !!hintPos && hintPos.hintAboveBar && hintPos.btnFullyVisible, JSON.stringify(hintPos));
    await dropFiles(page, ['/tmp/a.png']);
    check('merge mode, 1 image: hint says add 1 more to start',
      (await page.locator('#runHint').innerText()).includes('再添加 1 张即可开始'));
    check('merge mode, 1 image: run button still disabled', await page.locator('#runBtn').isDisabled());
    await dropFiles(page, ['/tmp/b.jpg']);
    check('merge mode, 2 images: hint gone', (await page.locator('#runHint').count()) === 0);
    check('merge mode, 2 images: run button enabled', !(await page.locator('#runBtn').isDisabled()));
    // Reset the queue for the tests that follow.
    await page.locator('#clearBtn').click();
    await page.waitForTimeout(200);

    // --- preload drop-paths event (user report 2026-12-09) ---
    // The preload resolves dropped file/folder paths (the webview does not
    // populate `file.path`) and hands them to the app via this event. The
    // app must add them to the queue exactly like a file-picker selection.
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('imgbatch:drop-paths', { detail: { paths: ['/tmp/a.png'] } }));
    });
    await page.waitForTimeout(400);
    // Merge mode renders merge rows, not normal queue rows.
    check('drop-paths event adds the file to the queue', (await page.locator('.merge-image-files-item').count()) === 1, `got ${await page.locator('.merge-image-files-item').count()}`);
    check('drop-paths event: run button shows 开始合并（1）', (await page.locator('#runBtn').innerText()).includes('开始合并（1）'));
    await page.locator('#clearBtn').click();
    await page.waitForTimeout(200);

    // --- bottom-bar folder button (user report 2026-12-09) ---
    // When the list already has content, the empty state's "选择文件夹"
    // button is hidden, and the only add button (+) opened the file picker.
    // There must be a folder button in the bottom bar too.
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('imgbatch:drop-paths', { detail: { paths: ['/tmp/a.png'] } }));
    });
    await page.waitForTimeout(400);
    check('bottom bar has a folder button when the list has content', await page.locator('#addFolderBtn').isVisible());
    await page.evaluate(() => {
      window.__stub.pickFolderResult = '/tmp/folder';
      window.imgbatch.scanFolder = () => Promise.resolve(['/tmp/c.png', '/tmp/d.jpg']);
    });
    await page.locator('#addFolderBtn').click();
    await page.waitForTimeout(500);
    check('bottom-bar folder button adds the folder images to the queue',
      (await page.locator('.merge-image-files-item').count()) === 3,
      `got ${await page.locator('.merge-image-files-item').count()}`);
    await page.evaluate(() => { window.__stub.pickFolderResult = null; });
    await page.locator('#clearBtn').click();
    await page.waitForTimeout(200);

    // --- queue natural sort (user report 2026-12-11) ---
    // Files arrive in readdir / picker (lexicographic) order — 1, 10, 11,
    // 2 — but the queue must show natural order: 1, 2, 3 … 10, 11.
    await navItems.nth(0).click();
    await dropFiles(page, ['/tmp/1.png', '/tmp/10.png', '/tmp/11.png', '/tmp/2.png', '/tmp/3.png']);
    await page.waitForTimeout(400);
    const queueNames = await page.locator('.image-files-item').evaluateAll((rows) =>
      rows.map((r) => (r.querySelector('.image-files-item-name > div:first-child') || {}).textContent || '').map((s) => s.trim()));
    check('queue is in natural filename order (1, 2, 3, 10, 11)',
      JSON.stringify(queueNames) === JSON.stringify(['1.png', '2.png', '3.png', '10.png', '11.png']),
      `got ${JSON.stringify(queueNames)}`);
    await page.locator('#clearBtn').click();
    await page.waitForTimeout(200);

    // --- crop panel ---
    await navItems.nth(6).click();
    // rect fields are v-show hidden in ratio mode, so read textContent
    const cropText = await page.locator('[data-tool="crop"]').evaluate((el) => el.textContent || '');
    check('crop panel has 按比例裁剪/截取/裁剪比例/开始位置',
      ['按比例裁剪', '截取', '裁剪比例', '开始位置 - 距离左边', '截取宽度'].every((t) => cropText.includes(t)));
    check('manual crop is merged into the crop panel (开始手动裁剪 button, no nav item)',
      (await page.locator('#manualCropStartBtn').count()) === 1
      && !(await page.locator('#navList').innerText()).match(/^\s*手动裁剪\s*$/m));

    // --- rotate panel ---
    await navItems.nth(7).click();
    const rotText = await page.locator('[data-tool="rotate"]').innerText();
    check('rotate panel has 图片旋转角度/左右翻转/上下翻转',
      ['图片旋转角度', '左右翻转', '上下翻转'].every((t) => rotText.includes(t)));
    const knobLeft = await page.locator('#angleKnob').evaluate((el) => el.style.left);
    check('angle dial knob positioned', !!knobLeft, knobLeft);
    check('rotate panel has no angle slider (thumb button removed)',
      (await page.locator('[data-tool="rotate"] .el-slider').count()) === 0);
    check('rotate panel has a direct angle input-number',
      (await page.locator('[data-tool="rotate"] .el-input-number').count()) === 1);
    check('rotate panel is titled 旋转及翻转',
      (await page.locator('#navList').innerText()).includes('旋转及翻转'));
    check('flip is merged away (no 翻转 nav item)',
      !(await page.locator('#navList').innerText()).match(/^\s*翻转\s*$/m));
    // common angle presets
    const presetLabels = await page.locator('[data-tool="rotate"] .seg-field .el-radio-button').allInnerTexts();
    check('rotate presets are -180/-90/-45/0/45/90/180',
      JSON.stringify(presetLabels.map((t) => t.trim())) === JSON.stringify(['-180°', '-90°', '-45°', '0°', '45°', '90°', '180°']),
      presetLabels.join(','));
    await page.locator('[data-tool="rotate"] .seg-field .el-radio-button', { hasText: /^90°$/ }).click();
    await page.waitForTimeout(200);
    check('clicking 90° preset sets angle to 90',
      (await page.locator('[data-tool="rotate"] .el-input-number input').inputValue()) === '90');
    check('90° preset highlights as active',
      (await page.locator('[data-tool="rotate"] .seg-field .el-radio-button.is-active').innerText()).includes('90°'));
    await page.locator('[data-tool="rotate"] .seg-field .el-radio-button', { hasText: /^-180°$/ }).click();
    await page.waitForTimeout(200);
    check('clicking -180° preset sets angle to -180',
      (await page.locator('[data-tool="rotate"] .el-input-number input').inputValue()) === '-180');

    // --- resize panel ---
    await navItems.nth(2).click();
    const rsText = await page.locator('[data-tool="resize"]').innerText();
    check('resize panel has 缩放方式/自动等比缩放/保存为常用尺寸',
      ['缩放方式', '自动等比缩放', '保存为常用尺寸'].every((t) => rsText.includes(t)));
    check('resize auto-ratio is an el-switch',
      (await page.locator('[data-tool="resize"] .el-switch').count()) === 1);

    // --- format panel + ICO ---
    await navItems.nth(1).click();
    check('format panel has 目标图片格式', (await page.locator('[data-tool="format"]').innerText()).includes('目标图片格式'));
    await page.locator('#formatGroup .el-radio-button', { hasText: 'ICO' }).click();
    await page.waitForTimeout(200);
    check('selecting ICO shows ICO options', await page.locator('#icoOptions').isVisible());
    const icoText = await page.locator('#icoOptions').innerText();
    check('ICO options have favicon/app.ico/app.icns',
      ['favicon.ico', 'app.ico', 'app.icns'].every((t) => icoText.includes(t)));
    check('ICO sizes use el-checkbox-group',
      (await page.locator('#icoOptions .el-checkbox-group').count()) === 1);

    // --- settings dialog ---
    await page.locator('#settingsBtn').click();
    await page.locator('.el-dialog').waitFor({ state: 'visible', timeout: 5000 });
    const dlgText = await page.locator('.el-dialog').first().innerText();
    check('settings dialog opens', dlgText.includes('图片处理输出路径'));
    check('settings has 下载目录/图片目录/桌面',
      ['下载目录', '图片目录', '桌面'].every((t) => dlgText.includes(t)));
    check('settings output root uses el-radio-group',
      (await page.locator('.el-dialog .el-radio-group').count()) >= 1);
    check('settings perf mode uses el-select',
      (await page.locator('.el-dialog .el-select').count()) === 1);
    // Settings output-root radios must stay selected after clicking: the old
    // outputRootKind() read any stored real path back as 'custom', so the
    // radio snapped back to 选择其他位置 after every click.
    const radioChecked = async (label) => page.locator('.el-dialog .el-radio', { hasText: label }).evaluate((el) => el.classList.contains('is-checked'));
    const settingsHint = async () => page.locator('#settingsOutputPath').innerText();
    await page.locator('.el-dialog .el-radio', { hasText: '下载目录' }).click();
    await page.waitForTimeout(300);
    check('settings: 下载目录 stays selected', await radioChecked('下载目录'));
    check('settings: 下载目录 shows default hint', (await settingsHint()).includes('当前为默认下载目录'));
    await page.locator('.el-dialog .el-radio', { hasText: '图片目录' }).click();
    await page.waitForTimeout(300);
    check('settings: 图片目录 stays selected', await radioChecked('图片目录'));
    check('settings: 图片目录 shows its path', (await settingsHint()).includes('/tmp/pictures'));
    await page.locator('.el-dialog .el-radio', { hasText: '桌面' }).click();
    await page.waitForTimeout(300);
    check('settings: 桌面 stays selected', await radioChecked('桌面'));
    check('settings: 桌面 shows its path', (await settingsHint()).includes('/tmp/desktop'));
    await page.evaluate(() => { window.__stub.pickFolderResult = '/tmp/custom'; });
    await page.locator('.el-dialog .el-radio', { hasText: '选择其他位置' }).click();
    await page.waitForTimeout(300);
    check('settings: 选择其他位置 stays selected', await radioChecked('选择其他位置'));
    check('settings: 选择其他位置 shows picked path', (await settingsHint()).includes('/tmp/custom'));
    await page.evaluate(() => { window.__stub.pickFolderResult = null; });
    await page.locator('.el-dialog .el-radio', { hasText: '下载目录' }).click();
    await page.waitForTimeout(300);
    check('settings: back to 下载目录 stays selected', await radioChecked('下载目录'));
    await page.locator('#settingsCloseBtn').click();
    await page.waitForTimeout(500);
    check('settings dialog closes', (await page.locator('.el-dialog:visible').count()) === 0);

    // --- queue flow: drop 2 files ---
    await navItems.nth(0).click();
    await dropFiles(page, ['/tmp/a.png', '/tmp/b.jpg']);
    const rows = page.locator('.image-files-item');
    check('drop adds 2 queue rows', (await rows.count()) === 2, `got ${await rows.count()}`);
    const rowBox = await rows.first().boundingBox();
    check('queue row is 44px high', rowBox && Math.round(rowBox.height) === 44, rowBox ? `${rowBox.height}px` : 'no box');
    const rowText = await rows.first().innerText();
    check('row shows name + size + dims', rowText.includes('a.png') && rowText.includes('800'));
    check('row has 效果 button', (await rows.first().locator('.image-files-item-effect').count()) === 1);
    // A1: effect button is 12px / 28px tall with >= 4.5:1 text contrast
    const effStyle = await page.evaluate(() => {
      const btn = document.querySelector('.image-files-item-effect');
      const row = document.querySelector('.image-files-item');
      if (!btn || !row) return null;
      const cs = getComputedStyle(btn);
      return {
        fontSize: cs.fontSize, height: Math.round(btn.getBoundingClientRect().height),
        color: cs.color, bg: cs.backgroundColor, rowBg: getComputedStyle(row).backgroundColor,
      };
    });
    // composite the translucent pill bg over the (possibly translucent)
    // selected-row bg over white, then contrast text vs that
    let effRatio = 0;
    if (effStyle) {
      const pill = parseRgba(effStyle.bg);
      const row = parseRgba(effStyle.rowBg);
      const white = [255, 255, 255, 1];
      const effBg = compositeOver(pill, [...compositeOver(row, white), 1]);
      effRatio = contrastRatio(effStyle.color, `rgb(${effBg.join(', ')})`);
    }
    check('A1 effect button is 12px / 28px with >= 4.5:1 contrast',
      !!effStyle && effStyle.fontSize === '12px' && effStyle.height === 28 && effRatio >= 4.5,
      JSON.stringify(effStyle) + ` ratio=${effRatio.toFixed(2)}`);
    // A2: dims text on a selected row is darkened to #48484A
    await rows.first().click();
    await page.waitForTimeout(200);
    const dimsColor = await page.evaluate(() => {
      const el = document.querySelector('.image-files-item.selected .image-files-item-extend');
      return el ? getComputedStyle(el).color : null;
    });
    check('A2 selected-row dims text is #48484A', dimsColor === 'rgb(72, 72, 74)', String(dimsColor));

    // --- 效果 button shows loading while the preview runs ---
    await page.evaluate(() => {
      window.imgbatch.previewOperation = () => new Promise((res) => setTimeout(() => res({ dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', width: 800, height: 600, size: 90000 }), 600));
    });
    await rows.first().locator('.image-files-item-effect').click();
    await page.waitForTimeout(200);
    check('效果 button shows 处理中 while preview runs',
      (await rows.first().locator('.image-files-item-effect').innerText()) === '处理中');
    check('效果 button is disabled while preview runs',
      await rows.first().locator('.image-files-item-effect').isDisabled());
    await page.waitForTimeout(900);
    check('effect viewer opens after the preview finishes', await page.locator('#effectViewer').isVisible());
    await page.locator('#effectCloseBtn').click();
    await page.waitForTimeout(200);
    check('效果 button back to 效果 after the preview finishes',
      (await rows.first().locator('.image-files-item-effect').innerText()) === '效果');
    check('bottom bar shows 图片读取 2 张', (await page.locator('#queueCount').innerText()).includes('2'));
    check('run button shows 开始处理（2）', (await page.locator('#runBtn').innerText()).includes('开始处理（2）'));
    check('run button enabled', !(await page.locator('#runBtn').isDisabled()));

    // --- effect preview ---
    await rows.first().locator('.image-files-item-effect').click();
    await page.locator('#effectViewer').waitFor({ state: 'visible', timeout: 5000 });
    check('效果 button opens effect viewer', await page.locator('#effectViewer').isVisible());
    check('effect viewer label 处理后效果预览', (await page.locator('#effectLabel').innerText()).includes('处理后效果预览'));
    await page.locator('#effectCloseBtn').click();
    await page.waitForTimeout(200);

    // --- J1: small preview image is upscaled (short side >= 320px) ---
    await page.evaluate((quad) => {
      window.imgbatch.previewOperation = () => Promise.resolve({ dataUrl: quad, width: 200, height: 100, size: 12345 });
    }, makeQuadrantPngDataUrl());
    await rows.first().locator('.image-files-item-effect').click();
    await page.locator('#effectViewer').waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(400);
    const effImgBox = await page.evaluate(() => {
      const el = document.querySelector('#effectImg');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    check('J1 small effect preview upscales to 640x320 (short side 320)',
      !!effImgBox && effImgBox.w === 640 && effImgBox.h === 320, JSON.stringify(effImgBox));
    await page.locator('#effectCloseBtn').click();
    await page.waitForTimeout(200);

    // --- effect preview failure shows a persistent error in the viewer ---
    await page.evaluate(() => {
      window.imgbatch.previewOperation = () => Promise.reject(new Error('截取超出图片尺寸'));
    });
    await rows.first().locator('.image-files-item-effect').click();
    await page.locator('#effectViewer').waitFor({ state: 'visible', timeout: 5000 });
    check('failed preview opens the viewer with the error (not just a toast)',
      await page.locator('#effectError').isVisible());
    check('failed preview shows the error message',
      (await page.locator('#effectError').innerText()).includes('截取超出图片尺寸'));
    check('failed preview label names the file',
      (await page.locator('#effectLabel').innerText()).includes('效果预览失败'));
    await page.locator('#effectCloseBtn').click();
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      window.imgbatch.previewOperation = () => Promise.resolve({ dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', width: 800, height: 600, size: 90000 });
    });

    const endDialog = page.locator('.el-dialog', { hasText: '批量处理完成' });
    // --- compress mode toggle: quality vs target size (mutually exclusive) ---
    const qualityInput = page.locator('[data-tool="compress"] .form-slider-row input');
    const targetInput = page.locator('[data-tool="compress"] .form-row-line input');
    // the mode toggle must not sit flush against the top of the panel
    const toggleGap = await page.evaluate(() => {
      const t = document.querySelector('#compressMode');
      const panel = document.querySelector('[data-tool="compress"]');
      if (!t || !panel) return -1;
      return Math.round(t.getBoundingClientRect().top - panel.getBoundingClientRect().top);
    });
    check('compress mode toggle has breathing room from the panel top',
      toggleGap >= 10, `gap=${toggleGap}`);
    // the toggle must not leave a large empty gap before the quality label
    // (a 42px margin-bottom on the toggle once made this ~62px)
    const toggleToQuality = await page.evaluate(() => {
      const t = document.querySelector('#compressMode');
      const l = document.querySelector('[data-tool="compress"] .form-control > div:first-child');
      if (!t || !l) return -1;
      return Math.round(l.getBoundingClientRect().top - t.getBoundingClientRect().bottom);
    });
    check('compress mode toggle to quality label gap is small',
      toggleToQuality >= 0 && toggleToQuality < 40, `gap=${toggleToQuality}`);
    check('compress defaults to quality mode: quality enabled, target disabled',
      !(await qualityInput.isDisabled()) && (await targetInput.isDisabled()));
    await page.locator('#compressMode .el-radio-button', { hasText: '按目标大小' }).click();
    await page.waitForTimeout(300);
    check('target mode: quality disabled, target enabled',
      (await qualityInput.isDisabled()) && !(await targetInput.isDisabled()));
    check('target mode without a number hints to fill it',
      await page.locator('#compressTargetHint').isVisible());
    // stub items are 123456 bytes (~120.6 KB): 10 KB and 500 KB are far
    // off, 100 KB is close
    const setTarget = async (v) => {
      await targetInput.fill(String(v));
      await targetInput.press('Enter');
      await page.waitForTimeout(300);
    };
    await setTarget(10);
    check('target far below source size warns about slow processing + deviation',
      await page.locator('#compressGapWarning').isVisible()
      && (await page.locator('#compressGapWarning').innerText()).includes('相差较大'));
    await setTarget(100);
    check('target close to source size shows no gap warning',
      (await page.locator('#compressGapWarning').count()) === 0);
    // B2: the plain hint line is left-aligned like every other label
    // (checked here while no warning is shown, so the hint is last)
    const hintAlign = await page.evaluate(() => {
      const el = document.querySelector('.compress-box > div:last-child:not(.form-warning)');
      return el ? getComputedStyle(el).textAlign : null;
    });
    check('B2 compress hint is left-aligned', hintAlign === 'left', String(hintAlign));
    await setTarget(500);
    check('target far above source size warns as well',
      await page.locator('#compressGapWarning').isVisible());
    // B1: the gap warning must actually render orange + left-aligned with
    // a warning icon (v1.0.6–1.0.9 it was overridden to grey centred text)
    const warnStyle = await page.evaluate(() => {
      const el = document.querySelector('#compressGapWarning');
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { color: cs.color, textAlign: cs.textAlign, hasIcon: !!el.querySelector('svg.warn-icon') };
    });
    check('B1 gap warning is orange #9A5200, left-aligned, has warning icon',
      !!warnStyle && warnStyle.color === 'rgb(154, 82, 0)' && (warnStyle.textAlign === 'left' || warnStyle.textAlign === 'start') && warnStyle.hasIcon,
      JSON.stringify(warnStyle));
    // run in target mode sends only maxSize (no quality)
    await page.evaluate(() => { window.__stub.runOps = []; });
    await page.locator('#runBtn').click();
    await endDialog.waitFor({ state: 'visible', timeout: 5000 });
    // J2: rows must be reconciled to done from the batch result even
    // though the stub never calls onProgress
    check('J2 queue rows show done after run (no onProgress from stub)',
      (await page.locator('.image-files-item .row-status.ok').count()) === 2,
      `ok=${await page.locator('.image-files-item .row-status.ok').count()}`);
    const targetRun = await page.evaluate(() => window.__stub.runOps);
    check('target-mode run sends only maxSize',
      targetRun.length === 1 && targetRun[0].op === 'compress' && targetRun[0].params.maxSize === 500 && targetRun[0].params.quality === undefined,
      JSON.stringify(targetRun));
    await page.locator('#endContinueBtn').click();
    await page.waitForTimeout(300);
    // back to quality mode: run sends only quality (leftover target ignored)
    await page.locator('#compressMode .el-radio-button', { hasText: '按质量' }).click();
    await page.waitForTimeout(300);
    check('back to quality mode: quality enabled, target disabled',
      !(await qualityInput.isDisabled()) && (await targetInput.isDisabled()));
    await page.evaluate(() => { window.__stub.runOps = []; });
    await page.locator('#runBtn').click();
    await endDialog.waitFor({ state: 'visible', timeout: 5000 });
    const qualityRun = await page.evaluate(() => window.__stub.runOps);
    check('quality-mode run sends only quality (target not leaked)',
      qualityRun.length === 1 && qualityRun[0].op === 'compress' && typeof qualityRun[0].params.quality === 'number' && qualityRun[0].params.maxSize === undefined,
      JSON.stringify(qualityRun));
    await page.locator('#endContinueBtn').click();
    await page.waitForTimeout(300);

    // --- run -> end dialog ---
    await page.locator('#runBtn').click();
    await endDialog.waitFor({ state: 'visible', timeout: 5000 });
    const endTitle = await endDialog.locator('.el-dialog__title').innerText();
    check('end dialog opens after run', endTitle.includes('批量处理完成'));
    check('end dialog title counts 2 成功，0 张失败', endTitle.includes('2 张成功，0 张失败'), endTitle);
    check('end dialog has diff rows', (await page.locator('.end-diff-list-row').count()) === 2);
    const footText = await page.locator('.end-dialog-footer').innerText();
    check('end dialog footer has 继续处理/替换原图/显示结果',
      ['继续处理', '替换原图', '显示结果'].every((t) => footText.includes(t)));
    // footer output path truncates with ellipsis on one line (CJK text
    // wraps freely without nowrap) and keeps the full path as a tooltip
    const pathBox = await page.evaluate(() => {
      const el = document.querySelector('#endOutputPath');
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { whiteSpace: cs.whiteSpace, textOverflow: cs.textOverflow, h: Math.round(r.height), title: el.getAttribute('title') };
    });
    check('footer output path is one line with ellipsis + full-path tooltip',
      !!pathBox && pathBox.whiteSpace === 'nowrap' && pathBox.textOverflow === 'ellipsis' && pathBox.h <= 24 && (pathBox.title || '').length > 0,
      JSON.stringify(pathBox));

    // --- replace originals ---
    await page.locator('#endReplaceBtn').click();
    await page.waitForTimeout(300);
    check('replace confirm dialog opens', (await page.locator('.el-dialog:visible').count()) === 2);
    await page.locator('#replaceConfirmBtn').click();
    await page.waitForTimeout(500);
    check('replace originals toast reports success',
      await page.locator('.el-message', { hasText: '已成功替换原图' }).isVisible());
    const replaceCalls = await page.evaluate(() => window.__stub.replaceCalls);
    check('replaceOriginals bridge called once', replaceCalls === 1, `calls=${replaceCalls}`);

    // --- rotate + flip in a single pass (no second flip run) ---
    await navItems.nth(7).click();
    await page.waitForTimeout(200);
    // H1: flip controls are switches now (same pattern as 自动等比缩放).
    // The id lands on the hidden switch input, so click the switch root.
    check('H1 flip controls are switches with text labels',
      (await page.locator('#rotateFlipH').getAttribute('role')) === 'switch'
      && (await page.locator('[data-tool="rotate"] .form-row-line label').count()) === 2);
    await page.locator('.el-switch:has(#rotateFlipH)').click();
    check('左右翻转 switch turns on', (await page.locator('#rotateFlipH').getAttribute('aria-checked')) === 'true');
    await page.evaluate(() => { window.__stub.runOps = []; });
    await page.locator('#runBtn').click();
    await page.locator('.el-dialog', { hasText: '批量处理完成' }).waitFor({ state: 'visible', timeout: 5000 });
    const runOps = await page.evaluate(() => window.__stub.runOps);
    check('rotate+flip runs as one rotate op (no second flip run)',
      runOps.length === 1 && runOps[0].op === 'rotate' && runOps[0].params.flipH === true && runOps[0].params.flipV === false,
      JSON.stringify(runOps));
    await page.locator('#endContinueBtn').click();
    await page.waitForTimeout(200);

    // --- merge mode rows ---
    await page.locator('#runBtn').click();
    await page.locator('.el-dialog', { hasText: '批量处理完成' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#endContinueBtn').click();
    await page.waitForTimeout(200);
    await navItems.nth(8).click();
    await page.waitForTimeout(200);
    const mrows = page.locator('.merge-image-files-item');
    check('merge mode shows 2 rows', (await mrows.count()) === 2, `got ${await mrows.count()}`);
    const mBox = await mrows.first().boundingBox();
    check('merge row is 100px high', mBox && Math.round(mBox.height) === 100, mBox ? `${mBox.height}px` : 'no box');
    check('merge row has drag handle', (await mrows.first().locator('.merge-image-files-item-handle').count()) === 1);
    check('merge row shows 80x80 thumb img', (await mrows.first().locator('img').count()) === 1);

    // --- merge drag reorder ---
    const before = await page.locator('.merge-image-files-item .merge-image-files-item-info > div:first-child').allInnerTexts();
    await mrows.first().dragTo(mrows.nth(1));
    await page.waitForTimeout(300);
    const after = await page.locator('.merge-image-files-item .merge-image-files-item-info > div:first-child').allInnerTexts();
    check('drag reorder swaps merge rows', before.length === 2 && after.length === 2 && before[0] === after[1] && before[1] === after[0], `${before} -> ${after}`);

    // --- live entry: files arriving while the plugin is already open
    // (super panel) must enter the queue via the imgbatch:enter event
    await navItems.nth(0).click();
    await page.waitForTimeout(200);
    const rowsBefore = await page.locator('.image-files-item').count();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('imgbatch:enter', { detail: ['/tmp/c.png', '/tmp/d.png'] })));
    await page.waitForTimeout(500);
    const rowsAfter = await page.locator('.image-files-item').count();
    check('super-panel entry while open adds files to the queue',
      rowsAfter === rowsBefore + 2, `${rowsBefore} -> ${rowsAfter}`);
    // same files again: deduped, no duplicates
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('imgbatch:enter', { detail: ['/tmp/c.png', '/tmp/d.png'] })));
    await page.waitForTimeout(500);
    check('re-entering the same files does not duplicate them',
      (await page.locator('.image-files-item').count()) === rowsAfter);

    // --- layout fixes: nav icon, KB row, equal buttons, wrapping segmented + padding grid ---
    // every nav item (incl. 格式转换) renders an icon svg
    let navIconsOk = true;
    for (let i = 0; i < 11; i++) {
      if ((await navItems.nth(i).locator('.app-navigation-icon svg').count()) !== 1) navIconsOk = false;
    }
    check('all 11 nav items have an icon svg (incl. 格式转换)', navIconsOk);
    // compress target-size input is 200px wide and KB sits right next to it
    await navItems.nth(0).click();
    await page.waitForTimeout(200);
    const sizeBox = await page.locator('[data-tool="compress"] .form-row-line .el-input-number').first().boundingBox();
    const kbBox = await page.locator('[data-tool="compress"] .form-note', { hasText: 'KB' }).boundingBox();
    check('target-size input is 200px wide', sizeBox && Math.round(sizeBox.width) === 200, sizeBox ? `${sizeBox.width}px` : 'no box');
    check('KB sits next to the input (gap < 30px)', !!(sizeBox && kbBox && kbBox.x - (sizeBox.x + sizeBox.width) < 30), kbBox && sizeBox ? `gap=${Math.round(kbBox.x - (sizeBox.x + sizeBox.width))}px` : 'no box');
    // empty-state buttons are the same width (clear the queue first via 清空)
    await page.locator('#clearBtn').click();
    await page.waitForTimeout(200);
    const addBox = await page.locator('#emptyAddBtn').boundingBox();
    const folderBox = await page.locator('#emptyFolderBtn').boundingBox();
    check('empty-state buttons have equal width', !!(addBox && folderBox && Math.round(addBox.width) === Math.round(folderBox.width)), addBox && folderBox ? `${addBox.width}x${folderBox.width}` : 'no box');

    // narrow window: segmented groups wrap instead of truncating
    await page.setViewportSize({ width: 640, height: 860 });
    await page.waitForTimeout(300);
    await navItems.nth(1).click();
    await page.waitForTimeout(200);
    const fmtLabels = await page.locator('#formatGroup .el-radio-button').allInnerTexts();
    check('format options show full labels at 640px (no ellipsis)',
      JSON.stringify(fmtLabels.map((t) => t.trim())) === JSON.stringify(['PNG', 'JPG', 'WebP', 'TIFF', 'AVIF', 'GIF', 'BMP', 'ICO']),
      fmtLabels.join(','));
    const fmtBox = await page.locator('#formatGroup').boundingBox();
    check('format group wraps to multiple rows at 640px', !!(fmtBox && fmtBox.height > 40), fmtBox ? `${fmtBox.height}px` : 'no box');
    await page.locator('#formatGroup .el-radio-button', { hasText: 'ICO' }).click();
    await page.waitForTimeout(200);
    check('wrapped second-row option (ICO) can be selected',
      (await page.locator('#formatGroup .el-radio-button.is-active').innerText()).includes('ICO'));
    // padding margins are a 2x2 grid at normal width — no clipped inputs
    await page.setViewportSize({ width: 1000, height: 860 });
    await page.waitForTimeout(300);
    await navItems.nth(5).click();
    await page.waitForTimeout(200);
    check('padding background colour defaults to white',
      (await page.locator('[data-tool="padding"] .color-hex').first().innerText()) === '#FFFFFF');
    check('colour swatch shows no arrow glyph inside',
      (await page.locator('[data-tool="padding"] .el-color-picker__icon').evaluateAll((els) => els.length >= 1 && els.every((el) => getComputedStyle(el).display === 'none'))) === true);
    const padInputs = page.locator('[data-tool="padding"] .form-grid-2 .el-input-number');
    const padCount = await padInputs.count();
    let padOk = padCount === 4;
    for (let i = 0; i < padCount; i++) {
      const b = await padInputs.nth(i).boundingBox();
      if (!b || b.width < 100) padOk = false;
    }
    check('padding margins are 4 full-width inputs in a 2x2 grid', padOk, `count=${padCount}`);
    // F1: opacity 100 must show fully in the SliderField number box
    // (was clipped to "10": inner input 15px wide, content needs 23px)
    const padOpacityInput = page.locator('[data-tool="padding"] .form-slider-row .el-input-number input').first();
    await padOpacityInput.fill('100');
    await padOpacityInput.press('Enter');
    await page.waitForTimeout(300);
    const opBox = await page.evaluate(() => {
      const el = document.querySelector('[data-tool="padding"] .form-slider-row .el-input-number input');
      if (!el) return null;
      return { value: el.value, sw: el.scrollWidth, cw: el.clientWidth };
    });
    check('F1 opacity 100 shows fully in the number box (not clipped to "10")',
      !!opBox && opBox.value === '100' && opBox.sw <= opBox.cw, JSON.stringify(opBox));

    // E1: watermark preset row at 1000px — the select keeps >= 140px.
    // (The id lands on the inner input; measure the .el-select root.)
    await navItems.nth(3).click();
    await page.waitForTimeout(200);
    const wmSelBox = await page.locator('.el-select:has(#commonWmSelect)').boundingBox();
    check('E1 watermark preset select keeps >= 140px at 1000px width',
      !!wmSelBox && wmSelBox.width >= 140, wmSelBox ? `${wmSelBox.width}px` : 'no box');

    // --- dark mode: primary button contrast (A4) + dark nav (A6) ---
    const darkPage = await browser.newPage({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark' });
    const darkErrors = [];
    darkPage.on('console', (m) => { if (m.type() === 'error') darkErrors.push(m.text()); });
    darkPage.on('pageerror', (e) => darkErrors.push('PAGEERROR: ' + e.message));
    await darkPage.goto(url, { waitUntil: 'networkidle' });
    await darkPage.waitForSelector('#navList li', { timeout: 10000 });
    await dropFiles(darkPage, ['/tmp/a.png', '/tmp/b.jpg']);
    const runBtnDark = await darkPage.evaluate(() => {
      const el = document.querySelector('#runBtn');
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { color: cs.color, bg: cs.backgroundColor };
    });
    const darkRatio = runBtnDark ? contrastRatio(runBtnDark.color, runBtnDark.bg) : 0;
    check('A4 dark primary button contrast >= 4.5:1',
      !!runBtnDark && runBtnDark.bg === 'rgb(0, 102, 204)' && darkRatio >= 4.5,
      JSON.stringify(runBtnDark) + ` ratio=${darkRatio.toFixed(2)}`);
    // A6: dark selected nav text is the brighter #64D2FF
    await darkPage.locator('#navList > li > div:not(.nav-divider)').nth(0).click();
    await darkPage.waitForTimeout(200);
    const navSelDark = await darkPage.evaluate(() => {
      const el = document.querySelector('#navList .Mui-selected');
      return el ? getComputedStyle(el).color : null;
    });
    check('A6 dark selected nav text is #64D2FF', navSelDark === 'rgb(100, 210, 255)', String(navSelDark));
    check('dark page has no window errors', darkErrors.length === 0, darkErrors.join(' | '));
    await darkPage.close();

    check('no window errors', errors.length === 0, errors.join(' | '));
    console.log(`\n${pass} passed, ${fail} failed.`);
    process.exit(fail ? 1 : 0);
  } finally {
    await browser.close();
    close();
  }
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
