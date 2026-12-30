'use strict';
(() => {
  if (window.skillStackFeedback) return;
  let activeConfirm = null;
  let notices;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function confirmAction({ title, message, details = [], confirmLabel = '继续', cancelLabel = '取消', danger = false }) {
    if (activeConfirm) return Promise.resolve(false);
    return new Promise(resolve => {
      const opener = document.activeElement;
      const dialog = element('dialog', 'ss-feedback-dialog');
      dialog.dataset.tone = danger ? 'danger' : 'warning';
      dialog.setAttribute('role', 'alertdialog');
      dialog.setAttribute('aria-labelledby', 'ss-feedback-title');
      dialog.setAttribute('aria-describedby', 'ss-feedback-message');

      const header = element('div', 'ss-feedback-heading');
      const icon = element('span', 'ss-feedback-mark', danger ? '!' : '↪');
      icon.setAttribute('aria-hidden', 'true');
      const heading = element('h2', '', title);
      heading.id = 'ss-feedback-title';
      header.append(icon, heading);
      const description = element('p', 'ss-feedback-message', message);
      description.id = 'ss-feedback-message';
      dialog.append(header, description);

      if (details.length) {
        const list = element('dl', 'ss-feedback-details');
        for (const { label, value } of details) {
          list.append(element('dt', '', label), element('dd', '', value));
        }
        dialog.append(list);
      }

      const actions = element('div', 'ss-feedback-actions');
      const cancel = element('button', 'ss-feedback-cancel', cancelLabel);
      const accept = element('button', 'ss-feedback-accept', confirmLabel);
      cancel.type = accept.type = 'button';
      cancel.autofocus = true;
      actions.append(cancel, accept);
      dialog.append(actions);

      let settled = false;
      function finish(accepted) {
        if (settled) return;
        settled = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        activeConfirm = null;
        if (opener?.isConnected) opener.focus();
        resolve(accepted);
      }
      cancel.addEventListener('click', () => finish(false));
      accept.addEventListener('click', () => finish(true));
      dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
      dialog.addEventListener('close', () => finish(false));
      activeConfirm = dialog;
      document.body.append(dialog);
      try { dialog.showModal(); cancel.focus(); }
      catch { finish(false); }
    });
  }

  function notify(message, { tone = 'success', title, issues = [] } = {}) {
    if (!notices?.isConnected) {
      notices = element('div', 'ss-notices');
      notices.setAttribute('aria-label', '操作提示');
      document.body.append(notices);
    }
    const card = element('div', 'ss-notice');
    card.dataset.tone = tone;
    const copy = element('div', 'ss-notice-copy');
    copy.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    const mark = element('span', 'ss-notice-mark', tone === 'error' ? '!' : tone === 'warning' ? '·' : tone === 'info' ? 'i' : '✓');
    mark.setAttribute('aria-hidden', 'true');
    if (title) copy.append(element('strong', '', title));
    copy.append(element('p', '', message));
    if (issues.length) {
      const details = element('details', 'ss-notice-issues');
      details.append(element('summary', '', `未完成明细（${issues.length} 项）`));
      const items = element('ul');
      for (const issue of issues) items.append(element('li', '', `${issue.status} · ${issue.name}：${issue.reason}`));
      details.append(items);
      copy.append(details);
    }
    const close = element('button', 'ss-notice-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭提示');
    let timer;
    const stop = () => clearTimeout(timer);
    const dismiss = () => { stop(); card.remove(); };
    const start = () => {
      stop();
      if ((tone === 'success' || tone === 'info') && !card.matches(':hover, :focus-within')) timer = setTimeout(dismiss, 4400);
    };
    close.addEventListener('click', dismiss);
    card.addEventListener('pointerenter', stop);
    card.addEventListener('pointerleave', start);
    card.addEventListener('focusin', stop);
    card.addEventListener('focusout', () => queueMicrotask(start));
    card.deadlineCancel = stop;
    card.append(mark, copy, close);
    notices.insertBefore(card, notices.firstElementChild);
    while (notices.children.length > 4) {
      const oldest = notices.lastElementChild;
      oldest.deadlineCancel();
      oldest.remove();
    }
    start();
  }

  function batchResult(summary, result, skills = [], successTone = 'info') {
    const names = new Map(skills.map(({ id, name }) => [id, name]));
    const issues = [['失败', result.failed], ['跳过', result.skipped]].flatMap(([status, entries = []]) => entries.map(item => ({
      status, name: item.name || names.get(item.id) || item.id, reason: item.error || '未完成，原因未返回。'
    })));
    notify(summary, { tone: issues.length ? 'warning' : successTone, issues });
  }

  function confirmRemoval(skills, repository = '') {
    if (!skills.length) return Promise.resolve(false);
    const single = skills.length === 1 && !repository;
    const details = single
      ? [{ label: '技能', value: skills[0].name }, { label: '本地目录', value: skills[0].localPath }].filter(item => item.value)
      : [{ label: repository ? '仓库' : '选中技能', value: repository || `${skills.length} 项` },
         { label: '包括', value: skills.slice(0, 5).map(skill => skill.name).filter(Boolean).join('、') + (skills.length > 5 ? ` 等 ${skills.length} 项` : '') }].filter(item => item.value);
    return confirmAction({
      title: single ? '卸载此 Skill？' : `卸载 ${skills.length} 个 Skill？`,
      message: '将可卸载的 Skill 移入系统回收站。不会自动永久删除。',
      details, confirmLabel: single ? '确认卸载' : `卸载 ${skills.length} 项`, danger: true
    });
  }

  function confirmRedirect({ name, originalPath, actualPath, sourceOnly }) {
    return confirmAction({
      title: sourceOnly ? '保存到实际目录？' : '更新实际目录？',
      message: sourceOnly
        ? '原路径指向另一个目录。此次只保存来源，不替换技能文件。'
        : '原安装路径指向另一个目录。继续后将先备份旧文件，再更新实际目录；原链接和登记路径不变。',
      details: [{ label: '技能', value: name }, { label: '原路径', value: originalPath }, { label: '实际目录', value: actualPath }],
      confirmLabel: sourceOnly ? '保存来源' : '继续更新'
    });
  }

  function confirmLocalChanges({ name, originalPath, actualPath, redirected, hasBaseline }) {
    return confirmAction({
      title: hasBaseline ? '上游和本地都已修改' : '无法判断本地是否改过',
      message: (hasBaseline ? '上游有新内容，本地文件也已修改。' : '没有已安装版本的校验记录，且本地内容与上游不同。') +
        (redirected ? '原路径指向另一个目录。' : '') + '不会自动合并；继续时，先备份本地文件，再用上游版本替换。',
      details: [{ label: '技能', value: name }, ...(redirected ? [{ label: '原路径', value: originalPath }] : []), { label: '实际目录', value: actualPath }],
      cancelLabel: '保留本地', confirmLabel: '备份并替换'
    });
  }

  window.skillStackFeedback = Object.freeze({
    confirmAction, confirmRemoval, confirmRedirect, confirmLocalChanges, notify, batchResult,
    error(title, error) {
      const message = error?.message || String(error);
      const inline = new CustomEvent('skillstack-feedback-error', { detail: { title, message }, cancelable: true });
      if (window.dispatchEvent(inline)) notify(message, { title, tone: 'error' });
    }
  });
})();
