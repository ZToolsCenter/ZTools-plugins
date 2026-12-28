(function () {
  'use strict';

  const bridge = window.pdf2mdBridge;
  const zt = window.ztools || null;

  const MODE_DESCRIPTIONS = {
    standard: 'MinerU Standard · 公式识别最准确，纯 CPU 约 20–60 秒/页',
    basic: 'MinerU Basic · 提速约 7 倍（约 8 秒/页），公式偶有细微误差',
    fast: 'PyMuPDF4LLM Fast · 秒级出结果，适合无需 LaTeX 公式的纯文本文档',
  };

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
    drawerTab: 'preview',
    timerHandle: null,
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    envBadge: $('envBadge'),
    envBadgeText: $('envBadgeText'),
    btnSettings: $('btnSettings'),
    heroStage: $('heroStage'),
    queueStage: $('queueStage'),
    dropZone: $('dropZone'),
    dragOverlay: $('dragOverlay'),
    modePills: $('modePills'),
    modePillsCompact: $('modePillsCompact'),
    modeHint: $('modeHint'),
    outDirDisplay: $('outDirDisplay'),
    btnPickOutDir: $('btnPickOutDir'),
    btnResetOutDir: $('btnResetOutDir'),
    btnAddMore: $('btnAddMore'),
    queueSummary: $('queueSummary'),
    btnClearDone: $('btnClearDone'),
    btnStopAll: $('btnStopAll'),
    btnStartAll: $('btnStartAll'),
    taskList: $('taskList'),
    inspectorDrawer: $('inspectorDrawer'),
    tabPreview: $('tabPreview'),
    tabLog: $('tabLog'),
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
    inputOutDirModal: $('inputOutDirModal'),
    btnBrowseOutDirModal: $('btnBrowseOutDirModal'),
    btnResetOutDirModal: $('btnResetOutDirModal'),
    chkRaw: $('chkRaw'),
    chkAutoStart: $('chkAutoStart'),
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
      try { dark = Boolean(zt.isDarkColors()); } catch (_) { dark = false; }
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
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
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
      el.envBadgeText.textContent = 'Preload 异常';
      el.envBadge.className = 'status-pill err';
      return null;
    }
    const env = bridge.checkEnvironment(overrideCfg);
    state.env = env;
    if (env.ok && env.mineruReady && env.pymupdfReady) {
      el.envBadgeText.textContent = '引擎就绪';
      el.envBadge.className = 'status-pill ok';
    } else if (env.ok) {
      el.envBadgeText.textContent = env.mineruReady ? 'MinerU 就绪' : '仅 Fast 就绪';
      el.envBadge.className = 'status-pill warn';
    } else {
      el.envBadgeText.textContent = '待配置环境';
      el.envBadge.className = 'status-pill err';
    }
    renderEnvDetail(env);
    return env;
  }

  function renderEnvDetail(env) {
    if (!env) return;
    const row = (ok, label, val) =>
      `<div class="env-row"><span class="${ok ? 'dot-ok' : 'dot-err'}">${ok ? '●' : '×'}</span><span><strong>${label}</strong>：${escapeHtml(val || '未找到')}</span></div>`;
    el.envCheckDetail.innerHTML = [
      row(env.pythonExists, `Python${env.autoDetectedPython ? '（自动探测）' : ''}`, env.effectivePython),
      row(env.scriptExists, `pdf2md.py${env.usingBundledScript ? '（内置）' : ''}`, env.effectiveScript),
      row(env.mineruReady, 'MinerU', env.mineruExe || '未安装 mineru-kit'),
      row(env.pymupdfReady, 'PyMuPDF4LLM', env.pymupdfExe || '未安装 pymupdf4llm'),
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
    document.querySelectorAll('.seg-btn[data-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.mode);
    });
    el.modeHint.textContent = MODE_DESCRIPTIONS[state.mode] || '';
    el.chkRaw.checked = state.raw;
    el.chkAutoStart.checked = state.autoStartOnDrop;

    if (state.customOutDir) {
      const shortName = state.customOutDir.split(/[\\/]/).filter(Boolean).pop() || state.customOutDir;
      el.outDirDisplay.textContent = shortName;
      el.btnPickOutDir.title = `输出到：${state.customOutDir}`;
      el.btnResetOutDir.classList.remove('hidden');
      el.inputOutDirModal.value = state.customOutDir;
    } else {
      el.outDirDisplay.textContent = '同级目录';
      el.btnPickOutDir.title = '默认输出到原 PDF 同级的 <文件名>_md';
      el.btnResetOutDir.classList.add('hidden');
      el.inputOutDirModal.value = '';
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
      if (!info) { skipped++; continue; }
      const dup = state.tasks.find(
        (t) => t.pdfPath.toLowerCase() === info.path.toLowerCase() && (t.status === 'pending' || t.status === 'running')
      );
      if (dup) continue;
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
        status: 'pending',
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
      showToast(`已加入 ${added} 份 PDF`);
      if (fromTrigger && state.autoStartOnDrop && !state.isProcessingQueue) {
        startQueue();
      }
    } else if (skipped > 0) {
      showToast('仅支持 .pdf 文件');
    }
    return added;
  }

  function statusLabel(task) {
    if (task.status === 'pending') return '待转换';
    if (task.status === 'running') {
      const elapsed = task.startedAt ? formatDuration(Date.now() - task.startedAt) : '0s';
      return `转换中 · ${elapsed}`;
    }
    if (task.status === 'success') return `完成 · ${formatDuration(task.durationMs)}`;
    if (task.status === 'cancelled') return '已取消';
    return '失败';
  }

  function modeName(mode) {
    if (mode === 'fast') return 'Fast';
    if (mode === 'basic') return 'Basic';
    return 'Standard';
  }

  function stageText(stage) {
    if (stage === 1) return '1/3 解析版面与数学公式…';
    if (stage === 2) return '2/3 提取并落盘图片文件…';
    if (stage === 3) return '3/3 校验输出质量…';
    return '正在启动转换引擎…';
  }

  function renderTasks() {
    const tasks = state.tasks;
    const hasTasks = tasks.length > 0;
    el.heroStage.classList.toggle('hidden', hasTasks);
    el.queueStage.classList.toggle('hidden', !hasTasks);
    if (!hasTasks) return;

    const pendingCount = tasks.filter((t) => t.status === 'pending').length;
    const successCount = tasks.filter((t) => t.status === 'success').length;
    const doneCount = tasks.filter((t) => ['success', 'error', 'cancelled'].includes(t.status)).length;

    el.queueSummary.textContent = `${successCount}/${tasks.length} 完成`;
    el.btnStartAll.disabled = pendingCount === 0 || state.isProcessingQueue;
    el.btnStartAll.classList.toggle('hidden', state.isProcessingQueue);
    el.btnStopAll.classList.toggle('hidden', !state.isProcessingQueue);
    el.btnClearDone.classList.toggle('hidden', doneCount === 0);

    el.taskList.innerHTML = tasks.map(renderTaskCard).join('');
  }

  function renderTaskCard(task) {
    let bodyHtml = '';
    if (task.status === 'running') {
      const w = task.stage === 2 ? '72%' : task.stage === 3 ? '92%' : '';
      bodyHtml = `
        <div class="progress-block">
          <div class="progress-label">${escapeHtml(stageText(task.stage))}</div>
          <div class="progress-track">
            <div class="progress-fill ${w ? '' : 'indeterminate'}" ${w ? `style="width:${w}"` : ''}></div>
          </div>
        </div>`;
    } else if (task.status === 'success' && task.stats) {
      const s = task.stats;
      const eqCls = task.mode !== 'fast' && s.latexCmd === 0 ? 'warn' : 'good';
      const b64Cls = s.leftoverBase64 > 0 ? 'bad' : 'good';
      bodyHtml = `
        <div class="metrics-line">
          <span class="metric-item ${eqCls}">公式 <strong>${s.displayEq}</strong> 段 / <strong>${s.inlineEq}</strong> 行内</span>
          <span class="metric-item">图片 <strong>${s.imagesReferenced}</strong> 张</span>
          <span class="metric-item">表格 <strong>${s.tableLines}</strong> 行</span>
          <span class="metric-item ${b64Cls}">Base64 残留 <strong>${s.leftoverBase64}</strong></span>
        </div>`;
    } else if (task.status === 'error' && task.error) {
      bodyHtml = `<div class="error-msg">${escapeHtml(task.error)}</div>`;
    }

    const left = [];
    if (task.status === 'success') {
      left.push(`<button class="btn btn-subtle btn-xs" data-act="open-dir" data-id="${task.id}">打开目录</button>`);
      left.push(`<button class="btn btn-subtle btn-xs" data-act="open-md" data-id="${task.id}">打开 MD</button>`);
      left.push(`<button class="btn btn-subtle btn-xs" data-act="copy-md" data-id="${task.id}">复制全文</button>`);
      left.push(`<button class="btn btn-ghost btn-xs" data-act="preview" data-id="${task.id}">预览</button>`);
    } else if (task.status === 'pending') {
      left.push(`<button class="btn btn-primary btn-xs" data-act="run-one" data-id="${task.id}" ${state.isProcessingQueue ? 'disabled' : ''}>开始</button>`);
    } else if (task.status === 'running') {
      left.push(`<button class="btn btn-danger btn-xs" data-act="cancel" data-id="${task.id}">取消</button>`);
    } else {
      left.push(`<button class="btn btn-subtle btn-xs" data-act="retry" data-id="${task.id}" ${state.isProcessingQueue ? 'disabled' : ''}>重试</button>`);
    }

    const right = [];
    if (task.logs) right.push(`<button class="btn btn-ghost btn-xs" data-act="log" data-id="${task.id}">日志</button>`);
    if (task.status !== 'running') right.push(`<button class="btn btn-ghost btn-xs" data-act="remove" data-id="${task.id}">移除</button>`);

    return `
      <div class="task-card ${task.status}" data-id="${task.id}">
        <div class="task-head">
          <div class="task-title-wrap">
            <div class="task-name" title="${escapeHtml(task.pdfPath)}">${escapeHtml(task.name)}</div>
            <div class="task-sub">
              <span>${formatBytes(task.size)}</span>
              <span>· ${modeName(task.mode)}${task.raw ? ' · raw' : ''}</span>
              ${task.outExistsBefore && task.status === 'pending' ? '<span>· 将覆盖旧输出</span>' : ''}
            </div>
          </div>
          <span class="state-badge ${task.status}" data-status-id="${task.id}"><span class="dot"></span><span class="lbl">${statusLabel(task)}</span></span>
        </div>
        ${bodyHtml}
        <div class="task-footer">
          <div class="task-footer-group">${left.join('')}</div>
          <div class="task-footer-group">${right.join('')}</div>
        </div>
      </div>`;
  }

  function updateRunningTimer() {
    if (!state.currentTaskId) return;
    const task = state.tasks.find((t) => t.id === state.currentTaskId);
    if (!task || task.status !== 'running') return;
    const lbl = document.querySelector(`[data-status-id="${task.id}"] .lbl`);
    if (lbl) lbl.textContent = statusLabel(task);
  }

  function openDrawer(taskId, tab) {
    state.drawerTaskId = taskId;
    state.drawerTab = tab || 'preview';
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
    el.tabPreview.classList.toggle('active', state.drawerTab === 'preview');
    el.tabLog.classList.toggle('active', state.drawerTab === 'log');

    if (state.drawerTab === 'log') {
      el.drawerBody.textContent = task.logs || '暂无运行日志';
      el.drawerBody.scrollTop = el.drawerBody.scrollHeight;
    } else {
      if (task.stats && task.stats.preview) {
        el.drawerBody.textContent = task.stats.preview + (task.stats.truncated ? '\n\n…（仅预览前 4000 字，点击「复制」获取全文）' : '');
      } else {
        el.drawerBody.textContent = '转换完成后可在此预览 Markdown 正文';
      }
      el.drawerBody.scrollTop = 0;
    }
  }

  function runSingleTask(task) {
    return new Promise((resolve) => {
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

      clearInterval(state.timerHandle);
      state.timerHandle = setInterval(updateRunningTimer, 1000);

      bridge.startConvert(
        { taskId: task.id, pdfPath: task.pdfPath, mode: task.mode, raw: task.raw, customOutDir: task.customOutDir },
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
      showToast('请先配置 Python 转换环境');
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
      const msg = `转换完成：成功 ${completed} 份${failed ? `，失败 ${failed} 份` : ''}`;
      showToast(msg);
      if (zt && typeof zt.showNotification === 'function') {
        try { zt.showNotification(msg); } catch (_) { /* ignore */ }
      }
    }
  }

  function stopQueue() {
    state.isProcessingQueue = false;
    if (state.currentTaskId && bridge) bridge.cancelTask(state.currentTaskId);
    showToast('已停止转换');
  }

  function pickPdfFiles() {
    if (zt && typeof zt.showOpenDialog === 'function') {
      const picked = zt.showOpenDialog({
        title: '选择 PDF 文件',
        filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
        properties: ['openFile', 'multiSelections'],
      });
      if (Array.isArray(picked) && picked.length > 0) addPdfPaths(picked, false);
      return;
    }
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
      const picked = zt.showOpenDialog({ title, properties: ['openDirectory', 'createDirectory'] });
      if (Array.isArray(picked) && picked[0]) onPicked(picked[0]);
    }
  }

  function pickSingleFile(title, filters, onPicked) {
    if (zt && typeof zt.showOpenDialog === 'function') {
      const picked = zt.showOpenDialog({ title, filters, properties: ['openFile'] });
      if (Array.isArray(picked) && picked[0]) onPicked(picked[0]);
    }
  }

  function copyText(text) {
    if (zt && typeof zt.copyText === 'function') { zt.copyText(text); return true; }
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text); return true; }
    return false;
  }

  function openSettingsModal() {
    const cfg = bridge ? bridge.loadConfig() : {};
    el.inputPythonPath.value = cfg.pythonPath || '';
    el.inputScriptPath.value = cfg.scriptPath || '';
    el.inputOutDirModal.value = state.customOutDir || '';
    el.chkRaw.checked = state.raw;
    el.chkAutoStart.checked = state.autoStartOnDrop;
    refreshEnv(cfg);
    el.settingsModal.classList.remove('hidden');
  }

  function closeSettingsModal() {
    el.settingsModal.classList.add('hidden');
  }

  function setMode(nextMode) {
    state.mode = nextMode;
    state.tasks.forEach((t) => { if (t.status === 'pending') t.mode = state.mode; });
    syncOptionsUI();
    persistCurrentOptions();
    renderTasks();
  }

  // Bindings
  el.dropZone.addEventListener('click', pickPdfFiles);
  el.btnAddMore.addEventListener('click', pickPdfFiles);

  let dragCounter = 0;
  document.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    if (state.tasks.length > 0) el.dragOverlay.classList.remove('hidden');
    else el.dropZone.classList.add('dragover');
  });
  document.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) {
      el.dragOverlay.classList.add('hidden');
      el.dropZone.classList.remove('dragover');
    }
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    el.dragOverlay.classList.add('hidden');
    el.dropZone.classList.remove('dragover');
    const paths = Array.from(e.dataTransfer?.files || []).map((f) => bridge.getDroppedPath(f)).filter(Boolean);
    if (paths.length) addPdfPaths(paths, true);
  });

  [el.modePills, el.modePillsCompact].forEach((group) => {
    group.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn[data-mode]');
      if (btn) setMode(btn.dataset.mode);
    });
  });

  el.btnPickOutDir.addEventListener('click', () => {
    pickDirectory('选择 Markdown 输出目录', (dir) => {
      state.customOutDir = dir;
      syncOptionsUI();
      persistCurrentOptions();
    });
  });
  el.btnResetOutDir.addEventListener('click', () => {
    state.customOutDir = '';
    syncOptionsUI();
    persistCurrentOptions();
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

  el.taskList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const { act, id } = btn.dataset;
    const task = state.tasks.find((t) => t.id === id);
    if (!task) return;

    if (act === 'run-one') startQueue(task.id);
    else if (act === 'cancel') bridge.cancelTask(task.id);
    else if (act === 'retry') { task.status = 'pending'; task.error = ''; renderTasks(); startQueue(task.id); }
    else if (act === 'remove') {
      state.tasks = state.tasks.filter((t) => t.id !== id);
      if (state.drawerTaskId === id) { el.inspectorDrawer.classList.add('hidden'); state.drawerTaskId = null; }
      renderTasks();
    } else if (act === 'open-dir') bridge.revealInFolder(task.outMdPath || task.outDir);
    else if (act === 'open-md') bridge.openPath(task.outMdPath);
    else if (act === 'copy-md') {
      const res = bridge.readMarkdown(task.outMdPath);
      if (res.ok) { copyText(res.content); showToast('已复制完整 Markdown'); }
      else showToast(`读取失败：${res.error}`);
    } else if (act === 'preview') openDrawer(task.id, 'preview');
    else if (act === 'log') openDrawer(task.id, 'log');
  });

  el.tabPreview.addEventListener('click', () => { state.drawerTab = 'preview'; renderDrawer(); });
  el.tabLog.addEventListener('click', () => { state.drawerTab = 'log'; renderDrawer(); });
  el.btnCloseDrawer.addEventListener('click', () => { el.inspectorDrawer.classList.add('hidden'); state.drawerTaskId = null; });
  el.btnCopyDrawer.addEventListener('click', () => {
    const task = state.tasks.find((t) => t.id === state.drawerTaskId);
    if (!task) return;
    if (state.drawerTab === 'preview' && task.outMdPath) {
      const res = bridge.readMarkdown(task.outMdPath);
      if (res.ok) { copyText(res.content); showToast('已复制完整 Markdown'); return; }
    }
    copyText(el.drawerBody.textContent || '');
    showToast('已复制');
  });

  // Settings modal
  el.btnSettings.addEventListener('click', openSettingsModal);
  el.envBadge.addEventListener('click', openSettingsModal);
  el.btnCloseSettings.addEventListener('click', closeSettingsModal);
  el.btnCancelSettings.addEventListener('click', closeSettingsModal);
  el.settingsModal.addEventListener('click', (e) => { if (e.target === el.settingsModal) closeSettingsModal(); });

  el.btnBrowseOutDirModal.addEventListener('click', () => {
    pickDirectory('选择输出目录', (d) => { el.inputOutDirModal.value = d; });
  });
  el.btnResetOutDirModal.addEventListener('click', () => { el.inputOutDirModal.value = ''; });
  el.btnAutoDetect.addEventListener('click', () => {
    const res = bridge.autoDetectPython();
    if (res.best) {
      el.inputPythonPath.value = res.best.pythonPath;
      refreshEnv({ pythonPath: res.best.pythonPath, scriptPath: el.inputScriptPath.value.trim() });
      showToast('已自动探测到可用 Python 环境');
    } else {
      showToast('未探测到 Python 环境，请手动选择');
    }
  });
  el.btnCopyInstallCmd.addEventListener('click', () => {
    copyText(el.installCmdText.textContent || '');
    showToast('已复制安装命令');
  });
  el.btnBrowsePython.addEventListener('click', () => {
    const info = bridge ? bridge.getPlatformInfo() : { platform: 'win32' };
    const filters = info.platform === 'win32' ? [{ name: '可执行文件', extensions: ['exe'] }] : [{ name: '所有文件', extensions: ['*'] }];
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
    refreshEnv({ pythonPath: el.inputPythonPath.value.trim(), scriptPath: el.inputScriptPath.value.trim() });
  });
  el.btnSaveSettings.addEventListener('click', () => {
    state.raw = el.chkRaw.checked;
    state.autoStartOnDrop = el.chkAutoStart.checked;
    state.customOutDir = el.inputOutDirModal.value.trim();
    state.tasks.forEach((t) => { if (t.status === 'pending') t.raw = state.raw; });
    const next = bridge.saveConfig({
      pythonPath: el.inputPythonPath.value.trim(),
      scriptPath: el.inputScriptPath.value.trim(),
      raw: state.raw,
      autoStartOnDrop: state.autoStartOnDrop,
      customOutDir: state.customOutDir,
    });
    state.config = next;
    syncOptionsUI();
    refreshEnv(next);
    renderTasks();
    closeSettingsModal();
    showToast('设置已保存');
  });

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
          try { zt.setExpendHeight(600); } catch (_) { /* ignore */ }
        }
        if (action && action.type === 'files' && Array.isArray(action.payload)) {
          const pdfPaths = action.payload
            .filter((item) => item && item.isFile && typeof item.path === 'string' && /\.pdf$/i.test(item.path))
            .map((item) => item.path);
          if (pdfPaths.length > 0) addPdfPaths(pdfPaths, true);
        }
      });
    }

    if (zt && typeof zt.onPluginOut === 'function') {
      zt.onPluginOut((processExit) => {
        if (processExit && bridge) bridge.cancelAllTasks();
      });
    }
  }

  init();
})();
