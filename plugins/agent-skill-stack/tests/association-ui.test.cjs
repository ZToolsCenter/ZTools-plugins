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
    click() { if (!this.disabled) return this.onclick?.(); }
  }
  document.body = new Element('body');
  document.createElement = tag => new Element(tag);
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  let refreshed = 0;
  document.querySelector = selector => selector === '.btn-refresh' ? { click() { refreshed++; } } : null;
  const window = { preloadAPI };
  vm.runInNewContext(script, { document, window, URL });
  const find = predicate => document.body.descendants().find(predicate);
  const get = className => find(node => node.className?.split(' ').includes(className));
  const button = text => find(node => node.tagName === 'button' && node.textContent === text);
  const byTag = tag => find(node => node.tagName === tag);
  return { document, window, opener, get, button, byTag, refreshed: () => refreshed };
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

test('repository validation and save-and-check present their own stages and non-update result', async () => {
  const validation = wait(), saving = wait(), check = wait(), startedCheck = wait();
  let validateProgress, checkProgress;
  const { window, byTag, get, button, refreshed } = setup({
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
      checkProgress = report;
      startedCheck.resolve();
      return check.promise;
    }
  });
  window.openSkillUpdateSource({ skillPath: 'E:\\one', suggestedRepo: 'https://github.com/example/one' });
  const verify = button('验证仓库');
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

test('validation errors stay in the form, and input can be retried', async () => {
  let requests = 0;
  const { window, get, button, byTag } = setup({ previewAssociation: async () => {
    requests++;
    throw new Error('GitHub 请求受限，请稍后重试。');
  } });
  window.openSkillUpdateSource({ skillPath: 'E:\\one' });
  const input = byTag('input'), verify = button('验证仓库');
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
  assert.match(get('association-status').textContent, /验证失败：GitHub 请求受限/);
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
