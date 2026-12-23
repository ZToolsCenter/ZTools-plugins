const ztools = window.ztools || window.utools || {};
const KEY_EDITORS = 'unity-launcher.editors';
const KEY_PROJECTS = 'unity-launcher.projects';

let state = {
  tab: 'projects',
  projects: [],
  editors: [],
  searchQuery: '',
  activeTagFilter: 'ALL'
};

function sortProjects() {
  state.projects.sort((a, b) => {
    // 1. 置顶/收藏优先
    if (!!b.pinned !== !!a.pinned) return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    // 2. 最近打开优先（不再把「导入时间」写进 lastOpenedAt）
    const ta = a.lastOpenedAt || 0;
    const tb = b.lastOpenedAt || 0;
    if (tb !== ta) return tb - ta;
    // 3. 同名/同时间兜底：按名称排序，避免"看起来随机"的顺序
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
  });
}

// ---------- 稳定主键：所有 DOM 操作都按 id 定位，彻底避免排序后下标错位 ----------
let __idSeq = 0;
function ensureProjectIds() {
  const seen = new Set();
  state.projects.forEach(p => {
    // 优先用路径（项目天然唯一键，跨会话稳定）；重复/缺失时才生成随机 id
    if (!p.id || seen.has(p.id)) p.id = p.path;
    if (!p.id || seen.has(p.id)) {
      p.id = `proj_${Date.now().toString(36)}_${(__idSeq++).toString(36)}`;
    }
    seen.add(p.id);
  });
}
function projectById(id) {
  if (id == null) return null;
  return state.projects.find(p => p.id === id) || null;
}
function editorByPath(p) {
  if (p == null) return null;
  const key = normalizePath(p);
  return state.editors.find(e => normalizePath(e.path) === key) || null;
}
function normalizePath(s) {
  return String(s || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function getTagColor(tag) {
  const t = String(tag || '').toLowerCase();
  if (t.includes('工作') || t.includes('work')) return { bg: 'rgba(59, 130, 246, 0.18)', border: 'rgba(59, 130, 246, 0.35)', text: '#60a5fa' };
  if (t.includes('个人') || t.includes('测试') || t.includes('test')) return { bg: 'rgba(245, 158, 11, 0.18)', border: 'rgba(245, 158, 11, 0.35)', text: '#fbbf24' };
  if (t.includes('urp') || t.includes('hdrp') || t.includes('渲染')) return { bg: 'rgba(168, 85, 247, 0.18)', border: 'rgba(168, 85, 247, 0.35)', text: '#c084fc' };
  if (t.includes('demo') || t.includes('案例')) return { bg: 'rgba(16, 185, 129, 0.18)', border: 'rgba(16, 185, 129, 0.35)', text: '#34d399' };
  return { bg: 'rgba(255, 255, 255, 0.08)', border: 'rgba(255, 255, 255, 0.15)', text: 'rgba(255, 255, 255, 0.85)' };
}

function renderTagBadges(p) {
  const tags = Array.isArray(p.tags) ? p.tags : [];
  const badgesHtml = tags.map(t => {
    const c = getTagColor(t);
    return `<span class="tag-badge" style="background:${c.bg}; border:1px solid ${c.border}; color:${c.text};">${esc(t)}</span>`;
  }).join('');

  return `
    <div class="tags-list-container">
      ${badgesHtml}
      <span class="tag-badge-add" data-tagmgr="${esc(p.id)}" title="点击管理项目分类标签">+ 标签</span>
    </div>`;
}

function parseUnityVersion(v) {
  const match = String(v || '').match(/^(\d+)\.(\d+)\.(\d+)([a-z]*)(\d*)/i);
  if (match) {
    return [
      parseInt(match[1], 10),
      parseInt(match[2], 10),
      parseInt(match[3], 10),
      match[4].toLowerCase(),
      parseInt(match[5] || '0', 10)
    ];
  }
  return [0, 0, 0, '', 0];
}

function compareUnityVersions(v1, v2) {
  const p1 = parseUnityVersion(v1);
  const p2 = parseUnityVersion(v2);

  for (let i = 0; i < 3; i++) {
    if (p1[i] !== p2[i]) return p2[i] - p1[i];
  }

  if (p1[3] !== p2[3]) {
    return p2[3].localeCompare(p1[3]);
  }

  return p2[4] - p1[4];
}

function load() {
  const rawProjects = services.dbGet(KEY_PROJECTS);
  const rawEditors = services.dbGet(KEY_EDITORS);
  state.projects = Array.isArray(rawProjects) ? rawProjects.filter(p => p && p.path) : [];
  state.editors = Array.isArray(rawEditors) ? rawEditors.filter(e => e && e.path) : [];
  state.projects.forEach(p => {
    p.pinned = !!p.pinned;
    if (!Array.isArray(p.tags)) p.tags = [];
    if (!p.name) p.name = String(p.path).split(/[\\/]/).filter(Boolean).pop() || p.path;
    if (typeof p.remark !== 'string') p.remark = '';
    if (typeof p.lastOpenedAt !== 'number') p.lastOpenedAt = typeof p.addedAt === 'number' ? p.addedAt : 0;
    if (typeof p.addedAt !== 'number') p.addedAt = p.lastOpenedAt || 0;
  });
  ensureProjectIds();
  sortProjects();
  state.editors.sort((a, b) => compareUnityVersions(a.version, b.version));
}
function save() {
  try {
    services.dbSet(KEY_PROJECTS, state.projects);
    services.dbSet(KEY_EDITORS, state.editors);
    return true;
  } catch (err) {
    console.error('save failed:', err);
    if (ztools.showNotification) ztools.showNotification(`保存失败: ${err.message}`);
    return false;
  }
}

const helpHtml = `
  <div style="display: flex; flex-direction: column; gap: 10px; text-align: left; font-size: 12px; line-height: 1.5; color: var(--text-secondary);">
    <div style="background: var(--bg-card-hover); border: 1px solid var(--border-color); border-radius: 10px; padding: 10px 12px;">
      <div style="font-weight: 700; color: #6366f1; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
        <span>📌 1. 项目管理与分类组织</span>
      </div>
      <ul style="margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 3px;">
        <li><b>批量导入</b>：点击「添加项目」选择单目录或包含多个工程的父文件夹自动识别导入。</li>
        <li><b>⭐ 项目置顶</b>：点击卡片右侧星标可强行把常用工程锁定在列表顶部。</li>
        <li><b>🏷️ 标签与筛选</b>：点击「+ 标签」设置多彩胶囊分类；在顶部筛选横条中快速按标签过滤。</li>
        <li><b>📝 模糊搜索与备注</b>：顶部搜索框同时支持项目名、备注和标签关键词模糊检索。</li>
      </ul>
    </div>

    <div style="background: var(--bg-card-hover); border: 1px solid var(--border-color); border-radius: 10px; padding: 10px 12px;">
      <div style="font-weight: 700; color: #10b981; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
        <span>🛠️ 2. 新建项目与编辑器匹配</span>
      </div>
      <ul style="margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 3px;">
        <li><b>➕ 快捷新建工程</b>：点击「新建项目」选择指定的 Unity 编辑器版本，一键自动创建并直接打开。</li>
        <li><b>⚡ 智能版本识别</b>：启动项目时自动读取 <code>ProjectVersion.txt</code> 匹配已录入的最佳 Unity.exe。</li>
        <li><b>📂 资源管理器定位</b>：悬停卡片点击文件夹图标可直接在 Windows 资源管理器中打开项目目录。</li>
      </ul>
    </div>

    <div style="background: var(--bg-card-hover); border: 1px solid var(--border-color); border-radius: 10px; padding: 10px 12px;">
      <div style="font-weight: 700; color: #f43f5e; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
        <span>🗑️ 3. 彻底删除与安全机制</span>
      </div>
      <ul style="margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 3px;">
        <li><b>统一移除入口</b>：点击垃圾桶按钮，默认仅移除列表记录；勾选「彻底删除项目」后，需输入完整项目名确认删除本地文件。</li>
        <li><b>流光进度条</b>：异步递归清理庞大的 Assets 与 Library 硬盘缓存，过程流畅不卡顿。</li>
      </ul>
    </div>
  </div>
`;

function renderTabs() {
  const el = document.getElementById('tabs');
  const addLabel = state.tab === 'projects' ? '添加项目' : '添加编辑器';
  const createProjHtml = state.tab === 'projects' ? `
    <button class="add-btn" id="createProjBtn" style="background: var(--primary-gradient); box-shadow: 0 4px 12px rgba(99, 102, 241, 0.25);">
      <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <line x1="12" y1="5" x2="12" y2="19"></line>
        <line x1="5" y1="12" x2="19" y2="12"></line>
      </svg>
      <span>新建项目</span>
    </button>
  ` : '';

  el.innerHTML = `
    <div class="tabs-list">
      <div class="tab ${state.tab==='projects'?'active':''}" data-t="projects">
        项目 <span class="count">${state.projects.length}</span>
      </div>
      <div class="tab ${state.tab==='editors'?'active':''}" data-t="editors">
        编辑器 <span class="count">${state.editors.length}</span>
      </div>
    </div>
    <div style="display: flex; gap: 8px; align-items: center; margin-left: auto;">
      <button class="help-btn" id="helpBtn" title="使用帮助">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
          <line x1="12" y1="17" x2="12.01" y2="17"></line>
        </svg>
      </button>
      ${createProjHtml}
      <button class="add-btn" id="addBtn">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        <span>${addLabel}</span>
      </button>
    </div>`;

  el.querySelectorAll('.tab').forEach(t => t.onclick = () => { state.tab = t.dataset.t; render(); });
  document.getElementById('addBtn').onclick = addItem;
  if (state.tab === 'projects') {
    document.getElementById('createProjBtn').onclick = createProjectForm;
  }
  document.getElementById('helpBtn').onclick = () => {
    openModal({
      title: '📖 Unity Launcher 使用指南',
      content: helpHtml,
      isHtml: true,
      showCancel: false
    });
  };
}

let scanInProgress = false;

async function addItem() {
  if (scanInProgress) return;
  const importingProjects = state.tab === 'projects';
  const label = importingProjects ? '项目' : '编辑器';
  const options = { cancelled: false };
  scanInProgress = true;
  try {
    const selectedDir = importingProjects ? services.selectFolder() : services.selectEditorFolder();
    if (!selectedDir) return;
    openModal({
      title: `🔍 批量扫描 Unity ${label}`,
      content: `
        <div style="text-align: center;">
          <div id="scanStatusText">正在扫描 Unity ${label}，可随时取消...</div>
          <div id="scanCurrentDirText" style="font-size: 11px; word-break: break-all; height: 48px; overflow: hidden; margin-top: 8px;">${esc(selectedDir)}</div>
          <div class="progress-container" role="status" aria-live="polite">
            <div class="progress-track"><div class="progress-bar-fill progress-bar-animated" style="background: var(--primary-gradient);"></div></div>
            <div class="progress-status-text">
              <span id="scanProgressDirCount">已扫描目录: 0</span>
              <span id="scanProgressFoundCount">已识别${label}: 0 个</span>
            </div>
            <div id="scanSkippedText" style="font-size: 11px;">遇到无权访问的子目录将自动跳过</div>
          </div>
          <button class="modal-btn cancel" id="scanCancelBtn" style="margin-top: 16px;">取消扫描</button>
        </div>`,
      isHtml: true,
      showFooter: false
    });
    const dirText = document.getElementById('scanCurrentDirText');
    const dirCount = document.getElementById('scanProgressDirCount');
    const foundCount = document.getElementById('scanProgressFoundCount');
    const skippedText = document.getElementById('scanSkippedText');
    const cancelBtn = document.getElementById('scanCancelBtn');
    cancelBtn.onclick = () => {
      options.cancelled = true;
      cancelBtn.disabled = true;
      cancelBtn.textContent = '正在取消...';
      document.getElementById('scanStatusText').textContent = '正在停止扫描，本次结果不会导入';
    };
    let skippedCount = 0;
    const progress = info => {
      dirText.textContent = info.currentDir;
      dirCount.textContent = `已扫描目录: ${info.scannedCount}`;
      foundCount.textContent = `已识别${label}: ${info.foundCount} 个`;
      skippedCount = info.skippedCount || 0;
      skippedText.textContent = `无法读取的目录或文件: ${skippedCount} 个`;
    };
    // Give the progress dialog a chance to paint before starting disk I/O.
    await new Promise(resolve => setTimeout(resolve, 0));
    const list = await (importingProjects
      ? services.scanFolderAsync(selectedDir, progress, options)
      : services.scanEditorsAsync(selectedDir, progress, options));
    document.getElementById('modalOverlay').classList.remove('active');
    if (options.cancelled) {
      if (ztools.showNotification) ztools.showNotification('已取消扫描，本次结果未导入');
      return;
    }

    const target = importingProjects ? state.projects : state.editors;
    const knownPaths = new Set(target.map(item => normalizePath(item.path)));
    const additions = [];
    const now = Date.now();
    for (const item of list) {
      const key = normalizePath(item.path);
      if (knownPaths.has(key)) continue;
      knownPaths.add(key);
      additions.push(importingProjects ? {
        path: item.path,
        name: item.path.split(/[\\/]/).filter(Boolean).pop() || item.path,
        version: item.detectedVersion,
        editorPath: null,
        remark: '',
        pinned: false,
        tags: [],
        addedAt: now,
        lastOpenedAt: 0
      } : item);
    }
    if (additions.length) {
      for (const item of additions) target.push(item);
      ensureProjectIds();
      sortProjects();
      state.editors.sort((a, b) => compareUnityVersions(a.version, b.version));
      save();
      render();
    }
    if (ztools.showNotification) {
      const summary = `扫描完成：发现 ${list.length} 个 Unity ${label}，新增 ${additions.length} 个，已存在 ${list.length - additions.length} 个`;
      ztools.showNotification(summary + (skippedCount ? `；${skippedCount} 个目录或文件无法读取` : ''));
    }
  } catch (err) {
    console.error('Scan/import failed:', err);
    openModal({ title: `导入 Unity ${label}失败`, content: err.message || String(err), showCancel: false });
  } finally {
    scanInProgress = false;
  }
}

function createProjectForm() {
  if (state.editors.length === 0) {
    openModal({
      title: '新建项目',
      content: '无法创建项目：请先在「编辑器」标签下添加至少一个 Unity 编辑器版本。',
      showCancel: false
    });
    return;
  }

  const formHtml = `
    <div class="create-form">
      <div class="form-group">
        <label>项目名称</label>
        <input type="text" id="newProjName" placeholder="例如: MyNewGame" class="form-input" autocomplete="off" />
      </div>
      <div class="form-group">
        <label>存储父目录</label>
        <div style="display: flex; gap: 8px;">
          <input type="text" id="newProjParentPath" placeholder="请选择存储父目录..." class="form-input" readonly />
          <button class="btn" id="selectParentDirBtn" style="padding: 0 12px; width: auto; font-size: 11.5px; flex-shrink: 0; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); height: 32px;" title="选择文件夹">选择</button>
        </div>
      </div>
      <div class="form-group">
        <label>Unity 编辑器版本</label>
        <div class="custom-select-wrapper">
          <select id="newProjEditorSelect">
            ${state.editors.map((e) => `<option value="${esc(e.path)}">⚡ Unity ${esc(e.version)} — ${esc(e.path)}</option>`).join('')}
          </select>
          <svg class="custom-select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </div>
      </div>
    </div>
  `;

  openModal({
    title: '新建 Unity 项目',
    content: formHtml,
    isHtml: true,
    onConfirm: () => {
      const nameInput = document.getElementById('newProjName');
      const parentInput = document.getElementById('newProjParentPath');
      const editorSelectEl = document.getElementById('newProjEditorSelect');

      const name = nameInput.value.trim();
      const parentPath = parentInput.value.trim();
      const editorPath = editorSelectEl.value;

      if (!name) {
        if (ztools.showNotification) ztools.showNotification('请输入项目名称');
        return;
      }
      if (!parentPath) {
        if (ztools.showNotification) ztools.showNotification('请选择存储父目录');
        return;
      }

      const editor = editorByPath(editorPath);
      if (!editor) {
        if (ztools.showNotification) ztools.showNotification('请选择一个有效的 Unity 编辑器');
        return;
      }
      
      try {
        const targetProjPath = services.createNewProject(editor.path, parentPath, name);
        
        // Add to project list
        const nowTs = Date.now();
        state.projects.push({
          path: targetProjPath,
          name: name,
          version: editor.version,
          editorPath: editor.path, // pin it to this editor
          remark: "新建项目",
          addedAt: nowTs,
          lastOpenedAt: nowTs // 新建后立刻会启动编辑器，视为一次打开
        });

        // Sort and save
        ensureProjectIds();
        sortProjects();
        save();
        render();

        if (ztools.showNotification) {
          ztools.showNotification(`正在使用 Unity ${editor.version} 创建并打开项目「${name}」...`);
        }
        if (ztools.hideMainWindow) ztools.hideMainWindow();
      } catch (err) {
        if (ztools.showNotification) {
          ztools.showNotification(`创建项目失败: ${err.message}`);
        } else {
          alert(`创建项目失败: ${err.message}`);
        }
      }
    }
  });

  // Bind the parent directory select button click inside the modal
  const selectBtn = document.getElementById('selectParentDirBtn');
  const parentInput = document.getElementById('newProjParentPath');
  selectBtn.onclick = () => {
    const dir = services.pickDirectory();
    if (dir) {
      parentInput.value = dir;
    }
  };
}

function renderTagFilterBar() {
  const bar = document.getElementById('tagFilterBar');
  if (state.tab !== 'projects' || state.projects.length === 0) {
    bar.style.display = 'none';
    return;
  }

  const allTagsSet = new Set();
  let hasPinned = false;
  state.projects.forEach(p => {
    if (p.pinned) hasPinned = true;
    if (Array.isArray(p.tags)) {
      p.tags.forEach(t => allTagsSet.add(t));
    }
  });

  const allTags = Array.from(allTagsSet);

  // 过滤标签已不存在时自动回退，避免停留在空列表
  if (state.activeTagFilter !== 'ALL' && state.activeTagFilter !== '__PINNED__'
      && !allTags.includes(state.activeTagFilter)) {
    state.activeTagFilter = 'ALL';
  }
  if (state.activeTagFilter === '__PINNED__' && !hasPinned) {
    state.activeTagFilter = 'ALL';
  }

  if (!hasPinned && allTags.length === 0) {
    bar.style.display = 'none';
    return;
  }

  bar.style.display = 'flex';

  let chipsHtml = `
    <div class="tag-chip ${state.activeTagFilter === 'ALL' ? 'active' : ''}" data-chip="ALL">全部 (${state.projects.length})</div>
  `;

  if (hasPinned) {
    const pinnedCount = state.projects.filter(p => p.pinned).length;
    chipsHtml += `
      <div class="tag-chip ${state.activeTagFilter === '__PINNED__' ? 'active' : ''}" data-chip="__PINNED__">⭐ 仅看收藏 (${pinnedCount})</div>
    `;
  }

  allTags.forEach(t => {
    const count = state.projects.filter(p => Array.isArray(p.tags) && p.tags.includes(t)).length;
    chipsHtml += `
      <div class="tag-chip ${state.activeTagFilter === t ? 'active' : ''}" data-chip="${esc(t)}">${esc(t)} (${count})</div>
    `;
  });

  bar.innerHTML = chipsHtml;

  bar.querySelectorAll('[data-chip]').forEach(chip => {
    chip.onclick = () => {
      state.activeTagFilter = chip.dataset.chip;
      render();
    };
  });
}

function openTagManagerModal(projectId) {
  const proj = projectById(projectId);
  if (!proj) return;
  let currentTags = Array.isArray(proj.tags) ? [...proj.tags] : [];

  const updateModalDOM = () => {
    const container = document.getElementById('modalCurrentTags');
    if (!container) return;
    if (currentTags.length === 0) {
      container.innerHTML = '<span style="color: var(--text-secondary); font-size: 12px; padding: 2px 4px;">暂无标签，可输入或点选快捷标签添加</span>';
      return;
    }
    container.innerHTML = currentTags.map((t, i) => {
      const c = getTagColor(t);
      return `
        <span class="tag-badge" style="background:${c.bg}; border:1px solid ${c.border}; color:${c.text}; padding: 4px 8px; font-size: 11px;">
          ${esc(t)}
          <span data-del-tag="${i}" style="margin-left: 6px; cursor: pointer; color: #ef4444; font-weight: bold;" title="移除标签">&times;</span>
        </span>`;
    }).join('');

    container.querySelectorAll('[data-del-tag]').forEach(el => {
      el.onclick = () => {
        const idx = +el.dataset.delTag;
        currentTags.splice(idx, 1);
        updateModalDOM();
      };
    });
  };

  const formHtml = `
    <div class="create-form">
      <div class="form-group">
        <label>当前已有标签</label>
        <div id="modalCurrentTags" style="display: flex; flex-wrap: wrap; gap: 6px; min-height: 36px; padding: 6px; background: rgba(0,0,0,0.25); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; align-items: center;">
        </div>
      </div>
      <div class="form-group">
        <label>添加新标签</label>
        <div style="display: flex; gap: 8px;">
          <input type="text" id="modalTagInput" placeholder="输入标签名（如：工作、URP、Demo）" class="form-input" autocomplete="off" />
          <button class="btn" id="modalAddTagBtn" style="padding: 0 14px; width: auto; font-size: 12px; flex-shrink: 0; background: var(--primary-gradient);" title="添加">添加</button>
        </div>
      </div>
      <div class="form-group">
        <label>快捷常用标签</label>
        <div style="display: flex; flex-wrap: wrap; gap: 6px;" id="modalQuickTags">
          <span class="tag-chip" data-quicktag="工作">+ 工作</span>
          <span class="tag-chip" data-quicktag="个人">+ 个人</span>
          <span class="tag-chip" data-quicktag="URP">+ URP</span>
          <span class="tag-chip" data-quicktag="HDRP">+ HDRP</span>
          <span class="tag-chip" data-quicktag="Demo">+ Demo</span>
        </div>
      </div>
    </div>
  `;

  openModal({
    title: `管理标签 - ${proj.name}`,
    content: formHtml,
    isHtml: true,
    onConfirm: () => {
      proj.tags = currentTags;
      save();
      render();
    }
  });

  updateModalDOM();

  const tagInput = document.getElementById('modalTagInput');
  const addBtn = document.getElementById('modalAddTagBtn');
  const quickContainer = document.getElementById('modalQuickTags');

  const addSingleTag = (val) => {
    const tag = val.trim();
    if (!tag) return;
    if (!currentTags.includes(tag)) {
      currentTags.push(tag);
      updateModalDOM();
    }
    tagInput.value = '';
  };

  addBtn.onclick = () => addSingleTag(tagInput.value);
  tagInput.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addSingleTag(tagInput.value);
    }
  };

  if (quickContainer) {
    quickContainer.querySelectorAll('[data-quicktag]').forEach(chip => {
      chip.onclick = () => addSingleTag(chip.dataset.quicktag);
    });
  }
}

