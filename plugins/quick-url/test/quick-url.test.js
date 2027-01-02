'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const UrlParser = require('../lib/url-parser');
const Bookmarks = require('../lib/bookmarks');
const DynamicFeatures = require('../lib/dynamic-features');
const Opener = require('../lib/opener');
const SearchEngines = require('../lib/search-engines');
const Clipboard = require('../lib/clipboard');
const pluginJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8')
);

// Replicate ZTools shared/commandContextShared.ts parseMatchPattern(..., { preserveFlags: true })
function ztoolsParseMatchPattern(pattern) {
  const slashMatch = pattern.match(/^\/(.*)\/([dgimsuvy]*)$/);
  assert.ok(slashMatch, `invalid ZTools regex pattern: ${pattern}`);
  const rx = new RegExp(slashMatch[1], slashMatch[2]);
  rx.lastIndex = 0;
  return rx;
}

test('parses explicit web, localhost, LAN IP, IPv6, shorthand ports and browser-internal URLs', () => {
  const cases = [
    ['https://github.com/ZToolsCenter/ZTools', 'https://github.com/ZToolsCenter/ZTools', 'web'],
    ['http://127.0.0.1:8080/api?v=1', 'http://127.0.0.1:8080/api?v=1', 'localhost'],
    ['127.0.0.1', 'http://127.0.0.1/', 'localhost'],
    ['192.168.31.10:3000/admin', 'http://192.168.31.10:3000/admin', 'lan-ip'],
    ['10.0.0.1', 'http://10.0.0.1/', 'lan-ip'],
    ['172.16.8.1:9000', 'http://172.16.8.1:9000/', 'lan-ip'],
    ['0.0.0.0:8000', 'http://0.0.0.0:8000/', 'localhost'],
    ['localhost', 'http://localhost/', 'localhost'],
    ['app.localhost:5173', 'http://app.localhost:5173/', 'localhost'],
    [':5173', 'http://localhost:5173/', 'localhost'],
    [':8080/docs?q=1#top', 'http://localhost:8080/docs?q=1#top', 'localhost'],
    ['[::1]:3000/test', 'http://[::1]:3000/test', 'localhost'],
    ['[fe80::1]:8080', 'http://[fe80::1]:8080/', 'lan-ip'],
    ['nas.local:5000', 'http://nas.local:5000/', 'lan-ip'],
    ['myserver:8080/panel', 'http://myserver:8080/panel', 'lan-ip'],
    ['baidu.com', 'https://baidu.com/', 'web'],
    ['//docs.python.org/3/', 'https://docs.python.org/3/', 'web'],
    ['//localhost:3000/home', 'http://localhost:3000/home', 'localhost'],
    ['view-source:https://example.com', 'view-source:https://example.com/', 'browser-internal'],
    ['chrome://settings/passwords', 'chrome://settings/passwords', 'browser-internal'],
    ['edge://flags', 'edge://flags', 'browser-internal'],
    ['about:blank', 'about:blank', 'browser-internal'],
    ['ftp://ftp.example.com/pub', 'ftp://ftp.example.com/pub', 'web']
  ];

  for (const [input, expectedOpenUrl, expectedKind] of cases) {
    const parsed = UrlParser.parseBrowserTarget(input);
    assert.equal(parsed.ok, true, `expected ${input} to parse, got ${parsed.reason}`);
    assert.equal(parsed.openUrl, expectedOpenUrl, `openUrl mismatch for ${input}`);
    assert.equal(parsed.kind, expectedKind, `kind mismatch for ${input}`);
  }
});

test('supports full-width punctuation tolerance and Chinese IDN URLs', () => {
  const fwScheme = UrlParser.parseBrowserTarget('https：//example.com/test');
  assert.equal(fwScheme.ok, true);
  assert.equal(fwScheme.openUrl, 'https://example.com/test');

  const fwLocal = UrlParser.parseBrowserTarget('localhost：3000');
  assert.equal(fwLocal.ok, true);
  assert.equal(fwLocal.openUrl, 'http://localhost:3000/');

  const fwIp = UrlParser.parseBrowserTarget('192。168。1。1：8080');
  assert.equal(fwIp.ok, true);
  assert.equal(fwIp.openUrl, 'http://192.168.1.1:8080/');
  assert.ok(fwIp.autoTokens.includes('192.168.1.1'));
  assert.ok(fwIp.autoTokens.includes('8080'));

  const idn = UrlParser.parseBrowserTarget('中文.cn/页面');
  assert.equal(idn.ok, true);
  assert.ok(idn.autoTokens.includes('中文'), 'IDN should preserve original Chinese label token');
});

