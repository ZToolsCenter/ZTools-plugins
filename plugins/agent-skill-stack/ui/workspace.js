'use strict';

// The renderer works with scanned records; all filesystem and GitHub work belongs to preload.
(() => {
  const byId = id => document.getElementById(`ss-${id}`);
  if (!byId('workspace')) return; // The unbuilt source entry shows setup instructions instead.
  const api = window.preloadAPI;
  const feedback = window.skillStackFeedback;
  const themeKey = 'skillstack.workspace.theme';
  const railKey = 'skillstack.workspace.filters-collapsed';
  const compact = matchMedia('(max-width: 900px), (max-height: 590px)');
  const narrow = matchMedia('(max-width: 660px)');
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const state = {
    agents: [], records: [], groups: [], filtered: [], filter: 'all', loading: false, error: '',
    selected: new Set(), selecting: false, overlay: '', collapsed: storageGet(railKey) === 'true',
    detail: null, docs: null, more: null, theme: storageGet(themeKey)
  };
  const svgNS = 'http://www.w3.org/2000/svg';

  function storageGet(key) { try { return localStorage.getItem(key) || ''; } catch { return ''; } }
  function storageSet(key, value) { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); }
  function savePreference(key, value) { try { storageSet(key, value); } catch { /* Host can disable persistence. */ } }
  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function icon(name) {
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'ss-icon'); svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(svgNS, 'use');
    use.setAttribute('href', `#ss-icon-${name}`); svg.append(use);
    return svg;
  }
  function button(label, action, className = 'ss-btn', glyph) {
    const node = make('button', className);
    node.type = 'button';
    if (glyph) node.append(icon(glyph));
    node.append(document.createTextNode(label));
    node.addEventListener('click', action);
    return node;
  }
  function githubRepo(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.port) return '';
      const [, owner, project] = url.pathname.split('/');
      const repo = project?.replace(/\.git$/i, '');
      return /^[\w-]+$/.test(owner || '') && /^[\w.-]+$/.test(repo || '') && !['.', '..'].includes(repo)
        ? `https://github.com/${owner}/${repo}` : '';
    } catch { return ''; }
  }
  const locationKey = value => (value || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  const nameKey = value => String(value || '').normalize('NFKC').trim().toLowerCase();
  const textCompare = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare;
  const nicknameKey = path => `skills-manager.nickname:${path}`;
  const agentName = id => state.agents.find(agent => agent.id === id)?.name || (id === 'custom' ? '自定义目录' : id) || '本地目录';
  const associated = record => Boolean(record.repo) && !record.associationPending;
  const primaryName = record => storageGet(nicknameKey(record.localPath)).trim().slice(0, 60) || record.name;
  const manageable = record => !record.ambiguous;
  const canBatchUpdate = record => Boolean(record.sourceUrl && record.sourcePath && !record.release &&
    record.gitSource?.gitUrl && record.gitSource.ref && ['branch', 'tag'].includes(record.gitSource.kind));
  const sourceStatus = record => associated(record) ? '已关联来源' : '未关联来源';

  function scannedRecords(skills, agents) {
    const locations = new Set();
    const input = Array.isArray(skills) ? skills : [];
    const idLocations = new Map();
    for (const { id, localPath } of input.filter(Boolean)) {
      if (typeof id !== 'string' || typeof localPath !== 'string') continue;
      if (!idLocations.has(id)) idLocations.set(id, new Set());
      idLocations.get(id).add(locationKey(localPath));
    }
    return input.flatMap(record => {
      if (!record || typeof record.id !== 'string' || typeof record.localPath !== 'string') return [];
      const path = locationKey(record.localPath);
      if (!path || locations.has(path)) return [];
      locations.add(path);
      const pathAgent = window.classifyAgentPath?.(record.localPath, agents);
      const agent = pathAgent || record.agent;
      return [{ ...record, agent, ambiguous: idLocations.get(record.id).size > 1, name: String(record.name || '未命名 Skill'),
        description: typeof record.description === 'string' ? record.description : '', repo: githubRepo(record.sourceUrl) }];
    });
  }

  // A card is a browse group, never an installation target. Every action still uses a concrete record.
  function groupRecords(records) {
    const groups = new Map();
    for (const record of records) {
      const remotePath = record.gitSource?.path || record.sourcePath || '';
      const key = JSON.stringify([nameKey(record.name), record.repo.toLowerCase(), remotePath]);
      if (!groups.has(key)) groups.set(key, { key, records: [] });
      groups.get(key).records.push(record);
    }
    return [...groups.values()].map(group => {
      group.records.sort((a, b) => Number(a.ambiguous) - Number(b.ambiguous) || textCompare(a.localPath, b.localPath));
      return group;
    }).sort((a, b) => textCompare(primaryName(a.records[0]), primaryName(b.records[0])) || textCompare(a.key, b.key));
  }
  const isMatch = (record, filter) => filter === 'all' ||
    (filter === 'linked' ? associated(record) : filter === 'unlinked' ? !associated(record) :
      filter === `agent:${record.agent}`);
  function recordsMatching() {
    const query = nameKey(byId('query').value);
    return state.groups.flatMap(group => {
      const records = group.records.filter(r => isMatch(r, state.filter) && (!query ||
        [r.name, primaryName(r), r.description, r.repo, r.localPath, agentName(r.agent)].some(value => nameKey(value).includes(query))));
      return records.length ? [{ ...group, records }] : [];
    });
  }
  function avatar(record) {
    const text = primaryName(record);
    const initials = text.split(/[\s_-]+/u).filter(Boolean).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase();
    const node = make('span', 'ss-avatar', initials || 'S');
    node.setAttribute('aria-hidden', 'true');
    node.dataset.hue = String(Array.from(nameKey(record.name)).reduce((sum, char) => sum + char.codePointAt(0), 0) % 5);
    return node;
  }
  function tag(label, tone) {
    const node = make('span', 'ss-tag', label); node.dataset.tone = tone; return node;
  }
  function filterList() {
    const tools = new Map(state.agents.map(agent => [agent.id, agent.name]));
    for (const record of state.records) if (!tools.has(record.agent)) tools.set(record.agent, agentName(record.agent));
    const counts = new Map([['all', state.groups.length]]);
    for (const group of state.groups) {
      const represented = new Set();
      for (const record of group.records) {
        represented.add(associated(record) ? 'linked' : 'unlinked');
        represented.add(`agent:${record.agent}`);
      }
      for (const id of represented) counts.set(id, (counts.get(id) || 0) + 1);
    }
    const sections = [
      ['技能库', [['all', '全部技能', '', 'stack'], ['linked', '已关联', '', 'link'], ['unlinked', '未关联', '', 'unlink']]],
      ['客户端', [...tools].filter(([id]) => counts.has(`agent:${id}`)).sort((a, b) => textCompare(a[1], b[1]))
        .map(([id, text]) => [`agent:${id}`, text, Array.from(text)[0] || '·'])]
    ];
    const mount = byId('filters');
    const active = mount.contains(document.activeElement) ? document.activeElement.dataset.filter : null;
    if (state.filter.startsWith('agent:') && !counts.has(state.filter)) state.filter = 'all';
    let title = '技能库';
    const lists = sections.filter(([, entries]) => entries.length).map(([caption, entries]) => {
      const section = make('div', 'ss-nav-section');
      section.append(make('p', 'ss-nav-caption', caption));
      for (const [id, name, shorthand, glyph] of entries) {
        const control = button('', () => {
          state.filter = id; state.selected.clear();
          if (state.overlay === 'nav') closeOverlay(false);
          render();
          navFocus(id);
        }, 'ss-filter');
        control.dataset.filter = id; control.title = name; control.setAttribute('aria-label', name);
        if (state.filter === id) { control.setAttribute('aria-current', 'true'); if (id !== 'all') title = name; }
        if (glyph) control.append(icon(glyph));
        else { const short = make('span', 'ss-nav-short', shorthand); short.setAttribute('aria-hidden', 'true'); control.append(short); }
        control.append(make('span', 'ss-nav-label', name), make('span', 'ss-nav-count', String(counts.get(id) || 0)));
        section.append(control);
      }
      return section;
    });
    mount.replaceChildren(...lists);
    byId('title').textContent = title;
    if (active) navFocus(active);
  }
  function navFocus(id) {
    [...byId('filters').querySelectorAll('[data-filter]')].find(item => item.dataset.filter === id)?.focus({ preventScroll: true });
  }
  function card(group) {
    const [record] = group.records;
    const item = make('li', 'ss-card');
    const control = button('', event => {
      if (!state.selecting) return openDetail(group, event.currentTarget);
      if (working) return;
      const entries = group.records.filter(manageable);
      const checked = !entries.every(entry => state.selected.has(entry.id));
      for (const entry of entries) checked ? state.selected.add(entry.id) : state.selected.delete(entry.id);
      updateSelection();
    }, 'ss-card-open');
    control.dataset.group = group.key; control.title = primaryName(record);
    if (!state.selecting) {
      control.setAttribute('aria-haspopup', 'dialog'); control.setAttribute('aria-controls', 'ss-detail');
    }
    const head = make('span', 'ss-card-top'); head.append(avatar(record), make('span', 'ss-card-title', primaryName(record)));
    const foot = make('span', 'ss-card-foot');
    const clients = [...new Set(group.records.map(r => agentName(r.agent)))];
    const scope = group.records.length > clients.length ? `${group.records.length} 个位置` : clients.length > 1 ? `${clients.length} 个客户端` : clients[0];
    foot.append(make('span', 'ss-card-meta', scope));
    if (group.records.some(associated)) foot.append(tag('已关联', 'good'));
    else foot.append(icon('arrow'));
    control.append(head, foot); item.append(control);
    if (state.selecting) {
      const count = group.records.filter(manageable).length;
      control.setAttribute('aria-label', `${primaryName(record)}，${count ? `选择 ${count} 个可管理位置` : '没有可管理位置'}`);
      if (count) {
        const mark = make('span', 'ss-card-check'); mark.setAttribute('aria-hidden', 'true');
        head.append(mark);
      }
    }
    return item;
  }
  function updateSelection() {
    const groups = state.filtered;
    const visible = groups.flatMap(group => group.records.filter(manageable));
    const shown = new Set(visible.map(record => record.id));
    for (const id of state.selected) if (!shown.has(id)) state.selected.delete(id);
    const size = state.selected.size;
    const all = byId('all'); all.disabled = working || !shown.size;
    all.checked = shown.size > 0 && size === shown.size;
    all.indeterminate = !all.checked && size > 0;
    byId('browse-summary').hidden = state.selecting;
    byId('selection-summary').hidden = byId('selection-actions').hidden = !state.selecting;
    byId('selection-count').textContent = `已选 ${size} 个位置`;
    const select = byId('select');
    select.setAttribute('aria-pressed', String(state.selecting));
    select.textContent = state.selecting ? '退出多选' : '多选';
    select.disabled = !api || working || (!state.selecting && !shown.size);
    const update = byId('batch-update');
    update.disabled = working || !visible.some(record => state.selected.has(record.id) && canBatchUpdate(record));
    update.title = '仅批量检查已关联 Git 来源的位置；Release 请退出多选后逐项检查。';
    byId('batch-distribute').disabled = working || !size || !state.agents.some(agent => agent.absolutePaths?.length);
    byId('batch-remove').disabled = working || !size;
    if (!state.selecting) return;
    const cards = byId('list').querySelectorAll('.ss-card-open');
    for (const [index, group] of groups.entries()) {
      const entries = group.records.filter(manageable);
      cards[index].disabled = working || !entries.length;
      cards[index].setAttribute('aria-pressed', String(entries.length > 0 && entries.every(r => state.selected.has(r.id))));
    }
  }
  function render() {
    filterList(); state.filtered = recordsMatching();
    byId('count').textContent = `${state.filtered.length} 个 Skill`;
    const message = state.loading ? '正在扫描本机 Skill…' : state.error ? `暂时无法读取技能库：${state.error}` : state.records.length ?
      '没有匹配的 Skill，试试修改关键词或筛选条件。' : '还没有 Skill。点击「导入 Skill」，或在目录与设置中添加扫描目录。';
    const list = byId('list');
    list.replaceChildren(...(state.filtered.length ? state.filtered.map(card) : [make('li', 'ss-empty', message)]));
    updateSelection();
  }

  function syncPanels() {
    const drawer = state.overlay === 'detail';
    const nav = state.overlay === 'nav';
    const rail = narrow.matches || state.collapsed;
    byId('layout').dataset.left = rail ? 'rail' : 'panel';
    byId('nav').dataset.overlay = String(nav);
    byId('detail').hidden = !drawer; byId('shade').hidden = !state.overlay;
    byId('top').inert = Boolean(state.overlay); byId('main').inert = Boolean(state.overlay); byId('nav').inert = drawer;
    const toggle = byId('nav-toggle');
    const expanded = !rail || nav;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.title = expanded ? '收起筛选' : '展开筛选'; toggle.setAttribute('aria-label', toggle.title);
  }
  function closeOverlay(restore = true) {
    const previous = state.overlay; const prior = state.detail;
    closeMore();
    state.overlay = ''; state.detail = null; state.docs = null; syncPanels();
    if (!restore) return;
    if (previous === 'nav') byId('nav-toggle').focus({ preventScroll: true });
    if (previous === 'detail') {
      const card = prior?.trigger?.isConnected ? prior.trigger :
        [...byId('list').querySelectorAll('[data-group]')].find(node => node.dataset.group === prior?.key);
      (card || byId('list')).focus({ preventScroll: true });
    }
  }
  function openDetail(group, trigger) {
    state.overlay = 'detail'; state.docs = null;
    state.detail = { key: group.key, ids: group.records.map(r => r.id), records: group.records,
      activePath: group.records[0].localPath, tab: 'overview', trigger };
    syncPanels(); renderDetail(); byId('detail').scrollTop = 0; byId('detail-close').focus();
  }
  const detailRecord = () => state.detail.records.find(r => r.localPath === state.detail.activePath) || state.detail.records[0];
  function setDetailTab(tab) {
    state.detail.tab = tab; renderDetail(); byId(`tab-${tab}`)?.focus({ preventScroll: true });
  }
  function dateText(value) {
    const date = new Date(value || Number.NaN);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('zh-CN');
  }
  function renderDetail() {
    if (!state.detail) return;
    closeMore();
    const record = detailRecord();
    const header = make('div', 'ss-detail-heading');
    header.append(avatar(record), make('h3', '', primaryName(record)), make('p', 'ss-note', record.description || '暂无描述。'));
    if (primaryName(record) !== record.name) header.append(make('p', 'ss-note', `原名：${record.name}`));
    const actions = make('div', 'ss-detail-actions');
    if (record.ambiguous) actions.append(tag('登记编号重复', 'warning'));
    else if (associated(record)) actions.append(button('检查更新', () => checkUpdate(record), 'ss-btn ss-primary'));
    else actions.append(button('关联来源', () => openAssociation(record), 'ss-btn ss-primary', 'link'));
    actions.append(button('目录', () => api.openLocalPath(record.localPath), 'ss-btn', 'folder'));
    actions.append(moreActions(record));
    const tabs = make('div', 'ss-detail-tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', '技能详情');
    const entries = [['overview', '概览'], ['docs', '文档'], ['source', '来源与版本']];
    for (const [position, [id, label]] of entries.entries()) {
      const tab = button(label, () => setDetailTab(id), 'ss-detail-tab'); tab.id = `ss-tab-${id}`;
      tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', 'ss-detail-pane');
      tab.setAttribute('aria-selected', String(state.detail.tab === id)); tab.tabIndex = state.detail.tab === id ? 0 : -1;
      tab.addEventListener('keydown', event => {
        const last = entries.length - 1;
        const index = { ArrowLeft: (position + last) % entries.length, ArrowRight: (position + 1) % entries.length, Home: 0, End: last }[event.key];
        if (Number.isInteger(index)) { event.preventDefault(); setDetailTab(entries[index][0]); }
      });
      tabs.append(tab);
    }
    const pane = make('section', 'ss-detail-pane'); pane.id = 'ss-detail-pane'; pane.tabIndex = 0;
    pane.setAttribute('role', 'tabpanel'); pane.setAttribute('aria-labelledby', `ss-tab-${state.detail.tab}`);
    if (state.detail.tab === 'overview') renderOverview(pane, record);
    if (state.detail.tab === 'docs') renderDocs(pane, record);
    if (state.detail.tab === 'source') renderSource(pane, record);
    byId('detail-body').replaceChildren(header, actions, tabs, pane);
  }
  function renderOverview(pane, record) {
    pane.append(make('h4', '', '安装位置'));
    if (state.detail.records.length > 1) pane.append(make('p', 'ss-note', '选择一个位置后，详情和操作将针对该位置。'));
    for (const item of state.detail.records) {
      const row = make('div', 'ss-location'); const heading = make('div', 'ss-location-head');
      heading.append(make('strong', '', agentName(item.agent)), tag(sourceStatus(item), associated(item) ? 'good' : '')); row.append(heading, make('code', '', item.localPath));
      const tools = make('div', 'ss-location-actions');
      if (item.localPath !== record.localPath) tools.append(button('切换到此位置', () => {
        state.detail.activePath = item.localPath; state.docs = null; renderDetail(); byId('tab-overview').focus({ preventScroll: true });
      }));
      else if (state.detail.records.length > 1) tools.append(make('span', 'ss-note', '当前操作位置'));
      row.append(tools); pane.append(row);
    }
    const date = dateText(record.updatedAt);
    if (date) pane.append(make('p', 'ss-note', `选中位置的文件修改时间：${date}`));
  }
  function renderDocs(pane, record) {
    const node = make('div', 'ss-doc'); pane.append(node);
    if (!state.docs || state.docs.path !== record.localPath) {
      const docs = { path: record.localPath, loading: true, index: 0 };
      state.docs = docs;
      Promise.resolve().then(() => api.readSkillDocs(record.localPath)).then(
        files => { docs.files = files; }, error => { docs.error = message(error); }
      ).finally(() => {
        docs.loading = false;
        const current = byId('detail-body').querySelector('.ss-doc');
        if (state.docs === docs && state.detail?.tab === 'docs' && current) paintDocs(current, docs);
      });
    }
    paintDocs(node, state.docs);
  }
  function paintDocs(node, docs) {
    if (docs.loading) return node.replaceChildren(make('p', 'ss-note', '正在读取本地说明…'));
    if (!docs.files?.length) return node.replaceChildren(make('p', 'ss-note', docs.error || '此位置没有可预览的文档。'));
    window.skillStackDocs.mount(node, docs.files, { state: docs, openUrl: url => api.openUrl(url) });
  }
  function renderSource(pane, record) {
    pane.append(make('h4', '', 'GitHub 来源'));
    const source = make('div', 'ss-location');
    source.append(make('strong', '', record.repo ? record.repo.slice('https://github.com/'.length) : '尚未关联'));
    if (record.release?.tag) source.append(make('p', 'ss-note', `Release：${record.release.tag}`));
    if (record.release?.assetName) source.append(make('p', 'ss-note', `附件：${record.release.assetName}`));
    if (record.sourcePath && record.sourcePath !== '.') source.append(make('code', '', record.sourcePath));
    if (record.gitSource?.commit) source.append(make('p', 'ss-note', `提交：${String(record.gitSource.commit).slice(0, 10)}`));
    if (record.associationPending) source.append(make('p', 'ss-note', '需要确认仓库中的 Skill 位置后，才能检查更新。'));
    if (!record.repo) source.append(make('p', 'ss-note', '关联 GitHub 来源后可以检查更新，不会改动本地 Skill 文件。'));
    pane.append(source);
    const actions = make('div', 'ss-detail-actions');
    if (record.repo) actions.append(button('打开仓库', () => api.openUrl(record.repo)));
    if (manageable(record)) actions.append(button('管理来源与备份', () => openAssociation(record), 'ss-btn', 'link'));
    pane.append(actions);
  }

  function refreshDetail() {
    if (!state.detail) return;
    const { ids, records, activePath } = state.detail;
    const paths = new Set(records.map(r => r.localPath));
    const next = state.records.filter(r => ids.includes(r.id) || paths.has(r.localPath));
    if (!next.length) return closeOverlay(!document.querySelector('dialog[open]'));
    state.detail.records = next;
    if (!next.some(r => r.localPath === activePath)) state.detail.activePath = next[0].localPath;
    state.docs = null;
    const shouldFocus = byId('detail-body').contains(document.activeElement);
    const focusMore = state.more?.anchor.contains(document.activeElement) || document.activeElement === byId('more');
    renderDetail();
    if (shouldFocus) (byId(focusMore ? 'more' : 'detail-close')).focus({ preventScroll: true });
  }
  let refreshTask;
  let migration;
  function refresh() {
    if (!api) return Promise.resolve([]);
    if (refreshTask) return refreshTask;
    state.loading = true; state.error = ''; byId('refresh').disabled = true; byId('main').setAttribute('aria-busy', 'true');
    if (!state.records.length) render();
    refreshTask = Promise.resolve().then(async () => {
      migration ||= Promise.resolve().then(() => api.migrateLegacyData?.());
      await migration;
      const skills = await api.refreshRegistry();
      state.agents = await api.getSupportedAgents();
      state.records = scannedRecords(skills, state.agents); state.groups = groupRecords(state.records);
      return skills;
    }).catch(error => { state.error = message(error); throw error; }).finally(() => {
      state.loading = false; byId('refresh').disabled = false; byId('main').removeAttribute('aria-busy');
      render(); refreshDetail(); refreshTask = null;
    });
    return refreshTask;
  }
  function message(error) { return error?.message || String(error); }
  function report(title, error) { feedback?.error(title, error); }
  function showRefresh() { return refresh().catch(error => report('刷新失败', error)); }
  window.refreshSkillStack = refresh;

  function openAssociation(record) {
    if (!manageable(record) || working) return;
    window.openSkillAssociation(record.localPath, { associated: Boolean(record.repo), skillId: record.id });
  }
  function checkUpdate(record) {
    if (!manageable(record) || working) return;
    void window.openSkillUpdateProgress(primaryName(record), progress => api.updateSkill(record.id, progress, { inline: true }), async result => {
      if (result.status === 'source-required') return window.openSkillUpdateSource(result);
      if (result.status === 'updated' || result.sourceSaved) await refresh();
    }).catch(error => report('无法检查更新', error));
  }
  function modal(title, opener = document.activeElement) {
    const dialog = make('dialog', 'ss-dialog'); dialog.setAttribute('aria-label', title);
    const header = make('h2', '', title);
    const content = make('div', 'ss-dialog-content');
    const footer = make('div', 'ss-actions');
    const close = () => { if (dialog.open) dialog.close(); };
    const cancel = button('关闭', close);
    footer.append(cancel); dialog.append(header, content, footer);
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (document.querySelector('dialog[open]')) return;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else if (state.overlay === 'detail') byId('detail-close').focus({ preventScroll: true });
    }, { once: true });
    return { dialog, content, footer, cancel, close, show() { document.body.append(dialog); dialog.showModal(); } };
  }
  function openNickname(record) {
    const dialog = modal('Skill 昵称');
    const input = make('input'); input.type = 'text'; input.maxLength = 60;
    input.value = storageGet(nicknameKey(record.localPath)); input.placeholder = '留空恢复原名'; input.setAttribute('aria-label', 'Skill 昵称');
    const hint = make('p', 'ss-note', '昵称仅保存在本机插件中，不修改 Skill 文件。');
    function save() {
      try {
        storageSet(nicknameKey(record.localPath), input.value.trim());
        dialog.close(); state.groups = groupRecords(state.records); render(); refreshDetail();
      } catch { hint.textContent = '无法保存昵称，请检查本地存储后重试。'; }
    }
    dialog.content.append(hint, input); dialog.footer.append(button('保存昵称', save, 'ss-btn ss-primary'));
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); save(); } });
    dialog.show(); input.focus();
  }
  async function removeOne(record) {
    if (!manageable(record) || working || !await feedback.confirmRemoval([record])) return;
    try {
      const result = await api.uninstallSkill(record.id);
      if (result.status === 'cancelled') return;
      feedback.notify('已卸载 Skill。'); await showRefresh();
    } catch (error) { report('卸载失败', error); }
  }
  function closeMore(restore = false) {
    const open = state.more;
    if (!open) return;
    state.more = null;
    open.trigger.setAttribute('aria-expanded', 'false');
    if (restore && open.trigger.isConnected) open.trigger.focus({ preventScroll: true });
    open.menu.hidden = true;
  }
  function positionMore() {
    if (!state.more) return;
    const { trigger, menu } = state.more;
    const drawer = byId('detail');
    const bounds = drawer.getBoundingClientRect();
    const anchor = trigger.getBoundingClientRect();
    const edge = 4;
    const gap = 5;
    const left = bounds.left + drawer.clientLeft + edge;
    const right = bounds.left + drawer.clientLeft + drawer.clientWidth - edge;
    const top = bounds.top + drawer.clientTop + edge;
    const bottom = bounds.top + drawer.clientTop + drawer.clientHeight - edge;
    if (anchor.bottom <= top || anchor.top >= bottom) {
      if (menu.contains(document.activeElement)) {
        drawer.tabIndex = -1; drawer.focus({ preventScroll: true });
      }
      closeMore();
      return;
    }
    // Keep the local menu inside the drawer’s scrollport, even when the action row wraps.
    menu.style.maxWidth = `${Math.max(0, right - left)}px`;
    menu.style.maxHeight = '';
    const size = menu.getBoundingClientRect();
    const below = bottom - anchor.bottom - gap;
    const above = anchor.top - top - gap;
    const flip = size.height > below && above > below;
    menu.style.left = `${Math.max(left, Math.min(anchor.right, right) - size.width) - anchor.left}px`;
    menu.style.top = flip ? 'auto' : `${anchor.height + gap}px`;
    menu.style.bottom = flip ? `${anchor.height + gap}px` : 'auto';
    menu.style.maxHeight = `${Math.max(0, flip ? above : below)}px`;
  }
  function moreActions(record) {
    const anchor = make('div', 'ss-more-anchor');
    const menu = make('div', 'ss-more-menu');
    const items = [];
    const trigger = button('更多', () => state.more ? closeMore(true) : open(), 'ss-btn', 'more');
    trigger.id = 'ss-more';
    trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', 'ss-more-menu');
    menu.id = 'ss-more-menu'; menu.hidden = true;
    menu.setAttribute('role', 'menu'); menu.setAttribute('aria-labelledby', trigger.id);
    function open(last = false) {
      state.more = { anchor, trigger, menu };
      menu.hidden = false; trigger.setAttribute('aria-expanded', 'true');
      positionMore();
      if (state.more) (last ? items.at(-1) : items[0]).focus();
    }
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault(); open(event.key === 'ArrowUp');
    });
    menu.addEventListener('keydown', event => {
      const current = items.indexOf(document.activeElement);
      const last = items.length - 1;
      let next;
      switch (event.key) {
        case 'ArrowDown': next = current === last ? 0 : current + 1; break;
        case 'ArrowUp': next = current <= 0 ? last : current - 1; break;
        case 'Home': next = 0; break;
        case 'End': next = last; break;
        default: return;
      }
      event.preventDefault(); items[next].focus();
    });
    const action = (label, glyph, run, danger = false) => {
      const control = button(label, () => { closeMore(true); void run(); }, 'ss-more-item', glyph);
      control.setAttribute('role', 'menuitem'); control.tabIndex = -1;
      if (danger) control.dataset.tone = 'danger';
      items.push(control); menu.append(control);
    };
    action('编辑昵称', 'edit', () => openNickname(record));
    if (record.repo) action('打开仓库', 'arrow', () => api.openUrl(record.repo));
    if (manageable(record)) {
      action('分发', 'distribute', () => distribute([record]));
      action('来源与备份', 'link', () => openAssociation(record));
      action('卸载', 'trash', () => removeOne(record), true);
    }
    anchor.append(trigger, menu);
    return anchor;
  }
  function distribute(records) {
    if (working) return;
    const eligible = records.filter(manageable);
    const targets = state.agents.filter(agent => agent.absolutePaths?.length);
    if (!eligible.length || !targets.length) return feedback.notify('没有可分发的 Skill 或可写目标目录。', { tone: 'warning' });
    const duplicateNames = new Set(); const seen = new Set();
    for (const record of eligible) {
      const key = nameKey(record.name); if (seen.has(key)) duplicateNames.add(key); seen.add(key);
    }
    if (duplicateNames.size) return feedback.notify('选中的位置含同名 Skill，请在详情中选择一个来源位置单独分发。', { tone: 'warning' });
    const dialog = modal('分发 Skill');
    dialog.dialog.classList.add('ss-distribute-dialog');
    const note = make('p', 'ss-note', `分发 ${eligible.length} 项。${eligible.length !== records.length ? '已排除登记编号重复的位置。' : ''}若目标已有同名 Skill，先备份再替换。`);
    note.id = 'ss-distribute-note'; dialog.dialog.setAttribute('aria-describedby', note.id);
    const heading = make('h3', 'ss-target-heading', '选择目标客户端'); heading.id = 'ss-distribute-targets';
    dialog.content.append(note, heading);
    const list = make('div', 'ss-target-list');
    list.setAttribute('role', 'group'); list.setAttribute('aria-labelledby', heading.id);
    const count = make('span', 'ss-target-count', '已选 0 个目标'); count.setAttribute('role', 'status');
    const controls = [];
    const confirm = button('核对目标', confirmTargets, 'ss-btn ss-primary'); confirm.disabled = true;
    function updateTargets() {
      const selectedCount = controls.filter(({ check }) => check.checked).length;
      confirm.disabled = selectedCount === 0;
      count.textContent = `已选 ${selectedCount} 个目标`;
    }
    for (const target of targets.sort((a, b) => textCompare(a.name, b.name))) {
      const row = make('label', 'ss-target-option');
      const check = make('input'); check.type = 'checkbox';
      check.addEventListener('change', updateTargets);
      const label = make('span', 'ss-target-copy'); label.append(make('strong', '', target.name), make('code', '', target.absolutePaths[0]));
      row.append(check, label); list.append(row); controls.push({ check, target });
    }
    async function confirmTargets() {
      const selected = controls.filter(({ check }) => check.checked).map(({ target }) => target);
      if (!selected.length) return;
      dialog.close();
      const ok = await feedback.confirmAction({ title: '分发到选中的客户端？',
        message: '不会移除原始 Skill。目标如有同名文件夹，会先备份再替换。已经位于目标位置的 Skill 会跳过。',
        details: selected.map(target => ({ label: target.name, value: target.absolutePaths[0] })), confirmLabel: '确认分发' });
      if (!ok) return;
      await runWork('正在分发 Skill…', async () => {
        const result = { success: [], skipped: [], failed: [] };
        for (const record of records) {
          if (!manageable(record)) { result.skipped.push({ id: record.id, name: record.name, error: '登记编号重复，此位置不能分发。' }); continue; }
          for (const target of selected) {
            const prefix = `${primaryName(record)} → ${target.name}`;
            const targetPaths = target.absolutePaths.map(base => locationKey(`${base}/${record.name}`));
            if (targetPaths.includes(locationKey(record.localPath))) { result.skipped.push({ name: prefix, error: '已经位于该目标。' }); continue; }
            try { await api.distributeSkill(record.id, [target.id]); result.success.push(prefix); }
            catch (error) { result.failed.push({ name: prefix, error: message(error) }); }
          }
        }
        feedback.batchResult(batchSummary('已分发', result), result, records, 'success');
      });
    }
    dialog.content.append(list); dialog.footer.insertBefore(count, dialog.cancel); dialog.footer.append(confirm); dialog.show();
  }
  function batchSummary(verb, result) {
    const updated = `${verb} ${result.success?.length || 0} 项`;
    const current = result.current ? ` · 无需更新 ${result.current.length} 项` : '';
    return `${updated}${current} · 跳过 ${result.skipped?.length || 0} 项 · 失败 ${result.failed?.length || 0} 项`;
  }
  let working = false;
  async function runWork(status, fn) {
    if (working) return;
    working = true;
    const progress = byId('status'); progress.hidden = false; progress.textContent = status;
    for (const id of ['import', 'settings']) byId(id).disabled = true;
    updateSelection();
    try { await fn(); }
    catch (error) { report('操作未完成', error); }
    finally {
      await showRefresh(); working = false;
      progress.hidden = true; byId('import').disabled = false; byId('settings').disabled = false; updateSelection();
    }
  }
  const selectedRecords = () => state.records.filter(record => manageable(record) && state.selected.has(record.id));
  function batchUpdate() {
    const selection = selectedRecords();
    if (working || !selection.some(canBatchUpdate)) return;
    void runWork('正在批量检查更新…', async () => {
      const result = await api.batchUpdateSkills(selection.map(r => r.id));
      feedback.batchResult(batchSummary('已更新', result), result, selection, 'success');
    });
  }
  async function batchRemove() {
    const selection = selectedRecords();
    if (working || !selection.length || !await feedback.confirmRemoval(selection)) return;
    await runWork('正在批量卸载…', async () => {
      const result = await api.batchDeleteSkills(selection.map(r => r.id));
      feedback.batchResult(batchSummary('已卸载', result), result, selection, 'success');
    });
  }
  function setSelecting(value) {
    if (working) return;
    state.selecting = value;
    if (!value) state.selected.clear();
    render();
  }

  function applyTheme() {
    const host = window.ztools || window.utools;
    const dark = state.theme === 'dark' || (state.theme !== 'light' && (host?.isDarkColors?.() ?? systemTheme.matches));
    document.body.classList.toggle('theme-dark', dark);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    byId('theme').setAttribute('aria-pressed', String(dark));
  }
  function layoutMode() {
    const focus = document.activeElement; const toolbar = byId('toolbar');
    const destination = compact.matches ? byId('top') : byId('main');
    if (toolbar.parentElement !== destination) destination.insertBefore(toolbar, compact.matches ? byId('top-actions') : byId('list-head'));
    if (focus && toolbar.contains(focus) && !state.overlay) focus.focus({ preventScroll: true });
  }
  function bind() {
    const imports = api ? window.createSkillStackImports({ api, refresh }) : null;
    const host = window.ztools || window.utools;
    host?.onPluginEnter?.(entry => { applyTheme(); if (!working && !imports?.onPluginEnter(entry)) void showRefresh(); });
    byId('import').addEventListener('click', event => imports?.openImport(event.currentTarget));
    byId('settings').addEventListener('click', () => {
      if (state.overlay === 'nav') closeOverlay();
      imports?.openSettings();
    });
    byId('refresh').addEventListener('click', showRefresh);
    byId('theme').addEventListener('click', () => {
      state.theme = document.body.classList.contains('theme-dark') ? 'light' : 'dark';
      savePreference(themeKey, state.theme); applyTheme();
    });
    byId('nav-toggle').addEventListener('click', () => {
      if (narrow.matches) {
        if (state.overlay === 'nav') return closeOverlay();
        state.overlay = 'nav';
      } else { state.collapsed = !state.collapsed; savePreference(railKey, String(state.collapsed)); }
      syncPanels();
    });
    byId('shade').addEventListener('click', () => closeOverlay());
    byId('detail-close').addEventListener('click', () => closeOverlay());
    byId('query').addEventListener('input', render);
    byId('select').addEventListener('click', () => setSelecting(!state.selecting));
    byId('all').addEventListener('change', event => {
      if (working || !state.selecting) return;
      for (const group of state.filtered) for (const record of group.records.filter(manageable)) event.target.checked ? state.selected.add(record.id) : state.selected.delete(record.id);
      updateSelection();
    });
    byId('batch-update').addEventListener('click', batchUpdate);
    byId('batch-distribute').addEventListener('click', () => distribute(selectedRecords()));
    byId('batch-remove').addEventListener('click', batchRemove);
    document.addEventListener('click', event => {
      if (state.more && !state.more.anchor.contains(event.target)) {
        closeMore(state.more.menu.contains(document.activeElement) || document.activeElement === document.body);
      }
    }, true);
    document.addEventListener('focusin', event => {
      if (state.more && !state.more.anchor.contains(event.target)) closeMore();
    });
    document.addEventListener('keydown', event => {
      if (document.querySelector('dialog[open]')) return;
      if (state.more && event.key === 'Escape') { event.preventDefault(); closeMore(true); return; }
      if (state.more && event.key === 'Tab') closeMore(true);
      if (event.key === '/' && !state.overlay && !event.target.closest('input,textarea,select,[contenteditable=true]')) {
        event.preventDefault(); byId('query').focus();
      }
      if (event.key === 'Escape' && state.overlay) { event.preventDefault(); closeOverlay(); }
      else if (event.key === 'Escape' && state.selecting && !working && !event.defaultPrevented) {
        event.preventDefault(); setSelecting(false); byId('select').focus({ preventScroll: true });
      }
      if (event.key === 'Tab' && state.overlay) {
        const panel = byId(state.overlay === 'detail' ? 'detail' : 'nav');
        const controls = [...panel.querySelectorAll('button:not([disabled]), .ss-doc-meta > summary, [tabindex="0"]'),
          ...document.querySelectorAll('.ss-notices :is(button, summary)')]
          .filter(node => node.tabIndex >= 0 && node.getClientRects().length);
        const first = controls[0]; const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    });
    byId('detail').addEventListener('scroll', positionMore);
    window.addEventListener('resize', positionMore);
    compact.addEventListener('change', layoutMode);
    narrow.addEventListener('change', () => { if (state.overlay === 'nav') closeOverlay(); else syncPanels(); });
    systemTheme.addEventListener('change', applyTheme);
    applyTheme(); layoutMode(); syncPanels(); render();
    if (api) void showRefresh();
    else {
      state.error = '请在 ZTools 开发者模式中加载构建后的插件。';
      for (const id of ['import', 'settings', 'refresh', 'select']) byId(id).disabled = true;
      render();
    }
  }
  bind();
})();