function render() {
  renderTabs();
  
  const searchBarWrapper = document.getElementById('searchBarWrapper');
  const searchInput = document.getElementById('searchInput');
  const searchClearBtn = document.getElementById('searchClearBtn');
  const c = document.getElementById('content');

  if (state.tab === 'projects') {
    renderTagFilterBar();

    // 只有项目列表显示搜索框（且有项目时显示）
    if (state.projects.length > 0) {
      searchBarWrapper.style.display = 'flex';
      // 仅在值不一致时赋值，避免输入过程中光标跳到末尾
      if (searchInput.value !== state.searchQuery) searchInput.value = state.searchQuery;
      searchClearBtn.style.display = state.searchQuery ? 'block' : 'none';
    } else {
      searchBarWrapper.style.display = 'none';
      state.searchQuery = '';
      searchInput.value = '';
    }

    const query = state.searchQuery.toLowerCase().trim();
    let displayProjects = state.projects.slice();

    if (state.activeTagFilter === '__PINNED__') {
      displayProjects = displayProjects.filter(p => p.pinned);
    } else if (state.activeTagFilter !== 'ALL') {
      displayProjects = displayProjects.filter(p => Array.isArray(p.tags) && p.tags.includes(state.activeTagFilter));
    }

    if (query) {
      displayProjects = displayProjects.filter(p =>
        String(p.name || '').toLowerCase().includes(query) ||
        String(p.remark || '').toLowerCase().includes(query) ||
        (Array.isArray(p.tags) && p.tags.some(t => String(t).toLowerCase().includes(query)))
      );
    }

    if (!displayProjects.length) {
      if (query || state.activeTagFilter !== 'ALL') {
        c.innerHTML = `
          <div class="empty">
            <span class="empty-icon">🔍</span>
            <span>没有找到匹配的项目</span>
            <span class="warn">请尝试切换标签分类或修改搜索词（支持搜索项目名、备注、标签）</span>
          </div>`;
      } else {
        c.innerHTML = `
          <div class="empty">
            <span class="empty-icon">📁</span>
            <span>暂无 Unity 项目</span>
            <span class="warn">点击右上角「添加项目」按钮来记录您的第一个 Unity 项目</span>
          </div>`;
      }
      return bindContent(c);
    }

    c.innerHTML = displayProjects.map((p) => `
      <div class="item ${p.pinned ? 'pinned-item' : ''}">
        <div class="item-icon-wrapper">
          <svg class="unity-item-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="12 2 22 7 22 17 12 22 2 17 2 7 12 2"></polygon>
            <polyline points="2 7 12 12 22 7"></polyline>
            <line x1="12" y1="12" x2="12" y2="22"></line>
          </svg>
        </div>
        <div class="info">
          <div class="name-container">
            <span class="name">${esc(p.name)}</span>
            ${p.version ? `<span class="version-tag">${esc(p.version)}</span>` : ''}
          </div>
          <span class="sub" title="${esc(p.path)}">${esc(p.path)}</span>
          <div class="remark-container">
            <input type="text" class="remark-input" data-id="${esc(p.id)}" value="${esc(p.remark || '')}" placeholder="添加项目备注信息（点击编辑，自动保存）..." />
          </div>
          ${renderTagBadges(p)}
        </div>
        <div class="actions">
          <button class="btn pin ${p.pinned ? 'active' : ''}" data-pin="${esc(p.id)}" title="${p.pinned ? '取消收藏/置顶' : '收藏并置顶项目'}">
            <svg viewBox="0 0 24 24" fill="${p.pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
          </button>
          ${editorSelect(p)}
          <button class="btn open" data-open="${esc(p.id)}" title="使用指定/默认编辑器打开项目">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
          </button>
          <button class="btn exp" data-exp="${esc(p.id)}" title="在资源管理器中显示">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
          </button>
          <button class="btn del" data-del="${esc(p.id)}" title="移除项目（可选择彻底删除本地文件）">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
          </button>
        </div>
      </div>`).join('');
  } else {
    // 编辑器界面隐去搜索框与标签栏
    searchBarWrapper.style.display = 'none';
    const tagFilterBar = document.getElementById('tagFilterBar');
    if (tagFilterBar) tagFilterBar.style.display = 'none';

    if (!state.editors.length) {
      c.innerHTML = `
        <div class="empty">
          <span class="empty-icon">⚙️</span>
          <span>暂无关联的 Unity 编辑器</span>
          <span class="warn">点击右上角「添加编辑器」选择磁盘（如 D:\\）或安装目录<br>将异步递归扫描其中的 Unity.exe，支持查看进度和取消</span>
        </div>`;
      return bindContent(c);
    }
    c.innerHTML = state.editors.map((e, i) => `
      <div class="item editor-item">
        <div class="item-icon-wrapper">
          <svg class="unity-item-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="12 2 22 7 22 17 12 22 2 17 2 7 12 2"></polygon>
            <polyline points="2 7 12 12 22 7"></polyline>
            <line x1="12" y1="12" x2="12" y2="22"></line>
          </svg>
        </div>
        <div class="info">
          <div class="name-container">
            <span class="name">Unity ${esc(e.version)}</span>
          </div>
          <span class="sub" title="${esc(e.path)}">${esc(e.path)}</span>
        </div>
        <div class="actions">
          <button class="btn del" data-dele="${esc(e.path)}" title="从列表中移除编辑器">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
          </button>
        </div>
      </div>`).join('');
  }

  bindContent(c);
}