test('parses local web file paths (quoted Windows, UNC, POSIX, ~/, file:///) and extracts root folder cleanly', () => {
  const winQuoted = UrlParser.parseBrowserTarget('"F:\\Workspace\\项目\\demo-site\\dist\\index.html"');
  assert.equal(winQuoted.ok, true);
  assert.equal(winQuoted.kind, 'local-file');
  assert.equal(winQuoted.localPath, 'F:\\Workspace\\项目\\demo-site\\dist\\index.html');
  assert.equal(winQuoted.rootFolder, 'demo-site');
  assert.deepEqual(winQuoted.autoTokens, ['demo-site']);

  const desktopNested = UrlParser.parseBrowserTarget('C:\\Users\\alice\\Desktop\\client-preview\\pages\\pricing.html?tab=2#vip');
  assert.equal(desktopNested.ok, true);
  assert.equal(desktopNested.rootFolder, 'client-preview');
  assert.equal(desktopNested.search, '?tab=2');
  assert.equal(desktopNested.hash, '#vip');
  assert.ok(desktopNested.autoTokens.includes('client-preview'));
  assert.ok(desktopNested.autoTokens.includes('pricing'));
  assert.equal(desktopNested.autoTokens.includes('users'), false);
  assert.equal(desktopNested.autoTokens.includes('alice'), false);
  assert.equal(desktopNested.autoTokens.includes('desktop'), false);
  assert.equal(desktopNested.autoTokens.includes('pages'), false);

  const desktopDirect = UrlParser.parseBrowserTarget('C:\\Users\\alice\\Desktop\\quick-demo.html');
  assert.equal(desktopDirect.ok, true);
  assert.equal(desktopDirect.rootFolder, '');
  assert.deepEqual(desktopDirect.autoTokens, ['quick-demo']);

  const unc = UrlParser.parseBrowserTarget('\\\\nas-server\\share\\report-portal\\build\\index.html');
  assert.equal(unc.ok, true);
  assert.equal(unc.openUrl, 'file://nas-server/share/report-portal/build/index.html');
  assert.equal(unc.rootFolder, 'report-portal');
  assert.ok(unc.autoTokens.includes('report-portal'));

  const posix = UrlParser.parseBrowserTarget('/Users/alice/workspace/landing-page/public/index.html');
  assert.equal(posix.ok, true);
  assert.equal(posix.openUrl, 'file:///Users/alice/workspace/landing-page/public/index.html');
  assert.equal(posix.rootFolder, 'landing-page');

  const homePath = UrlParser.parseBrowserTarget('~/my-docs/index.html', { homedir: 'C:\\Users\\alice' });
  assert.equal(homePath.ok, true);
  assert.equal(homePath.localPath, 'C:\\Users\\alice\\my-docs\\index.html');
  assert.equal(homePath.rootFolder, 'my-docs');

  const encodedFileUrl = UrlParser.parseBrowserTarget('file:///F:/%E9%A1%B9%E7%9B%AE/index.html');
  assert.equal(encodedFileUrl.ok, true);
  assert.equal(encodedFileUrl.localPath, 'F:\\项目\\index.html');
  assert.equal(encodedFileUrl.rootFolder, '项目');
  assert.deepEqual(encodedFileUrl.autoTokens, ['项目']);
});

test('rejects unsafe schemes, code filenames, emails, versions, time strings and normal Chinese phrases', () => {
  const rejected = [
    'javascript:alert(1)',
    'vbscript:msgbox(1)',
    'mailto:user@example.com',
    'user@example.com',
    'app.js',
    'README.md',
    'main.py',
    'styles.css',
    'plugin.json',
    'main.rs',
    'deploy.sh',
    '1.0.1',
    '0.0.0.1',
    '14:30',
    'foo:12',
    '2026-11-25',
    '微信',
    '如何 打开 localhost',
    'F:\\notes\\todo.txt'
  ];

  for (const input of rejected) {
    const parsed = UrlParser.parseBrowserTarget(input);
    assert.equal(parsed.ok, false, `expected ${input} to be rejected`);
  }
});

