(function () {
  'use strict';

  const bridge = window.pdf2mdBridge;
  const zt = window.ztools || null;

  const state = {
    config: null,
    env: null,
    mode: 'standard',
    raw: false,
    autoStartOnDrop: false,
    customOutDir: '',
    tasks: [],
    isProcessingQueue: false,
    currentTaskId: null,
    drawerTaskId: null,
    drawerTab: 'log', // 'log' | 'preview'
    timerHandle: null,
  };

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const el = {
    envBadge: $('envBadge'),
    btnSettings: $('btnSettings'),
    dropZone: $('dropZone'),
    btnPickFiles: $('btnPickFiles'),
    modePills: $('modePills'),
    outDirDisplay: $('outDirDisplay'),
    btnPickOutDir: $('btnPickOutDir'),
    btnResetOutDir: $('btnResetOutDir'),
    chkRaw: $('chkRaw'),
    chkAutoStart: $('chkAutoStart'),
    queueSummary: $('queueSummary'),
    btnClearDone: $('btnClearDone'),
    btnStopAll: $('btnStopAll'),
    btnStartAll: $('btnStartAll'),
    emptyState: $('emptyState'),
    taskList: $('taskList'),
    inspectorDrawer: $('inspectorDrawer'),
    tabLog: $('tabLog'),
    tabPreview: $('tabPreview'),
    drawerTaskTitle: $('drawerTaskTitle'),
    drawerBody: $('drawerBody'),
    btnCopyDrawer: $('btnCopyDrawer'),
    btnCloseDrawer: $('btnCloseDrawer'),
    settingsModal: $('settingsModal'),
    btnCloseSettings: $('btnCloseSettings'),
    btnCancelSettings: $('btnCancelSettings'),
    btnSaveSettings: $('btnSaveSettings'),
    btnTestEnv: $('btnTestEnv'),
    btnAutoDetect: $('btnAutoDetect'),
    btnBrowsePython: $('btnBrowsePython'),
    btnBrowseScript: $('btnBrowseScript'),
    inputPythonPath: $('inputPythonPath'),
    inputScriptPath: $('inputScriptPath'),
    envCheckDetail: $('envCheckDetail'),
    installGuideBox: $('installGuideBox'),
    installCmdText: $('installCmdText'),
    btnCopyInstallCmd: $('btnCopyInstallCmd'),
    toast: $('toast'),
  };

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 2400);
  }

  function applyTheme() {
    let dark = false;
    if (zt && typeof zt.isDarkColors === 'function') {
      try {
        dark = Boolean(zt.isDarkColors());
      } catch (_) {
        dark = false;
      }
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      dark = true;
    }
    document.body.classList.toggle('dark', dark);
  }

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let v = bytes;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return m > 0 ? `${m}分${String(s).padStart(2, '0')}秒` : `${s}秒`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function refreshEnv(overrideCfg) {
    if (!bridge) {
      el.envBadge.textContent = 'Preload 未加载';
      el.envBadge.className = 'env-badge err';
      return null;
    }
    const env = bridge.checkEnvironment(overrideCfg);
    state.env = env;
    if (env.ok && env.mineruReady && env.pymupdfReady) {
      el.envBadge.textContent = '● MinerU + PyMuPDF 就绪';
      el.envBadge.className = 'env-badge ok';
    } else if (env.ok) {
      el.envBadge.textContent = env.mineruReady ? '● MinerU 就绪' : '● 仅 PyMuPDF 就绪';
      el.envBadge.className = 'env-badge warn';
    } else {
      el.envBadge.textContent = '✕ 环境未配置';
      el.envBadge.className = 'env-badge err';
    }
    renderEnvDetail(env);
    return env;
  }

  function renderEnvDetail(env) {
    if (!env) return;
    const item = (ok, label, extra) =>
      `<div>${ok ? '✅' : '❌'} <strong>${label}</strong>${extra ? `：<code>${escapeHtml(extra)}</code>` : ''}</div>`;
    const pyTag = env.autoDetectedPython ? '（自动探测）' : '';
    const scriptTag = env.usingBundledScript ? '（内置）' : '';
    el.envCheckDetail.innerHTML = [
      item(env.pythonExists, `Python 解释器${pyTag}`, env.effectivePython || '未检测到可用 Python'),
      item(env.scriptExists, `pdf2md.py 脚本${scriptTag}`, env.effectiveScript),
      item(env.mineruReady, 'MinerU (standard / basic)', env.mineruExe || '未在当前 Python 环境找到 mineru-kit'),
      item(env.pymupdfReady, 'PyMuPDF4LLM (fast)', env.pymupdfExe || '未找到 pymupdf4llm'),
    ].join('');

    const needInstall = !env.mineruReady;
    el.installGuideBox.classList.toggle('hidden', !needInstall);
    if (needInstall) {
      const pyRef = env.effectivePython ? `"${env.effectivePython}"` : 'python';
      el.installCmdText.textContent = [
        'pip install uv',
        `uv pip install --python ${pyRef} mineru pymupdf4llm`,
        'mineru-kit models download --tier standard',
      ].join('\n');
    }
  }

  function syncOptionsUI() {
    document.querySelectorAll('.mode-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.mode);
    });
    el.chkRaw.checked = state.raw;
    el.chkAutoStart.checked = state.autoStartOnDrop;
    if (state.customOutDir) {
      el.outDirDisplay.textContent = state.customOutDir;
      el.outDirDisplay.title = state.customOutDir;
      el.btnResetOutDir.classList.remove('hidden');
    } else {
      el.outDirDisplay.textContent = '默认：原 PDF 同级 <文件名>_md';
      el.outDirDisplay.title = '默认输出到原 PDF 同级的 <文件名>_md';
      el.btnResetOutDir.classList.add('hidden');
    }
  }

  function persistCurrentOptions() {
    if (!bridge) return;
    state.config = bridge.saveConfig({
      defaultMode: state.mode,
      raw: state.raw,
      autoStartOnDrop: state.autoStartOnDrop,
      customOutDir: state.customOutDir,
    });
  }

  function makeTaskId() {
    return `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function addPdfPaths(paths, fromTrigger) {
    if (!bridge || !Array.isArray(paths) || paths.length === 0) return 0;
    let added = 0;
    let skipped = 0;
    for (const rawPath of paths) {
      const info = bridge.inspectPdf(rawPath, state.customOutDir);
      if (!info) {
        skipped++;
        continue;
      }
      const dup = state.tasks.find(
        (t) => t.pdfPath.toLowerCase() === info.path.toLowerCase() && (t.status === 'pending' || t.status === 'running')
      );
      if (dup) {
        continue;
      }
      state.tasks.unshift({
        id: makeTaskId(),
        pdfPath: info.path,
        name: info.name,
        size: info.size,
        mode: state.mode,
        raw: state.raw,
        customOutDir: state.customOutDir,
        outDir: info.outDir,
        outMdPath: info.outMdPath,
        outExistsBefore: info.outExists,
        status: 'pending', // pending | running | success | error | cancelled
        stage: 0,
        logs: '',
        stats: null,
        error: '',
        startedAt: 0,
        durationMs: 0,
      });
      added++;
    }
    if (added > 0) {
      renderTasks();
      showToast(`已添加 ${added} 个 PDF${skipped ? `（忽略 ${skipped} 个非 PDF）` : ''}`);
      if ((fromTrigger || state.autoStartOnDrop) && state.autoStartOnDrop && !state.isProcessingQueue) {
        startQueue();
      }
    } else if (skipped > 0) {
      showToast('仅支持 .pdf 文件');
    }
    return added;
  }

  function renderTasks() {
    const tasks = state.tasks;
    el.emptyState.classList.toggle('hidden', tasks.length > 0);

    const pendingCount = tasks.filter((t) => t.status === 'pending').length;
    const runningCount = tasks.filter((t) => t.status === 'running').length;
    const successCount = tasks.filter((t) => t.status === 'success').length;
    const doneCount = tasks.filter((t) => ['success', 'error', 'cancelled'].includes(t.status)).length;

    if (tasks.length === 0) {
      el.queueSummary.textContent = '队列为空';
    } else {
      el.queueSummary.textContent = `共 ${tasks.length} 项 · 等待 ${pendingCount} · 进行中 ${runningCount} · 完成 ${successCount}`;
    }

    el.btnStartAll.disabled = pendingCount === 0 || state.isProcessingQueue;
    el.btnStopAll.classList.toggle('hidden', !state.isProcessingQueue);
    el.btnClearDone.disabled = doneCount === 0;

    el.taskList.innerHTML = tasks.map(renderTaskCard).join('');
  }

  function statusLabel(task) {
    if (task.status === 'pending') return '等待中';
    if (task.status === 'running') {
      const elapsed = task.startedAt ? formatDuration(Date.now() - task.startedAt) : '0秒';
      return `转换中 · ${elapsed}`;
    }
    if (task.status === 'success') return `完成 · ${formatDuration(task.durationMs)}`;
    if (task.status === 'cancelled') return '已取消';
    return '失败';
  }

  function modeBadgeText(mode) {
    if (mode === 'fast') return 'Fast (PyMuPDF4LLM)';
    if (mode === 'basic') return 'Basic (MinerU)';
    return 'Standard (MinerU)';
  }

  function stageText(stage) {
    if (stage === 1) return '[1/3] 正在解析 PDF 版面与公式...';
    if (stage === 2) return '[2/3] 正在提取图片并落盘...';
    if (stage === 3) return '[3/3] 正在执行质量校验...';
    return '正在启动引擎...';
  }

  function renderTaskCard(task) {
    let middleHtml = '';
    if (task.status === 'running') {
      const width = task.stage === 2 ? '72%' : task.stage === 3 ? '92%' : '';
      middleHtml = `
        <div class="stage-bar">
          <span>${escapeHtml(stageText(task.stage))}</span>
          <div class="progress-track">
            <div class="progress-fill ${width ? '' : 'indeterminate'}" ${width ? `style="width:${width}"` : ''}></div>
          </div>
        </div>`;
    } else if (task.status === 'success' && task.stats) {
      const s = task.stats;
      const eqWarn = task.mode !== 'fast' && s.latexCmd === 0;
      const b64Bad = s.leftoverBase64 > 0;
      const imgWarn = s.missingImages > 0;
      middleHtml = `
        <div class="stats-row">
          <span class="stat-chip ${eqWarn ? 'warn' : 'good'}">公式：行间 ${s.displayEq} 段 / 行内 ${s.inlineEq} 处</span>
          <span class="stat-chip ${imgWarn ? 'warn' : ''}">图片：${s.imagesReferenced} 张${imgWarn ? `（缺失 ${s.missingImages}）` : ''}</span>
          <span class="stat-chip">表格行：${s.tableLines}</span>
          <span class="stat-chip ${b64Bad ? 'bad' : 'good'}">Base64 残留：${s.leftoverBase64} ${b64Bad ? '✗' : '✓'}</span>
        </div>`;
    } else if (task.status === 'error' && task.error) {
      middleHtml = `<div class="error-text">${escapeHtml(task.error)}</div>`;
    }

    const leftBtns = [];
    if (task.status === 'success') {
      leftBtns.push(`<button class="btn btn-secondary btn-xs" data-act="open-dir" data-id="${task.id}">📂 打开目录</button>`);
      leftBtns.push(`<button class="btn btn-secondary btn-xs" data-act="open-md" data-id="${task.id}">📝 打开 MD</button>`);
      leftBtns.push(`<button class="btn btn-secondary btn-xs" data-act="copy-md" data-id="${task.id}">📋 复制 MD</button>`);
      leftBtns.push(`<button class="btn btn-ghost btn-xs" data-act="preview" data-id="${task.id}">👁 预览</button>`);
    } else if (task.status === 'pending') {
      leftBtns.push(`<button class="btn btn-primary btn-xs" data-act="run-one" data-id="${task.id}" ${state.isProcessingQueue ? 'disabled' : ''}>▶ 立即转换</button>`);
    } else if (task.status === 'running') {
      leftBtns.push(`<button class="btn btn-danger btn-xs" data-act="cancel" data-id="${task.id}">■ 取消</button>`);
    } else {
      leftBtns.push(`<button class="btn btn-secondary btn-xs" data-act="retry" data-id="${task.id}" ${state.isProcessingQueue ? 'disabled' : ''}>↻ 重试</button>`);
    }

    const rightBtns = [];
    if (task.logs) {
      rightBtns.push(`<button class="btn btn-ghost btn-xs" data-act="log" data-id="${task.id}">日志</button>`);
    }
    if (task.status !== 'running') {
      rightBtns.push(`<button class="btn btn-ghost btn-xs" data-act="remove" data-id="${task.id}">移除</button>`);
    }

    return `
      <div class="task-card ${task.status}" data-id="${task.id}">
        <div class="task-top">
          <div class="task-info">
            <div class="task-name" title="${escapeHtml(task.pdfPath)}">${escapeHtml(task.name)}</div>
            <div class="task-meta">
              <span>${formatBytes(task.size)}</span>
              <span>· ${modeBadgeText(task.mode)}${task.raw ? ' · --raw' : ''}</span>
              ${task.outExistsBefore && task.status === 'pending' ? '<span>· 已有旧输出（将覆盖）</span>' : ''}
            </div>
          </div>
          <span class="status-tag ${task.status}" data-status-id="${task.id}">${statusLabel(task)}</span>
        </div>
        ${middleHtml}
        <div class="task-actions">
          <div class="task-actions-left">${leftBtns.join('')}</div>
          <div class="task-actions-right">${rightBtns.join('')}</div>
        </div>
      </div>`;
  }

  function updateRunningTimer() {
    if (!state.currentTaskId) return;
    const task = state.tasks.find((t) => t.id === state.currentTaskId);
    if (!task || task.status !== 'running') return;
    const badge = document.querySelector(`[data-status-id="${task.id}"]`);
    if (badge) badge.textContent = statusLabel(task);
  }

  function openDrawer(taskId, tab) {
    state.drawerTaskId = taskId;
    state.drawerTab = tab || 'log';
    el.inspectorDrawer.classList.remove('hidden');
    renderDrawer();
  }

  function renderDrawer() {
    if (!state.drawerTaskId) return;
    const task = state.tasks.find((t) => t.id === state.drawerTaskId);
    if (!task) {
      el.inspectorDrawer.classList.add('hidden');
      state.drawerTaskId = null;
      return;
    }
    el.drawerTaskTitle.textContent = task.name;
    el.tabLog.classList.toggle('active', state.drawerTab === 'log');
    el.tabPreview.classList.toggle('active', state.drawerTab === 'preview');

    if (state.drawerTab === 'log') {
      el.drawerBody.textContent = task.logs || '(暂无日志输出)';
      el.drawerBody.scrollTop = el.drawerBody.scrollHeight;
    } else {
      if (task.stats && task.stats.preview) {
        el.drawerBody.textContent = task.stats.preview + (task.stats.truncated ? '\n\n...（预览仅显示前 4000 字，点击「打开 MD」或「复制 MD」获取全文）' : '');
      } else {
        el.drawerBody.textContent = '(转换完成后可在此预览 Markdown 内容)';
      }
      el.drawerBody.scrollTop = 0;
    }
  }

  function runSingleTask(task) {
    return new Promise((resolve) => {
      // Sync latest options if still pending
      task.mode = state.mode;
      task.raw = state.raw;
      task.customOutDir = state.customOutDir;
      task.outDir = bridge.computeOutDir(task.pdfPath, task.customOutDir);
      task.status = 'running';
      task.stage = 0;
      task.error = '';
      task.logs = '';
      task.stats = null;
      task.startedAt = Date.now();
      task.durationMs = 0;
      state.currentTaskId = task.id;
      renderTasks();
      openDrawer(task.id, 'log');

      clearInterval(state.timerHandle);
      state.timerHandle = setInterval(updateRunningTimer, 1000);

      bridge.startConvert(
        {
          taskId: task.id,
          pdfPath: task.pdfPath,
          mode: task.mode,
          raw: task.raw,
          customOutDir: task.customOutDir,
        },
        (evt) => {
          if (evt.type === 'start') {
            task.outDir = evt.outDir;
            task.outMdPath = evt.outMdPath;
            task.logs += `$ ${evt.command}\n\n`;
            if (state.drawerTaskId === task.id && state.drawerTab === 'log') renderDrawer();
          } else if (evt.type === 'log') {
            task.logs += evt.text;
            if (evt.stage && evt.stage > task.stage) {
              task.stage = evt.stage;
              renderTasks();
            }
            if (state.drawerTaskId === task.id && state.drawerTab === 'log') renderDrawer();
          } else if (evt.type === 'done') {
            clearInterval(state.timerHandle);
            state.timerHandle = null;
            state.currentTaskId = null;
            task.status = evt.status;
            task.durationMs = evt.durationMs || Date.now() - task.startedAt;
            task.stats = evt.stats || null;
            task.error = evt.error || '';
            if (evt.outDir) task.outDir = evt.outDir;
            if (evt.outMdPath) task.outMdPath = evt.outMdPath;
            renderTasks();
            if (state.drawerTaskId === task.id) renderDrawer();
            resolve(evt.status);
          }
        }
      );
    });
  }

  async function startQueue(targetTaskId) {
    if (state.isProcessingQueue) return;
    const env = refreshEnv();
    if (!env || !env.ok) {
      showToast('请先在设置中配置正确的 Python 与 pdf2md.py 路径');
      openSettingsModal();
      return;
    }

    state.isProcessingQueue = true;
    renderTasks();

    let completed = 0;
    let failed = 0;

    if (targetTaskId) {
      const target = state.tasks.find((t) => t.id === targetTaskId);
      if (target && target.status === 'pending') {
        const res = await runSingleTask(target);
        if (res === 'success') completed++;
        else if (res === 'error') failed++;
      }
    } else {
      // Process pending tasks in FIFO order (tasks are unshifted, so iterate from end)
      while (state.isProcessingQueue) {
        const next = [...state.tasks].reverse().find((t) => t.status === 'pending');
        if (!next) break;
        const res = await runSingleTask(next);
        if (res === 'success') completed++;
        else if (res === 'error') failed++;
        if (res === 'cancelled') break;
      }
    }

    state.isProcessingQueue = false;
    renderTasks();

    if (completed > 0 || failed > 0) {
      const msg = `PDF 转 Markdown 完成：成功 ${completed} 份${failed ? `，失败 ${failed} 份` : ''}`;
      showToast(msg);
      if (zt && typeof zt.showNotification === 'function') {
        try {
          zt.showNotification(msg);
        } catch (_) {
          // ignore
        }
      }
    }
  }

  function stopQueue() {
    state.isProcessingQueue = false;
    if (state.currentTaskId && bridge) {
      bridge.cancelTask(state.currentTaskId);
    }
    showToast('已请求停止转换');
  }

  async function pickPdfFiles() {
    if (zt && typeof zt.showOpenDialog === 'function') {
      const picked = zt.showOpenDialog({
        title: '选择要转换的 PDF 文件',
        filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
        properties: ['openFile', 'multiSelections'],
      });
      if (Array.isArray(picked) && picked.length > 0) {
        addPdfPaths(picked, false);
      }
      return;
    }
    // Fallback hidden file input when testing outside ZTools
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.pdf';
    inp.multiple = true;
    inp.onchange = () => {
      const paths = Array.from(inp.files || []).map((f) => bridge.getDroppedPath(f)).filter(Boolean);
      addPdfPaths(paths, false);
    };
    inp.click();
  }

  function pickDirectory(title, onPicked) {
    if (zt && typeof zt.showOpenDialog === 'function') {
      const picked = zt.showOpenDialog({
        title: title || '选择输出目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (Array.isArray(picked) && picked[0]) {
        onPicked(picked[0]);
      }
    } else {
      const val = window.prompt(title || '输入目录路径');
      if (val) onPicked(val.trim());
    }
  }

  function pickSingleFile(title, filters, onPicked) {
    if (zt && typeof zt.showOpenDialog === 'function') {
      const picked = zt.showOpenDialog({
        title,
        filters,
        properties: ['openFile'],
      });
      if (Array.isArray(picked) && picked[0]) {
        onPicked(picked[0]);
      }
    }
  }

  function copyText(text) {
    if (zt && typeof zt.copyText === 'function') {
      zt.copyText(text);
      return true;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text);
      return true;
    }
    return false;
  }

  function openSettingsModal() {
    const cfg = bridge ? bridge.loadConfig() : {};
    el.inputPythonPath.value = cfg.pythonPath || '';
    el.inputScriptPath.value = cfg.scriptPath || '';
    refreshEnv(cfg);
    el.settingsModal.classList.remove('hidden');
  }

  function closeSettingsModal() {
    el.settingsModal.classList.add('hidden');
  }

  // Bind UI events
  el.dropZone.addEventListener('click', (e) => {
    if (e.target === el.btnPickFiles) return;
    pickPdfFiles();
  });
  el.btnPickFiles.addEventListener('click', pickPdfFiles);

  el.dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.dropZone.classList.add('dragover');
  });
  el.dropZone.addEventListener('dragleave', () => el.dropZone.classList.remove('dragover'));
  el.dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.dropZone.classList.remove('dragover');
    const files = Array.from(e.dataTransfer?.files || []);
    const paths = files.map((f) => bridge.getDroppedPath(f)).filter(Boolean);
    addPdfPaths(paths, true);
  });

  // Also allow dropping anywhere on the window
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    if (el.dropZone.contains(e.target)) return;
    const files = Array.from(e.dataTransfer?.files || []);
    const paths = files.map((f) => bridge.getDroppedPath(f)).filter(Boolean);
    if (paths.length) addPdfPaths(paths, true);
  });

  el.modePills.addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-pill');
    if (!btn) return;
    state.mode = btn.dataset.mode;
    // Update pending tasks to match selected mode
    state.tasks.forEach((t) => {
      if (t.status === 'pending') t.mode = state.mode;
    });
    syncOptionsUI();
    persistCurrentOptions();
    renderTasks();
  });

  el.chkRaw.addEventListener('change', () => {
    state.raw = el.chkRaw.checked;
    state.tasks.forEach((t) => {
      if (t.status === 'pending') t.raw = state.raw;
    });
    persistCurrentOptions();
    renderTasks();
  });

  el.chkAutoStart.addEventListener('change', () => {
    state.autoStartOnDrop = el.chkAutoStart.checked;
    persistCurrentOptions();
  });

  el.btnPickOutDir.addEventListener('click', () => {
    pickDirectory('选择 Markdown 输出根目录', (dir) => {
      state.customOutDir = dir;
      syncOptionsUI();
      persistCurrentOptions();
      renderTasks();
    });
  });

  el.btnResetOutDir.addEventListener('click', () => {
    state.customOutDir = '';
    syncOptionsUI();
    persistCurrentOptions();
    renderTasks();
  });

  el.btnStartAll.addEventListener('click', () => startQueue());
  el.btnStopAll.addEventListener('click', stopQueue);
  el.btnClearDone.addEventListener('click', () => {
    state.tasks = state.tasks.filter((t) => t.status === 'pending' || t.status === 'running');
    if (state.drawerTaskId && !state.tasks.some((t) => t.id === state.drawerTaskId)) {
      el.inspectorDrawer.classList.add('hidden');
      state.drawerTaskId = null;
    }
    renderTasks();
  });

  // Task actions delegation
  el.taskList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;
    const task = state.tasks.find((t) => t.id === id);
    if (!task) return;

    if (act === 'run-one') {
      startQueue(task.id);
    } else if (act === 'cancel') {
      bridge.cancelTask(task.id);
    } else if (act === 'retry') {
      task.status = 'pending';
      task.error = '';
      renderTasks();
      startQueue(task.id);
    } else if (act === 'remove') {
      state.tasks = state.tasks.filter((t) => t.id !== id);
      if (state.drawerTaskId === id) {
        el.inspectorDrawer.classList.add('hidden');
        state.drawerTaskId = null;
      }
      renderTasks();
    } else if (act === 'open-dir') {
      bridge.revealInFolder(task.outMdPath || task.outDir);
    } else if (act === 'open-md') {
      bridge.openPath(task.outMdPath);
    } else if (act === 'copy-md') {
      const res = bridge.readMarkdown(task.outMdPath);
      if (res.ok) {
        copyText(res.content);
        showToast('已复制完整 Markdown 到剪贴板');
      } else {
        showToast(`读取失败：${res.error}`);
      }
    } else if (act === 'preview') {
      openDrawer(task.id, 'preview');
    } else if (act === 'log') {
      openDrawer(task.id, 'log');
    }
  });

  // Drawer controls
  el.tabLog.addEventListener('click', () => {
    state.drawerTab = 'log';
    renderDrawer();
  });
  el.tabPreview.addEventListener('click', () => {
    state.drawerTab = 'preview';
    renderDrawer();
  });
  el.btnCloseDrawer.addEventListener('click', () => {
    el.inspectorDrawer.classList.add('hidden');
    state.drawerTaskId = null;
  });
  el.btnCopyDrawer.addEventListener('click', () => {
    const task = state.tasks.find((t) => t.id === state.drawerTaskId);
    if (!task) return;
    if (state.drawerTab === 'preview' && task.outMdPath) {
      const res = bridge.readMarkdown(task.outMdPath);
      if (res.ok) {
        copyText(res.content);
        showToast('已复制完整 Markdown');
        return;
      }
    }
    copyText(el.drawerBody.textContent || '');
    showToast('已复制内容');
  });

  // Settings modal events
  el.btnSettings.addEventListener('click', openSettingsModal);
  el.envBadge.addEventListener('click', openSettingsModal);
  el.btnCloseSettings.addEventListener('click', closeSettingsModal);
  el.btnCancelSettings.addEventListener('click', closeSettingsModal);
  el.btnAutoDetect.addEventListener('click', () => {
    if (!bridge || typeof bridge.autoDetectPython !== 'function') return;
    const res = bridge.autoDetectPython();
    if (res.best) {
      el.inputPythonPath.value = res.best.pythonPath;
      refreshEnv({
        pythonPath: res.best.pythonPath,
        scriptPath: el.inputScriptPath.value.trim(),
      });
      showToast(`已探测到：${res.best.pythonPath}`);
    } else {
      showToast('未自动探测到 Python 环境，请手动指定');
    }
  });
  el.btnCopyInstallCmd.addEventListener('click', () => {
    copyText(el.installCmdText.textContent || '');
    showToast('已复制安装命令');
  });
  el.btnBrowsePython.addEventListener('click', () => {
    const info = bridge ? bridge.getPlatformInfo() : { platform: 'win32' };
    const filters = info.platform === 'win32'
      ? [{ name: '可执行文件', extensions: ['exe'] }]
      : [{ name: '所有文件', extensions: ['*'] }];
    pickSingleFile('选择 Python 解释器', filters, (p) => {
      el.inputPythonPath.value = p;
      refreshEnv({ pythonPath: p, scriptPath: el.inputScriptPath.value.trim() });
    });
  });
  el.btnBrowseScript.addEventListener('click', () => {
    pickSingleFile('选择 pdf2md.py', [{ name: 'Python 脚本', extensions: ['py'] }], (p) => {
      el.inputScriptPath.value = p;
      refreshEnv({ pythonPath: el.inputPythonPath.value.trim(), scriptPath: p });
    });
  });
  el.btnTestEnv.addEventListener('click', () => {
    refreshEnv({
      pythonPath: el.inputPythonPath.value.trim(),
      scriptPath: el.inputScriptPath.value.trim(),
    });
  });
  el.btnSaveSettings.addEventListener('click', () => {
    const next = bridge.saveConfig({
      pythonPath: el.inputPythonPath.value.trim(),
      scriptPath: el.inputScriptPath.value.trim(),
    });
    state.config = next;
    refreshEnv(next);
    closeSettingsModal();
    showToast('设置已保存');
  });

  // Init
  function init() {
    applyTheme();
    if (bridge) {
      const cfg = bridge.loadConfig();
      state.config = cfg;
      state.mode = cfg.defaultMode || 'standard';
      state.raw = Boolean(cfg.raw);
      state.autoStartOnDrop = Boolean(cfg.autoStartOnDrop);
      state.customOutDir = cfg.customOutDir || '';
      syncOptionsUI();
      refreshEnv(cfg);
    }
    renderTasks();

    if (zt && typeof zt.onPluginEnter === 'function') {
      zt.onPluginEnter((action) => {
        applyTheme();
        if (typeof zt.setExpendHeight === 'function') {
          try {
            zt.setExpendHeight(600);
          } catch (_) {
            // ignore
          }
        }
        if (action && action.type === 'files' && Array.isArray(action.payload)) {
          const pdfPaths = action.payload
            .filter((item) => item && item.isFile && typeof item.path === 'string' && /\.pdf$/i.test(item.path))
            .map((item) => item.path);
          if (pdfPaths.length > 0) {
            addPdfPaths(pdfPaths, true);
          }
        }
      });
    }

    if (zt && typeof zt.onPluginOut === 'function') {
      zt.onPluginOut((processExit) => {
        if (processExit && bridge) {
          bridge.cancelAllTasks();
        }
      });
    }
  }

  init();
})();