function editorSelect(p) {
  // 用稳定主键定位，不再依赖数组下标（排序后下标会错位）
  const opts = ['<option value="">自动选择编辑器</option>']
    .concat(state.editors.map((e) =>
      `<option value="${esc(e.path)}" ${p.editorPath===e.path?'selected':''}>${esc(e.version)}</option>`));
  return `
    <div class="select-wrapper">
      <select data-sel="${esc(p.id)}">
        ${opts.join('')}
      </select>
      <svg class="select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
    </div>`;
}

function pickEditorForProject(project, editors) {
  if (!project || !Array.isArray(editors) || editors.length === 0) return null;

  // 1. 手动指定优先（路径大小写/斜杠不敏感）
  if (project.editorPath) {
    const pinned = editors.find(e => normalizePath(e.path) === normalizePath(project.editorPath));
    if (pinned) return pinned;
  }

  const projectVersion = String(project.version || '').trim();
  if (projectVersion) {
    // 2.1 精确版本匹配 (e.g. 2022.3.20f1)
    const exact = editors.find(e => String(e.version).trim() === projectVersion);
    if (exact) return exact;

    // 2.2 补丁版本匹配 (e.g. 2022.3.20)
    const getV3 = v => (String(v).match(/^(\d+\.\d+\.\d+)/) || [])[1];
    const pV3 = getV3(projectVersion);
    if (pV3) {
      const patch = editors.find(e => getV3(e.version) === pV3);
      if (patch) return patch;
    }

    // 2.3 次版本匹配 (e.g. 2022.3)
    const getV2 = v => (String(v).match(/^(\d+\.\d+)/) || [])[1];
    const pV2 = getV2(projectVersion);
    if (pV2) {
      const minor = editors.find(e => getV2(e.version) === pV2);
      if (minor) return minor;
    }
  }

  // 3. 只有一个编辑器时直接使用
  return editors.length === 1 ? editors[0] : null;
}