test('plugin.json exposes native shortcut buttons for 访问链接 & 网址收藏 without mainPush', () => {
  assert.equal(pluginJson.title, '网址快开');
  assert.equal(pluginJson.features.some((f) => Boolean(f.mainPush)), false);

  const openFeat = pluginJson.features.find((f) => f.code === 'open-url');
  const bookmarkFeat = pluginJson.features.find((f) => f.code === 'bookmark-url');
  const manageFeat = pluginJson.features.find((f) => f.code === 'manage-bookmarks');

  assert.ok(openFeat && openFeat.mainHide === true);
  assert.ok(bookmarkFeat && bookmarkFeat.mainHide === true);
  assert.ok(manageFeat && !manageFeat.mainHide);
  assert.ok(manageFeat.cmds.includes('网址快开'));

  const openRegexCmd = openFeat.cmds.find((c) => c.type === 'regex');
  const bmRegexCmd = bookmarkFeat.cmds.find((c) => c.type === 'regex');
  assert.equal(openRegexCmd.label, '访问链接');
  assert.equal(bmRegexCmd.label, '网址收藏');
  assert.equal(openFeat.cmds.some((c) => c.type === 'files' && c.label === '访问链接'), true);
  assert.equal(bookmarkFeat.cmds.some((c) => c.type === 'files' && c.label === '网址收藏'), true);

  const rx = ztoolsParseMatchPattern(openRegexCmd.match);
  assert.equal(openRegexCmd.match, bmRegexCmd.match);

  const shouldMatch = [
    'https://github.com/ZToolsCenter/ZTools',
    'http://127.0.0.1:8080/api?v=1',
    '192.168.1.1',
    '192.168.31.10:3000/admin',
    '10.0.0.1',
    '0.0.0.0:8000',
    'localhost',
    'localhost:5173',
    ':5173',
    '[::1]:3000/test',
    'nas.local:5000',
    'myserver:8080/panel',
    'baidu.com',
    '//docs.python.org/3/',
    'view-source:https://example.com',
    'chrome://settings',
    'about:blank',
    'https：//example.com/test',
    'localhost：3000',
    '192。168。1。1：8080',
    '中文.cn/页面',
    '"F:\\Workspace\\项目\\demo-site\\dist\\index.html"',
    'C:\\Users\\alice\\Desktop\\quick-demo.html',
    '\\\\nas-server\\share\\report-portal\\build\\index.html',
    '/Users/alice/workspace/landing-page/public/index.html',
    '~/my-docs/index.html',
    'file:///F:/%E9%A1%B9%E7%9B%AE/index.html'
  ];

  for (const s of shouldMatch) {
    rx.lastIndex = 0;
    assert.equal(rx.test(s), true, `plugin.json regex should match: ${s}`);
  }

  const shouldNotMatch = [
    'http',
    'https',
    'http://',
    'file:///',
    'C:\\',
    'F:\\notes\\todo.txt',
    'javascript:alert(1)',
    'user@example.com',
    'app.js',
    'README.md',
    'main.py',
    'styles.css',
    'plugin.json',
    'main.rs',
    'deploy.sh',
    '1.0.1',
    '0.0.0.1',
    '14:30',
    'foo:12',
    '2026-11-25',
    '微信',
    '如何 打开 localhost',
    '5173',
    'github'
  ];

  for (const s of shouldNotMatch) {
    rx.lastIndex = 0;
    assert.equal(rx.test(s), false, `plugin.json regex must NOT match: ${s}`);
  }
});

test('bookmarks block http/path/extension/TLD noise queries and match domain, port, root folder and custom keywords precisely', () => {
  let mem = {};
  const store = Bookmarks.createBookmarkStore({
    getItem: (k) => mem[k] || null,
    setItem: (k, v) => { mem[k] = v; },
    removeItem: (k) => { delete mem[k]; }
  });

  assert.equal(store.addFromInput('https://docs.github.com/en/get-started').ok, true);
  assert.equal(store.addFromInput('http://localhost:5173/admin').ok, true);
  assert.equal(store.addFromInput('192.168.1.1:8080/login').ok, true);
  assert.equal(store.addFromInput('F:\\Workspace\\项目\\demo-site\\dist\\index.html').ok, true);

  const customRes = store.addFromInput('http://10.0.0.5:9000', {
    title: '内网文件控制台',
    customKeywords: '内网盘 minio'
  });
  assert.equal(customRes.ok, true);

  const all = store.getAll();
  const blockedQueries = [
    'http', 'https', 'http:', 'https://', 'file', 'file://', 'C:\\', 'D:\\',
    'F:\\Workspace', 'users', 'desktop', 'dist', 'html', 'index', 'com', 'cn', 'www',
    'get-started', 'login'
  ];
  for (const q of blockedQueries) {
    assert.equal(Bookmarks.matchBookmarks(q, all).length, 0, `query "${q}" must not match`);
  }

  assert.equal(Bookmarks.matchBookmarks('it', all).length, 0);
  assert.equal(Bookmarks.matchBookmarks('github', all)[0].bookmark.url, 'https://docs.github.com/en/get-started');
  assert.equal(Bookmarks.matchBookmarks('5173', all)[0].bookmark.url, 'http://localhost:5173/admin');
  assert.equal(Bookmarks.matchBookmarks(':5173', all)[0].bookmark.url, 'http://localhost:5173/admin');
  assert.equal(Bookmarks.matchBookmarks('local', all)[0].bookmark.url, 'http://localhost:5173/admin');
  assert.equal(Bookmarks.matchBookmarks('192.168', all)[0].bookmark.url, 'http://192.168.1.1:8080/login');
  assert.equal(Bookmarks.matchBookmarks('demo-site', all)[0].bookmark.kind, 'local-file');
  assert.equal(Bookmarks.matchBookmarks('Workspace', all).length, 0);
  assert.equal(Bookmarks.matchBookmarks('minio', all)[0].bookmark.title, '内网文件控制台');
});

