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
  const isWorkspace3 = () => document.documentElement?.dataset.skillstackWorkspace === '3';
  async function refreshSkills() {
    try {
      if (typeof window.refreshSkillStack === 'function') await window.refreshSkillStack();
      else if (!isWorkspace3()) {
        const refresh = document.querySelector('.btn-refresh');
        if (refresh) refresh.click(); else window.location.reload();
      }
    } catch (error) {
      window.skillStackFeedback?.notify?.(`更改已保存，但技能列表刷新失败：${message(error)}`, { tone: 'error' });
    }
  }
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
      case 'release-choice': finish(status, 'info', '请选择更新方式。'); break;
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
      catch (error) { finish(status, 'error', `无法打开更新窗口：${message(error)}`); }
      if (active || pending) return result;
      show();
      source.textContent = '选择更新方式'; source.hidden = !result.skillPath;
    } else if (result?.status === 'source-required') {
      if (typeof onResult === 'function') {
        close();
        try { if (await onResult(result) !== false) return result; }
        catch (error) { finish(status, 'error', `无法打开来源设置：${message(error)}`); }
        if (active || pending) return result;
        show();
      }
      source.hidden = !result.skillPath;
    } else if (result) {
      try {
        if (typeof onResult === 'function') await onResult(result);
        else if (result.status === 'updated' || result.sourceSaved === true) await refreshSkills();
      }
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
    let sourceInDetails = false;
    let mode = 'release';
    let releaseWork = null;
    const dialog = el('dialog', undefined, 'skill-association-dialog skill-source-dialog');
    const heading = el('h2', updateRequest?.status === 'release-choice' ? '更新 Skill' : updateRequest ? '指定更新来源' : '来源与版本'); heading.id = 'skill-association-heading'; heading.tabIndex = -1;
    dialog.setAttribute('aria-labelledby', heading.id);
    const hint = el('p', '输入 GitHub 链接，查找更新包或对应的 Skill 目录。', 'association-hint');
    const localPath = el('p', `本地目录：${skillPath}`, 'association-hint association-local-path');
    const details = el('details', undefined, 'association-source-details');
    const summary = el('summary', '来源与其他选项');
    const detailEntry = el('div');
    const repo = el('input'); repo.type = 'url'; repo.placeholder = 'GitHub 仓库、分支或标签链接'; repo.setAttribute('aria-label', 'GitHub 来源链接');
    repo.value = savedRepo;
    const row = el('div', undefined, 'association-repo-row');
    const entry = el('div', undefined, 'association-source-entry');
    const alternative = el('div', undefined, 'association-alternatives');
    const list = el('fieldset', undefined, 'association-candidates'); list.hidden = true;
    const choicesBody = el('div', undefined, 'association-choice-list');
    const body = el('div', undefined, 'association-body');
    const review = el('div', undefined, 'association-review');
    const previewSource = el('p', '', 'association-hint');
    const targetPath = el('p', localPath.textContent, 'association-hint association-local-path');
    const warning = el('p', '内容有变化时，仍需确认后才会备份并替换文件。', 'association-warning');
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
      if (opener?.isConnected) opener.focus();
      if (changed) await refreshSkills();
    }
    const cancel = button('取消', close);
    const browse = button('浏览仓库目录', verifyDirectory);
    browse.className = 'association-primary';
    const useGit = button('使用已关联的目录', useSavedDirectory);
    const checkSaved = button('按已关联目录检查', useSavedDirectory);
    checkSaved.className = 'association-primary';
    const backFromDirectory = button('返回更新来源', () => {
      if (pending || saving || changed || backFromDirectory.hidden) return;
      showReleases(catalog, releaseIssue?.message, releaseIssue?.code);
      focusNext();
    });
    let rateLimited = false;
    let releaseIssue = null;
    function openReleasePage() {
      const page = !pending && !saving && !changed && releasesPage(repo.value.trim());
      if (page) window.preloadAPI.openUrl(page);
    }
    const openReleases = button('在 GitHub 查看 Release', openReleasePage);
    const browserPrimary = button('打开 GitHub Releases', openReleasePage); browserPrimary.className = 'association-primary';
    async function startLocalImport() {
      if (pending || saving || changed || typeof window.openLocalSkillImport !== 'function') return;
      await close();
      if (closed) window.openLocalSkillImport('zip');
    }
    const importZip = button('导入本地 ZIP', startLocalImport);
    const importWhenLimited = button('选择本地 ZIP', startLocalImport);
    const manualHint = el('p', '', 'association-hint');
    const technical = el('p', '', 'association-hint association-error-detail');
    const rateHint = el('p', '可在浏览器下载 ZIP，再使用本地导入。', 'association-hint association-rate-hint');
    const back = button('返回附件列表', async () => {
      if (pending || saving || changed || !archive || !await discardArchive()) return;
      showReleases(catalog);
      list.querySelectorAll('input')[0]?.focus();
    });
    const verify = button('查找更新', loadReleaseOptions);
    repo.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void loadReleaseOptions(); } });
    function assets() {
      return (catalog?.releases || []).flatMap(release => release.assets.map(asset => ({ ...asset, tag: release.tag })));
    }
    function syncControls() {
      const busy = pending || saving || changed;
      const sourceReady = lookedUp && !changed && !archive;
      const canOpenRepo = !!releasesPage(repo.value.trim());
      const canBrowse = sourceReady && !rateLimited && !assets().length && canOpenRepo;
      const directoryReady = mode === 'git' && !!verified?.skills.length && !changed;
      const canUseSaved = canBrowse && !directoryReady && updateRequest?.allowGit && updateRequest.skillId && repo.value.trim() === savedRepo;
      const preferSaved = canUseSaved && mode === 'release' && catalog?.releases.length === 0;
      const browserFallback = sourceReady && rateLimited && canOpenRepo;
      const sourceZip = catalog?.releases.find(release => release.hasSourceZip);
      const localFallback = sourceReady && (rateLimited || !!sourceZip && !assets().length);
      entry.hidden = sourceInDetails || changed;
      details.hidden = !!archive || directoryReady;
      summary.textContent = !sourceInDetails ? '本地目录' : changed ? '来源详情' : '来源与其他选项';
      verify.textContent = lookedUp ? '重新查找' : '查找更新';
      verify.className = sourceInDetails ? '' : 'association-primary';
      const browseHost = preferSaved ? alternative : actions;
      if (!browseHost.contains(browse)) {
        if (preferSaved) alternative.append(browse);
        else actions.insertBefore(browse, checkSaved);
      }
      browse.className = preferSaved ? '' : 'association-primary';
      browse.hidden = !canBrowse || directoryReady;
      useGit.hidden = !canUseSaved || preferSaved;
      checkSaved.hidden = !preferSaved;
      backFromDirectory.hidden = !directoryReady;
      openReleases.hidden = !localFallback || rateLimited || !canOpenRepo;
      browserPrimary.hidden = !browserFallback;
      rateHint.hidden = !browserFallback;
      const canImport = localFallback && typeof window.openLocalSkillImport === 'function';
      importZip.hidden = !canImport || rateLimited;
      importWhenLimited.hidden = !canImport || !rateLimited;
      manualHint.hidden = !localFallback || rateLimited || !sourceZip;
      manualHint.textContent = manualHint.hidden ? '' : `也可在 GitHub 下载 ${sourceZip.tag} 的整仓源码 ZIP，再使用本地导入。`;
      back.hidden = !archive || changed;
      review.hidden = changed || (!archive && !directoryReady);
      row.hidden = !!archive || changed;
      repo.disabled = verify.disabled = busy || !!archive;
      browse.disabled = useGit.disabled = checkSaved.disabled = backFromDirectory.disabled = back.disabled = openReleases.disabled = browserPrimary.disabled = importZip.disabled = importWhenLimited.disabled = busy;
      if (unlink) unlink.disabled = busy || !!archive;
      if (undo) undo.disabled = busy || !!archive;
      cancel.disabled = saving && !releaseWork?.cancellable;
      cancel.textContent = changed ? '关闭' : releaseWork?.cancellable ? releaseWork.cancelLabel : '取消';
      confirm.hidden = changed || list.hidden || rateLimited;
      confirm.disabled = busy || confirm.hidden || selected === null;
      confirm.textContent = mode === 'archive' ? '确认更新此 Skill' : mode === 'git'
        ? updateRequest ? '保存来源并检查更新' : '确认关联' : '下载并预览 ZIP';
      for (const input of list.querySelectorAll('input')) input.disabled = busy;
    }
    function showChoices(title, entries, { autoSelectSingle = false } = {}) {
      selected = null;
      list.replaceChildren();
      choicesBody.replaceChildren();
      if (entries.length) list.append(el('legend', title), choicesBody);
      list.dataset.kind = mode;
      for (const { title, detail, value } of entries) {
        const label = el('label', undefined, 'association-candidate');
        const input = el('input'); input.type = 'radio'; input.name = 'association-candidate';
        input.onchange = () => { selected = value; syncControls(); };
        if (autoSelectSingle && entries.length === 1) { input.checked = true; selected = value; }
        const details = el('span'); details.append(el('strong', title), el('small', detail));
        label.append(input, details); choicesBody.append(label);
      }
      list.hidden = !entries.length;
      choicesBody.scrollTop = 0;
      syncControls();
    }
    function showReleases(result, reason, errorCode) {
      mode = 'release'; verified = null; lookedUp = true; catalog = result;
      if (!sourceInDetails) { sourceInDetails = true; detailEntry.append(row); }
      details.open = false;
      rateLimited = errorCode === 'GITHUB_RATE_LIMIT';
      releaseIssue = reason || errorCode ? { message: reason, code: errorCode } : null;
      technical.textContent = reason || '';
      previewSource.textContent = '';
      const choices = assets();
      showChoices('选择作者发布的 Release ZIP', rateLimited ? [] : choices.map(asset => ({ title: asset.name, detail: `${asset.tag} · ${size(asset.size)}`, value: asset.id })));
      if (rateLimited) finish(status, 'warning', 'GitHub API 暂时限流。');
      else if (choices.length) finish(status, 'info', '');
      else if (reason) finish(status, 'error', '暂时无法读取 Release。');
      else if (catalog?.releases.length) {
        const latest = catalog.releases[0];
        finish(status, 'info', `Release ${latest.tag} 没有作者上传的 ZIP。`);
      } else finish(status, 'info', '未找到稳定 Release。');
    }
    repo.oninput = () => {
      lookedUp = rateLimited = false; catalog = verified = null; mode = 'release';
      releaseIssue = null;
      technical.textContent = '';
      showChoices('', []); finish(status, 'info', '');
    };
    function readRepo() {
      const value = repo.value.trim();
      if (releasesPage(value)) return value;
      finish(status, 'error', '请输入 HTTPS GitHub 仓库、分支或标签链接。'); repo.focus();
      return null;
    }
    async function loadReleaseOptions() {
      if (pending || saving || changed || archive) return;
      const value = readRepo();
      if (!value) return;
      pending = true; lookedUp = rateLimited = false; mode = 'release'; catalog = verified = null; showChoices('', []);
      technical.textContent = '';
      finish(status, 'info', ''); progress.report({ stage: 'releases' });
      try {
        const result = await window.preloadAPI.listSkillReleaseOptions(value);
        if (!closed) showReleases(result);
      } catch (error) {
        if (!closed) showReleases(null, message(error), error?.code);
      } finally {
        pending = false;
        if (!closed) { progress.hide(); syncControls(); focusNext(); }
      }
    }
    async function verifyDirectory() {
      if (pending || saving || changed || browse.hidden) return;
      const value = readRepo();
      if (!value) return;
      pending = true; mode = 'git'; verified = null; details.open = false; showChoices('', []);
      technical.textContent = '';
      finish(status, 'info', '');
      progress.report({ stage: 'validate' });
      try {
        const result = await window.preloadAPI.previewAssociation(skillPath, value, event => {
          if (pending && !closed) progress.report(event, 'validate');
        });
        if (closed) return;
        verified = result;
        showChoices('选择对应的 Skill 目录', result.skills.map(skill => ({ title: skill.name, detail: skill.path === '.' ? '仓库根目录 · 更新时需确认下载整仓' : skill.path, value: skill.path })));
        previewSource.textContent = `来源${result.kind === 'tag' ? '标签' : '分支'}：${result.ref}`;
        if (!result.skills.length) finish(status, 'warning', '仓库中没有找到 Skill 目录。');
      } catch (error) {
        if (!closed) {
          technical.textContent = message(error);
          finish(status, 'error', '暂时无法读取仓库目录。');
        }
      }
      finally {
        pending = false;
        if (!closed) { progress.hide(); syncControls(); focusNext(); }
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
      else focusNext();
    }
    function focusNext() {
      const current = document.activeElement;
      const accessible = node => !node.hidden && !node.disabled && (!details.contains(node) || (!details.hidden && (details.open || node === summary)));
      if (!dialog.contains(current) || !accessible(current)) {
        const next = [checkSaved, browse, browserPrimary, ...list.querySelectorAll('input'), verify, importWhenLimited, summary, cancel]
          .find(accessible);
        next?.focus();
      }
    }
    async function useSavedDirectory() {
      if (pending || saving || changed || (useGit.hidden && checkSaved.hidden)) return;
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
        details.open = false;
        previewSource.textContent = `已预览 ${archive.release.tag} · ${archive.release.assetName}`;
        showChoices('核对发行包内要安装的 Skill', archive.skills.map(skill => ({ title: skill.name, detail: skill.path === '.' ? '发行包根目录' : skill.path, value: skill.path })), { autoSelectSingle: true });
      } catch (error) {
        if (releaseWork !== work) return;
        if (error?.code === 'CANCELLED') finish(status, 'info', '已取消下载和预览。本地文件未替换。');
        else if (error?.code === 'GITHUB_RATE_LIMIT') {
          rateLimited = true;
          technical.textContent = message(error);
          showChoices('', []);
          finish(status, 'warning', 'GitHub API 暂时限流。本地文件未替换。');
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
    row.append(repo, verify); entry.append(hint, row);
    alternative.append(useGit, openReleases, importZip);
    details.append(summary, detailEntry, localPath, technical, manualHint, alternative);
    review.append(previewSource, targetPath, warning);
    if (unlink) actions.append(unlink); actions.append(back, backFromDirectory, cancel, browse, checkSaved, importWhenLimited, browserPrimary, confirm);
    if (undo) window.preloadAPI.getUndoInfo(skillId).then(info => {
      if (!closed && info) { actions.insertBefore(undo, cancel); syncControls(); }
    }).catch(() => {});
    body.append(entry, status, rateHint, progress.node, list, review, details);
    dialog.append(heading, body, actions);
    dialog.addEventListener('cancel', event => { event.preventDefault(); void close(); });
    if (updateRequest?.status === 'release-choice') showReleases(updateRequest.catalog, updateRequest.reason, updateRequest.errorCode);
    else syncControls();
    document.body.append(dialog);
    try { dialog.showModal(); }
    catch (error) { dialog.remove(); throw error; }
    active = true; (sourceInDetails ? heading : repo).focus();
  }
  window.openSkillAssociation = (skillPath, { associated = false, skillId = '' } = {}) => {
    if (typeof skillPath !== 'string' || !skillPath.trim() || active || pending) return false;
    open(skillPath, null, associated, skillId);
    return true;
  };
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
        window.openSkillAssociation(doc.dataset.skillPath, { associated: doc.dataset.skillAssociated === 'true', skillId: doc.dataset.skillId });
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
    if (isWorkspace3()) return;
    const root = document.getElementById('app');
    if (!root) return;
    new MutationObserver(inject).observe(root, { childList: true, subtree: true });
    inject();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