function removeProjectRecord(projectId) {
  const index = state.projects.findIndex(p => p.id === projectId);
  if (index < 0) return;
  state.projects.splice(index, 1);
  save();
  render();
}

async function deleteProjectAndRemove(proj) {
  openModal({
    title: `正在彻底删除项目「${proj.name}」`,
    content: `
      <div style="text-align: center;">
        <p>正在删除项目文件，请稍候...</p>
        <p class="project-removal-path">${esc(proj.path)}</p>
        <div class="progress-container" role="status" aria-live="polite">
          <div class="progress-track"><div class="progress-bar-fill progress-bar-animated"></div></div>
          <div class="progress-status-text"><span>正在清理本地项目文件</span><span>删除中</span></div>
        </div>
      </div>`,
    isHtml: true,
    showFooter: false
  });
  try {
    // Let the progress dialog paint before starting asynchronous deletion.
    await new Promise(resolve => setTimeout(resolve, 0));
    const deleted = await services.deleteFolderAsync(proj.path);
    document.getElementById('modalOverlay').classList.remove('active');
    removeProjectRecord(proj.id);
    if (ztools.showNotification) {
      ztools.showNotification(deleted === false
        ? `本地目录不存在，已移除项目「${proj.name}」的记录`
        : `已彻底删除项目「${proj.name}」及其本地文件`);
    }
  } catch (err) {
    console.error('删除项目失败:', err);
    openModal({
      title: '删除项目失败',
      content: `本地文件未能全部删除，项目记录已保留。\n\n${err.message || String(err)}\n\n项目路径：${proj.path}`,
      showCancel: false
    });
  }
}