test('dynamic-features builds strict prefix regexes and incremental sync diffs', () => {
  let mem = {};
  const store = Bookmarks.createBookmarkStore({
    getItem: (k) => mem[k] || null,
    setItem: (k, v) => { mem[k] = v; },
    removeItem: (k) => { delete mem[k]; }
  });

  const bGithub = store.addFromInput('https://docs.github.com/en/get-started').bookmark;
  const bLocal = store.addFromInput('http://localhost:5173/admin').bookmark;
  const bFile = store.addFromInput('F:\\Workspace\\项目\\demo-site\\dist\\index.html').bookmark;
  const bRouter = store.addFromInput('http://192.168.1.1', {
    title: '路由器后台',
    customKeywords: '路由器后台 openwrt'
  }).bookmark;

  const fGithub = DynamicFeatures.buildDynamicFeature(bGithub);
  const fLocal = DynamicFeatures.buildDynamicFeature(bLocal);
  const fFile = DynamicFeatures.buildDynamicFeature(bFile);
  const fRouter = DynamicFeatures.buildDynamicFeature(bRouter);

  assert.equal(fGithub.mainHide, true);
  assert.equal(fGithub.icon, 'icon-fav.png');
  assert.equal(fGithub.cmds.length, 1);
  assert.equal(fGithub.cmds[0].label, bGithub.title);

  const rxGithub = ztoolsParseMatchPattern(fGithub.cmds[0].match);
  const rxLocal = ztoolsParseMatchPattern(fLocal.cmds[0].match);
  const rxFile = ztoolsParseMatchPattern(fFile.cmds[0].match);
  const rxRouter = ztoolsParseMatchPattern(fRouter.cmds[0].match);

  // Positive precision matches
  assert.equal(rxGithub.test('github'), true);
  assert.equal(rxGithub.test('git'), true);
  assert.equal(rxGithub.test('docs.github'), true);
  assert.equal(rxLocal.test('5173'), true);
  assert.equal(rxLocal.test(':5173'), true);
  assert.equal(rxLocal.test('local'), true);
  assert.equal(rxFile.test('demo-site'), true);
  assert.equal(rxFile.test('demo'), true);
  assert.equal(rxRouter.test('192.168'), true);
  assert.equal(rxRouter.test('路由'), true);
  assert.equal(rxRouter.test('路由器'), true);
  assert.equal(rxRouter.test('后台'), true);
  assert.equal(rxRouter.test('openwrt'), true);

  // Negative noise guard checks
  const allRxs = [rxGithub, rxLocal, rxFile, rxRouter];
  const forbidden = [
    'http', 'https', 'https://github.com', 'file', 'file://', 'C:\\', 'F:\\Workspace',
    'users', 'desktop', 'dist', 'html', 'index', 'com', 'cn', 'www', 'it', '168', 'get-started'
  ];
  for (const word of forbidden) {
    for (const rx of allRxs) {
      rx.lastIndex = 0;
      assert.equal(rx.test(word), false, `bookmark regex must NOT match "${word}"`);
    }
  }

  // Incremental diff sync
  const dynamicStore = new Map();
  let setCalls = 0;
  let removeCalls = 0;
  const fakeZtools = {
    getFeatures: () => Array.from(dynamicStore.values()),
    setFeature: (f) => { setCalls += 1; dynamicStore.set(f.code, f); },
    removeFeature: (c) => { removeCalls += 1; dynamicStore.delete(c); }
  };

  const sync1 = DynamicFeatures.syncDynamicFeatures(fakeZtools, store.getAll());
  assert.equal(sync1.addedOrUpdated, 4);
  assert.equal(sync1.removed, 0);
  assert.equal(dynamicStore.size, 4);

  // Re-sync unchanged list should perform 0 writes
  setCalls = 0;
  removeCalls = 0;
  const sync2 = DynamicFeatures.syncDynamicFeatures(fakeZtools, store.getAll());
  assert.equal(sync2.addedOrUpdated, 0);
  assert.equal(sync2.removed, 0);
  assert.equal(setCalls, 0);
  assert.equal(removeCalls, 0);

  // Remove one bookmark and re-sync
  store.remove(bFile.id);
  const sync3 = DynamicFeatures.syncDynamicFeatures(fakeZtools, store.getAll());
  assert.equal(sync3.removed, 1);
  assert.equal(dynamicStore.has('bm_' + bFile.id), false);
});

