'use strict';

(() => {
  let dialogId = 0;
  const el = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const button = (text, action, primary = false) => {
    const control = el('button', text, primary ? 'ss-btn ss-primary' : 'ss-btn');
    control.type = 'button';
    if (action) control.addEventListener('click', action);
    return control;
  };
  const describeError = error => error?.message || String(error);
  const isCancelled = error => error?.code === 'CANCELLED';
  const hint = text => el('p', text, 'ss-import-hint');
  const step = (tag, text, number) => {
    const heading = el(tag, text, 'ss-import-step');
    heading.setAttribute('data-step', number);
    return heading;
  };
  const icon = (drawing, className) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', drawing);
    svg.append(path);
    return svg;
  };
  const feedback = () => window.skillStackFeedback;
  const installPreview = () => window.skillStackInstallPreview;
  const showError = (view, title, error) => {
    view.status.textContent = `${title}：${describeError(error)}`;
  };
  const reportProgress = (view, event) => {
    const text = typeof event?.text === 'string' ? event.text.replace(/\x1b\[[0-9;?]*[A-Za-z]/gi, '').trim() : '';
    if (text) view.status.textContent = text;
  };

  async function withProgress(view, operation) {
    const descriptions = { download: '下载', preview: '读取 ZIP', extract: '解压', install: '安装' };
    const update = ({ detail = {} }) => {
      const name = descriptions[detail.stage];
      if (!name || !['start', 'progress'].includes(detail.state || 'progress')) return;
      const label = detail.label ? `${name} · ${detail.label}` : name;
      const { current, total } = detail;
      if (Number.isFinite(current) && current >= 0 && Number.isFinite(total) && total > 0) {
        const unit = detail.unit === 'bytes' ? '字节' : '文件';
        view.status.textContent = `${label} · ${Math.min(current, total)} / ${total} ${unit}`;
      } else if (detail.state === 'start') view.status.textContent = `${label}中…`;
    };
    window.addEventListener('skill-task-progress', update);
    try { return await operation(event => reportProgress(view, event)); }
    finally { window.removeEventListener('skill-task-progress', update); }
  }

  function githubUrl(input, allowOtherHttp = false) {
    const url = typeof input === 'string' ? input.trim() : '';
    if (!url || url.length > 4096 || /[\s\x00-\x1f\x7f\\]/.test(url)) return null;
    const github = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\/tree\/[^?#]+)?\/?$/i.exec(url);
    if (github && !['.', '..'].includes(github[1]) && github[2].replace(/\.git$/i, '') && !['.', '..'].includes(github[2].replace(/\.git$/i, ''))) {
      return url.replace(/^https?:\/\/github\.com/i, 'https://github.com');
    }
    // Older exports may contain a registered non-GitHub HTTP(S) Git remote.
    // Never allow credentials, local paths, or Git transport/helper syntax.
    const remote = allowOtherHttp && /^https?:\/\/([^/?#]+)(?:\/[^?#]*)?$/i.exec(url);
    if (remote && !remote[1].includes('@')) {
      try {
        const parsed = new URL(url);
        if (parsed.hostname !== 'github.com' && !parsed.username && !parsed.password) return url;
      } catch { /* invalid source */ }
    }
    return null;
  }

  function readManifest(text, agents) {
    let data;
    try { data = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw new Error('配置文件不是合法的 JSON。'); }
    if (data?.version !== 1 || !Array.isArray(data.repositories) || (data.unmanaged != null && !Array.isArray(data.unmanaged))) {
      throw new Error('需要版本 1 的 SkillStack 清单（version 和 repositories）。');
    }
    const supported = new Set(agents.map(agent => agent.id));
    const validText = value => typeof value === 'string' && value.trim() && !/[\x00-\x1f\x7f]/.test(value);
    const repositories = data.repositories.map((repo, index) => {
      const url = githubUrl(repo?.url, true);
      const problem = text => new Error(`第 ${index + 1} 项仓库：${text}`);
      if (!url) throw problem('来源不是有效的 HTTP(S) 仓库地址。');
      if (!Array.isArray(repo.skills) || !repo.skills.length || !repo.skills.every(validText)) throw problem('技能名称列表无效。');
      const targets = repo.targets === undefined ? ['antigravity'] : repo.targets;
      if (!Array.isArray(targets) || !targets.length || !targets.every(id => supported.has(id))) throw problem('目标必须是当前支持的客户端。');
      return { url, names: [...new Set(repo.skills)], targets: [...new Set(targets)] };
    });
    return {
      repositories,
      unmanaged: (data.unmanaged || []).map(skill => validText(skill?.name) ? skill.name : '未命名本地技能')
    };
  }

  function choice(input, title, description = '') {
    const row = el('label', undefined, 'ss-choice');
    const text = el('span');
    text.append(el('strong', title));
    if (description) text.append(el('small', description));
    row.append(input, text);
    return row;
  }

  function downloadControl(view, api, text, onStop = () => {}) {
    const stop = button(text, async () => {
      stop.disabled = true;
      onStop();
      try { await api.cancelDownloads(); }
      catch (error) { showError(view, '取消失败', error); }
      finally { stop.disabled = false; }
    });
    stop.hidden = true;
    view.actions.prepend(stop);
    function onDownload(event) { stop.hidden = !event.detail?.active; }
    return {
      show: () => { stop.hidden = false; },
      hide: () => { stop.hidden = true; },
      async duringDownload(operation) {
        window.addEventListener('skill-download-state', onDownload);
        try { return await operation(); }
        finally { window.removeEventListener('skill-download-state', onDownload); stop.hidden = true; }
      }
    };
  }

  function renderSkills(skills, directoryMode) {
    const entries = skills.map(skill => {
      const input = el('input');
      input.type = 'checkbox';
      input.value = skill.name;
      input.checked = !directoryMode;
      return { skill, input, row: choice(input, skill.name, skill.description || (directoryMode ? '' : skill.path)) };
    });
    if (!directoryMode) {
      const list = el('div', undefined, 'ss-import-skill-list');
      list.append(...entries.map(entry => entry.row));
      return { list, entries };
    }
    // The directory preview contains installable Skill paths, not the file
    // contents. Make those paths navigable without downloading any files.
    const root = { branches: new Map(), leaves: [] };
    for (const entry of entries) {
      const parts = (entry.skill.path || '').split('/').filter(Boolean);
      const folder = parts.pop();
      let current = root;
      for (const part of parts) {
        if (!current.branches.has(part)) current.branches.set(part, { branches: new Map(), leaves: [] });
        current = current.branches.get(part);
      }
      if (folder && folder !== entry.skill.name) entry.row.lastElementChild.append(el('small', folder));
      current.leaves.push(entry.row);
    }
    function render(branch, top = false) {
      const list = el('ul', undefined, top ? 'ss-import-tree ss-import-skill-list' : 'ss-import-tree');
      for (const [part, children] of branch.branches) {
        const item = el('li');
        const details = el('details');
        details.open = top;
        details.append(el('summary', part), render(children));
        item.append(details);
        list.append(item);
      }
      for (const row of branch.leaves) {
        const item = el('li');
        item.append(row);
        list.append(item);
      }
      return list;
    }
    return { list: render(root, true), entries };
  }

  window.createSkillStackImports = function ({ api, refresh }) {
    let active = null;
    let importMenu = null;
    const importTrigger = document.getElementById('ss-import');
    const menuId = 'ss-import-menu';
    const capture = { capture: true };
    importTrigger?.setAttribute('aria-haspopup', 'menu');
    importTrigger?.setAttribute('aria-expanded', 'false');
    importTrigger?.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      openImport(importTrigger, event.key === 'ArrowUp');
    });

    function modal(title) {
      if (active) return null;
      closeImportMenu(true);
      const dialog = el('dialog', undefined, 'ss-dialog ss-import-dialog');
      const heading = el('h2', title);
      heading.id = `ss-import-heading-${++dialogId}`;
      dialog.setAttribute('aria-labelledby', heading.id);
      const header = el('header', undefined, 'ss-import-header');
      header.append(heading);
      const body = el('div', undefined, 'ss-import-body');
      const status = el('p', '', 'ss-import-feedback');
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      const footer = el('footer', undefined, 'ss-import-footer');
      const actions = el('div', undefined, 'ss-actions');
      const opener = document.activeElement;
      const view = { dialog, headingId: heading.id, body, status, actions, busy: false, cleanup: null };
      const close = button('关闭', () => leave());
      close.classList.add('ss-quiet');
      view.describe = text => {
        const description = hint(text);
        description.id = `${heading.id}-description`;
        dialog.setAttribute('aria-describedby', description.id);
        header.append(description);
      };
      function leave(restoreFocus = true) {
        if (view.busy || active !== view) return false;
        active = null;
        dialog.close();
        dialog.remove();
        if (restoreFocus && opener?.isConnected) opener.focus();
        Promise.resolve().then(() => view.cleanup?.()).catch(error => feedback()?.error('临时预览清理失败', error));
        return true;
      }
      view.leave = leave;
      view.setBusy = value => {
        view.busy = value;
        body.inert = value;
        close.disabled = value;
        dialog.setAttribute('aria-busy', String(value));
      };
      dialog.addEventListener('cancel', event => { event.preventDefault(); leave(); });
      actions.append(close);
      footer.append(status, actions);
      dialog.append(header, body, footer);
      view.show = () => {
        active = view;
        document.body.append(dialog);
        dialog.showModal();
      };
      return view;
    }

    async function dispose(preview) {
      try {
        if (preview?.catalogId) await api.discardDirectoryCatalog(preview.catalogId);
        if (preview?.tempDir) await api.cancelPreview(preview.tempDir);
      } catch (error) { feedback()?.error('临时预览清理失败', error); }
    }

    async function refreshAfterMutation() {
      try { await refresh(); }
      catch (error) { feedback()?.error('操作已完成，但工作台刷新失败', error); }
    }

    function openLocal(kind) {
      if (typeof window.openLocalSkillImport === 'function') window.openLocalSkillImport(kind);
      else window.dispatchEvent(new CustomEvent('local-import-request', { detail: { kind } }));
    }

    function closeImportMenu(restoreFocus = true) {
      if (!importMenu) return;
      const { element, anchor, dismissOutside, place } = importMenu;
      importMenu = null;
      document.removeEventListener('click', dismissOutside, capture);
      document.removeEventListener('focusin', dismissOutside);
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, capture);
      element.remove();
      if (anchor.isConnected) {
        anchor.setAttribute('aria-expanded', 'false');
        anchor.removeAttribute('aria-controls');
        if (restoreFocus) anchor.focus({ preventScroll: true });
      }
    }

    function openImport(anchor = importTrigger, focusLast = false) {
      if (active || !anchor?.isConnected || anchor.disabled) return false;
      if (importMenu) {
        closeImportMenu();
        return false;
      }
      const menu = el('div', undefined, 'ss-import-menu');
      menu.id = menuId;
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', '导入来源');
      const items = [
        ['GitHub', 'M9 15 15 9m-5 8-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m-2 6a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1', () => openGithub()],
        ['本地 ZIP', 'M14 3H6v18h12V7l-4-4zm0 0v5h4M10 4v2m1 1v2m-1 1v2m1 1v2m-1 1h2v2h-2z', () => openLocal('zip')],
        ['本地文件夹', 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', () => openLocal('folder')]
      ].map(([text, drawing, action]) => {
        const item = button(undefined, () => {
          closeImportMenu();
          action();
        });
        item.className = 'ss-import-menu-item';
        item.tabIndex = -1;
        item.setAttribute('role', 'menuitem');
        item.append(icon(drawing, 'ss-import-menu-icon'), el('span', text));
        return item;
      });
      menu.append(...items);
      function dismissOutside(event) {
        if (anchor.contains(event.target) || menu.contains(event.target)) return;
        const focused = document.activeElement;
        closeImportMenu(event.type === 'click' && (focused === document.body || menu.contains(focused)));
      }
      function place() {
        if (!anchor.isConnected) { closeImportMenu(false); return; }
        const rect = anchor.getBoundingClientRect();
        const maxLeft = document.documentElement.clientWidth - menu.offsetWidth - 6;
        const left = Math.max(6, Math.min(rect.left <= maxLeft ? rect.left : rect.right - menu.offsetWidth, maxLeft));
        const bottom = rect.bottom + 6;
        const top = bottom + menu.offsetHeight > document.documentElement.clientHeight - 6 && rect.top > menu.offsetHeight + 12
          ? rect.top - menu.offsetHeight - 6 : bottom;
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
      }
      menu.addEventListener('keydown', event => {
        const index = items.indexOf(document.activeElement);
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeImportMenu();
        } else if (event.key === 'Tab') {
          closeImportMenu();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const next = event.key === 'ArrowDown' ? index + 1 : (index < 0 ? -1 : index - 1);
          items[(next + items.length) % items.length].focus();
        } else if (event.key === 'Home') {
          event.preventDefault();
          items[0].focus();
        } else if (event.key === 'End') {
          event.preventDefault();
          items.at(-1).focus();
        }
      });
      document.body.append(menu);
      anchor.setAttribute('aria-expanded', 'true');
      anchor.setAttribute('aria-controls', menuId);
      importMenu = { element: menu, anchor, dismissOutside, place };
      place();
      document.addEventListener('click', dismissOutside, capture);
      document.addEventListener('focusin', dismissOutside);
      window.addEventListener('resize', place);
      document.addEventListener('scroll', place, capture);
      (focusLast ? items.at(-1) : items[0]).focus({ preventScroll: true });
      return true;
    }

    function openGithub(initialUrl) {
      const view = modal('从 GitHub 导入');
      if (!view) return false;
      let preview = null;
      let repo = '';
      let cancelled = false;
      let estimateVersion = 0;
      let estimateTimer;
      let currentConfirm = null;
      view.cleanup = () => {
        clearTimeout(estimateTimer);
        estimateVersion++;
        return dispose(preview);
      };
      const input = el('input');
      input.type = 'url';
      input.required = true;
      input.spellcheck = false;
      input.autocomplete = 'off';
      input.placeholder = 'https://github.com/owner/repository';
      const label = step('label', 'GitHub 仓库或子目录链接', '01');
      input.id = `${view.headingId}-url`;
      label.htmlFor = input.id;
      const form = el('form', undefined, 'ss-import-github-form');
      const submit = button('预览仓库', null, true);
      submit.type = 'submit';
      const download = downloadControl(view, api, '取消读取／下载', () => { cancelled = true; });
      const linkControls = el('div', undefined, 'ss-import-input-row');
      linkControls.append(input, submit);
      form.append(label, linkControls);
      const result = el('div', undefined, 'ss-import-results');
      view.describe('支持仓库、分支、标签或子目录链接。预览后可选 Release ZIP 或浏览 Skill 目录。');
      view.body.append(form, result);
      form.addEventListener('submit', event => { event.preventDefault(); void load(); });
      input.addEventListener('input', () => {
        if (!preview) view.status.textContent = '';
      });
      view.show();
      input.focus();
      if (initialUrl) { input.value = initialUrl; void load(); }
      return true;

      function clearResult() {
        result.replaceChildren();
        currentConfirm?.remove();
        currentConfirm = null;
      }

      async function load() {
        if (view.busy) return;
        const url = githubUrl(input.value);
        if (!url) {
          view.status.textContent = '请输入 GitHub 仓库或子目录链接，不含查询参数和片段。';
          input.focus();
          return;
        }
        clearTimeout(estimateTimer);
        estimateVersion++;
        view.setBusy(true);
        cancelled = false;
        download.show();
        view.status.textContent = '正在读取仓库及 Release，随后请选择下载方式…';
        const previous = preview;
        preview = null;
        clearResult();
        try {
          await dispose(previous);
          if (cancelled) { view.status.textContent = '已取消读取仓库。'; return; }
          preview = await withProgress(view, progress => api.previewSkills(url, progress));
          download.hide();
          if (cancelled) {
            await dispose(preview);
            preview = null;
            view.status.textContent = '已取消读取仓库。';
            return;
          }
          if (!preview?.skills?.length) throw new Error('未发现可以安装的 Skill。');
          repo = url;
          const agents = await api.getSupportedAgents();
          render(agents);
          view.status.textContent = '';
        } catch (error) {
          await dispose(preview);
          preview = null;
          clearResult();
          if (isCancelled(error)) view.status.textContent = '已取消读取仓库。';
          else showError(view, '预览失败', error);
        } finally {
          download.hide();
          view.setBusy(false);
          if (!preview) input.focus();
        }
      }

      function render(agents) {
        const snapshot = preview;
        const skillSet = el('fieldset', undefined, 'ss-import-field');
        skillSet.append(step('legend', `选择待安装 Skill（${snapshot.skills.length}）`, '02'));
        if (snapshot.catalogId) skillSet.append(hint('这是可单独下载的 Skill 目录树。确认前不会下载所选目录的文件。'));
        const { list, entries } = renderSkills(snapshot.skills, !!snapshot.catalogId);
        const toggle = button('全选', () => {
          const checked = !entries.every(entry => entry.input.checked);
          entries.forEach(entry => { entry.input.checked = checked; });
          updateEstimate();
        });
        toggle.classList.add('ss-quiet');
        skillSet.append(toggle, list);
        const targets = el('fieldset', undefined, 'ss-import-field');
        targets.append(step('legend', '安装目录', '03'));
        const more = el('details');
        const extra = el('div', undefined, 'ss-target-list');
        more.append(el('summary', '其他客户端'), extra);
        const targetInputs = agents.map(agent => {
          const option = el('input');
          option.type = 'checkbox';
          option.checked = agent.id === 'codex';
          option.value = agent.id;
          const row = choice(option, agent.name, agent.id === 'codex' ? '默认' : '');
          (agent.id === 'codex' ? targets : extra).append(row);
          return option;
        });
        if (extra.children.length) targets.append(more);
        const custom = el('input'); custom.type = 'checkbox';
        const path = el('input'); path.type = 'text'; path.placeholder = '输入自定义安装目录'; path.disabled = true;
        path.setAttribute('aria-label', '自定义安装目录');
        const pick = button('选择目录', async () => {
          if (view.busy) return;
          view.setBusy(true);
          try {
            const selected = await api.chooseImportTarget();
            if (selected) {
              path.value = selected;
              custom.checked = true;
              updateEstimate();
            }
          } catch (error) { showError(view, '选择目录失败', error); }
          finally { view.setBusy(false); }
        });
        const location = el('div', undefined, 'ss-import-input-row'); location.append(path, pick);
        targets.append(choice(custom, '自定义目录'), location);
        const estimate = hint(''); estimate.setAttribute('role', 'status');
        estimate.classList.add('ss-import-estimate');
        const confirm = button('核对并安装', install, true);
        currentConfirm = confirm;
        result.replaceChildren(skillSet, targets, estimate);
        view.actions.append(confirm);
        for (const control of [...entries.map(entry => entry.input), ...targetInputs, custom]) control.addEventListener('change', updateEstimate);
        path.addEventListener('input', updateEstimate);
        updateEstimate();

        function selection() {
          const names = entries.filter(entry => entry.input.checked).map(entry => entry.input.value);
          const bases = targetInputs.filter(option => option.checked).map(option => option.value);
          if (custom.checked && path.value.trim()) bases.push(path.value.trim());
          return { names, bases: [...new Set(bases)] };
        }
        function updateEstimate() {
          const { names, bases } = selection();
          const version = ++estimateVersion;
          clearTimeout(estimateTimer);
          path.disabled = !custom.checked;
          toggle.textContent = names.length === entries.length ? '取消全选' : '全选';
          confirm.disabled = true;
          if (!names.length || !bases.length) {
            estimate.textContent = names.length ? '请选择安装目录。' : '选择 Skill 后将显示文件数量和大小。';
            return;
          }
          const helper = installPreview();
          if (!helper) { estimate.textContent = '无法读取安装预览，请重新打开 SkillStack。'; return; }
          estimate.textContent = helper.summary(null, names.length);
          estimateTimer = setTimeout(async () => {
            try {
              const plan = await helper.read(snapshot, names, bases);
              if (version !== estimateVersion) return;
              estimate.textContent = helper.summary(plan, names.length);
              confirm.disabled = !plan.destinations.length;
            } catch (error) {
              if (version === estimateVersion) estimate.textContent = helper.summary({ error: describeError(error) }, names.length);
            }
          }, 140);
        }
        async function install() {
          if (view.busy || confirm.disabled || preview !== snapshot) return;
          const { names, bases } = selection();
          view.setBusy(true);
          confirm.disabled = true;
          let installing = false;
          let installed = false;
          try {
            const plan = await installPreview().confirm(snapshot, names, bases);
            if (!plan) return;
            installing = true;
            view.status.textContent = '正在安装所选 Skill，请勿关闭窗口…';
            const outcome = await download.duringDownload(() => withProgress(view, progress =>
              api.installConfirmedPreview(snapshot, names, bases, repo, plan, progress)
            ));
            if (outcome === false) throw new Error('安装未完成。');
            installed = true;
            feedback()?.notify(`已安装 ${names.length} 个 Skill。`);
          } catch (error) {
            if (isCancelled(error)) view.status.textContent = '已取消下载。';
            else showError(view, installing ? '安装失败' : '无法确认安装计划', error);
          } finally {
            if (installing) {
              preview = null;
              clearTimeout(estimateTimer);
              estimateVersion++;
              clearResult();
              await dispose(snapshot);
              await refreshAfterMutation();
            }
            view.setBusy(false);
            if (installed) view.leave();
            else if (installing) input.focus();
            else { confirm.disabled = false; confirm.focus(); }
          }
        }
      }
    }

    function openSettings(focusScan = false) {
      const view = modal('设置');
      if (!view) return false;
      const scan = button('管理扫描目录', () => {
        if (typeof window.openSkillScanRoots !== 'function') {
          view.status.textContent = '无法打开扫描目录配置，请重新打开 SkillStack。';
          return;
        }
        if (view.leave()) Promise.resolve()
          .then(() => window.openSkillScanRoots({ onBack: () => openSettings(true) }))
          .catch(error => feedback()?.error('无法读取扫描目录', error));
      });
      const exportConfig = button('导出 JSON 清单', async () => {
        if (view.busy) return;
        view.setBusy(true);
        view.status.textContent = '';
        try {
          const result = await api.selectSavePath();
          const path = typeof result === 'string' ? result : result?.canceled ? null : result?.filePath;
          if (!path) return;
          const content = await api.exportSkillsConfig();
          const saved = await api.saveFileDialog(content, path);
          view.status.textContent = `已导出：${saved || path}`;
          feedback()?.notify(saved || path, { title: '配置已导出' });
        } catch (error) { showError(view, '导出失败', error); }
        finally { view.setBusy(false); }
      });
      const importConfig = button('导入 JSON 清单', () => { if (view.leave()) openManifest(); });
      view.describe('管理扫描目录，或用 JSON 清单备份和迁移配置。');
      function section(title, copy, ...buttons) {
        const group = el('section', undefined, 'ss-import-section');
        const actions = el('div', undefined, 'ss-import-section-actions');
        for (const control of buttons) control.classList.add('ss-quiet');
        actions.append(...buttons);
        group.append(el('h3', title), hint(copy), actions);
        return group;
      }
      view.body.append(
        section('扫描目录', '已存在的常用目录默认扫描。可移除或恢复预设，也可添加自定义目录，不会删除本地文件。', scan),
        section('JSON 清单', '清单仅记录技能名称、来源和目标，不包含 Skill 文件。', importConfig, exportConfig)
      );
      view.show();
      if (focusScan) scan.focus();
      return true;
    }

    function openManifest() {
      const view = modal('导入 JSON 清单');
      if (!view) return;
      const textarea = el('textarea');
      textarea.rows = 7;
      textarea.spellcheck = false;
      textarea.id = `${view.headingId}-manifest`;
      const label = el('label', 'JSON 清单内容');
      label.htmlFor = textarea.id;
      textarea.placeholder = '{ "version": 1, "repositories": [...] }';
      const file = el('input'); file.type = 'file'; file.accept = '.json,application/json'; file.hidden = true;
      const pick = button('选择 JSON 文件', () => file.click());
      const run = button('检查清单', restore, true);
      let stopped = false;
      const download = downloadControl(view, api, '停止此次导入', () => { stopped = true; });
      file.addEventListener('change', async () => {
        const selected = file.files?.[0];
        file.value = '';
        if (!selected || view.busy) return;
        view.setBusy(true);
        try { textarea.value = await selected.text(); view.status.textContent = ''; }
        catch (error) { showError(view, '读取文件失败', error); }
        finally { view.setBusy(false); textarea.focus(); }
      });
      const form = el('div', undefined, 'ss-import-field');
      form.append(label, textarea, file, pick);
      view.describe('选择 SkillStack 导出的 JSON 文件，或粘贴其内容。核对清单后才会访问仓库，每个仓库仍需确认安装目标。');
      view.body.append(form);
      view.actions.append(run);
      view.show();
      textarea.focus();

      async function restore() {
        if (view.busy) return;
        view.setBusy(true);
        run.disabled = true;
        let mutationAttempted = false;
        stopped = false;
        try {
          const agents = await api.getSupportedAgents();
          const { repositories, unmanaged } = readManifest(textarea.value, agents);
          if (!repositories.length) {
            view.status.textContent = unmanaged.length ? `没有远程仓库可导入；${unmanaged.length} 个本地 Skill 需手动导入。` : '清单为空，没有可导入的 Skill。';
            return;
          }
          const agentNames = new Map(agents.map(agent => [agent.id, agent.name]));
          const approved = await feedback()?.confirmAction({
            title: `导入 ${repositories.length} 个仓库的配置？`,
            message: '将按清单依次访问远程仓库。开始写入前仍会显示并确认实际安装目录及覆盖风险。' +
              (unmanaged.length ? ` ${unmanaged.length} 个本地或未托管 Skill 需手动导入。` : ''),
            details: repositories.map(({ url, names, targets }) => ({ label: url, value: `${names.join('、')} → ${targets.map(id => agentNames.get(id)).join('、')}` })),
            confirmLabel: '开始逐项预览'
          });
          if (!approved) return;
          const result = { installed: 0, failed: 0, skipped: unmanaged.length, issues: [] };
          for (const name of unmanaged) result.issues.push({ status: '跳过', name, reason: '本地或未托管，需手动导入。' });
          for (const { url, names, targets } of repositories) {
            if (stopped) {
              result.skipped += names.length;
              result.issues.push({ status: '跳过', name: url, reason: '已停止此次导入。' });
              continue;
            }
            view.status.textContent = `正在读取 ${url}，随后请选择下载方式…`;
            download.show();
            let preview;
            let pending = names;
            try {
              preview = await withProgress(view, progress => api.previewSkills(url, progress));
              download.hide();
              if (stopped) throw Object.assign(new Error('已停止此次导入。'), { code: 'CANCELLED' });
              const available = new Set(preview.skills.map(skill => skill.name));
              pending = names.filter(name => available.has(name));
              for (const name of names.filter(name => !available.has(name))) {
                result.skipped++;
                result.issues.push({ status: '跳过', name, reason: '所选来源中没有此 Skill。' });
              }
              if (!pending.length) continue;
              const plan = await installPreview().confirm(preview, pending, targets);
              if (!plan) {
                result.skipped += pending.length;
                result.issues.push({ status: '跳过', name: url, reason: '未确认此仓库的安装。' });
                continue;
              }
              mutationAttempted = true;
              view.status.textContent = `正在安装 ${url}…`;
              const outcome = await download.duringDownload(() => withProgress(view, progress =>
                api.installConfirmedPreview(preview, pending, targets, url, plan, progress)
              ));
              if (outcome === false) throw new Error('安装未完成。');
              result.installed += pending.length;
            } catch (error) {
              const cancelled = isCancelled(error);
              result[cancelled ? 'skipped' : 'failed'] += pending.length;
              result.issues.push({ status: cancelled ? '跳过' : '失败', name: url, reason: describeError(error) });
            } finally {
              download.hide();
              await dispose(preview);
            }
          }
          const summary = `配置导入：${result.installed} 项已安装，${result.failed} 项失败，${result.skipped} 项跳过。`;
          view.status.textContent = summary;
          feedback()?.notify(summary, { tone: result.issues.length ? 'warning' : 'success', issues: result.issues });
        } catch (error) { showError(view, '导入失败', error); }
        finally {
          download.hide();
          if (mutationAttempted) await refreshAfterMutation();
          view.setBusy(false);
          run.disabled = false;
        }
      }
    }

    function onPluginEnter(info) {
      if (info?.code !== 'quick-install' || info.type !== 'regex') return false;
      const url = githubUrl(info.payload);
      if (!url) {
        feedback()?.error('无法打开快捷安装', new Error('请提供 GitHub 仓库或子目录链接。'));
        return true;
      }
      if (active && !active.leave()) {
        feedback()?.notify('请先完成当前导入或设置操作。', { tone: 'info' });
        return true;
      }
      openGithub(url);
      return true;
    }

    return { openImport, openSettings, onPluginEnter };
  };
})();