function openProjectRemovalModal(proj) {
  openModal({
    title: '确认移除项目',
    content: `
      <p>确认移除项目「${esc(proj.name)}」吗？</p>
      <p class="project-removal-path">${esc(proj.path)}</p>
      <p>默认仅从列表移除记录，保留本地项目文件。</p>
      <label class="project-removal-option" for="deleteProjectFiles">
        <input type="checkbox" id="deleteProjectFiles" aria-controls="deleteProjectDetails" />
        <span>彻底删除项目（同时删除本地文件）</span>
      </label>
      <div id="deleteProjectDetails" hidden>
        <p class="warn project-removal-warning">将永久删除项目文件夹中的全部内容，此操作不可恢复。</p>
        <p id="deleteProjectLockWarning" class="warn" hidden>检测到 Unity 项目锁文件，请先关闭使用此项目的 Unity，以免删除失败。</p>
        <label class="project-removal-name-label" for="deleteProjectName">请输入项目名称「${esc(proj.name)}」以确认删除：</label>
        <input class="form-input" id="deleteProjectName" type="text" autocomplete="off" disabled />
      </div>`,
    isHtml: true,
    confirmLabel: '移除项目',
    onConfirm: () => {
      if (deleteFiles.checked) return deleteProjectAndRemove(proj);
      removeProjectRecord(proj.id);
    }
  });
  const deleteFiles = document.getElementById('deleteProjectFiles');
  const details = document.getElementById('deleteProjectDetails');
  const nameInput = document.getElementById('deleteProjectName');
  const lockWarning = document.getElementById('deleteProjectLockWarning');
  const confirmBtn = document.getElementById('modalConfirmBtn');
  const canConfirm = () => !deleteFiles.checked || nameInput.value.trim() === proj.name;
  const update = () => {
    details.hidden = !deleteFiles.checked;
    nameInput.disabled = !deleteFiles.checked;
    confirmBtn.textContent = deleteFiles.checked ? '彻底删除项目' : '移除项目';
    confirmBtn.classList.toggle('danger', deleteFiles.checked);
    confirmBtn.disabled = !canConfirm();
    confirmBtn.style.opacity = confirmBtn.disabled ? '0.5' : '1';
    confirmBtn.style.cursor = confirmBtn.disabled ? 'not-allowed' : 'pointer';
  };
  deleteFiles.checked = false;
  nameInput.value = '';
  deleteFiles.onchange = () => {
    nameInput.value = '';
    lockWarning.hidden = true;
    if (deleteFiles.checked) {
      try {
        lockWarning.hidden = !(services.isProjectLocked && services.isProjectLocked(proj.path));
      } catch (err) {
        console.warn('读取项目锁状态失败:', err);
      }
    }
    update();
    if (deleteFiles.checked) nameInput.focus();
  };
  nameInput.oninput = update;
  const onConfirm = confirmBtn.onclick;
  confirmBtn.onclick = () => {
    if (confirmBtn.disabled || !canConfirm()) return;
    return onConfirm();
  };
  update();
}