test('opener extracts quoted/env-expanded browser executables and prefers UserChoiceLatest over HKCR', () => {
  assert.equal(
    Opener.extractExecutableFromRegCommand('"C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" --single-argument %1'),
    'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'
  );
  assert.equal(
    Opener.extractExecutableFromRegCommand('"%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" -- "%1"', {
      ProgramFiles: 'C:\\Program Files'
    }),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  );

  const resolvedExe = Opener.resolveWindowsDefaultBrowser({
    execFileSync: (_cmd, args) => {
      const key = args[1];
      if (key.endsWith('UserChoiceLatest\\ProgId')) {
        return '\r\nHKEY_CURRENT_USER\\...\\ProgId\r\n    ProgId    REG_SZ    BraveHTML\r\n';
      }
      if (key.startsWith('HKCR\\BraveHTML\\shell\\open\\command')) {
        return '\r\nHKEY_CLASSES_ROOT\\BraveHTML\\shell\\open\\command\r\n    (Default)    REG_SZ    "C:\\Browser\\brave.exe" --single-argument %1\r\n';
      }
      return '';
    },
    existsSync: (p) => p === 'C:\\Browser\\brave.exe'
  });
  assert.equal(resolvedExe, 'C:\\Browser\\brave.exe');

  let spawned = null;
  const openRes = Opener.openInDefaultBrowser('F:\\site\\index.html?v=1', {
    platform: 'win32',
    existsSync: () => true,
    execFileSync: (_cmd, args) => {
      const key = args[1];
      if (key.endsWith('UserChoiceLatest\\ProgId')) return '    ProgId    REG_SZ    ChromeHTML';
      if (key.startsWith('HKCR\\ChromeHTML\\')) return '    (Default)    REG_SZ    "C:\\Chrome\\chrome.exe" "%1"';
      return '';
    },
    spawn: (cmd, args, opts) => {
      spawned = { cmd, args, opts };
      return { unref: () => {} };
    }
  });
  assert.equal(openRes.ok, true);
  assert.equal(spawned.cmd, 'C:\\Chrome\\chrome.exe');
  assert.deepEqual(spawned.args, ['file:///F:/site/index.html?v=1']);
  assert.equal(spawned.opts.shell, false);
  assert.equal(Opener.openInDefaultBrowser('javascript:alert(1)').ok, false);
});

