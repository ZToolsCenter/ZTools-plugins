'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'feedback-ui.js'), 'utf8');

function setup() {
  const document = {};
  class Element extends EventTarget {
    constructor(tag) {
      super();
      this.tagName = tag;
      this.children = [];
      this.dataset = {};
      this.attributes = {};
    }
    setAttribute(name, value) { this.attributes[name] = value; }
    get isConnected() { return this === document.body || !!this.parent?.isConnected; }
    get firstElementChild() { return this.children[0]; }
    append(...children) { for (const child of children) { this.children.push(child); child.parent = this; } }
    remove() { if (this.parent) { this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; } }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent(new Event('close')); }
    focus() { document.activeElement = this; }
    matches() { return false; }
    click() { this.dispatchEvent(new Event('click')); }
  }
  document.body = new Element('body');
  document.createElement = tag => new Element(tag);
  const opener = new Element('button');
  document.body.append(opener);
  opener.focus();
  const window = new EventTarget();
  vm.runInNewContext(script, { document, window, CustomEvent, clearTimeout, setTimeout, queueMicrotask });
  const find = (node, className) => node.className === className ? node : node.children.map(child => find(child, className)).find(Boolean);
  const get = className => find(document.body, className);
  return { document, window, opener, get, feedback: window.skillStackFeedback };
}

test('uninstall confirmation exposes the selected skill, defaults to Cancel and restores focus after Escape', async () => {
  const { document, opener, get, feedback } = setup();
  const selection = [{ name: '<example>', localPath: 'D:\\Skills\\example' }];
  const confirmation = feedback.confirmRemoval(selection);
  const dialog = get('ss-feedback-dialog');
  assert.equal(dialog.dataset.tone, 'danger');
  assert.equal(dialog.attributes.role, 'alertdialog');
  assert.equal(get('ss-feedback-details').children[1].textContent, '<example>');
  assert.equal(get('ss-feedback-details').children[3].textContent, selection[0].localPath);
  assert.equal(document.activeElement, get('ss-feedback-cancel'));
  assert.equal(await feedback.confirmRemoval(selection), false);
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  assert.equal(await confirmation, false);
  assert.equal(document.activeElement, opener);
  assert.equal(get('ss-feedback-dialog'), undefined);
});

test('group removal and redirect confirmation use explicit button labels and paths', async () => {
  const { feedback, get } = setup();
  const group = feedback.confirmRemoval([{ name: 'first' }, { name: 'second' }], 'owner/repo');
  assert.equal(get('ss-feedback-accept').textContent, '卸载 2 项');
  assert.equal(get('ss-feedback-details').children[1].textContent, 'owner/repo');
  get('ss-feedback-accept').click();
  assert.equal(await group, true);
  const redirect = feedback.confirmRedirect({ name: 'first', originalPath: 'alias', actualPath: 'real', sourceOnly: true });
  assert.equal(get('ss-feedback-accept').textContent, '保存来源');
  assert.equal(get('ss-feedback-details').children[5].textContent, 'real');
  get('ss-feedback-cancel').click();
  assert.equal(await redirect, false);
});

test('update conflict defaults to keeping local files and shows the actual directory', async () => {
  const { feedback, document, get } = setup();
  const request = { name: 'Edited skill', originalPath: 'alias', actualPath: 'real', redirected: true, hasBaseline: true };
  const denied = feedback.confirmLocalChanges(request);
  assert.match(get('ss-feedback-message').textContent, /不会自动合并/);
  assert.deepEqual(get('ss-feedback-details').children.map(node => node.textContent), ['技能', 'Edited skill', '原路径', 'alias', '实际目录', 'real']);
  assert.equal(get('ss-feedback-accept').textContent, '备份并替换');
  assert.equal(document.activeElement, get('ss-feedback-cancel'));
  assert.equal(get('ss-feedback-cancel').textContent, '保留本地');
  get('ss-feedback-cancel').click();
  assert.equal(await denied, false);
  const accepted = feedback.confirmLocalChanges({ ...request, hasBaseline: false, redirected: false });
  assert.match(get('ss-feedback-message').textContent, /没有已安装版本的校验记录/);
  assert.deepEqual(get('ss-feedback-details').children.map(node => node.textContent), ['技能', 'Edited skill', '实际目录', 'real']);
  get('ss-feedback-accept').click();
  assert.equal(await accepted, true);
});

test('errors remain dismissible and can be handled inside an open form instead', () => {
  const { window, feedback, get } = setup();
  feedback.error('卸载失败', new Error('<path> 无法访问'));
  assert.equal(get('ss-notice-copy').attributes.role, 'alert');
  assert.equal(get('ss-notice-copy').children[1].textContent, '<path> 无法访问');
  get('ss-notice-close').click();
  assert.equal(get('ss-notice'), undefined);
  window.addEventListener('skillstack-feedback-error', event => {
    assert.equal(event.detail.title, '预览失败');
    event.preventDefault();
  });
  feedback.error('预览失败', new Error('仓库不可用'));
  assert.equal(get('ss-notice'), undefined);
});

test('batch feedback preserves names and reasons for every failed or skipped skill', () => {
  const { get, feedback } = setup();
  feedback.batchResult('1 项跳过，1 项失败', {
    failed: [{ id: 'one', error: 'GitHub 限流' }],
    skipped: [{ id: 'two', name: '<双引号>', error: '只读目录' }]
  }, [{ id: 'one', name: 'Skill One' }]);
  const notice = get('ss-notice');
  assert.equal(notice.dataset.tone, 'warning');
  const details = get('ss-notice-issues');
  assert.equal(details.open, true);
  assert.deepEqual(details.children[1].children.map(item => item.textContent), ['失败 · Skill One：GitHub 限流', '跳过 · <双引号>：只读目录']);
});

test('installed page loads feedback support and app entry points no longer use native business prompts', () => {
  const page = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(page, /src="\.\/feedback-ui\.js"/);
  assert.match(page, /href="\.\/feedback-ui\.css"/);
  const bundle = fs.readFileSync(path.join(root, 'assets', 'index-ZD56cAN1.js'), 'utf8');
  assert.equal([...bundle.matchAll(/\.confirmRemoval\(/g)].length, 3);
  assert.doesNotMatch(bundle, /(?:\bwindow\.|(?<![\w.]))(?:confirm|alert|showNotification)\(/);
  assert.equal([...bundle.matchAll(/\.batchResult\(/g)].length, 4);
});