function bindContent(c) {
  c.querySelectorAll('[data-open]').forEach(b => b.onclick = () => {
    const p = projectById(b.dataset.open);
    if (!p) return;
    // 打开前重新读取 ProjectVersion.txt，避免项目升级 Unity 后仍按旧版本匹配
    let versionChanged = false;
    try {
      const fresh = services.readProjectVersion ? services.readProjectVersion(p.path) : null;
      if (fresh && fresh !== p.version) {
        p.version = fresh;
        versionChanged = true;
        save();
      }
    } catch (err) {
      console.warn('读取项目版本失败:', err);
    }

    let editor = pickEditorForProject(p, state.editors);

    // 4. 启动编辑器或弹窗提示手动选择
    let launched = false;
    try {
      if (editor) {
        services.launch(editor.path, p.path);
        launched = true;
      } else if (ztools.showOpenDialog) {
        const r = ztools.showOpenDialog({
          title: `选择用于打开项目「${p.name}」(${p.version || '未知版本'}) 的 Unity.exe`,
          properties: ['openFile'],
          filters: [{ name: 'Unity Editor', extensions: ['exe'] }]
        });
        if (r && r.length) {
          services.launch(r[0], p.path);
          launched = true;
        }
      } else if (ztools.showNotification) {
        ztools.showNotification('未找到匹配的 Unity 编辑器，请先在「编辑器」标签中添加');
      }
    } catch (err) {
      console.error('启动失败:', err);
      if (ztools.showNotification) ztools.showNotification(`启动失败: ${err.message}`);
    }

    if (launched) {
      p.lastOpenedAt = Date.now();
      sortProjects();
      save();
      render(); // 关键：顺序变了必须重绘，否则 DOM 与 state 错位（会删错项目）
      // 只有真正启动成功才隐藏主窗口；取消选择或启动失败时保持窗口可见
      if (ztools.hideMainWindow) ztools.hideMainWindow();
    } else if (versionChanged) {
      render();
    }
  });

  c.querySelectorAll('[data-pin]').forEach(b => b.onclick = () => {
    const p = projectById(b.dataset.pin);
    if (!p) return;
    p.pinned = !p.pinned;
    sortProjects();
    save();
    render();
  });

  c.querySelectorAll('[data-tagmgr]').forEach(b => b.onclick = () => {
    openTagManagerModal(b.dataset.tagmgr);
  });

  c.querySelectorAll('select[data-sel]').forEach(s => s.onchange = () => {
    const p = projectById(s.dataset.sel);
    if (!p) return;
    p.editorPath = s.value === '' ? null : s.value;
    save();
  });

  c.querySelectorAll('[data-exp]').forEach(b => b.onclick = () => {
    const p = projectById(b.dataset.exp);
    if (!p) return;
    try {
      services.openInExplorer(p.path);
    } catch (err) {
      if (ztools.showNotification) ztools.showNotification(`打开目录失败: ${err.message}`);
    }
  });

  c.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
    const proj = projectById(b.dataset.del);
    if (proj) openProjectRemovalModal(proj);
  });

  c.querySelectorAll('[data-dele]').forEach(b => b.onclick = () => {
    const editor = editorByPath(b.dataset.dele);
    if (!editor) return;
    openModal({
      title: '确认移除编辑器',
      content: `确认从列表中移除 Unity ${editor.version} 编辑器的启动关联记录吗？`,
      onConfirm: () => {
        const i = state.editors.findIndex(x => x.path === editor.path);
        if (i >= 0) state.editors.splice(i, 1);
        save();
        render();
      }
    });
  });

  c.querySelectorAll('.remark-input').forEach(input => {
    input.onchange = () => {
      const p = projectById(input.dataset.id);
      if (!p) return;
      p.remark = input.value.trim();
      save();
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') input.blur();
    };
  });
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let searchTimer = null;

