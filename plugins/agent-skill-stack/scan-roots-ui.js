'use strict';
(() => {
  if (window.__skillStackScanRoots) return;
  window.__skillStackScanRoots = true;
  const isWorkspace3 = () => document.documentElement?.dataset.skillstackWorkspace === '3';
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
  async function openDialog(trigger, onBack) {
    if (activeDialog) return;
    const dialog = node('dialog', undefined, 'scan-roots-dialog');
    const title = node('h2', '管理扫描目录');
    title.id = 'scan-roots-title';
    title.tabIndex = -1;
    dialog.setAttribute('aria-labelledby', title.id);
    const listView = node('section', undefined, 'scan-roots-list-view');
    const list = node('ul', undefined, 'scan-roots-list');
    list.setAttribute('role', 'list');
    list.setAttribute('aria-label', '已配置的扫描目录');
    const empty = node('p', '正在读取扫描目录…', 'scan-roots-empty');
    listView.append(list, empty);
    const form = node('form', undefined, 'scan-roots-form');
    form.id = 'scan-roots-editor';
    const editorTitle = node('h3', '添加扫描目录', 'scan-roots-section-title');
    const presetLabel = node('label', '目录来源');
    const preset = node('select');
    presetLabel.append(preset);
    const nameLabel = node('label', '目录名称');
    const name = node('input');
    name.type = 'text'; name.required = true;
    name.placeholder = '输入名称'; name.setAttribute('aria-label', '目录名称（可编辑）');
    name.addEventListener('input', () => updateEditorControls());
    let suggestions = [];
    const selectedPreset = () => suggestions.find(item => item.id === preset.value);
    preset.addEventListener('change', () => {
      const selected = selectedPreset();
      name.value = selected?.name || '';
      path.value = selected?.path || '';
      status.textContent = selected?.renameBlocked ? '此路径与其他预设指向同一目录，请修改实际目录对应的预设名称。' : '';
      updateEditorControls();
    });
    nameLabel.append(name);
    const pathField = node('div', undefined, 'scan-roots-path-field');
    const pathLabel = node('label', '实际扫描目录');
    const pathRow = node('div', undefined, 'scan-roots-row');
    const path = node('input');
    path.type = 'text'; path.readOnly = true; path.placeholder = '选择各 Skill 文件夹的父目录';
    path.id = 'scan-roots-path'; pathLabel.htmlFor = path.id;
    path.setAttribute('aria-label', '实际扫描目录');
    const status = node('p', '', 'scan-roots-status');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    let busy = false;
    let reading = true;
    let editing = false;
    let editId = '';
    let roots = null;
    const renameButtons = new Map();
    const errorText = error => error && error.message ? error.message : String(error);
    const presetBlocked = item => item && (!item.available || item.renameBlocked || (item.active ? !name.value.trim() || name.value.trim() === item.name : item.configured));
    function updateEditorControls() {
      const selected = selectedPreset();
      presetLabel.hidden = Boolean(editId) || !suggestions.length;
      pick.hidden = Boolean(selected);
      pick.disabled = busy || Boolean(selected);
      editorTitle.textContent = selected?.active ? '修改预设名称' : '添加扫描目录';
      save.textContent = selected?.active ? '保存名称' : '保存目录';
      save.disabled = busy || !editing || !!presetBlocked(selected);
    }
    function setBusy(value) {
      busy = value;
      dialog.setAttribute('aria-busy', String(value));
      for (const control of dialog.querySelectorAll('button,input,select')) control.disabled = value;
      closeButton.disabled = value && !reading;
      updateEditorControls();
    }
    function setView(showEditor) {
      editing = showEditor;
      listView.hidden = showEditor;
      form.hidden = !showEditor;
      add.hidden = showEditor;
      save.hidden = !showEditor;
      closeButton.textContent = showEditor ? '取消' : onBack ? '返回设置' : '关闭';
      updateEditorControls();
    }
    function openEditor(item) {
      if (busy) return;
      editId = item?.id || '';
      preset.value = editId;
      name.value = item?.name || '';
      path.value = item?.path || '';
      status.textContent = '';
      setView(true);
      (presetLabel.hidden ? name : preset).focus();
    }
    function returnToList() {
      const previous = editId;
      editId = '';
      setView(false);
      (renameButtons.get(previous) || add).focus();
    }
    const api = window.preloadAPI;
    function requireAPI(method) {
      if (!api || typeof api[method] !== 'function') throw new Error('当前版本不支持扫描目录配置，请更新插件。');
      return api[method].bind(api);
    }
    async function refreshSkills() {
      if (typeof window.refreshSkillStack === 'function') await window.refreshSkillStack();
      else if (!isWorkspace3()) document.querySelector('.btn-refresh')?.click();
    }
    async function refreshAfterChange() {
      const results = await Promise.allSettled([loadRoots(), loadSuggestions(), refreshSkills()]);
      renderRoots();
      const failed = results.filter(result => result.status === 'rejected');
      if (failed.length) throw new Error(failed.map(result => errorText(result.reason)).join('；'));
    }
    async function loadSuggestions() {
      const items = typeof api?.listScanRootPresets === 'function' ? await api.listScanRootPresets() : [];
      if (!Array.isArray(items)) throw new Error('预设扫描目录列表格式无效。');
      const value = preset.value;
      suggestions = items;
      const custom = node('option', '自定义目录'); custom.value = '';
      preset.replaceChildren(custom);
      for (const item of suggestions) {
        const suffix = !item.available ? '（目录不可用）' : item.active && !item.renameBlocked ? '（可改名）' : item.configured ? '（已扫描）' : item.scannedByAnother ? '（已移除，其他来源仍在扫描）' : item.disabled ? '（已移除）' : '';
        const option = node('option', item.name + suffix);
        option.value = item.id;
        preset.append(option);
      }
      preset.value = suggestions.some(item => item.id === value) ? value : '';
    }
    async function loadRoots() {
      const items = await requireAPI('listScanRoots')();
      if (!Array.isArray(items)) throw new Error('扫描目录列表格式无效。');
      roots = items;
    }
    function renderRoots() {
      list.replaceChildren();
      renameButtons.clear();
      list.hidden = !roots?.length;
      empty.hidden = !list.hidden;
      empty.textContent = roots ? '暂无扫描目录。' : '未能读取扫描目录。';
      for (const root of roots || []) {
        const row = node('li', undefined, 'scan-roots-item');
        const detail = node('div', undefined, 'scan-roots-detail');
        const label = node('div', undefined, 'scan-roots-item-label');
        label.append(node('strong', root.name));
        if (root.preset) label.append(node('span', root.removable ? '预设' : '内置预设', 'scan-roots-preset'));
        detail.append(label, node('code', root.path));
        const controls = node('div', undefined, 'scan-roots-item-actions');
        const item = suggestions.find(entry => entry.id === root.id);
        if (item?.active && item.available && !item.renameBlocked) {
          const rename = button('改名', () => openEditor(item), 'scan-roots-quiet');
          rename.setAttribute('aria-label', `改名：${root.name}`);
          renameButtons.set(root.id, rename);
          controls.append(rename);
        }
        if (!root.preset || root.removable) {
          const remove = button('移除', async () => {
            if (busy) return;
            setBusy(true); status.textContent = '';
            let removed = false;
            try {
              const result = await requireAPI('removeScanRoot')(root.id);
              if (result === false) { status.textContent = '此配置已不存在，请关闭后重新打开。'; return; }
              removed = true;
              await refreshAfterChange();
              const alsoScanned = root.preset && suggestions.some(item => item.id === root.id && item.scannedByAnother);
              status.textContent = alsoScanned ? '已移除预设，但此目录仍由其他来源扫描。' : root.preset ? '已移除预设配置，不删除 Skill；需要时可重新启用。' : '已移除目录配置，不删除 Skill。';
            } catch (error) {
              status.textContent = (removed ? '配置已移除，但列表刷新失败：' : '移除失败：') + errorText(error);
            } finally {
              setBusy(false);
              (remove.isConnected ? remove : add).focus();
            }
          }, 'scan-roots-quiet scan-roots-remove');
          remove.setAttribute('aria-label', `移除 ${root.name}`);
          remove.title = '仅移除扫描配置，不删除本地 Skill';
          controls.append(remove);
        }
        row.append(detail, controls);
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
      finally { setBusy(false); pick.focus(); }
    });
    pathRow.append(path, pick); pathField.append(pathLabel, pathRow);
    const actions = node('div', undefined, 'scan-roots-actions');
    const close = () => {
      if (busy && !reading) return;
      if (editing) { status.textContent = ''; returnToList(); }
      else dialog.close();
    };
    const closeButton = button(onBack ? '返回设置' : '关闭', close, 'scan-roots-quiet');
    const add = button('添加目录', () => openEditor(), 'scan-roots-primary');
    const save = node('button', '保存目录', 'scan-roots-primary'); save.type = 'submit';
    save.setAttribute('form', form.id);
    actions.append(closeButton, add, save);
    const header = node('header', undefined, 'scan-roots-header');
    header.append(title);
    const body = node('div', undefined, 'scan-roots-body');
    const footer = node('footer', undefined, 'scan-roots-footer');
    footer.append(status, actions);
    form.append(editorTitle, presetLabel, nameLabel, pathField);
    body.append(listView, form);
    dialog.append(header, body, footer);
    setView(false);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('close', () => {
      if (activeDialog === dialog) activeDialog = null;
      dialog.remove();
      if (trigger?.isConnected) trigger.focus();
      onBack?.();
    }, { once: true });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || !editing) return;
      const selected = selectedPreset();
      if (presetBlocked(selected)) return;
      const scanPath = selected?.path || path.value;
      if (!name.value.trim() || !scanPath.trim()) {
        status.textContent = '请填写目录名称并选择实际扫描目录。'; return;
      }
      setBusy(true); status.textContent = '';
      let added = false;
      try {
        const result = await requireAPI('addScanRoot')({ name: name.value.trim(), path: scanPath, ...(selected ? { presetId: selected.id } : {}) });
        added = true;
        await refreshAfterChange();
        status.textContent = result?.renamed ? '名称已更新，已刷新 Skill 列表。' : '目录已保存，已刷新 Skill 列表。';
      } catch (error) {
        status.textContent = (added ? '目录已保存，但列表刷新失败：' : '保存失败：') + errorText(error);
      } finally {
        setBusy(false);
        if (added) returnToList();
        else save.focus();
      }
    });
    document.body.append(dialog);
    try { dialog.showModal(); }
    catch (error) { dialog.remove(); throw error; }
    activeDialog = dialog;
    title.focus();
    setBusy(true);
    const results = await Promise.allSettled([loadRoots(), loadSuggestions()]);
    if (!dialog.open) return;
    reading = false;
    renderRoots();
    const failed = results.filter(result => result.status === 'rejected');
    status.textContent = failed.length ? '读取失败：' + failed.map(result => errorText(result.reason)).join('；') : '';
    setBusy(false);
  }
  window.openSkillScanRoots = ({ onBack } = {}) => openDialog(document.activeElement, onBack);
  function mount() {
    const actions = document.querySelector('.header-actions');
    if (!actions || actions.querySelector('.scan-roots-trigger')) return;
    const trigger = button('', () => openDialog(trigger), 'scan-roots-trigger');
    trigger.title = '管理扫描目录'; trigger.setAttribute('aria-label', '管理扫描目录');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'M9 19H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v2 M20 16a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M19 19l3 3');
    svg.append(path); trigger.append(svg); actions.append(trigger);
  }
  function start() {
    if (isWorkspace3()) return;
    mount();
    new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
