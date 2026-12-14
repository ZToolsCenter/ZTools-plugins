(() => {
  'use strict';

  const STORAGE_KEY = 'ncm_to_mp3_settings_v1';
  const ztools = window.ztools || null;
  const bridge = window.ncmBridge || null;

  const defaultSettings = {
    outputDir: '',
    formatMode: 'original', // 'original' | 'mp3-320' | 'mp3-192'
    conflictMode: 'overwrite', // 'overwrite' | 'rename' | 'skip'
    recursive: true,
    removeSource: false,
    fetchCover: false,
    autoStart: true,
  };

  const state = {
    settings: loadSettings(),
    items: [],
    filter: 'all',
    searchQuery: '',
    converting: false,
    cancelRequested: false,
    activeFfmpegTask: null,
    lastOutputDir: '',
    nextId: 1,
  };

  const els = {
    btnAddFiles: document.getElementById('btnAddFiles'),
    btnAddFolder: document.getElementById('btnAddFolder'),
    btnClearList: document.getElementById('btnClearList'),
    outputDirDisplay: document.getElementById('outputDirDisplay'),
    btnPickOutputDir: document.getElementById('btnPickOutputDir'),
    btnResetOutputDir: document.getElementById('btnResetOutputDir'),
    selectFormatMode: document.getElementById('selectFormatMode'),
    selectConflictMode: document.getElementById('selectConflictMode'),
    chkRecursive: document.getElementById('chkRecursive'),
    chkRemoveSource: document.getElementById('chkRemoveSource'),
    chkFetchCover: document.getElementById('chkFetchCover'),
    chkAutoStart: document.getElementById('chkAutoStart'),
    emptyState: document.getElementById('emptyState'),
    queueContainer: document.getElementById('queueContainer'),
    queueHeaderLabel: document.getElementById('queueHeaderLabel'),
    queueList: document.getElementById('queueList'),
    filterPills: Array.from(document.querySelectorAll('.filter-pill')),
    statusSummary: document.getElementById('statusSummary'),
    overallProgressBar: document.getElementById('overallProgressBar'),
    btnOpenOutputDir: document.getElementById('btnOpenOutputDir'),
    btnStartConvert: document.getElementById('btnStartConvert'),
    dropOverlay: document.getElementById('dropOverlay'),
  };

  function loadSettings() {
    try {
      let raw = null;
      if (ztools && ztools.dbStorage) {
        raw = ztools.dbStorage.getItem(STORAGE_KEY);
      } else {
        const text = window.localStorage.getItem(STORAGE_KEY);
        raw = text ? JSON.parse(text) : null;
      }
      if (raw && typeof raw === 'object') {
        return { ...defaultSettings, ...raw };
      }
    } catch (_) {
      // ignore corrupted storage
    }
    return { ...defaultSettings };
  }

  function saveSettings() {
    try {
      if (ztools && ztools.dbStorage) {
        ztools.dbStorage.setItem(STORAGE_KEY, state.settings);
      } else {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings));
      }
    } catch (_) {
      // ignore storage errors
    }
  }

  function notify(message, type = 'info') {
    if (ztools && typeof ztools.showToast === 'function') {
      try {
        ztools.showToast(message, { type });
        return;
      } catch (_) {
        // fallback below
      }
    }
    els.statusSummary.textContent = message;
  }

  function applyTheme(themeInfo) {
    let isDark = false;
    if (themeInfo && typeof themeInfo.isDark === 'boolean') {
      isDark = themeInfo.isDark;
    } else if (ztools && typeof ztools.isDarkColors === 'function') {
      isDark = ztools.isDarkColors();
    } else if (window.matchMedia) {
      isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  }

  function syncSettingsUI() {
    const s = state.settings;
    els.outputDirDisplay.textContent = s.outputDir || '与源文件同目录';
    els.outputDirDisplay.title = s.outputDir || '默认输出到源文件所在目录';
    els.btnResetOutputDir.classList.toggle('hidden', !s.outputDir);
    els.selectFormatMode.value = s.formatMode;
    els.selectConflictMode.value = s.conflictMode;
    els.chkRecursive.checked = Boolean(s.recursive);
    els.chkRemoveSource.checked = Boolean(s.removeSource);
    els.chkFetchCover.checked = Boolean(s.fetchCover);
    els.chkAutoStart.checked = Boolean(s.autoStart);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx += 1;
    }
    return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  function formatDuration(ms) {
    if (!ms || ms <= 0) return '';
    const totalSec = Math.round(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${String(sec).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Add file/folder paths into the conversion queue and inspect headers asynchronously.
   */
  async function enqueuePaths(rawPaths, { autoStart = false } = {}) {
    if (!bridge) {
      notify('未检测到 preload 桥接，请在 ZTools 客户端中运行本插件', 'error');
      return 0;
    }

    const discovered = bridge.collectFiles(rawPaths, {
      recursive: state.settings.recursive,
    });

    if (discovered.length === 0) {
      notify('未找到可转换的 .ncm 文件', 'warning');
      return 0;
    }

    const existingPaths = new Set(state.items.map((item) => item.filePath));
    const added = [];

    for (const entry of discovered) {
      if (existingPaths.has(entry.filePath)) continue;
      existingPaths.add(entry.filePath);
      const item = {
        id: state.nextId++,
        filePath: entry.filePath,
        baseDir: entry.baseDir,
        fileName: entry.fileName,
        size: entry.size,
        status: 'pending', // 'pending' | 'converting' | 'done' | 'skipped' | 'error'
        progress: 0,
        stageText: '',
        sourceFormat: '',
        outputFormat: '',
        outputPath: '',
        metadata: null,
        coverDataUrl: null,
        error: '',
        warning: '',
      };
      state.items.push(item);
      added.push(item);
    }

    if (added.length === 0) {
      notify('所选 .ncm 文件已在列表中');
      return 0;
    }

    render();
    inspectBatchAsync(added);

    if (autoStart && !state.converting) {
      await startConversion();
    }

    return added.length;
  }

  /**
   * Non-blocking header inspection so cover/title/format appear quickly in the queue.
   */
  function inspectBatchAsync(items) {
    let idx = 0;
    function step() {
      const batchEnd = Math.min(idx + 5, items.length);
      let changed = false;
      for (; idx < batchEnd; idx++) {
        const item = items[idx];
        if (!state.items.includes(item) || item.status !== 'pending') continue;
        try {
          const info = bridge.inspectFile(item.filePath);
          item.sourceFormat = info.format;
          item.metadata = info.metadata;
          item.coverDataUrl = info.coverDataUrl;
          if (info.warnings && info.warnings.length > 0 && !item.warning) {
            item.warning = info.warnings[0];
          }
          changed = true;
        } catch (err) {
          item.status = 'error';
          item.error = err.message || 'NCM 文件头解析失败';
          changed = true;
        }
      }
      if (changed) {
        render();
      }
      if (idx < items.length) {
        window.setTimeout(step, 16);
      }
    }
    window.setTimeout(step, 0);
  }

  /**
   * Transcode a decrypted FLAC file to MP3 using ZTools built-in FFmpeg API.
   */
  async function transcodeFlacToMp3(flacPath, item, bitrate) {
    if (!ztools || typeof ztools.runFFmpeg !== 'function') {
      throw new Error('当前 ZTools 版本不支持 runFFmpeg，已保留无损 FLAC 文件');
    }

    const parsed = bridge.parsePath(flacPath);
    const targetInfo = bridge.resolveOutputPath(
      item.filePath,
      'mp3',
      {
        outputDir: state.settings.outputDir,
        baseDir: item.baseDir,
        preserveStructure: true,
        conflictMode: state.settings.conflictMode,
      }
    );

    if (targetInfo.skipped) {
      bridge.deleteFile(flacPath);
      return { outputPath: targetInfo.outputPath, skipped: true };
    }

    const tempMp3Path = bridge.joinPath(
      parsed.dir,
      `${parsed.name}.ztools_tmp_${Date.now()}.mp3`
    );
    const args = [
      '-i', flacPath,
      '-map', '0:a',
      '-map', '0:v?',
      '-c:a', 'libmp3lame',
      '-b:a', bitrate,
      '-c:v', 'copy',
      '-id3v2_version', '3',
      '-map_metadata', '0',
      '-y',
      tempMp3Path,
    ];

    item.stageText = '转码 MP3...';
    renderItem(item);

    const task = ztools.runFFmpeg(args, {
      onProgress: (prog) => {
        if (prog && typeof prog.percent === 'number' && Number.isFinite(prog.percent)) {
          item.progress = Math.min(99, 50 + Math.round(prog.percent * 0.49));
          renderItem(item);
        }
      },
    });
    state.activeFfmpegTask = task;

    try {
      await task;
      bridge.renameFile(tempMp3Path, targetInfo.outputPath);
      bridge.deleteFile(flacPath);
      return { outputPath: targetInfo.outputPath, skipped: false };
    } catch (err) {
      bridge.deleteFile(tempMp3Path);
      throw err;
    } finally {
      state.activeFfmpegTask = null;
    }
  }

  async function removeSourceFile(filePath) {
    if (ztools && typeof ztools.shellTrashItem === 'function') {
      try {
        await ztools.shellTrashItem(filePath);
        return;
      } catch (_) {
        // fallback to fs unlink only if trash fails
      }
    }
    bridge.deleteFile(filePath);
  }

  async function convertSingleItem(item) {
    item.status = 'converting';
    item.progress = 5;
    item.error = '';
    item.warning = '';
    item.stageText = '解密中...';
    render();

    const wantMp3Transcode =
      state.settings.formatMode === 'mp3-320' || state.settings.formatMode === 'mp3-192';
    const mp3Bitrate = state.settings.formatMode === 'mp3-192' ? '192k' : '320k';

    try {
      if (wantMp3Transcode && state.settings.conflictMode === 'skip') {
        const precheck = bridge.resolveOutputPath(item.filePath, 'mp3', {
          outputDir: state.settings.outputDir,
          baseDir: item.baseDir,
          preserveStructure: true,
          conflictMode: 'skip',
        });
        if (precheck.skipped) {
          item.status = 'skipped';
          item.outputPath = precheck.outputPath;
          item.outputFormat = 'mp3';
          item.progress = 100;
          item.stageText = '';
          item.warning = '目标 MP3 已存在，已跳过';
          render();
          return;
        }
      }

      const result = await bridge.convertFile(item.filePath, {
        outputDir: state.settings.outputDir,
        baseDir: item.baseDir,
        preserveStructure: true,
        conflictMode: state.settings.conflictMode,
        fixMetadata: true,
        fetchMissingCover: state.settings.fetchCover,
        onProgress: (pct) => {
          item.progress = wantMp3Transcode && item.sourceFormat === 'flac'
            ? Math.round(pct * 0.5)
            : pct;
          renderItem(item);
        },
      });

      item.sourceFormat = result.format;
      item.metadata = result.metadata || item.metadata;
      item.coverDataUrl = result.coverDataUrl || item.coverDataUrl;

      if (result.skipped) {
        item.status = 'skipped';
        item.outputFormat = result.format;
        item.outputPath = result.outputPath;
        item.progress = 100;
        item.stageText = '';
        item.warning = '目标文件已存在，已跳过';
        render();
        return;
      }

      let finalOutputPath = result.outputPath;
      let finalFormat = result.format;

      if (wantMp3Transcode && result.format === 'flac') {
        try {
          const transcoded = await transcodeFlacToMp3(result.outputPath, item, mp3Bitrate);
          finalOutputPath = transcoded.outputPath;
          finalFormat = 'mp3';
          if (transcoded.skipped) {
            item.status = 'skipped';
            item.outputPath = finalOutputPath;
            item.outputFormat = 'mp3';
            item.warning = '目标 MP3 已存在，已跳过';
            render();
            return;
          }
        } catch (ffmpegErr) {
          // Keep the lossless FLAC so the user does not lose decrypted output
          item.warning = `FLAC 转 MP3 失败，已保留原 FLAC（${ffmpegErr.message || 'FFmpeg 不可用'}）`;
        }
      }

      if (result.warnings && result.warnings.length > 0 && !item.warning) {
        item.warning = result.warnings.join('；');
      }

      item.outputPath = finalOutputPath;
      item.outputFormat = finalFormat;
      item.progress = 100;
      item.status = 'done';
      item.stageText = '';

      const parsedOut = bridge.parsePath(finalOutputPath);
      state.lastOutputDir = parsedOut.dir;

      if (state.settings.removeSource) {
        try {
          await removeSourceFile(item.filePath);
        } catch (delErr) {
          item.warning = `已转换，但移除源文件失败: ${delErr.message}`;
        }
      }
    } catch (err) {
      item.status = 'error';
      item.stageText = '';
      item.error = err.message || '转换失败';
    }

    render();
  }

  async function startConversion() {
    if (state.converting) {
      state.cancelRequested = true;
      if (state.activeFfmpegTask && typeof state.activeFfmpegTask.kill === 'function') {
        try {
          state.activeFfmpegTask.kill();
        } catch (_) {
          // ignore
        }
      }
      notify('正在停止转换...');
      return;
    }

    const targets = state.items.filter((i) => i.status === 'pending' || i.status === 'error');
    if (targets.length === 0) {
      notify('没有待转换的文件');
      return;
    }

    state.converting = true;
    state.cancelRequested = false;
    render();

    let doneCount = 0;
    let errorCount = 0;

    for (const item of targets) {
      if (state.cancelRequested) break;
      await convertSingleItem(item);
      if (item.status === 'done') doneCount += 1;
      else if (item.status === 'error') errorCount += 1;
      // Yield a frame so UI stays responsive on large batches
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }

    state.converting = false;
    const wasCancelled = state.cancelRequested;
    state.cancelRequested = false;
    render();

    if (wasCancelled) {
      notify(`已停止转换，已完成 ${doneCount} 首`);
    } else if (errorCount === 0 && doneCount > 0) {
      const msg = `全部转换完成，共成功 ${doneCount} 首`;
      notify(msg, 'success');
      if (ztools && typeof ztools.showNotification === 'function' && doneCount >= 3) {
        ztools.showNotification(msg);
      }
    } else if (doneCount > 0 || errorCount > 0) {
      notify(`转换结束：成功 ${doneCount} 首，失败 ${errorCount} 首`, errorCount > 0 ? 'warning' : 'success');
    }
  }

  function getFilteredItems() {
    const query = state.searchQuery.trim().toLowerCase();
    return state.items.filter((item) => {
      if (state.filter !== 'all') {
        if (state.filter === 'done' && item.status !== 'done' && item.status !== 'skipped') {
          return false;
        }
        if (state.filter === 'pending' && item.status !== 'pending' && item.status !== 'converting') {
          return false;
        }
        if (state.filter === 'error' && item.status !== 'error') {
          return false;
        }
      }
      if (!query) return true;
      const hay = [
        item.fileName,
        item.metadata && item.metadata.name,
        item.metadata && item.metadata.artist,
        item.metadata && item.metadata.album,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(query);
    });
  }

  function buildItemHtml(item) {
    const title = (item.metadata && item.metadata.name) || item.fileName.replace(/\.ncm$/i, '');
    const metaParts = [];
    if (item.metadata && item.metadata.artist) metaParts.push(item.metadata.artist);
    if (item.metadata && item.metadata.album) metaParts.push(`《${item.metadata.album}》`);
    const dur = item.metadata && formatDuration(item.metadata.duration);
    if (dur) metaParts.push(dur);
    metaParts.push(formatBytes(item.size));
    const metaLine = metaParts.join(' · ') || item.fileName;

    const fmt = item.outputFormat || item.sourceFormat;
    const fmtBadge = fmt
      ? `<span class="format-badge ${escapeHtml(fmt)}">${escapeHtml(fmt)}</span>`
      : '';

    const coverHtml = item.coverDataUrl
      ? `<img src="${item.coverDataUrl}" alt="" />`
      : `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8">
          <path d="M9 18V5l12-2v13"></path>
          <circle cx="6" cy="18" r="3"></circle>
          <circle cx="18" cy="16" r="3"></circle>
        </svg>`;

    const statusLabelMap = {
      pending: '待转换',
      converting: `${item.stageText || '转换中'} ${item.progress}%`,
      done: '已完成',
      skipped: '已跳过',
      error: '失败',
    };

    const progressHtml =
      item.status === 'converting'
        ? `<div class="item-progress-row">
             <div class="item-progress-track">
               <div class="item-progress-fill" style="width:${item.progress}%"></div>
             </div>
           </div>`
        : '';

    const noteHtml = item.error
      ? `<div class="item-note" title="${escapeHtml(item.error)}">${escapeHtml(item.error)}</div>`
      : item.warning
        ? `<div class="item-note warn" title="${escapeHtml(item.warning)}">${escapeHtml(item.warning)}</div>`
        : '';

    let actionBtns = '';
    if (item.status === 'done' || item.status === 'skipped') {
      actionBtns = `
        <button class="btn-icon" data-action="reveal" data-id="${item.id}" title="在文件管理器中显示">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
          </svg>
        </button>
        <button class="btn-icon" data-action="open" data-id="${item.id}" title="用默认播放器打开">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2">
            <polygon points="5 3 19 12 5 21 5 3"></polygon>
          </svg>
        </button>`;
    } else if (item.status === 'error') {
      actionBtns = `
        <button class="btn-icon" data-action="retry" data-id="${item.id}" title="重试转换" ${state.converting ? 'disabled' : ''}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="23 4 23 10 17 10"></polyline>
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
          </svg>
        </button>`;
    }

    if (item.status !== 'converting') {
      actionBtns += `
        <button class="btn-icon" data-action="remove" data-id="${item.id}" title="从列表移除" ${state.converting ? 'disabled' : ''}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>`;
    }

    return `
      <div class="cover-thumb">${coverHtml}</div>
      <div class="item-main">
        <div class="item-title-row">
          <span class="item-title" title="${escapeHtml(item.filePath)}">${escapeHtml(title)}</span>
          ${fmtBadge}
        </div>
        <div class="item-meta" title="${escapeHtml(item.outputPath || item.filePath)}">${escapeHtml(metaLine)}</div>
        ${progressHtml}
        ${noteHtml}
      </div>
      <div class="item-right">
        <span class="status-badge ${item.status}">${escapeHtml(statusLabelMap[item.status])}</span>
        ${actionBtns}
      </div>
    `;
  }

  function renderItem(item) {
    const el = els.queueList.querySelector(`li[data-id="${item.id}"]`);
    if (el) {
      el.className = `queue-item status-${item.status}`;
      el.innerHTML = buildItemHtml(item);
    }
  }

  function render() {
    const total = state.items.length;
    const pending = state.items.filter((i) => i.status === 'pending').length;
    const convertingCount = state.items.filter((i) => i.status === 'converting').length;
    const done = state.items.filter((i) => i.status === 'done' || i.status === 'skipped').length;
    const failed = state.items.filter((i) => i.status === 'error').length;

    els.emptyState.classList.toggle('hidden', total > 0);
    els.queueContainer.classList.toggle('hidden', total === 0);

    els.btnClearList.disabled = total === 0 || state.converting;
    els.btnAddFiles.disabled = state.converting;
    els.btnAddFolder.disabled = state.converting;

    const filtered = getFilteredItems();
    els.queueHeaderLabel.textContent = state.searchQuery
      ? `匹配 ${filtered.length} / ${total} 首`
      : `共 ${total} 首`;

    els.queueList.innerHTML = '';
    const fragment = document.createDocumentFragment();
    for (const item of filtered) {
      const li = document.createElement('li');
      li.className = `queue-item status-${item.status}`;
      li.dataset.id = String(item.id);
      li.innerHTML = buildItemHtml(item);
      fragment.appendChild(li);
    }
    els.queueList.appendChild(fragment);

    // Update footer summary and progress bar
    if (total === 0) {
      els.statusSummary.textContent = '尚未添加文件';
      els.overallProgressBar.style.width = '0%';
    } else {
      const finished = done + failed;
      const pct = Math.round((finished / total) * 100);
      els.overallProgressBar.style.width = `${pct}%`;
      const parts = [`共 ${total} 首`];
      if (convertingCount > 0) parts.push(`转换中 ${convertingCount}`);
      if (pending > 0) parts.push(`待转换 ${pending}`);
      if (done > 0) parts.push(`已完成 ${done}`);
      if (failed > 0) parts.push(`失败 ${failed}`);
      els.statusSummary.textContent = parts.join(' · ');
    }

    const hasConvertible = pending > 0 || failed > 0;
    els.btnStartConvert.disabled = !state.converting && !hasConvertible;
    els.btnStartConvert.textContent = state.converting
      ? '停止转换'
      : failed > 0 && pending === 0
        ? `重试失败 (${failed})`
        : pending > 0
          ? `开始转换 (${pending})`
          : '全部已完成';

    const targetDir = state.settings.outputDir || state.lastOutputDir;
    els.btnOpenOutputDir.classList.toggle('hidden', !targetDir || done === 0);
  }

  // Event Handlers
  els.btnAddFiles.addEventListener('click', async () => {
    if (!ztools || typeof ztools.showOpenDialog !== 'function') {
      notify('请在 ZTools 客户端中使用文件选择对话框');
      return;
    }
    const paths = ztools.showOpenDialog({
      title: '选择网易云音乐 .ncm 文件',
      filters: [{ name: '网易云音乐加密文件', extensions: ['ncm'] }],
      properties: ['openFile', 'multiSelections'],
    });
    if (Array.isArray(paths) && paths.length > 0) {
      await enqueuePaths(paths);
    }
  });

  els.btnAddFolder.addEventListener('click', async () => {
    if (!ztools || typeof ztools.showOpenDialog !== 'function') {
      notify('请在 ZTools 客户端中使用文件夹选择对话框');
      return;
    }
    const paths = ztools.showOpenDialog({
      title: '选择包含 .ncm 文件的文件夹',
      properties: ['openDirectory', 'multiSelections'],
    });
    if (Array.isArray(paths) && paths.length > 0) {
      await enqueuePaths(paths);
    }
  });

  els.btnClearList.addEventListener('click', () => {
    if (state.converting) return;
    state.items = [];
    state.lastOutputDir = '';
    render();
  });

  els.btnPickOutputDir.addEventListener('click', () => {
    if (!ztools || typeof ztools.showOpenDialog !== 'function') return;
    const dirs = ztools.showOpenDialog({
      title: '选择转换输出目录',
      defaultPath: state.settings.outputDir || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (Array.isArray(dirs) && dirs[0]) {
      state.settings.outputDir = dirs[0];
      saveSettings();
      syncSettingsUI();
      render();
    }
  });

  els.btnResetOutputDir.addEventListener('click', () => {
    state.settings.outputDir = '';
    saveSettings();
    syncSettingsUI();
    render();
  });

  els.selectFormatMode.addEventListener('change', (e) => {
    state.settings.formatMode = e.target.value;
    saveSettings();
  });

  els.selectConflictMode.addEventListener('change', (e) => {
    state.settings.conflictMode = e.target.value;
    saveSettings();
  });

  els.chkRecursive.addEventListener('change', (e) => {
    state.settings.recursive = e.target.checked;
    saveSettings();
  });

  els.chkRemoveSource.addEventListener('change', (e) => {
    state.settings.removeSource = e.target.checked;
    saveSettings();
  });

  els.chkFetchCover.addEventListener('change', (e) => {
    state.settings.fetchCover = e.target.checked;
    saveSettings();
  });

  els.chkAutoStart.addEventListener('change', (e) => {
    state.settings.autoStart = e.target.checked;
    saveSettings();
  });

  els.filterPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      state.filter = pill.dataset.filter || 'all';
      els.filterPills.forEach((p) => p.classList.toggle('active', p === pill));
      render();
    });
  });

  els.queueList.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const action = btn.dataset.action;
    const item = state.items.find((x) => x.id === id);
    if (!item) return;

    if (action === 'remove' && !state.converting) {
      state.items = state.items.filter((x) => x.id !== id);
      render();
    } else if (action === 'reveal' && item.outputPath && ztools) {
      ztools.shellShowItemInFolder(item.outputPath);
    } else if (action === 'open' && item.outputPath && ztools) {
      ztools.shellOpenPath(item.outputPath);
    } else if (action === 'retry' && !state.converting) {
      state.converting = true;
      await convertSingleItem(item);
      state.converting = false;
      render();
    }
  });

  els.btnStartConvert.addEventListener('click', () => {
    startConversion();
  });

  els.btnOpenOutputDir.addEventListener('click', () => {
    const dir = state.settings.outputDir || state.lastOutputDir;
    if (dir && ztools && typeof ztools.shellOpenPath === 'function') {
      ztools.shellOpenPath(dir);
    }
  });

  // Drag and Drop across the whole window using ztools.getPathForFile
  let dragDepth = 0;

  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    els.dropOverlay.classList.remove('hidden');
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
  });

  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      els.dropOverlay.classList.add('hidden');
    }
  });

  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.dropOverlay.classList.add('hidden');

    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    const paths = [];
    for (const file of files) {
      let localPath = '';
      if (ztools && typeof ztools.getPathForFile === 'function') {
        try {
          localPath = ztools.getPathForFile(file);
        } catch (_) {
          // fallback below
        }
      }
      if (!localPath && typeof file.path === 'string') {
        localPath = file.path;
      }
      if (localPath) {
        paths.push(localPath);
      }
    }

    if (paths.length > 0) {
      await enqueuePaths(paths, { autoStart: state.settings.autoStart });
    }
  });

  // ZTools lifecycle hooks
  function initZTools() {
    if (!ztools) {
      applyTheme(null);
      return;
    }

    try {
      applyTheme(typeof ztools.getThemeInfo === 'function' ? ztools.getThemeInfo() : null);
      if (typeof ztools.onThemeChange === 'function') {
        ztools.onThemeChange((themeInfo) => applyTheme(themeInfo));
      }
    } catch (_) {
      applyTheme(null);
    }

    if (typeof ztools.onPluginEnter === 'function') {
      ztools.onPluginEnter(async (action) => {
        if (typeof ztools.setSubInput === 'function') {
          ztools.setSubInput(
            ({ text }) => {
              state.searchQuery = text || '';
              render();
            },
            '搜索队列中的歌曲 / 歌手 / 专辑',
            false
          );
        }

        if (action && action.type === 'files' && Array.isArray(action.payload)) {
          const paths = action.payload
            .map((entry) => (typeof entry === 'string' ? entry : entry && entry.path))
            .filter(Boolean);
          if (paths.length > 0) {
            await enqueuePaths(paths, { autoStart: state.settings.autoStart });
          }
        }
      });
    }
  }

  syncSettingsUI();
  render();
  initZTools();
})();
