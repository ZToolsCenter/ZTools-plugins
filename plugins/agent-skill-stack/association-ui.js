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
  function releasesPage(value) {
    if (!validGitHubUrl(value)) return null;
    const match = /^\/([\w.-]+)\/([\w.-]+)(?:\/|$)/.exec(new URL(value).pathname);
    const name = match?.[2].replace(/\.git$/i, '');
    return name && !['.', '..'].includes(name) ? `https://github.com/${match[1]}/${name}/releases` : null;
  }
  const stageLabels = new Map([
    ['validate', '验证 GitHub 仓库'], ['releases', '读取 GitHub Release'], ['list', '读取仓库目录'], ['save', '保存来源'],
    ['check', '检查更新'], ['compare', '比较 Skill 内容'],
    ['download', '下载来源文件'], ['preview', '读取 ZIP 内的 Skill'], ['extract', '解压所选 Skill'], ['install', '备份并替换 Skill 文件']
  ]);
  const number = new Intl.NumberFormat('zh-CN');
  const measurable = (current, total) => Number.isFinite(current) && current >= 0 && Number.isFinite(total) && total >= 0;
  const amount = (current, total, unit) => `${number.format(current)} / ${number.format(total)} ${unit}`;
  const size = bytes => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB` : `${number.format(Math.ceil(bytes / 1024))} KiB`;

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
      case 'release-choice': finish(status, 'info', '请选择要下载的 Release ZIP。'); break;
      case 'current': finish(status, 'info', result.sourceSaved === true ? '内容未变化，只保存了 Release 来源，未替换本地文件。' : `${prefix}内容未变化，无需更新。`); break;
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
    if (result?.status === 'release-choice') {
      close();
      try { if (window.openSkillUpdateSource?.(result)) return result; }
      catch (error) { finish(status, 'error', `无法打开 Release 选择：${message(error)}`); }
      if (active || pending) return result;
      show();
      source.textContent = '选择 Release ZIP'; source.hidden = !result.skillPath;
    } else if (result?.status === 'source-required') {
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
    const opener = document.activeElement;
    const savedRepo = updateRequest?.suggestedRepo || '';
    let closed = false;
    let saving = false;
    let changed = false;
    let catalog = null;
    let lookedUp = false;
    let archive = null;
    let verified = null;
    let selected = null;
    let mode = 'release';
    let releaseWork = null;
    const dialog = el('dialog', undefined, 'skill-association-dialog');
    const heading = el('h2', updateRequest?.status === 'release-choice' ? '选择更新用的 Release ZIP' : updateRequest ? '指定更新来源' : '来源与版本'); heading.id = 'skill-association-heading';
    dialog.setAttribute('aria-labelledby', heading.id);
    const hint = el('p', '输入 GitHub 仓库地址，优先查看作者上传的 ZIP。下载附件只做预览，确认更新后才替换当前 Skill。没有作者 ZIP 时，优先浏览仓库目录。', 'association-hint');
    const localPath = el('p', skillPath, 'association-hint');
    const repo = el('input'); repo.type = 'url'; repo.placeholder = 'GitHub 仓库、分支或标签链接'; repo.setAttribute('aria-label', 'GitHub 来源链接');
    repo.value = savedRepo;
    const row = el('div', undefined, 'association-repo-row');
    const alternative = el('div', undefined, 'association-alternatives');
    const list = el('fieldset', undefined, 'association-candidates'); list.hidden = true;
    const warning = el('p', '请核对来源和 Skill。只有确认且内容有变化时，才备份并替换原目录。', 'association-warning');
    const status = el('p', updateRequest?.reason || '', 'association-status'); status.setAttribute('role', 'status');
    const progress = createProgress('skill-association-progress-stage');
    const actions = el('div', undefined, 'association-actions');
    const confirm = button('下载并预览 ZIP', commit); confirm.className = 'association-primary'; confirm.disabled = true;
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
      finally { saving = false; if (changed) void close(); }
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
      finally { saving = false; if (changed) void close(); }
    }) : null;
    async function discardArchive() {
      if (!archive) return true;
      saving = true; syncControls();
      try {
        await window.preloadAPI.cancelSkillRelease(archive.token);
        archive = null;
        return true;
      } catch (error) {
        finish(status, 'error', `无法清理下载的临时文件，请重试：${message(error)}`);
        return false;
      } finally { saving = false; syncControls(); }
    }
    async function close() {
      if (releaseWork?.cancellable) {
        const work = releaseWork;
        // A cancelled job may be waiting for disk I/O. It no longer owns the dialog.
        releaseWork = null;
        work.controller.abort();
        if (work.extracting) { archive = null; showReleases(catalog); }
        endWork();
        finish(status, 'info', work.extracting ? '已取消解压。本地文件未替换。' : '已取消下载和预览。本地文件未替换。');
        return;
      }
      if (closed || saving) return;
      if (archive && !await discardArchive()) return;
      closed = true; verified = null; dialog.close(); dialog.remove(); active = false;
      if (changed) {
        const refresh = document.querySelector('.btn-refresh');
        if (refresh) refresh.click(); else window.location.reload();
      } else if (opener?.isConnected) opener.focus();
    }
    const cancel = button('取消', close);
    const browse = button('浏览仓库目录', verifyDirectory);
    const useGit = button('继续使用已关联的 Git 来源', useSavedDirectory);
    let rateLimited = false;
    const openReleases = button('打开 GitHub Releases', () => {
      const page = !openReleases.hidden && releasesPage(repo.value.trim());
      if (page) window.preloadAPI.openUrl(page);
    });
    const back = button('返回附件列表', async () => {
      if (pending || saving || changed || !archive || !await discardArchive()) return;
      showReleases(catalog);
      verify.focus();
    });
    const verify = button('加载 Release ZIP', loadReleaseOptions);
    function assets() {
      return (catalog?.releases || []).flatMap(release => release.assets.map(asset => ({ ...asset, tag: release.tag })));
    }
    function syncControls() {
      const busy = pending || saving || changed;
      const fallback = lookedUp && !rateLimited && !assets().length && !archive;
      const sourceFallback = fallback && mode === 'release' && catalog?.releases.some(release => release.hasSourceZip);
      browse.hidden = !fallback || changed;
      useGit.hidden = !fallback || changed || !updateRequest?.allowGit || !updateRequest?.skillId || repo.value.trim() !== savedRepo;
      openReleases.hidden = !(rateLimited || sourceFallback) || !releasesPage(repo.value.trim()) || changed;
      back.hidden = !archive || changed;
      repo.disabled = verify.disabled = busy || !!archive;
      browse.disabled = useGit.disabled = back.disabled = openReleases.disabled = busy;
      if (unlink) unlink.disabled = busy || !!archive;
      if (undo) undo.disabled = busy || !!archive;
      cancel.disabled = saving && !releaseWork?.cancellable;
      cancel.textContent = changed ? '关闭' : releaseWork?.cancellable ? releaseWork.cancelLabel : '取消';
      confirm.disabled = busy || selected === null;
      confirm.textContent = mode === 'archive' ? '确认更新此 Skill' : mode === 'git'
        ? updateRequest ? '保存来源并检查更新' : '确认关联' : '下载并预览 ZIP';
      for (const input of list.querySelectorAll('input')) input.disabled = busy;
    }
    function showChoices(title, entries, { autoSelectSingle = false } = {}) {
      selected = null;
      list.replaceChildren();
      if (entries.length) list.append(el('legend', title));
      for (const { title, detail, value } of entries) {
        const label = el('label', undefined, 'association-candidate');
        const input = el('input'); input.type = 'radio'; input.name = 'association-candidate';
        input.onchange = () => { selected = value; syncControls(); };
        if (autoSelectSingle && entries.length === 1) { input.checked = true; selected = value; }
        const details = el('span'); details.append(el('strong', title), el('small', detail));
        label.append(input, details); list.append(label);
      }
      list.hidden = !entries.length;
      syncControls();
    }
    function showReleases(result, reason, errorCode) {
      mode = 'release'; verified = null; lookedUp = true; catalog = result;
      rateLimited = errorCode === 'GITHUB_RATE_LIMIT';
      const choices = assets();
      showChoices('选择作者发布的 Release ZIP', choices.map(asset => ({ title: asset.name, detail: `${asset.tag} · ${size(asset.size)}`, value: asset.id })));
      if (choices.length) finish(status, 'info', '请选择附件。只下载你选中的 ZIP，不会先扫描或克隆仓库。');
      else if (reason) finish(status, rateLimited ? 'warning' : 'error', reason);
      else if (catalog?.releases.length) {
        const latest = catalog.releases[0];
        const source = catalog.releases.find(release => release.hasSourceZip);
        finish(status, 'info', `找到 Release ${latest.tag}，但没有可用的作者 ZIP 附件。建议先浏览仓库目录。` + (source
          ? ` 备选：在 GitHub Releases 下载 ${source.tag} 的 Source code (zip)。这是 GitHub 自动生成的整仓源码，可通过「本地 ZIP」导入。`
          : ''));
      } else finish(status, 'warning', '未找到稳定 Release。可重试或手动浏览仓库目录。');
    }
    repo.oninput = () => {
      lookedUp = rateLimited = false; catalog = verified = null; mode = 'release';
      showChoices('', []); finish(status, 'info', '');
    };
    function readRepo() {
      const value = repo.value.trim();
      if (validGitHubUrl(value)) return value;
      finish(status, 'error', '请输入 HTTPS GitHub 仓库、分支或标签链接。'); repo.focus();
      return null;
    }
    async function loadReleaseOptions() {
      if (pending || saving || changed || archive) return;
      const value = readRepo();
      if (!value) return;
      pending = true; rateLimited = false; mode = 'release'; verified = null; showChoices('', []);
      finish(status, 'info', ''); progress.report({ stage: 'releases' });
      try {
        const result = await window.preloadAPI.listSkillReleaseOptions(value);
        if (!closed) showReleases(result);
      } catch (error) {
        if (!closed) showReleases(null, error?.code === 'GITHUB_RATE_LIMIT' ? message(error)
          : `加载 Release 失败：${message(error)}。可重试，或手动浏览仓库目录。`, error?.code);
      } finally {
        pending = false;
        if (!closed) { progress.hide(); syncControls(); }
      }
    }
    async function verifyDirectory() {
      if (pending || saving || changed || archive || !lookedUp || assets().length) return;
      const value = readRepo();
      if (!value) return;
      pending = true; mode = 'git'; verified = null; showChoices('', []);
      finish(status, 'info', '');
      progress.report({ stage: 'validate' });
      try {
        const result = await window.preloadAPI.previewAssociation(skillPath, value, event => {
          if (pending && !closed) progress.report(event, 'validate');
        });
        if (closed) return;
        verified = result;
        showChoices('选择对应的 Skill 目录', result.skills.map(skill => ({ title: skill.name, detail: skill.path === '.' ? '仓库根目录 · 更新时需确认下载整仓' : skill.path, value: skill.path })));
        if (result.skills.length) finish(status, 'success', `仓库验证完成。来源${result.kind === 'tag' ? '标签' : '分支'}：${result.ref}。请选择精确对应的 Skill。`);
        else finish(status, 'warning', '仓库中未发现可关联的 Skill。');
      } catch (error) { if (!closed) finish(status, 'error', `验证失败：${message(error)}`); }
      finally {
        pending = false;
        if (!closed) { progress.hide(); syncControls(); }
      }
    }
    const report = event => { if (saving) progress.report(event); };
    function startWork(stage) {
      saving = true; rateLimited = false; syncControls();
      finish(status, 'info', '');
      progress.report({ stage });
    }
    function endWork() {
      saving = false; progress.hide();
      syncControls();
      if (changed) { cancel.textContent = '关闭'; cancel.focus(); }
    }
    async function useSavedDirectory() {
      if (pending || saving || changed || useGit.hidden || useGit.disabled) return;
      startWork('check');
      try {
        const updated = await window.preloadAPI.updateSkill(updateRequest.skillId, report, { inline: true, useGit: true });
        changed = updated?.status === 'updated';
        showUpdateResult(status, updated);
      } catch (error) { showUpdateError(status, error); }
      finally { endWork(); }
    }
    async function previewArchive() {
      const work = { controller: new AbortController(), cancellable: true, extracting: false, cancelLabel: '取消下载' };
      releaseWork = work;
      startWork('download');
      try {
        const result = await window.preloadAPI.previewSkillRelease(skillPath, catalog.repo, selected, event => {
          if (releaseWork !== work) return;
          if (work.cancelLabel === '取消下载' && event.stage === 'preview') {
            work.cancelLabel = '取消预览'; syncControls();
          }
          report(event);
        }, work.controller.signal);
        if (releaseWork !== work) {
          await window.preloadAPI.cancelSkillRelease(result.token);
          return;
        }
        archive = result;
        mode = 'archive';
        showChoices('核对发行包内要安装的 Skill', archive.skills.map(skill => ({ title: skill.name, detail: skill.path === '.' ? '发行包根目录' : skill.path, value: skill.path })), { autoSelectSingle: true });
        finish(status, 'info', `已预览 ${archive.release.tag} · ${archive.release.assetName}。确认后才解压所选目录，尚未替换本地文件。`);
      } catch (error) {
        if (releaseWork !== work) return;
        if (error?.code === 'CANCELLED') finish(status, 'info', '已取消下载和预览。本地文件未替换。');
        else if (error?.code === 'GITHUB_RATE_LIMIT') {
          rateLimited = true;
          finish(status, 'warning', `${message(error)} 本地文件未替换。`);
        }
        else finish(status, 'error', `Release ZIP 未能下载或预览：${message(error)}。本地文件未替换。`);
      } finally { if (releaseWork === work) { releaseWork = null; endWork(); } }
    }
    async function applyArchive() {
      const token = archive.token;
      const work = { controller: new AbortController(), cancellable: true, extracting: true, cancelLabel: '取消解压' };
      releaseWork = work;
      startWork('extract');
      try {
        const updated = await window.preloadAPI.applySkillRelease(token, selected, event => {
          if (releaseWork !== work) return;
          if (event.stage === 'compare' && work.cancellable) {
            // Cancellation ends before comparison/confirmation and any install mutation.
            work.cancellable = false;
            syncControls();
          }
          report(event);
        }, work.controller.signal);
        if (releaseWork !== work) return;
        archive = null; changed = updated?.status === 'updated' || updated?.sourceSaved === true;
        if (changed) showChoices('', []);
        else showReleases(catalog);
        showUpdateResult(status, updated, updated?.sourceSaved === true);
      } catch (error) {
        if (releaseWork !== work) return;
        work.cancellable = false;
        syncControls();
        try { await window.preloadAPI.cancelSkillRelease(token); archive = null; }
        catch (cleanupError) { showUpdateError(status, error, `无法清理临时文件：${message(cleanupError)}。`); return; }
        showReleases(catalog);
        if (error?.code === 'CANCELLED') finish(status, 'info', '已取消解压。本地文件未替换。');
        else showUpdateError(status, error);
      } finally { if (releaseWork === work) { releaseWork = null; endWork(); } }
    }
    async function commit() {
      if (pending || saving || changed || selected === null) return;
      if (mode === 'release' && catalog) return previewArchive();
      if (mode === 'archive' && archive) return applyArchive();
      if (mode !== 'git' || !verified) return;
      startWork('save');
      try {
        const result = await window.preloadAPI.commitAssociation(verified.token, selected);
        if (result === false) {
          verified = null; showChoices('', []);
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
          const updated = await window.preloadAPI.updateSkill(result.id, report, { inline: true, useGit: true });
          showUpdateResult(status, updated, true);
        } catch (error) { showUpdateError(status, error, '来源已保存。'); }
      } catch (error) {
        verified = null; showChoices('', []);
        finish(status, 'error', `保存来源失败：${message(error)}；请重新验证仓库后重试。`);
      } finally { endWork(); }
    }
    row.append(repo, verify); alternative.append(browse, useGit, openReleases, back);
    if (unlink) actions.append(unlink); actions.append(cancel, confirm);
    if (undo) window.preloadAPI.getUndoInfo(skillId).then(info => {
      if (!closed && info) { actions.insertBefore(undo, cancel); syncControls(); }
    }).catch(() => {});
    dialog.append(heading, hint, localPath, row, alternative, list, warning, progress.node, status, actions);
    dialog.addEventListener('cancel', event => { event.preventDefault(); void close(); });
    if (updateRequest?.status === 'release-choice') showReleases(updateRequest.catalog, updateRequest.reason, updateRequest.errorCode);
    else syncControls();
    document.body.append(dialog);
    try { dialog.showModal(); }
    catch (error) { dialog.remove(); throw error; }
    active = true; repo.focus();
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