function setupSearchListeners() {
  const searchInput = document.getElementById('searchInput');
  const searchClearBtn = document.getElementById('searchClearBtn');
  
  if (!searchInput || !searchClearBtn) return;
  
  searchInput.oninput = () => {
    state.searchQuery = searchInput.value;
    searchClearBtn.style.display = state.searchQuery ? 'block' : 'none';
    // 防抖：避免每敲一个字符就重建整个项目列表
    clearTimeout(searchTimer);
    searchTimer = setTimeout(render, 120);
  };
  
  searchClearBtn.onclick = () => {
    clearTimeout(searchTimer);
    state.searchQuery = '';
    searchInput.value = '';
    searchClearBtn.style.display = 'none';
    render();
  };
}

function applyTheme() {
  let isDark = true;
  if (typeof ztools.isDarkMode === 'function') {
    isDark = ztools.isDarkMode();
  } else if (window.matchMedia) {
    isDark = !window.matchMedia('(prefers-color-scheme: light)').matches;
  }
  
  if (isDark) {
    document.documentElement.classList.remove('light');
    document.documentElement.classList.add('dark');
    document.body.classList.remove('light-mode');
    document.body.classList.add('dark-mode');
  } else {
    document.documentElement.classList.remove('dark');
    document.documentElement.classList.add('light');
    document.body.classList.remove('dark-mode');
    document.body.classList.add('light-mode');
  }
}

