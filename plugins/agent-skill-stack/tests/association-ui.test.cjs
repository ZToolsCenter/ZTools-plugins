'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const script = fs.readFileSync(path.join(__dirname, '..', 'association-ui.js'), 'utf8');

function setup(preloadAPI = {}) {
  const document = { getElementById: () => null };
  class Element extends EventTarget {
    constructor(tag) {
      super();
      this.tagName = tag;
      this.children = [];
      this.dataset = {};
      this.attributes = {};
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    removeAttribute(name) { delete this.attributes[name]; if (name === 'value') delete this.value; }
    get isConnected() { return this === document.body || !!this.parent?.isConnected; }
    append(...children) { for (const child of children) { this.children.push(child); child.parent = this; } }
    replaceChildren() { for (const child of [...this.children]) child.remove(); }
    remove() { if (this.parent) { this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; } }
    showModal() { this.open = true; }
    close() { this.open = false; }
    focus() { if (!this.disabled) document.activeElement = this; }
    contains(node) { return !!node && (this === node || this.children.some(child => child.contains(node))); }
    descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
    querySelectorAll(selector) { return this.descendants().filter(node => selector.split(',').includes(node.tagName)); }
    click() { if (!this.disabled && !this.hidden) return this.onclick?.(); }
  }
  document.body = new Element('body');
  document.createElement = tag => new Element(tag);
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  let refreshed = 0;
  document.querySelector = selector => selector === '.btn-refresh' ? { click() { refreshed++; } } : null;
  const window = { preloadAPI };
  vm.runInNewContext(script, { document, window, URL, AbortController });
  const find = predicate => document.body.descendants().find(predicate);
  const get = className => find(node => node.className?.split(' ').includes(className));
  const button = text => find(node => node.tagName === 'button' && node.textContent === text);
  const byTag = tag => find(node => node.tagName === tag);
  return { document, window, opener, get, button, byTag, find, refreshed: () => refreshed };
}

function wait() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('standalone check shows in-modal stages and measured progress; current is not reported as updated', async () => {
  const { window, byTag, get, button, document, opener } = setup();
  const work = wait();
  let report;
  let callback;
  const done = window.openSkillUpdateProgress('<Skill>', progress => { report = progress; return work.promise; }, result => { callback = result; });
  const dialog = byTag('dialog');
  const progress = get('association-progress');
  const meter = byTag('progress');
  assert.equal(get('association-hint').textContent, '<Skill>');
  assert.equal(progress.parent, dialog);
  assert.equal(get('association-stage').textContent, '检查更新');
  assert.equal(meter.value, undefined);
  assert.equal(button('关闭').disabled, true);
  const escape = new Event('cancel', { cancelable: true });
  dialog.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(dialog.open, true);

  report({ stage: 'download', current: 2, total: 4, bytes: 512, totalBytes: 1024, text: ' 下载中\n' });
  assert.equal(get('association-stage').textContent, '下载来源文件');
  assert.equal(get('association-progress-detail').textContent, '下载中');
  assert.equal(get('association-metrics').textContent, '2 / 4 个文件 · 512 / 1,024 字节');
  assert.equal(meter.value, 2);
  assert.equal(meter.max, 4);
  assert.equal(meter.attributes['aria-valuetext'], get('association-metrics').textContent);

  report({ stage: 'download', current: 512, total: 1024, unit: 'bytes' });
  assert.equal(meter.value, 512);
  assert.equal(get('association-metrics').textContent, '512 / 1,024 字节');
  report({ stage: 'compare' });
  assert.equal(get('association-stage').textContent, '比较 Skill 内容');
  assert.equal(meter.value, undefined);
  assert.equal(meter.attributes['aria-valuetext'], undefined);

  const result = { status: 'current' };
  work.resolve(result);
  assert.equal(await done, result);
  assert.equal(callback, result);
  assert.equal(progress.hidden, true);
  assert.equal(get('association-status').textContent, '内容未变化，无需更新。');
  assert.equal(button('关闭').disabled, false);
  button('关闭').click();
  assert.equal(byTag('dialog'), undefined);
  assert.equal(document.activeElement, opener);
});

test('source-required hands off only after closing the standalone dialog', async () => {
  const { window, get, byTag } = setup();
  const result = { status: 'source-required', skillPath: 'E:\\one', suggestedRepo: 'https://github.com/example/one', reason: '请指定来源。' };
  await window.openSkillUpdateProgress('one', () => result, actual => {
    assert.equal(byTag('dialog'), undefined);
    assert.equal(actual, result);
    return window.openSkillUpdateSource(actual);
  });
  assert.equal(byTag('h2').textContent, '指定更新来源');
  assert.equal(get('association-status').textContent, result.reason);
  assert.equal(byTag('input').value, result.suggestedRepo);
});

test('source-required remains actionable when no handoff callback is provided', async () => {
  const { window, get, button, byTag } = setup();
  await window.openSkillUpdateProgress('one', () => ({ status: 'source-required', skillPath: 'E:\\one', reason: '找不到分支。' }));
  assert.equal(get('association-status').dataset.tone, 'warning');
  assert.match(get('association-status').textContent, /需要指定更新来源.*找不到分支/);
  assert.equal(get('association-progress').hidden, true);
  assert.equal(button('指定来源').hidden, false);
  button('指定来源').click();
  assert.equal(byTag('h2').textContent, '指定更新来源');
});

test('manual Git fallback validation and save-and-check present their own stages and non-update result', async () => {
  const validation = wait(), saving = wait(), check = wait(), startedCheck = wait();
  let validateProgress, checkProgress;
  const { window, byTag, get, button, refreshed } = setup({
    listSkillReleaseOptions: async () => ({ repo: 'example/one', releases: [] }),
    previewAssociation(skillPath, repo, report) {
      assert.equal(skillPath, 'E:\\one');
      assert.equal(repo, 'https://github.com/example/one');
      validateProgress = report;
      return validation.promise;
    },
    commitAssociation(token, selected) {
      assert.equal(token, 'token');
      assert.equal(selected, 'skills/one');
      return saving.promise;
    },
    updateSkill(id, report, options) {
      assert.equal(id, 'one');
      assert.equal(options.inline, true);
      assert.equal(options.useGit, true);
      checkProgress = report;
      startedCheck.resolve();
      return check.promise;
    }
  });
  window.openSkillUpdateSource({ skillPath: 'E:\\one', suggestedRepo: 'https://github.com/example/one' });
  const verify = button('浏览仓库目录');
  assert.equal(verify.hidden, true);
  await button('加载 Release ZIP').click();
  assert.equal(verify.hidden, false);
  const verifying = verify.click();
  assert.equal(get('association-stage').textContent, '验证 GitHub 仓库');
  validateProgress({ stage: 'list', text: '读取 GitHub 目录' });
  assert.equal(get('association-stage').textContent, '读取仓库目录');
  assert.equal(get('association-progress-detail').textContent, '读取 GitHub 目录');
  validation.resolve({ token: 'token', kind: 'branch', ref: 'main', skills: [{ name: 'one', path: 'skills/one' }] });
  await verifying;
  assert.equal(get('association-progress').hidden, true);
  assert.match(get('association-status').textContent, /验证完成.*main/);
  assert.equal(verify.disabled, false);
  get('association-candidate').children[0].onchange();
  const committed = button('保存来源并检查更新').click();
  assert.equal(get('association-stage').textContent, '保存来源');
  assert.equal(button('取消').disabled, true);
  saving.resolve({ id: 'one' });
  await startedCheck.promise;
  assert.equal(get('association-stage').textContent, '检查更新');
  assert.equal(get('association-progress-detail').textContent, '来源已保存。');
  checkProgress({ stage: 'download', current: 1, total: 9 });
  assert.equal(byTag('progress').value, 1);
  check.resolve({ status: 'skipped', reason: '已取消整仓下载。' });
  await committed;
  assert.equal(get('association-progress').hidden, true);
  assert.match(get('association-status').textContent, /来源已保存.*已跳过更新.*未替换文件.*已取消整仓下载/);
  button('关闭').click();
  assert.equal(refreshed(), 1);
});

test('release list errors stay in the form, and retry or manual Git fallback remains available', async () => {
  let requests = 0;
  const { window, get, button, byTag } = setup({ listSkillReleaseOptions: async () => {
    requests++;
    throw Object.assign(new Error('读取 Release 列表失败（api.github.com，HTTP 403）'), { code: 'HTTP_ERROR' });
  } });
  window.openSkillUpdateSource({ skillPath: 'E:\\one' });
  const input = byTag('input'), verify = button('加载 Release ZIP');
  input.value = 'http://github.com/example/one';
  await verify.click();
  assert.equal(requests, 0);
  assert.match(get('association-status').textContent, /请输入 HTTPS GitHub/);
  input.value = 'https://github.com/example/one';
  await verify.click();
  assert.equal(requests, 1);
  assert.equal(get('association-progress').hidden, true);
  assert.equal(verify.disabled, false);
  assert.equal(input.disabled, false);
  assert.equal(get('association-status').dataset.tone, 'error');
  assert.match(get('association-status').textContent, /加载 Release 失败.*HTTP 403/);
  assert.equal(button('浏览仓库目录').hidden, false);
  assert.equal(button('打开 GitHub Releases').hidden, true);
});

const catalog = { repo: 'example/one', releases: [
  { tag: 'v2', assets: [{ id: 2, name: 'one-v2.zip', size: 22 * 1024 * 1024 }] },
  { tag: 'v1', assets: [{ id: 1, name: 'one-v1.zip', size: 1024 }] }
] };
const request = { status: 'release-choice', skillPath: 'E:\\one', suggestedRepo: 'https://github.com/example/one', catalog, allowGit: true, skillId: 'one' };
const archive = { token: 'release-preview', release: { tag: 'v2', assetName: 'one-v2.zip' }, skills: [{ name: 'one', path: 'one' }, { name: 'Other', path: 'other' }] };
const pick = (ui, name) => ui.find(node => node.className === 'association-candidate' && node.children[1].children[0].textContent === name).children[0].onchange();

test('a source-only release is recognized and explained without downloading it', async () => {
  const repo = 'https://github.com/op7418/guizang-ppt-skill';
  const opened = [];
  const ui = setup({
    listSkillReleaseOptions: async () => ({ repo: 'op7418/guizang-ppt-skill', releases: [{ tag: 'v1.1.0', hasSourceZip: true, assets: [] }] }),
    openUrl: url => opened.push(url),
    previewSkillRelease: () => assert.fail('the source ZIP is not an author attachment')
  });
  ui.window.openSkillUpdateSource({ skillPath: 'E:\\one', suggestedRepo: repo });
  await ui.button('加载 Release ZIP').click();
  assert.match(ui.get('association-status').textContent, /找到 Release v1\.1\.0.*没有可用的作者 ZIP.*先浏览仓库目录.*备选.*Source code \(zip\).*整仓源码/);
  assert.equal(ui.button('浏览仓库目录').hidden, false);
  assert.equal(ui.button('下载并预览 ZIP').disabled, true);
  assert.deepEqual(opened, []);
  ui.button('打开 GitHub Releases').click();
  assert.deepEqual(opened, [`${repo}/releases`]);
});

test('rate limits in update handoff, lookup and ZIP preflight offer the browser and local ZIP alternative', async () => {
  const reason = 'GitHub API 限流。使用下载直链，或下载后手动导入并关联。';
  const limited = Object.assign(new Error(reason), { code: 'GITHUB_RATE_LIMIT' });
  const opened = [];
  let listResult = null;
  const ui = setup({
    listSkillReleaseOptions: async () => { if (!listResult) throw limited; return listResult; },
    previewSkillRelease: async () => { throw limited; },
    openUrl: url => opened.push(url)
  });
  ui.window.openSkillUpdateSource({ ...request, suggestedRepo: 'https://github.com/example/one.git', catalog: null, reason, errorCode: limited.code });
  const assertAlternatives = () => {
    assert.equal(ui.get('association-status').dataset.tone, 'warning');
    assert.match(ui.get('association-status').textContent, /GitHub API 限流.*下载直链.*手动导入.*关联/);
    assert.equal(ui.button('浏览仓库目录').hidden, true);
    assert.equal(ui.button('继续使用已关联的 Git 来源').hidden, true);
    assert.equal(ui.button('打开 GitHub Releases').hidden, false);
    ui.button('打开 GitHub Releases').click();
  };
  assertAlternatives();
  await ui.button('加载 Release ZIP').click();
  assertAlternatives();
  listResult = catalog;
  await ui.button('加载 Release ZIP').click();
  assert.equal(ui.button('打开 GitHub Releases').hidden, true);
  pick(ui, 'one-v2.zip');
  await ui.button('下载并预览 ZIP').click();
  assertAlternatives();
  assert.match(ui.get('association-status').textContent, /未替换/);
  assert.deepEqual(opened, Array(3).fill('https://github.com/example/one/releases'));
  const input = ui.byTag('input');
  input.value = 'https://example.invalid/example/one';
  input.oninput();
  assert.equal(ui.button('打开 GitHub Releases').hidden, true);
});

test('single update hand-off lists versioned release assets without Git and requires a separate apply choice', async () => {
  const calls = [];
  const ui = setup({
    listSkillReleaseOptions: () => assert.fail('catalog should be reused'),
    previewAssociation: () => assert.fail('must not browse Git'),
    previewSkillRelease: async (local, repo, id, report) => {
      calls.push(['preview', local, repo, id]);
      report({ stage: 'preview' });
      assert.equal(ui.get('association-stage').textContent, '读取 ZIP 内的 Skill');
      return archive;
    },
    applySkillRelease: async (token, skill, report) => {
      calls.push(['apply', token, skill]);
      report({ stage: 'extract', current: 1, total: 2 });
      assert.equal(ui.get('association-stage').textContent, '解压所选 Skill');
      assert.equal(ui.button('取消解压').disabled, false);
      report({ stage: 'compare' });
      assert.equal(ui.button('取消').disabled, true);
      return { status: 'updated', backupPath: 'E:\\previous' };
    }
  });
  assert.equal(await ui.window.openSkillUpdateProgress('one', () => request, () => assert.fail('legacy fallback is not needed')), request);
  assert.equal(ui.byTag('h2').textContent, '选择更新用的 Release ZIP');
  assert.equal(ui.find(node => node.tagName === 'small').textContent, 'v2 · 22.0 MiB');
  assert.ok(ui.find(node => node.tagName === 'strong' && node.textContent === 'one-v1.zip'));
  assert.equal(ui.button('浏览仓库目录').hidden, true);
  assert.equal(ui.button('继续使用已关联的 Git 来源').hidden, true);
  assert.equal(ui.button('下载并预览 ZIP').disabled, true);
  pick(ui, 'one-v2.zip');
  await ui.button('下载并预览 ZIP').click();
  assert.deepEqual(calls, [['preview', 'E:\\one', 'example/one', 2]]);
  assert.match(ui.get('association-status').textContent, /尚未替换本地文件/);
  assert.equal(ui.button('确认更新此 Skill').disabled, true);
  pick(ui, 'one');
  await ui.button('确认更新此 Skill').click();
  assert.deepEqual(calls[1], ['apply', 'release-preview', 'one']);
  assert.match(ui.get('association-status').textContent, /已更新 Skill.*\n旧版本备份/);
  await ui.button('关闭').click();
  assert.equal(ui.refreshed(), 1);
});

test('returning to release choices and canceling discard staged release previews without applying them', async () => {
  const cleaned = [];
  const ui = setup({
    previewSkillRelease: async () => ({ ...archive, skills: [{ name: 'one', path: '.' }] }),
    cancelSkillRelease: async token => cleaned.push(token),
    applySkillRelease: () => assert.fail('must not apply')
  });
  ui.window.openSkillUpdateSource(request);
  pick(ui, 'one-v2.zip');
  await ui.button('下载并预览 ZIP').click();
  assert.equal(ui.button('确认更新此 Skill').disabled, false);
  await ui.button('返回附件列表').click();
  assert.deepEqual(cleaned, ['release-preview']);
  assert.equal(ui.button('下载并预览 ZIP').disabled, true);
  pick(ui, 'one-v1.zip');
  await ui.button('下载并预览 ZIP').click();
  await ui.button('取消').click();
  assert.deepEqual(cleaned, ['release-preview', 'release-preview']);
  assert.equal(ui.byTag('dialog'), undefined);
  assert.equal(ui.refreshed(), 0);
});

test('failed release download does not fall back to Git, and can be retried', async () => {
  let attempts = 0;
  const ui = setup({
    previewSkillRelease: async () => { attempts++; throw new Error('故障'); },
    previewAssociation: () => assert.fail('must not browse Git'),
    updateSkill: () => assert.fail('must not update using Git'),
    applySkillRelease: () => assert.fail('must not apply')
  });
  ui.window.openSkillUpdateSource(request);
  pick(ui, 'one-v2.zip');
  await ui.button('下载并预览 ZIP').click();
  assert.match(ui.get('association-status').textContent, /未能下载或预览：故障。本地文件未替换/);
  assert.equal(ui.button('浏览仓库目录').hidden, true);
  assert.equal(ui.button('继续使用已关联的 Git 来源').hidden, true);
  await ui.button('下载并预览 ZIP').click();
  assert.equal(attempts, 2);
});

test('cancelling an active ZIP preview keeps the attachment selected and never applies it', async () => {
  const work = wait();
  let previewSignal;
  const ui = setup({
    previewSkillRelease: async (_local, _repo, _id, report, signal) => {
      previewSignal = signal;
      report({ stage: 'download', current: 1024, total: 2048, unit: 'bytes' });
      signal.addEventListener('abort', () => work.reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' })));
      return work.promise;
    },
    applySkillRelease: () => assert.fail('must not apply'),
    cancelDownloads: () => assert.fail('must not cancel unrelated downloads')
  });
  ui.window.openSkillUpdateSource(request);
  pick(ui, 'one-v2.zip');
  const done = ui.button('下载并预览 ZIP').click();
  assert.equal(ui.get('association-metrics').textContent, '1,024 / 2,048 字节');
  assert.equal(ui.button('取消下载').disabled, false);
  await ui.button('取消下载').click();
  await done;
  assert.equal(previewSignal.aborted, true);
  assert.equal(ui.byTag('dialog').open, true);
  assert.equal(ui.button('下载并预览 ZIP').disabled, false);
  assert.match(ui.get('association-status').textContent, /已取消下载和预览。本地文件未替换/);
});

test('a stalled preview can be cancelled and retried before the old work settles', async () => {
  const old = wait();
  const retry = wait();
  const cleaned = [];
  let stalledSignal, staleReport, calls = 0;
  const ui = setup({
    previewSkillRelease: (_local, _repo, _id, report, signal) => {
      if (++calls !== 1) { report({ stage: 'download' }); return retry.promise; }
      stalledSignal = signal;
      staleReport = report;
      report({ stage: 'preview' });
      return old.promise;
    },
    cancelSkillRelease: async token => cleaned.push(token)
  });
  ui.window.openSkillUpdateSource(request);
  pick(ui, 'one-v2.zip');
  const first = ui.button('下载并预览 ZIP').click();
  await ui.button('取消预览').click();
  assert.equal(stalledSignal.aborted, true);
  assert.equal(ui.get('association-progress').hidden, true);
  assert.match(ui.get('association-status').textContent, /已取消下载和预览/);
  const second = ui.button('下载并预览 ZIP').click();
  staleReport({ stage: 'extract', current: 612, total: 13035 });
  old.resolve({ ...archive, token: 'obsolete-preview' });
  await first;
  assert.deepEqual(cleaned, ['obsolete-preview']);
  assert.equal(ui.get('association-stage').textContent, '下载来源文件');
  assert.equal(ui.button('下载并预览 ZIP').disabled, true);
  retry.resolve(archive);
  await second;
  assert.match(ui.get('association-status').textContent, /已预览/);
});

test('cancelling selected Skill extraction returns to Release choices before comparison or replacement', async () => {
  const work = wait();
  const ui = setup({
    previewSkillRelease: async () => ({ ...archive, skills: [{ name: 'one', path: '.' }] }),
    applySkillRelease: async (token, _path, report, signal) => {
      assert.equal(token, 'release-preview');
      report({ stage: 'extract', current: 1, total: 4 });
      signal.addEventListener('abort', () => work.reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' })));
      return work.promise;
    },
    cancelSkillRelease: () => assert.fail('apply already consumed the preview token')
  });
  ui.window.openSkillUpdateSource(request);
  pick(ui, 'one-v2.zip');
  await ui.button('下载并预览 ZIP').click();
  const done = ui.button('确认更新此 Skill').click();
  assert.equal(ui.get('association-metrics').textContent, '1 / 4 个文件');
  await ui.button('取消解压').click();
  await done;
  assert.match(ui.get('association-status').textContent, /已取消解压。本地文件未替换/);
  assert.equal(ui.button('下载并预览 ZIP').disabled, true);
  assert.equal(ui.refreshed(), 0);
});

test('a stalled extraction stops owning the dialog immediately and may be closed before it settles', async () => {
  const work = wait();
  let extractionSignal, staleReport;
  const ui = setup({
    previewSkillRelease: async () => ({ ...archive, skills: [{ name: 'one', path: '.' }] }),
    applySkillRelease: (_token, _path, report, signal) => {
      extractionSignal = signal;
      staleReport = report;
      report({ stage: 'extract', current: 612, total: 13035 });
      return work.promise;
    }
  });
  ui.window.openSkillUpdateSource(request);
  pick(ui, 'one-v2.zip');
  await ui.button('下载并预览 ZIP').click();
  const done = ui.button('确认更新此 Skill').click();
  await ui.button('取消解压').click();
  assert.equal(extractionSignal.aborted, true);
  assert.equal(ui.get('association-progress').hidden, true);
  assert.equal(ui.get('association-status').textContent, '已取消解压。本地文件未替换。');
  assert.equal(ui.button('取消').disabled, false);
  await ui.button('取消').click();
  assert.equal(ui.byTag('dialog'), undefined);
  assert.equal(ui.window.openSkillUpdateSource(request), true);
  const next = ui.byTag('dialog');
  staleReport({ stage: 'compare' });
  work.reject(new Error('late file error'));
  await done;
  assert.equal(ui.byTag('dialog'), next);
  assert.match(ui.get('association-status').textContent, /请选择附件/);
  assert.equal(ui.refreshed(), 0);
});

test('when release options cannot be loaded a saved Git source runs only after explicit selection', async () => {
  let called = false;
  const ui = setup({ updateSkill: async (id, _report, options) => {
    assert.equal(id, 'one'); assert.equal(options.useGit, true); called = true;
    return { status: 'current' };
  } });
  ui.window.openSkillUpdateSource({ ...request, catalog: null, reason: 'Release 查询失败。' });
  assert.equal(called, false);
  assert.equal(ui.get('association-status').textContent, 'Release 查询失败。');
  await ui.button('继续使用已关联的 Git 来源').click();
  assert.equal(called, true);
  assert.match(ui.get('association-status').textContent, /无需更新/);
});

test('saving Release source for identical contents refreshes source information without reporting replacement', async () => {
  const ui = setup({
    previewSkillRelease: async () => ({ ...archive, skills: [{ name: 'one', path: '.' }] }),
    applySkillRelease: async (_token, path) => {
      assert.equal(path, '.');
      return { status: 'current', sourceSaved: true };
    }
  });
  ui.window.openSkillUpdateSource(request);
  pick(ui, 'one-v2.zip');
  await ui.button('下载并预览 ZIP').click();
  await ui.button('确认更新此 Skill').click();
  assert.equal(ui.get('association-status').textContent, '内容未变化，只保存了 Release 来源，未替换本地文件。');
  await ui.button('关闭').click();
  assert.equal(ui.refreshed(), 1);
});

test('failed apply discards the preview and requires reselecting the ZIP before retrying', async () => {
  const cleaned = [];
  const ui = setup({
    previewSkillRelease: async () => ({ ...archive, skills: [{ name: 'one', path: '.' }] }),
    applySkillRelease: async () => { throw new Error('无法更新'); },
    cancelSkillRelease: async token => cleaned.push(token)
  });
  ui.window.openSkillUpdateSource(request);
  pick(ui, 'one-v2.zip');
  await ui.button('下载并预览 ZIP').click();
  await ui.button('确认更新此 Skill').click();
  assert.deepEqual(cleaned, ['release-preview']);
  assert.match(ui.get('association-status').textContent, /操作未完成：无法更新/);
  assert.equal(ui.button('下载并预览 ZIP').disabled, true);
  assert.equal(ui.button('浏览仓库目录').hidden, true);
});

test('replacement is only shown if reported, and update errors stay in the modal', async () => {
  const { window, get, button, byTag } = setup();
  await window.openSkillUpdateProgress('one', report => {
    report({ stage: 'install', current: 0, total: 5 });
    assert.equal(get('association-stage').textContent, '备份并替换 Skill 文件');
    assert.equal(byTag('progress').value, 0);
    return { status: 'updated', backupPath: 'E:\\one-original' };
  });
  assert.equal(get('association-status').dataset.tone, 'success');
  assert.match(get('association-status').textContent, /已更新 Skill.*\n旧版本备份：/);
  button('关闭').click();
  assert.equal(await window.openSkillUpdateProgress('one', () => { throw new Error('GitHub 限流'); }), undefined);
  assert.equal(get('association-status').dataset.tone, 'error');
  assert.match(get('association-status').textContent, /操作未完成：GitHub 限流/);
  assert.equal(get('association-progress').hidden, true);
});
