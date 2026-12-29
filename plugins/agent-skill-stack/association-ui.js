'use strict';
(() => {
  if (window.__skillAssociationUI) return;
  window.__skillAssociationUI = true;
  let active = false;
  let pending = false;
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (text, action) => {
    const node = el('button', text); node.type = 'button'; node.onclick = action; return node;
  };
  const message = error => error && error.message ? error.message : String(error);
  function validGitHubUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname === 'github.com' && !url.username && !url.password && !url.port && !url.search && !url.hash;
    } catch { return false; }
  }
  const stageLabels = new Map([
    ['validate', '验证 GitHub 仓库'], ['list', '读取仓库目录'], ['save', '保存来源'],
    ['check', '检查更新'], ['compare', '比较 Skill 内容'],
    ['download', '下载来源文件'], ['extract', '解压来源文件'], ['install', '备份并替换 Skill 文件']
  ]);
  const number = new Intl.NumberFormat('zh-CN');
  const measurable = (current, total) => Number.isFinite(current) && current >= 0 && Number.isFinite(total) && total >= 0;
  const amount = (current, total, unit) => `${number.format(current)} / ${number.format(total)} ${unit}`;

  function createProgress(id) {
    const node = el('section', undefined, 'association-progress');
    const label = el('h3', '', 'association-stage'); label.id = id;
    label.setAttribute('role', 'status');
    const meter = el('progress'); meter.setAttribute('aria-labelledby', id);
    const metrics = el('p', '', 'association-metrics');
    const detail = el('p', '', 'association-progress-detail');
    node.append(label, meter, metrics, detail);
    node.hidden = true;
    let stage;
    return {
      node,
      report(event, initialStage = 'check') {
        const { text, current, total, unit, bytes, totalBytes } = event || {};
        const nextStage = stageLabels.has(event?.stage) ? event.stage : (stage || initialStage);
        if (node.hidden || stage !== nextStage) {
          stage = nextStage;
          label.textContent = stageLabels.get(stage);
        }
        const measured = measurable(current, total);
        const inBytes = unit === 'bytes';
        const counters = [];
        if (measured) counters.push(amount(current, total, inBytes ? '字节' : '个文件'));
        if ((!measured || !inBytes) && measurable(bytes, totalBytes)) counters.push(amount(bytes, totalBytes, '字节'));
        if (measured || counters.length) {
          const completed = measured ? current : bytes;
          const maximum = measured ? total : totalBytes;
          meter.max = maximum || 1;
          meter.value = maximum ? Math.min(completed, maximum) : 1;
          meter.setAttribute('aria-valuetext', counters.join(' · '));
        } else {
          meter.removeAttribute('value');
          meter.removeAttribute('aria-valuetext');
        }
        metrics.textContent = counters.join(' · ');
        const copy = typeof text === 'string' ? text.trim() : '';
        detail.textContent = copy;
        detail.hidden = !copy;
        node.hidden = false;
      },
      hide() { node.hidden = true; stage = undefined; }
    };
  }

  function finish(status, tone, copy) {
    status.dataset.tone = tone;
    status.textContent = copy;
  }

  function showUpdateResult(status, result, sourceSaved = false) {
    const prefix = sourceSaved ? '来源已保存。' : '';
    const reason = result?.reason ? `：${result.reason}` : '。';
    switch (result?.status) {
      case 'source-required': finish(status, 'warning', `${prefix}需要指定更新来源，未替换文件${reason}`); break;
      case 'current': finish(status, 'info', `${prefix}内容未变化，无需更新。`); break;
      case 'updated': finish(status, 'success', `${prefix}检测到内容变化，已更新 Skill。${result.backupPath ? `\n旧版本备份：${result.backupPath}` : ''}`); break;
      case 'skipped': finish(status, 'warning', `${prefix}已跳过更新，未替换文件${reason}`); break;
      default: finish(status, 'error', `${prefix}未能确认更新结果${reason}`);
    }
  }

  function showUpdateError(status, error, prefix = '') {
    if (error?.code === 'CANCELLED') finish(status, 'warning', `${prefix}已取消检查更新：${message(error)}`);
    else finish(status, 'error', `${prefix}操作未完成：${message(error)}`);
  }

  window.openSkillUpdateProgress = async (skillName, run, onResult) => {
    if (active || pending) return;
    const opener = document.activeElement;
    const dialog = el('dialog', undefined, 'skill-association-dialog skill-update-progress-dialog');
    const heading = el('h2', '检查更新'); heading.id = 'skill-update-progress-heading'; heading.tabIndex = -1;
    dialog.setAttribute('aria-labelledby', heading.id);
    const hint = el('p', skillName || 'Skill', 'association-hint');
    const status = el('p', '', 'association-status'); status.setAttribute('role', 'status');
    const progress = createProgress('skill-update-progress-stage');
    const actions = el('div', undefined, 'association-actions');
    let running = true;
    let result;
    function close() {
      if (running || !dialog.open) return;
      dialog.close(); dialog.remove(); active = false;
      if (opener?.isConnected) opener.focus();
    }
    const dismiss = button('关闭', close); dismiss.disabled = true;
    const source = button('指定来源', () => { close(); window.openSkillUpdateSource?.(result); });
    source.className = 'association-primary'; source.hidden = true;
    actions.append(dismiss, source);
    dialog.append(heading, hint, progress.node, status, actions);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    function show() {
      document.body.append(dialog);
      try { dialog.showModal(); }
      catch (error) { dialog.remove(); throw error; }
      active = true;
    }
    show(); heading.focus();
    progress.report({ stage: 'check' });
    try {
      result = await run(event => { if (running) progress.report(event); });
      showUpdateResult(status, result);
    } catch (error) {
      showUpdateError(status, error);
    } finally {
      running = false;
      progress.hide(); dismiss.disabled = false;
    }
    if (result?.status === 'source-required') {
      if (typeof onResult === 'function') {
        close();
        try { if (await onResult(result) !== false) return result; }
        catch (error) { finish(status, 'error', `无法打开来源设置：${message(error)}`); }
        if (active || pending) return result;
        show();
      }
      source.hidden = !result.skillPath;
    } else if (result && typeof onResult === 'function') {
      try { await onResult(result); }
      catch (error) { status.textContent += `\n无法刷新技能列表：${message(error)}`; }
    }
    if (dialog.open && (document.activeElement === heading || document.activeElement === document.body || !dialog.contains(document.activeElement))) dismiss.focus();
    return result;
  };

  function open(skillPath, updateRequest, associated = false, skillId = '') {
    if (active || pending) return;
    active = true;
    let closed = false;
    let saving = false;
    let changed = false;
    let verified = null;
    let selected = null;
    const dialog = el('dialog', undefined, 'skill-association-dialog');
    const heading = el('h2', updateRequest ? '指定更新来源' : '来源与版本'); heading.id = 'skill-association-heading';
    dialog.setAttribute('aria-labelledby', heading.id);
    const hint = el('p', updateRequest
      ? '输入 GitHub 仓库、分支或标签链接，验证后选中对应的 Skill。确认后保存来源并检查更新。GitHub 限流时可稍后重试。'
      : '支持 HTTPS GitHub 仓库、分支或标签链接。验证后请选择精确对应的 Skill。此次只保存来源，不覆盖当前文件。', 'association-hint');
    const localPath = el('p', skillPath, 'association-hint');
    const repo = el('input'); repo.type = 'url'; repo.placeholder = 'GitHub 仓库、分支或标签链接'; repo.setAttribute('aria-label', 'GitHub 来源链接');
    if (updateRequest?.suggestedRepo) repo.value = updateRequest.suggestedRepo;
    const row = el('div', undefined, 'association-repo-row');
    const list = el('fieldset', undefined, 'association-candidates'); list.hidden = true;
    const warning = el('p', '请核对来源。手动更新时，仅在内容有差异时才备份并替换。', 'association-warning');
    const status = el('p', updateRequest?.reason || '', 'association-status'); status.setAttribute('role', 'status');
    const progress = createProgress('skill-association-progress-stage');
    const actions = el('div', undefined, 'association-actions');
    const confirm = button(updateRequest ? '保存来源并检查更新' : '确认关联', commit); confirm.className = 'association-primary'; confirm.disabled = true;
    const unlink = associated && !updateRequest ? button('取消来源关联', async () => {
      if (pending || saving) return;
      const approved = await window.skillStackFeedback.confirmAction({
        title: '取消 GitHub 来源关联？', message: '只清除更新来源，Skill 本地文件会保留。以后可重新关联。',
        details: [{ label: '本地目录', value: skillPath }], confirmLabel: '取消关联'
      });
      if (!approved || closed || pending || saving) return;
      saving = true;
      try {
        const result = await window.preloadAPI.unlinkAssociation(skillPath);
        if (result.cancelled) return;
        changed = true;
        window.skillStackFeedback.notify(result.changed ? '已取消关联，本地 Skill 保留。' : '此 Skill 当前没有 GitHub 来源。');
      } catch (error) { finish(status, 'error', message(error)); }
      finally { saving = false; if (changed) close(); }
    }) : null;
    const undo = skillId && !updateRequest ? button('恢复上一版', async () => {
      if (pending || saving) return;
      saving = true;
      try {
        const result = await window.preloadAPI.undoSkillUpdate(skillId);
        if (result.status !== 'restored') return;
        changed = true;
        window.skillStackFeedback.notify(`已恢复上一版。恢复前的文件保留在：${result.preservedPath}`);
      } catch (error) { finish(status, 'error', message(error)); }
      finally { saving = false; if (changed) close(); }
    }) : null;
    const close = () => {
      if (saving) return;
      if (closed) return;
      closed = true; verified = null; dialog.close(); dialog.remove(); active = false;
      if (changed) {
        const refresh = document.querySelector('.btn-refresh');
        if (refresh) refresh.click(); else window.location.reload();
      }
    };
    const cancel = button('取消', close);
    const invalidate = () => { verified = null; selected = null; confirm.disabled = true; list.replaceChildren(); list.hidden = true; };
    repo.oninput = invalidate;
    const verify = button('验证仓库', async () => {
      if (pending || saving) return;
      invalidate();
      const value = repo.value.trim();
      if (!validGitHubUrl(value)) { finish(status, 'error', '请输入 HTTPS GitHub 仓库、分支或标签链接。'); repo.focus(); return; }
      pending = true; verify.disabled = repo.disabled = true;
      finish(status, 'info', '');
      progress.report({ stage: 'validate' });
      let validating = true;
      try {
        const result = await window.preloadAPI.previewAssociation(skillPath, value, event => {
          if (validating && !closed) progress.report(event, 'validate');
        });
        if (closed) return;
        verified = result;
        list.append(el('legend', '选择对应的 Skill 目录'));
        for (const skill of result.skills) {
          const label = el('label', undefined, 'association-candidate');
          const input = el('input'); input.type = 'radio'; input.name = 'association-candidate';
          input.onchange = () => { selected = skill.path; confirm.disabled = false; };
          const details = el('span'); details.append(el('strong', skill.name), el('small', skill.path === '.' ? '仓库根目录 · 更新时将下载整仓' : skill.path));
          label.append(input, details); list.append(label);
        }
        list.hidden = !result.skills.length;
        if (result.skills.length) finish(status, 'success', `仓库验证完成。来源${result.kind === 'tag' ? '标签' : '分支'}：${result.ref}。请选择精确对应的 Skill。`);
        else finish(status, 'warning', '仓库中未发现可关联的 Skill。');
      } catch (error) { if (!closed) finish(status, 'error', `验证失败：${message(error)}`); }
      finally {
        validating = pending = false;
        if (!closed) { progress.hide(); verify.disabled = repo.disabled = false; }
      }
    });
    async function commit() {
      if (pending || saving || !verified || selected === null) return;
      saving = true; confirm.disabled = cancel.disabled = true;
      for (const node of dialog.querySelectorAll('input,button')) node.disabled = true;
      finish(status, 'info', '');
      progress.report({ stage: 'save' });
      try {
        const result = await window.preloadAPI.commitAssociation(verified.token, selected);
        if (result === false) {
          invalidate();
          finish(status, 'warning', '未保存来源，技能内容未更改。若要继续，请重新验证仓库。');
          return;
        }
        changed = true;
        if (!updateRequest) {
          finish(status, 'success', '关联已保存，当前文件未替换。关闭后刷新技能列表。');
          return;
        }
        progress.report({ stage: 'check', text: '来源已保存。' });
        try {
          const updated = await window.preloadAPI.updateSkill(result.id, event => { if (saving) progress.report(event); }, { inline: true });
          showUpdateResult(status, updated, true);
        } catch (error) { showUpdateError(status, error, '来源已保存。'); }
      } catch (error) {
        invalidate();
        finish(status, 'error', `保存来源失败：${message(error)}；请重新验证仓库后重试。`);
      } finally {
        saving = false; progress.hide(); cancel.disabled = false;
        if (changed) { cancel.textContent = '关闭'; cancel.focus(); }
        else {
          verify.disabled = repo.disabled = false;
          if (unlink) unlink.disabled = false;
          if (undo) undo.disabled = false;
        }
      }
    }
    row.append(repo, verify); if (unlink) actions.append(unlink); actions.append(cancel, confirm);
    if (undo) window.preloadAPI.getUndoInfo(skillId).then(info => {
      if (!closed && info) { undo.disabled = saving || changed; actions.insertBefore(undo, cancel); }
    }).catch(() => {});
    dialog.append(heading, hint, localPath, row, list, warning, progress.node, status, actions);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    document.body.append(dialog); dialog.showModal(); repo.focus();
  }
  window.openSkillUpdateSource = request => {
    if (!request?.skillPath || active || pending) return false;
    open(request.skillPath, request);
    return true;
  };
  function inject() {
    for (const doc of document.querySelectorAll('.skill-doc-button[data-skill-path]')) {
      const container = doc.parentElement;
      if (!container || doc.dataset.skillReadOnly === 'true' || container.querySelector('.skill-association-button')) continue;
      const action = button('', event => {
        event.stopPropagation();
        open(doc.dataset.skillPath, null, doc.dataset.skillAssociated === 'true', doc.dataset.skillId);
      });
      action.className = 'btn-icon-link skill-action-button skill-association-button';
      action.title = '来源与版本'; action.setAttribute('aria-label', '来源与版本');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M10 13a5 5 0 0 0 7 .1l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7-.1l-3 3a5 5 0 0 0 7 7l1.7-1.7');
      svg.append(path); action.append(svg);
      const rename = container.querySelector('.skill-nickname-button');
      if (rename) container.insertBefore(action, rename); else container.append(action);
    }
  }
  function start() {
    const root = document.getElementById('app');
    if (!root) return;
    new MutationObserver(inject).observe(root, { childList: true, subtree: true });
    inject();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
