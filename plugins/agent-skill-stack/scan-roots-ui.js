'use strict';
(() => {
  if (window.__skillStackScanRoots) return;
  window.__skillStackScanRoots = true;
  let activeDialog = null;
  const node = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const button = (text, action, className) => {
    const element = node('button', text, className);
    element.type = 'button';
    element.addEventListener('click', action);
    return element;
  };
  async function openDialog(trigger) {
    if (activeDialog) { activeDialog.focus(); return; }
    const dialog = node('dialog', undefined, 'scan-roots-dialog');
    activeDialog = dialog;
    const title = node('h2', '扫描目录');
    title.id = 'scan-roots-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const hint = node('p', '只扫描选定目录，DeepSeek需指定实际客户端目录；不删除Skill', 'scan-roots-hint');
    const list = node('div', undefined, 'scan-roots-list');
    list.setAttribute('aria-label', '已配置的扫描目录');
    const form = node('form', undefined, 'scan-roots-form');
    const nameLabel = node('label', '客户端名称');
    const nameRow = node('div', undefined, 'scan-roots-row');
    const preset = node('select');
    preset.setAttribute('aria-label', '选择客户端名称');
    for (const value of ['Xiaomi MiMo', 'WorkBuddy', 'DeepSeek', '其他']) {
      const option = node('option', value); option.value = value; preset.append(option);
    }
    const name = node('input');
    name.type = 'text'; name.required = true; name.value = 'Xiaomi MiMo';
    name.placeholder = '输入名称'; name.setAttribute('aria-label', '客户端名称（可编辑）');
    preset.addEventListener('change', () => {
      name.value = preset.value === '其他' ? '' : preset.value;
      name.focus();
    });
    nameRow.append(preset, name); nameLabel.append(nameRow);
    const pathLabel = node('label', '实际扫描目录');
    const pathRow = node('div', undefined, 'scan-roots-row');
    const path = node('input');
    path.type = 'text'; path.readOnly = true; path.placeholder = '请选择实际客户端目录';
    path.setAttribute('aria-label', '实际扫描目录');
    const status = node('p', '', 'scan-roots-status');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    let busy = false;
    const errorText = error => error && error.message ? error.message : String(error);
    function setBusy(value) {
      busy = value;
      dialog.setAttribute('aria-busy', String(value));
      for (const control of dialog.querySelectorAll('button,input,select')) control.disabled = value;
    }
    const api = window.preloadAPI;
    function requireAPI(method) {
      if (!api || typeof api[method] !== 'function') throw new Error('当前版本不支持扫描目录配置，请更新插件。');
      return api[method].bind(api);
    }
    function refreshSkills() {
      const refresh = document.querySelector('.btn-refresh');
      if (refresh) refresh.click();
    }
    async function loadRoots() {
      const roots = await requireAPI('listScanRoots')();
      if (!Array.isArray(roots)) throw new Error('扫描目录列表格式无效。');
      list.replaceChildren();
      if (!roots.length) list.append(node('p', '尚未配置扫描目录。', 'scan-roots-hint'));
      for (const root of roots) {
        const row = node('div', undefined, 'scan-roots-item');
        const detail = node('div', undefined, 'scan-roots-detail');
        detail.append(node('strong', root.name), node('small', root.path));
        row.append(detail);
        if (root.preset) row.append(node('span', '预设 · 只读', 'scan-roots-preset'));
        else row.append(button('移除', async () => {
          if (busy) return;
          setBusy(true); status.textContent = '';
          let removed = false;
          try {
            await requireAPI('removeScanRoot')(root.id);
            removed = true; refreshSkills();
            await loadRoots();
            status.textContent = '已移除目录配置，不删除 Skill。';
          } catch (error) {
            status.textContent = (removed ? '配置已移除，但列表刷新失败：' : '移除失败：') + errorText(error);
          } finally { setBusy(false); }
        }, 'scan-roots-remove'));
        list.append(row);
      }
    }
    const pick = button('选择目录', async () => {
      if (busy) return;
      setBusy(true); status.textContent = '';
      try {
        const selected = await requireAPI('chooseScanRoot')();
        if (selected) {
          if (typeof selected !== 'string') throw new Error('目录选择结果无效。');
          path.value = selected;
        }
      } catch (error) { status.textContent = '选择失败：' + errorText(error); }
      finally { setBusy(false); }
    });
    pathRow.append(path, pick); pathLabel.append(pathRow);
    const actions = node('div', undefined, 'scan-roots-actions');
    const close = () => { if (!busy) dialog.close(); };
    const save = node('button', '保存目录', 'scan-roots-primary'); save.type = 'submit';
    actions.append(button('关闭', close), save);
    form.append(nameLabel, pathLabel, status, actions);
    dialog.append(title, hint, list, form);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('close', () => {
      activeDialog = null; dialog.remove();
      if (trigger.isConnected) trigger.focus();
    }, { once: true });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      if (!name.value.trim() || !path.value.trim()) {
        status.textContent = '请填写客户端名称并选择实际扫描目录。'; return;
      }
      setBusy(true); status.textContent = '';
      let added = false;
      try {
        await requireAPI('addScanRoot')({ name: name.value.trim(), path: path.value });
        added = true; path.value = ''; refreshSkills();
        await loadRoots();
        status.textContent = '目录已保存，已刷新 Skill 列表。';
      } catch (error) {
        status.textContent = (added ? '目录已保存，但列表刷新失败：' : '保存失败：') + errorText(error);
      } finally { setBusy(false); }
    });
    document.body.append(dialog); dialog.showModal();
    setBusy(true); status.textContent = '正在读取扫描目录…';
    try { await loadRoots(); status.textContent = ''; }
    catch (error) { status.textContent = '读取失败：' + errorText(error); }
    finally { setBusy(false); }
  }
  function mount() {
    const actions = document.querySelector('.header-actions');
    if (!actions || actions.querySelector('.scan-roots-trigger')) return;
    const trigger = button('', () => openDialog(trigger), 'scan-roots-trigger');
    trigger.title = '扫描目录'; trigger.setAttribute('aria-label', '扫描目录');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'M9 19H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v2 M20 16a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M19 19l3 3');
    svg.append(path); trigger.append(svg); actions.append(trigger);
  }
  function start() {
    mount();
    new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