function boot() {
  try {
    if (typeof services === 'undefined') {
      console.error('services is undefined!');
      document.body.innerHTML = '<div style="color:#f66;padding:10px;">preload 未注入：services 未定义。</div>';
      return;
    }
    applyTheme();
    if (window.matchMedia) {
      try {
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
      } catch (e) {}
    }
    if (ztools.onPluginEnter) {
      ztools.onPluginEnter(() => {
        applyTheme();
        // 每次唤起都重新读库 + 重绘，保证排序与 DOM 一致
        load();
        setupSearchListeners();
        render();
      });
    }
    load();
    setupSearchListeners();
    render();
    if (ztools.setExpendHeight) ztools.setExpendHeight(620);
  } catch(e) {
    console.error('boot() crashed:', e);
    document.body.innerHTML += '<div style="color:#f66;padding:10px;">初始化失败: ' + esc(e.message) + '</div>';
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}

function openModal({ title, content, onConfirm, showCancel = true, showInput = null, isHtml = false, showFooter = true, confirmLabel = '确定' }) {
  const overlay = document.getElementById('modalOverlay');
  const titleEl = document.getElementById('modalTitle');
  const textEl = document.getElementById('modalText');
  const inputEl = document.getElementById('modalInput');
  const cancelBtn = document.getElementById('modalCancelBtn');
  const confirmBtn = document.getElementById('modalConfirmBtn');
  const closeBtn = document.getElementById('modalClose');
  const footerEl = overlay ? overlay.querySelector('.modal-footer') : null;

  titleEl.textContent = title;
  if (isHtml) {
    textEl.style.whiteSpace = 'normal';
    textEl.innerHTML = content;
  } else {
    textEl.style.whiteSpace = 'pre-wrap';
    textEl.textContent = content; // 使用 textContent 确保安全防止 XSS 攻击
  }

  if (footerEl) {
    footerEl.style.display = showFooter ? 'flex' : 'none';
  }
  closeBtn.style.display = showFooter ? 'block' : 'none';
  cancelBtn.style.display = showCancel ? 'inline-block' : 'none';
  
  // 克隆节点以重置之前绑定的事件监听器，避免多次弹窗的事件污染
  const newConfirm = confirmBtn.cloneNode(true);
  newConfirm.textContent = confirmLabel;
  newConfirm.classList.remove('danger');
  confirmBtn.parentNode.replaceChild(newConfirm, confirmBtn);
  
  const newCancel = cancelBtn.cloneNode(true);
  cancelBtn.parentNode.replaceChild(newCancel, cancelBtn);

  const newClose = closeBtn.cloneNode(true);
  closeBtn.parentNode.replaceChild(newClose, closeBtn);

  const closeModal = () => {
    overlay.classList.remove('active');
  };

  if (showInput) {
    inputEl.style.display = 'block';
    inputEl.value = '';
    inputEl.placeholder = showInput.placeholder || '';
    
    newConfirm.disabled = true;
    newConfirm.style.opacity = '0.5';
    newConfirm.style.cursor = 'not-allowed';
    
    inputEl.oninput = () => {
      const isMatch = inputEl.value.trim() === showInput.expectedValue;
      newConfirm.disabled = !isMatch;
      newConfirm.style.opacity = isMatch ? '1' : '0.5';
      newConfirm.style.cursor = isMatch ? 'pointer' : 'not-allowed';
    };
    
    setTimeout(() => inputEl.focus(), 50);
  } else {
    inputEl.style.display = 'none';
    inputEl.oninput = null; // 清理上一次 showInput 绑定的监听，避免状态残留
    newConfirm.disabled = false;
    newConfirm.style.opacity = '1';
    newConfirm.style.cursor = 'pointer';
  }

  newConfirm.onclick = () => {
    closeModal();
    if (onConfirm) return onConfirm();
  };

  newCancel.onclick = closeModal;
  newClose.onclick = closeModal;
  overlay.onclick = (e) => {
    if (e.target === overlay && showFooter) closeModal();
  };

  overlay.classList.add('active');
}
