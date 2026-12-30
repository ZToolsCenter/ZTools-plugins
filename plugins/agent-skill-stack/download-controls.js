'use strict';
(() => {
  const isWorkspace3 = document.documentElement?.dataset.skillstackWorkspace === '3';
  const notifyFailure = (text, error) => window.skillStackFeedback?.notify?.(`${text}：${error?.message || String(error)}`, { tone: 'error' });
  const button = document.createElement('button');
  button.id = 'cancel-skill-download';
  button.textContent = '取消下载';
  button.hidden = true;
  button.type = 'button';
  button.setAttribute('aria-label', '取消当前所有 Skill 下载');
  document.body.append(button);
  const panel = document.createElement('section'); panel.id = 'skill-task-progress'; panel.hidden = true;
  panel.setAttribute('role', 'status'); panel.setAttribute('aria-live', 'polite');
  const status = document.createElement('div');
  const meter = document.createElement('progress'); meter.max = 1; meter.setAttribute('aria-label', '当前阶段进度');
  panel.append(status, meter); document.body.append(panel);
  const stages = { download: '下载', preview: '读取 ZIP 内的 Skill', extract: '解压', install: '安装' };
  window.addEventListener('skill-task-progress', e => {
    const progress = e.detail;
    if (!progress || !Object.hasOwn(stages, progress.stage)) return;
    meter.removeAttribute('value');
    meter.hidden = progress.state === 'error';
    if (progress.state === 'done') { panel.hidden = true; return; }
    panel.hidden = false;
    panel.dataset.state = progress.state || 'progress';
    const label = stages[progress.stage] + (progress.label ? ' · ' + progress.label : '');
    if (progress.state === 'error') { status.textContent = label + '失败：' + (progress.error || '请查看操作日志'); return; }
    const current = progress.current;
    const total = progress.total;
    const measured = Number.isFinite(current) && current >= 0 && Number.isFinite(total) && total > 0;
    if (measured) { meter.max = total; meter.value = Math.min(current, total); }
    status.textContent = label + (measured ? ' · ' + current + ' / ' + total + (progress.unit === 'files' || progress.stage !== 'download' ? ' 文件' : ' 字节') : ' · 正在处理，等待实际进度…');
  });
  const metadata = window.preloadAPI?.pluginMetadata;
  if (!isWorkspace3 && metadata) {
    const version = document.createElement('small');
    version.id = 'plugin-build-version';
    version.textContent = `${metadata.title} · ${metadata.author} · ${metadata.version}`;
    document.body.append(version);
  }
  const dialog = document.createElement('dialog'); dialog.id = 'release-picker';
  const header = document.createElement('header'); header.className = 'ss-release-header';
  const heading = document.createElement('h2'); heading.textContent = '选择 Skill 下载方式';
  heading.id = 'release-picker-title'; dialog.setAttribute('aria-labelledby', heading.id);
  const hint = document.createElement('p'); const list = document.createElement('div'); list.className = 'release-assets';
  hint.id = 'release-picker-hint'; dialog.setAttribute('aria-describedby', hint.id);
  const actions = document.createElement('footer'); actions.className = 'release-actions';
  const browse = document.createElement('button'); browse.type = 'button'; browse.textContent = '浏览 Skill 目录'; browse.className = 'browse-skill-directories';
  const openReleases = document.createElement('button'); openReleases.type = 'button'; openReleases.textContent = '打开 GitHub Releases';
  const source = document.createElement('button'); source.type = 'button'; source.textContent = '下载整个仓库…';
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '取消';
  cancel.autofocus = true;
  header.append(heading, hint); actions.append(cancel, source); dialog.append(header, list, actions); document.body.append(dialog);
  function releaseGroup(title) {
    const group = document.createElement('section'); group.className = 'ss-release-group';
    const label = document.createElement('h3'); label.textContent = title;
    group.append(label); list.append(group);
    return group;
  }
  const finish = choice => { if (dialog.open) { dialog.close(); window.preloadAPI.resolveReleaseChoice(choice); } };
  const confirmWhole = async (choice, message) => {
    try {
      const approved = await window.skillStackFeedback?.confirmAction({ title: '下载整份源码？', message, confirmLabel: '下载整仓' });
      if (approved) finish(choice);
    } catch (error) { notifyFailure('确认下载失败', error); }
  };
  cancel.onclick = () => finish({ type: 'cancel' });
  browse.onclick = () => finish({ type: 'directories' });
  source.onclick = () => confirmWhole({ type: 'source' }, '即使稍后只安装一个 Skill，也会先下载仓库当前版本的全部文件。');
  dialog.oncancel = e => { e.preventDefault(); finish({ type: 'cancel' }); };
  window.addEventListener('skill-release-choice', e => {
    list.replaceChildren();
    const releases = e.detail.releases || [];
    const releasesPage = e.detail.limitedReleasesPage;
    const limited = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases$/.test(releasesPage || '');
    const canBrowse = e.detail.canBrowse && !limited;
    browse.hidden = !canBrowse;
    const hasAssets = releases.some(r => r.assets.length);
    const snapshots = releases.filter(release => release.source);
    let summary = '没有可用的作者 ZIP 附件。';
    if (e.detail.error) summary = '读取 Release 列表失败：' + e.detail.error;
    else if (hasAssets) summary = '优先考虑作者上传、与所需 Skill 对应的小 ZIP。附件可能包含多个 Skill，下载后会预览内容。';
    else if (releases.length) summary = `找到 Release ${releases[0].tag}，但没有可用的作者 ZIP 附件。`;
    const next = canBrowse ? `${hasAssets ? '也可以' : '建议先'}浏览目录，再下载选中的 Skill。` : '若要继续，请明确选择下载整仓。';
    hint.textContent = limited ? e.detail.error : `${summary} ${next}${snapshots.length ? ' 整仓源码 ZIP 由 GitHub 自动生成，仅作备选。' : ''}`;
    if (limited) {
      openReleases.onclick = () => window.preloadAPI.openUrl(releasesPage);
      releaseGroup('在浏览器查看').append(openReleases);
    }
    if (hasAssets) {
      const assets = releaseGroup('作者上传的 Release ZIP');
      for (const release of releases) for (const asset of release.assets) {
        const item = document.createElement('button'); item.type = 'button';
        item.textContent = release.tag + ' · ' + asset.name + ' · ' + (asset.size / 1048576).toFixed(1) + ' MB';
        item.onclick = () => finish({ type: 'release', assetId: asset.id }); assets.append(item);
      }
    }
    if (canBrowse) releaseGroup('按目录选择').append(browse);
    if (snapshots.length) {
      const backups = releaseGroup('整仓备选：Release 源码快照');
      for (const release of snapshots) {
        const item = document.createElement('button'); item.type = 'button';
        item.textContent = release.tag + ' · 整仓源码 ZIP…';
        item.onclick = () => confirmWhole({ type: 'snapshot', tag: release.tag }, `将下载 ${release.tag} 的整仓源码快照，而不是单个 Skill 的安装包。`); backups.append(item);
      }
    }
    if (!dialog.open) {
      try { dialog.showModal(); }
      catch (error) {
        window.preloadAPI.resolveReleaseChoice({ type: 'cancel' });
        notifyFailure('无法打开下载方式选择', error);
      }
    }
  });
  const docs = document.createElement('dialog'); docs.id = 'skill-docs';
  const docsTitle = document.createElement('h2'); docsTitle.textContent = 'Skill 使用说明';
  docsTitle.id = 'skill-docs-title'; docs.setAttribute('aria-labelledby', docsTitle.id);
  const content = document.createElement('div'); content.className = 'ss-doc-dialog-content';
  const docsActions = document.createElement('div'); docsActions.className = 'ss-doc-dialog-actions';
  const close = document.createElement('button'); close.type = 'button'; close.textContent = '关闭'; close.onclick = () => docs.close();
  docsActions.append(close);
  docs.append(docsTitle, content, docsActions); document.body.append(docs);
  let docsRequest = 0;
  window.openSkillDocs = async value => {
    const detail = typeof value === 'string' ? { path: value } : value;
    if (!detail) return;
    try {
      const url = new URL(detail.source || '');
      if (url.protocol === 'https:' && url.hostname === 'github.com' && !url.username && !url.password && !url.port && /^\/[^/]+\/[^/]+/.test(url.pathname)) {
        const parts = url.pathname.split('/').filter(Boolean);
        const repo = parts[1].replace(/\.git$/i, '');
        if (parts[0] && repo && !['.', '..'].includes(parts[0]) && !['.', '..'].includes(repo)) { window.preloadAPI.openUrl('https://github.com/' + parts[0] + '/' + repo); return; }
      }
    } catch {}
    if (typeof detail.path !== 'string' || !detail.path.trim()) return;
    const request = ++docsRequest;
    content.replaceChildren(); content.textContent = '正在读取本地说明…'; if (!docs.open) docs.showModal();
    try {
      const files = await window.preloadAPI.readSkillDocs(detail.path);
      if (request !== docsRequest || !docs.open) return;
      content.textContent = '';
      if (files.length && window.skillStackDocs) window.skillStackDocs.mount(content, files, { openUrl: url => window.preloadAPI.openUrl(url) });
      else if (files.length) { const raw = document.createElement('pre'); raw.textContent = files[0].text; content.replaceChildren(raw); }
      else content.textContent = '未找到本地说明。';
    } catch (error) { if (request === docsRequest && docs.open) content.textContent = error.message; }
  };
  window.addEventListener('skill-open-docs', e => {
    void window.openSkillDocs(e.detail).catch(error => notifyFailure('无法打开 Skill 说明', error));
  });
  let active = 0;
  window.addEventListener('skill-download-state', e => {
    active = e.detail?.active ? active + 1 : Math.max(0, active - 1);
    button.hidden = active === 0;
    if (!active) { button.disabled = false; button.textContent = '取消下载'; }
  });
  button.onclick = async () => {
    button.disabled = true; button.textContent = '正在停止…';
    try { await window.preloadAPI.cancelDownloads(); }
    catch (error) { notifyFailure('取消下载失败', error); }
    finally { if (active) { button.disabled = false; button.textContent = '取消下载'; } }
  };
  if (isWorkspace3) return;
  const nicknameDialog = document.createElement('dialog'); nicknameDialog.id = 'skill-nickname';
  const nicknameTitle = document.createElement('h2'); nicknameTitle.textContent = 'Skill 昵称';
  nicknameTitle.id = 'skill-nickname-title'; nicknameDialog.setAttribute('aria-labelledby', nicknameTitle.id);
  const nicknameInput = document.createElement('input'); nicknameInput.type = 'text'; nicknameInput.maxLength = 60; nicknameInput.placeholder = '最多 60 字，留空恢复原名'; nicknameInput.setAttribute('aria-label', 'Skill 昵称');
  const nicknameHint = document.createElement('p'); nicknameHint.textContent = '仅保存在本插件的本机存储，不修改 Skill 文件。';
  const nicknameSave = document.createElement('button'); nicknameSave.textContent = '保存昵称';
  const nicknameCancel = document.createElement('button'); nicknameCancel.textContent = '取消'; nicknameCancel.onclick = () => nicknameDialog.close();
  const nicknameActions = document.createElement('div'); nicknameActions.className = 'nickname-actions'; nicknameSave.className = 'nickname-primary'; nicknameActions.append(nicknameCancel, nicknameSave);
  nicknameDialog.append(nicknameTitle, nicknameInput, nicknameHint, nicknameActions); document.body.append(nicknameDialog);
  let nicknamePath = '';
  const nicknameKey = path => 'skills-manager.nickname:' + path;
  const readNickname = path => { try { return (localStorage.getItem(nicknameKey(path)) || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60); } catch { return ''; } };
  nicknameSave.onclick = () => {
    try { const text = nicknameInput.value.trim().slice(0, 60); if (text) localStorage.setItem(nicknameKey(nicknamePath), text); else localStorage.removeItem(nicknameKey(nicknamePath)); nicknameDialog.close(); refreshNicknames(); }
    catch { nicknameHint.textContent = '本地存储失败，请检查空间后重试。'; }
  };
  function refreshNicknames() {
    for (const action of document.querySelectorAll('.skill-doc-button,button[title="打开本地目录"],button[title="打开目录"]')) {
      if (!action.classList.contains('skill-action-button')) action.classList.add('skill-action-button');
    }
    for (const doc of document.querySelectorAll('.skill-doc-button[data-skill-path]')) {
      const container = doc.parentElement; if (!container) continue;
      const path = doc.dataset.skillPath;
      let edit = container.querySelector('.skill-nickname-button');
      if (!edit) {
        edit = document.createElement('button'); edit.type = 'button'; edit.className = 'btn-icon-link skill-action-button skill-nickname-button'; edit.setAttribute('aria-label', '编辑 Skill 昵称'); edit.title = '编辑 Skill 昵称';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '16'); svg.setAttribute('height', '16'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'path'); icon.setAttribute('d', 'M3 4h12M9 4v13M5 17h5M15 13l3 3M12 20l1-4 6-6a2.12 2.12 0 0 1 3 3l-6 6-4 1Z'); svg.append(icon); edit.append(svg); container.append(edit);
        edit.onclick = e => { e.stopPropagation(); nicknamePath = doc.dataset.skillPath; nicknameInput.value = readNickname(nicknamePath); nicknameHint.textContent = '仅保存在本插件的本机存储，不修改 Skill 文件。'; nicknameDialog.showModal(); nicknameInput.focus(); };
      }
      const text = readNickname(path);
      if (edit.classList.contains('has-nickname') !== !!text) edit.classList.toggle('has-nickname', !!text);
      const card = doc.closest('.glass-card,.group-child-card'); if (!card) continue;
      const title = card.querySelector('.child-info strong,h3'); if (!title) continue;
      if (title.dataset.originalPath !== path || title.textContent !== title.dataset.renderedName) {
        if (title.dataset.originalName !== title.textContent) title.dataset.originalName = title.textContent;
        if (title.dataset.originalPath !== path) title.dataset.originalPath = path;
      }
      const original = title.dataset.originalName;
      const display = text || original;
      if (title.textContent !== display) title.textContent = display;
      if (title.dataset.renderedName !== display) title.dataset.renderedName = display;
      const tooltip = text ? '原名：' + original : original;
      if (title.title !== tooltip) title.title = tooltip;
      const anchor = title.closest('.card-title-row') || title;
      anchor.parentElement.querySelector(':scope > .skill-original-name')?.remove();
    }
  }
  const compactTargets = () => {
    refreshNicknames();
    for (const grid of document.querySelectorAll('.full-agent-grid')) {
      if (!grid.classList.contains('compact-agent-targets')) grid.classList.add('compact-agent-targets');
      for (const label of grid.querySelectorAll(':scope > label')) {
        const input = label.querySelector('input');
        const extra = !!input && !['codex', 'on', ''].includes(input.value);
        if (label.classList.contains('extra-agent-target') !== extra) label.classList.toggle('extra-agent-target', extra);
      }
      if (!grid.dataset.targetToggle) {
        grid.dataset.targetToggle = 'true';
        const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'more-agent-targets'; toggle.textContent = '其他'; toggle.setAttribute('aria-expanded', 'false');
        toggle.onclick = () => { const expanded = grid.classList.toggle('show-extra-targets'); toggle.setAttribute('aria-expanded', String(expanded)); toggle.textContent = expanded ? '收起其他' : '其他'; };
        const custom = [...grid.querySelectorAll(':scope > label')].find(label => { const input = label.querySelector('input'); return input && ['on', ''].includes(input.value); });
        if (custom) custom.after(toggle); else grid.append(toggle);
      }
    }
  };
  const root = document.getElementById('app');
  if (root) {
    new MutationObserver(compactTargets).observe(root, { childList: true, subtree: true });
    compactTargets();
  }
})();