test('preload + app handle silent shortcut buttons (open-url, bookmark-url, bm_<id>) and management panel', async () => {
  const preloadCode = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  const appCode = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

  const dbMem = {};
  const features = new Map();
  const openedUrls = [];
  const toasts = [];
  const heightCalls = [];
  const callOrder = [];
  let enterCallback = null;

  const fakeWindow = {
    ztools: {
      dbStorage: {
        getItem: (k) => dbMem[k] || null,
        setItem: (k, v) => { dbMem[k] = v; },
        removeItem: (k) => { delete dbMem[k]; }
      },
      getFeatures: () => Array.from(features.values()),
      setFeature: (f) => { features.set(f.code, f); },
      removeFeature: (c) => features.delete(c),
      onPluginEnter: (cb) => { enterCallback = cb; },
      shellOpenExternal: (u) => { openedUrls.push(u); },
      showToast: (m, opts) => { toasts.push({ m, opts }); },
      outPlugin: async () => { callOrder.push('outPlugin'); return true; },
      hideMainWindow: async (restore) => { callOrder.push('hideMainWindow:' + restore); },
      setExpendHeight: async (h) => { heightCalls.push(h); }
    },
    dispatchEvent: () => {},
    addEventListener: () => {},
    CustomEvent: function (name) { this.type = name; },
    matchMedia: () => ({ matches: false, addEventListener: () => {} })
  };

  function makeStubEl() {
    const attrs = {};
    return {
      value: '',
      textContent: '',
      hidden: false,
      style: {},
      childElementCount: 0,
      classList: { add: () => {}, remove: () => {}, contains: () => false },
      setAttribute: (k, v) => { attrs[k] = String(v); },
      getAttribute: (k) => attrs[k] || null,
      removeAttribute: (k) => { delete attrs[k]; },
      addEventListener: () => {},
      append: () => {},
      focus: () => {},
      select: () => {},
      showModal: () => {},
      close: () => {},
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0 })
    };
  }

  const els = new Map();
  const fakeDocument = {
    documentElement: { dataset: {} },
    getElementById: (id) => {
      if (!els.has(id)) els.set(id, makeStubEl());
      return els.get(id);
    },
    querySelectorAll: () => [],
    createElement: () => makeStubEl(),
    createElementNS: () => makeStubEl(),
    addEventListener: () => {}
  };

  const sandbox = {
    window: fakeWindow,
    globalThis: fakeWindow,
    document: fakeDocument,
    console,
    Date,
    Set,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    URLSearchParams,
    CustomEvent: fakeWindow.CustomEvent,
    HTMLDialogElement: function () {},
    require: (id) => {
      if (id.startsWith('./') || id.startsWith('../')) {
        return require(path.resolve(__dirname, '..', id));
      }
      return require(id);
    }
  };

  vm.runInNewContext(preloadCode, sandbox);
  assert.equal(enterCallback, null, 'preload must NOT register onPluginEnter');
  assert.ok(fakeWindow.quickUrlBridge);

  vm.runInNewContext(appCode, sandbox);
  assert.equal(typeof enterCallback, 'function', 'app.js must register onPluginEnter');

  // 1. open-url shortcut button
  enterCallback({ code: 'open-url', type: 'regex', payload: 'localhost:5173/admin' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(openedUrls, ['http://localhost:5173/admin']);
  assert.equal(heightCalls.length, 0, 'silent open-url must not expand panel');
  assert.deepEqual(callOrder, ['outPlugin', 'hideMainWindow:false']);

  // 2. bookmark-url shortcut button
  callOrder.length = 0;
  enterCallback({ code: 'bookmark-url', type: 'regex', payload: 'localhost:5173/admin' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(heightCalls.length, 0, 'silent bookmark-url must not expand panel');
  assert.equal(features.size, 1, 'dynamic feature should be registered');
  assert.equal(toasts[toasts.length - 1].opts.type, 'success');
  assert.deepEqual(callOrder, ['outPlugin', 'hideMainWindow:true']);

  // 3. Dynamic bookmark shortcut button bm_<id>
  callOrder.length = 0;
  const savedBm = fakeWindow.quickUrlBridge.bookmarkStore.getAll()[0];
  enterCallback({ code: 'bm_' + savedBm.id, type: 'regex', payload: '5173' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(openedUrls.length, 2);
  assert.equal(fakeWindow.quickUrlBridge.bookmarkStore.getAll()[0].visitCount, 1);
  assert.deepEqual(callOrder, ['outPlugin', 'hideMainWindow:false']);

  // 4. Stale dynamic bookmark bm_missing cleans up dynamic feature
  callOrder.length = 0;
  features.set('bm_missing', { code: 'bm_missing' });
  enterCallback({ code: 'bm_missing', type: 'regex', payload: 'test' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(features.has('bm_missing'), false);
  assert.equal(toasts[toasts.length - 1].opts.type, 'warning');
  assert.deepEqual(callOrder, ['outPlugin', 'hideMainWindow:true']);

  // 5. Management panel expands to 480px
  enterCallback({ code: 'manage-bookmarks', type: 'text', payload: '' });
  assert.deepEqual(heightCalls, [480]);
});

test('plugin.json exposes silent search-google, search-bing, search-baidu features and _pack.ps1 lists all assets', () => {
  const packScript = fs.readFileSync(path.join(__dirname, '..', '_pack.ps1'), 'utf8');
  const rootDir = path.join(__dirname, '..');
  const expectedEngines = [
    { code: 'search-google', icon: 'icon-google.png', label: 'Google 搜索', keywords: ['Google 搜索', 'Google 搜剪贴板', 'gg'] },
    { code: 'search-bing', icon: 'icon-bing.png', label: 'Bing 搜索', keywords: ['Bing 搜索', 'Bing 搜剪贴板', 'bing'] },
    { code: 'search-baidu', icon: 'icon-baidu.png', label: '百度搜索', keywords: ['百度搜索', '百度搜剪贴板', 'bd'] }
  ];

  for (const spec of expectedEngines) {
    const feat = pluginJson.features.find((f) => f.code === spec.code);
    assert.ok(feat, `missing feature ${spec.code}`);
    assert.equal(feat.mainHide, true, `${spec.code} must be silent (mainHide: true)`);
    assert.equal(Boolean(feat.mainPush), false, `${spec.code} must not use mainPush`);
    assert.equal(feat.icon, spec.icon);
    assert.equal(fs.existsSync(path.join(rootDir, spec.icon)), true, `missing icon file ${spec.icon}`);
    assert.ok(packScript.includes(spec.icon), `_pack.ps1 must include ${spec.icon}`);

    for (const kw of spec.keywords) {
      assert.equal(feat.cmds.includes(kw), true, `${spec.code} missing keyword "${kw}"`);
    }

    const overCmd = feat.cmds.find((c) => c && typeof c === 'object' && c.type === 'over');
    assert.ok(overCmd, `${spec.code} must define an "over" cmd`);
    assert.equal(overCmd.label, spec.label);
    const excludeRx = ztoolsParseMatchPattern(overCmd.exclude);
    assert.equal(excludeRx.test('   \t\n '), true);
    assert.equal(excludeRx.test('hello'), false);
  }

  assert.ok(packScript.includes('lib\\search-engines.js'));
  assert.ok(packScript.includes('lib\\clipboard.js'));
});

test('search-engines normalizes whitespace, encodes special characters, preserves URL literals, and truncates safely', () => {
  assert.equal(SearchEngines.getEngineByCode('unknown'), null);
  assert.equal(SearchEngines.buildSearchUrl('unknown', 'hello').ok, false);
  assert.equal(SearchEngines.buildSearchUrl('search-google', '   \n\t\uFEFF  ').reason, 'empty-query');

  const zhBing = SearchEngines.buildSearchUrl('search-bing', '  ZTools \n\t 插件   开发  ');
  assert.equal(zhBing.ok, true);
  assert.equal(zhBing.truncated, false);
  assert.equal(zhBing.query, 'ZTools 插件 开发');
  assert.equal(
    zhBing.openUrl,
    'https://www.bing.com/search?q=' + encodeURIComponent('ZTools 插件 开发')
  );

  const specialGoogle = SearchEngines.buildSearchUrl('search-google', 'a&b+c#d?e=1 https://example.com');
  assert.equal(specialGoogle.ok, true);
  assert.equal(
    specialGoogle.openUrl,
    'https://www.google.com/search?q=' + encodeURIComponent('a&b+c#d?e=1 https://example.com')
  );

  const baiduRes = SearchEngines.buildSearchUrl('search-baidu', '百度一下');
  assert.equal(baiduRes.ok, true);
  assert.equal(baiduRes.openUrl, 'https://www.baidu.com/s?wd=' + encodeURIComponent('百度一下'));

  // Long Chinese + emoji text must keep URL <= MAX_SEARCH_URL_LENGTH and never split surrogate pairs
  const longMixed = '🚀测试'.repeat(350);
  const longRes = SearchEngines.buildSearchUrl('search-google', longMixed);
  assert.equal(longRes.ok, true);
  assert.equal(longRes.truncated, true);
  assert.ok(longRes.openUrl.length <= SearchEngines.MAX_SEARCH_URL_LENGTH);
  assert.doesNotThrow(() => decodeURIComponent(longRes.openUrl.split('q=')[1]));
});

test('clipboard reader respects priority order and avoids OS CLI when native reader returns empty string', async () => {
  let cliCalls = 0;
  const fakeExec = (_cmd, _args, _opts, cb) => {
    cliCalls += 1;
    cb(null, 'from-cli');
  };

  // 1. ztools.clipboard.readText (async) wins first
  const t1 = await Clipboard.readClipboardText({
    ztools: { clipboard: { readText: async () => 'from-ztools-clipboard' } },
    electron: { clipboard: { readText: () => 'from-electron' } },
    navigator: { clipboard: { readText: async () => 'from-nav' } },
    execFile: fakeExec
  });
  assert.equal(t1, 'from-ztools-clipboard');
  assert.equal(cliCalls, 0);

  // 2. ztools.getClipboardText (sync) fallback
  const t2 = await Clipboard.readClipboardText({
    ztools: { getClipboardText: () => 'from-legacy-ztools' },
    electron: null,
    navigator: null,
    execFile: fakeExec
  });
  assert.equal(t2, 'from-legacy-ztools');
  assert.equal(cliCalls, 0);

  // 3. electron.clipboard.readText fallback
  const t3 = await Clipboard.readClipboardText({
    ztools: null,
    electron: { clipboard: { readText: () => 'from-electron' } },
    navigator: null,
    execFile: fakeExec
  });
  assert.equal(t3, 'from-electron');
  assert.equal(cliCalls, 0);

  // 4. Native reader returning empty string does NOT spawn slow OS CLI
  const tEmpty = await Clipboard.readClipboardText({
    ztools: { clipboard: { readText: () => '   ' } },
    electron: null,
    navigator: null,
    execFile: fakeExec
  });
  assert.equal(tEmpty, '');
  assert.equal(cliCalls, 0);

  // 5. When no native reader is available, falls back to navigator then OS CLI
  const t4 = await Clipboard.readClipboardText({
    ztools: null,
    electron: null,
    navigator: { clipboard: { readText: async () => 'from-navigator' } },
    execFile: fakeExec
  });
  assert.equal(t4, 'from-navigator');
  assert.equal(cliCalls, 0);

  const t5 = await Clipboard.readClipboardText({
    ztools: null,
    electron: null,
    navigator: { clipboard: { readText: async () => { throw new Error('NotAllowedError'); } } },
    execFile: fakeExec,
    platform: 'win32'
  });
  assert.equal(t5, 'from-cli');
  assert.equal(cliCalls, 1);
});

test('preload + app handle silent clipboard & over-text quick searches (Google, Bing, Baidu)', async () => {
  const preloadCode = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  const appCode = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

  const dbMem = {};
  const openedUrls = [];
  const toasts = [];
  const heightCalls = [];
  const callOrder = [];
  let clipboardContent = 'Node.js 剪贴板测试';
  let enterCallback = null;

  const fakeWindow = {
    ztools: {
      dbStorage: {
        getItem: (k) => dbMem[k] || null,
        setItem: (k, v) => { dbMem[k] = v; },
        removeItem: (k) => { delete dbMem[k]; }
      },
      clipboard: {
        readText: () => clipboardContent
      },
      getFeatures: () => [],
      setFeature: () => {},
      removeFeature: () => false,
      onPluginEnter: (cb) => { enterCallback = cb; },
      shellOpenExternal: (u) => { openedUrls.push(u); },
      showToast: (m, opts) => { toasts.push({ m, opts }); },
      outPlugin: async () => { callOrder.push('outPlugin'); return true; },
      hideMainWindow: async (restore) => { callOrder.push('hideMainWindow:' + restore); },
      setExpendHeight: async (h) => { heightCalls.push(h); }
    },
    dispatchEvent: () => {},
    addEventListener: () => {},
    CustomEvent: function (name) { this.type = name; },
    matchMedia: () => ({ matches: false, addEventListener: () => {} })
  };

  function makeStubEl() {
    const attrs = {};
    return {
      value: '',
      textContent: '',
      hidden: false,
      style: {},
      childElementCount: 0,
      classList: { add: () => {}, remove: () => {}, contains: () => false },
      setAttribute: (k, v) => { attrs[k] = String(v); },
      getAttribute: (k) => attrs[k] || null,
      removeAttribute: (k) => { delete attrs[k]; },
      addEventListener: () => {},
      append: () => {},
      focus: () => {},
      select: () => {},
      showModal: () => {},
      close: () => {},
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0 })
    };
  }

  const els = new Map();
  const fakeDocument = {
    documentElement: { dataset: {} },
    getElementById: (id) => {
      if (!els.has(id)) els.set(id, makeStubEl());
      return els.get(id);
    },
    querySelectorAll: () => [],
    createElement: () => makeStubEl(),
    createElementNS: () => makeStubEl(),
    addEventListener: () => {}
  };

  const sandbox = {
    window: fakeWindow,
    globalThis: fakeWindow,
    document: fakeDocument,
    console,
    Date,
    Set,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    URLSearchParams,
    CustomEvent: fakeWindow.CustomEvent,
    HTMLDialogElement: function () {},
    require: (id) => {
      if (id.startsWith('./') || id.startsWith('../')) {
        return require(path.resolve(__dirname, '..', id));
      }
      return require(id);
    }
  };

  vm.runInNewContext(preloadCode, sandbox);
  vm.runInNewContext(appCode, sandbox);

  // 1. Keyword trigger ("text") must search clipboard content, NOT the trigger keyword ("gg")
  enterCallback({ code: 'search-google', type: 'text', payload: 'gg' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(openedUrls[0], 'https://www.google.com/search?q=' + encodeURIComponent('Node.js 剪贴板测试'));
  assert.equal(heightCalls.length, 0);
  assert.deepEqual(callOrder, ['outPlugin', 'hideMainWindow:false']);

  // 2. "Google 搜剪贴板" / "bd" also reads clipboard
  callOrder.length = 0;
  clipboardContent = 'Rust async await';
  enterCallback({ code: 'search-baidu', type: 'text', payload: 'bd' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(openedUrls[1], 'https://www.baidu.com/s?wd=' + encodeURIComponent('Rust async await'));
  assert.deepEqual(callOrder, ['outPlugin', 'hideMainWindow:false']);

  // 3. "over" trigger searches action.payload directly
  callOrder.length = 0;
  enterCallback({ code: 'search-bing', type: 'over', payload: 'ZTools 插件文档' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(openedUrls[2], 'https://www.bing.com/search?q=' + encodeURIComponent('ZTools 插件文档'));
  assert.deepEqual(callOrder, ['outPlugin', 'hideMainWindow:false']);

  // 4. Empty clipboard shows warning toast and restores previous window
  callOrder.length = 0;
  clipboardContent = '   \n  ';
  enterCallback({ code: 'search-google', type: 'text', payload: 'Google 搜索' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(openedUrls.length, 3);
  assert.equal(toasts[toasts.length - 1].opts.type, 'warning');
  assert.deepEqual(callOrder, ['outPlugin', 'hideMainWindow:true']);
});

test('both launcher actions recognize the address formats in the store listing', () => {
  const rules = ['open-url', 'bookmark-url'].map((code) => {
    const feature = pluginJson.features.find((item) => item.code === code);
    return ztoolsParseMatchPattern(feature.cmds.find((cmd) => cmd.type === 'regex').match);
  });
  const examples = [
    ':42461/docs', 'localhost：42461', '127.0.0.1:42461', '[::1]:42461',
    '192。168。1。1', 'nas.local:42461', 'myserver:42461/docs', 'http://nas:808',
    '10.0.0.8:8443/admin', '例子.中国/文档', '//docs.python.org/3/', 'ftp://ftp.example.com/pub',
    'chrome://settings', 'edge://downloads', 'about:blank', 'view-source:https://example.com',
    '"C:\\Web Pages\\index.html"', '\\\\nas\\share\\report.pdf', '~/docs/report.pdf',
    'file:///C:/Sites/logo.svg', '/home/alice/site/index.html'
  ];
  for (const value of examples) {
    assert.ok(rules.every((rx) => rx.test(value)), value);
    assert.ok(UrlParser.parseBrowserTarget(value, { homedir: '/home/alice' }).ok, value);
  }
  assert.equal(UrlParser.parseBrowserTarget(':42461/docs').openUrl, 'http://localhost:42461/docs');
  assert.equal(UrlParser.parseBrowserTarget('42461').ok, false);
  assert.equal(rules.some((rx) => rx.test('42461')), false);
});
