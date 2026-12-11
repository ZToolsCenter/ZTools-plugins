const addBtn = document.getElementById('addBtn');
const autoBtn = document.getElementById('autoBtn');
const mergeBtn = document.getElementById('mergeBtn');
const formatSelect = document.getElementById('formatSelect');
const helpBtn = document.getElementById('helpBtn');
const fileInput = document.getElementById('fileInput');
const dropZone = document.getElementById('dropZone');
const fileBody = document.getElementById('fileBody');
const emptyState = document.getElementById('emptyState');
const statusEl = document.getElementById('status');
const summaryEl = document.getElementById('summary');

const viewerModal = document.getElementById('viewerModal');
const viewerTitle = document.getElementById('viewerTitle');
const viewerMeta = document.getElementById('viewerMeta');
const viewerClose = document.getElementById('viewerClose');
const hexContent = document.getElementById('hexContent');
const searchInput = document.getElementById('searchInput');
const searchBtn = document.getElementById('searchBtn');
const searchResult = document.getElementById('searchResult');

const helpModal = document.getElementById('helpModal');
const helpClose = document.getElementById('helpClose');

let entries = [];
let currentViewerId = null;
let viewerStart = 0;

function setStatus(text) {
  statusEl.textContent = text;
}

function notify(text) {
  setStatus(text);
  if (window.ztools && window.ztools.showToast) {
    window.ztools.showToast(text);
  }
}

function toFilePath(file) {
  if (!file) return null;
  if (typeof file === 'string') return file;
  if (window.ztools && window.ztools.getPathForFile) {
    try {
      const realPath = window.ztools.getPathForFile(file);
      if (realPath) return realPath;
    } catch (error) {
      // 回退到 File.path
    }
  }
  return file.path || file.filePath || null;
}

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  return (value / 1024 / 1024).toFixed(2) + ' MB';
}

function formatAddr(value) {
  return '0x' + (value >>> 0).toString(16).padStart(8, '0').toUpperCase();
}

function render() {
  fileBody.innerHTML = '';

  for (const entry of entries) {
    const row = document.createElement('tr');
    row.dataset.id = entry.id;

    const nameCell = document.createElement('td');
    const nameBox = document.createElement('div');
    nameBox.className = 'file-name';

    const badge = document.createElement('span');
    badge.className = 'ext-badge';
    badge.textContent = entry.ext.slice(1).toUpperCase();

    const name = document.createElement('strong');
    name.textContent = entry.name;

    const path = document.createElement('small');
    path.textContent = entry.path;

    nameBox.appendChild(badge);
    nameBox.appendChild(name);
    nameBox.appendChild(path);
    nameCell.appendChild(nameBox);
    row.appendChild(nameCell);

    const sizeCell = document.createElement('td');
    sizeCell.textContent = formatSize(entry.size);
    row.appendChild(sizeCell);

    const addrCell = document.createElement('td');
    const addrInput = document.createElement('input');
    addrInput.className = 'addr-input';
    addrInput.value = entry.addr;
    addrInput.title = '支持 0x 十六进制、十进制和 + - * / () 表达式';
    addrInput.addEventListener('change', function () {
      try {
        const value = window.binMerger.parseAddress(addrInput.value);
        entry.addr = formatAddr(value);
        addrInput.value = entry.addr;
        setStatus('已更新 ' + entry.name + ' 地址为 ' + entry.addr);
      } catch (error) {
        addrInput.value = entry.addr;
        notify('地址无效：' + error.message);
      }
    });
    addrCell.appendChild(addrInput);
    row.appendChild(addrCell);

    const opsCell = document.createElement('td');
    const viewBtn = document.createElement('button');
    viewBtn.className = 'mini';
    viewBtn.textContent = '查看';
    viewBtn.addEventListener('click', function () {
      openViewer(entry.id, entry.name);
    });

    const removeBtn = document.createElement('button');
    removeBtn.className = 'mini danger';
    removeBtn.textContent = '删除';
    removeBtn.addEventListener('click', function () {
      window.binMerger.removeFile(entry.id);
      entries = entries.filter(function (item) {
        return item.id !== entry.id;
      });
      render();
      setStatus('已删除 ' + entry.name);
    });

    opsCell.appendChild(viewBtn);
    opsCell.appendChild(document.createTextNode(' '));
    opsCell.appendChild(removeBtn);
    row.appendChild(opsCell);

    fileBody.appendChild(row);
  }

  emptyState.style.display = entries.length ? 'none' : 'flex';
  const total = entries.reduce(function (sum, entry) {
    return sum + entry.size;
  }, 0);
  summaryEl.textContent = entries.length + ' 个文件 · ' + formatSize(total);
}

function addPaths(paths) {
  if (!window.binMerger) {
    notify('插件环境未就绪：缺少 binMerger preload 接口');
    return;
  }

  const list = (paths || []).filter(Boolean);
  if (!list.length) return;

  const results = window.binMerger.addFiles(list);
  let added = 0;
  let skipped = 0;
  let failed = 0;

  for (const result of results) {
    if (result.error) {
      failed += 1;
      setStatus(result.error);
      continue;
    }
    const exists = entries.some(function (entry) {
      return entry.path === result.path;
    });
    if (exists) {
      window.binMerger.removeFile(result.id);
      skipped += 1;
      continue;
    }
    entries.push({
      id: result.id,
      name: result.name,
      path: result.path,
      ext: result.ext,
      size: result.size,
      addr: formatAddr(result.suggestedAddr)
    });
    added += 1;
  }

  render();
  let message = '已添加 ' + added + ' 个文件';
  if (skipped) message += '，跳过 ' + skipped + ' 个重复文件';
  if (failed) message += '，' + failed + ' 个文件读取失败';
  setStatus(message);
}

function applyAutoLayout() {
  if (!entries.length) {
    notify('请先添加文件');
    return;
  }

  let current = 0x08000000;
  for (const entry of entries) {
    const info = window.binMerger.getFileInfo(entry.id);
    entry.addr = formatAddr(current);
    current += info.size + 0x10;
  }
  render();
  notify('已从 0x08000000 开始自动布局');
}

function replaceExtension(filePath, extension) {
  if (!filePath) return null;
  const dot = filePath.lastIndexOf('.');
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (dot < 0 || dot < slash) return filePath + '.' + extension;
  return filePath.slice(0, dot + 1) + extension;
}

function pickSavePath(title, defaultPath, name, extension) {
  const dialogResult = window.ztools.showSaveDialog({
    title: title,
    defaultPath: defaultPath,
    filters: [{ name: name, extensions: [extension] }]
  });
  return typeof dialogResult === 'string'
    ? dialogResult
    : (dialogResult && !dialogResult.canceled ? dialogResult.filePath : null);
}

async function mergeAndSave() {
  if (!entries.length) {
    notify('请先添加要合并的文件');
    return;
  }

  try {
    const payload = entries.map(function (entry) {
      return { id: entry.id, addr: entry.addr };
    });
    const result = window.binMerger.mergeFiles(payload);
    const format = formatSelect ? formatSelect.value : 'both';
    const wantBin = format === 'bin' || format === 'both';
    const wantHex = format === 'hex' || format === 'both';

    const saved = [];
    let primaryPath = null;

    if (wantBin) {
      const binPath = pickSavePath('保存 BIN 文件', 'merged.bin', 'BIN 文件', 'bin');
      if (binPath) {
        window.binMerger.saveBuffer(result.id, binPath);
        primaryPath = binPath;
        saved.push('BIN：' + binPath);
      }
    }

    if (wantHex) {
      const hexDefault = primaryPath ? replaceExtension(primaryPath, 'hex') : 'merged.hex';
      const hexPath = pickSavePath('保存 HEX 文件', hexDefault, 'HEX 文件', 'hex');
      if (hexPath) {
        const hexResult = window.binMerger.buildIntelHex(result.id);
        window.binMerger.saveHex(hexResult.id, hexPath);
        if (!primaryPath) primaryPath = hexPath;
        saved.push('HEX：' + hexPath + '（起始地址 ' + formatAddr(hexResult.startAddr) + '）');
      }
    }

    if (saved.length) {
      notify('已保存 ' + saved.length + ' 个文件');
      setStatus(saved.join(' | '));
    } else {
      setStatus('已取消保存，合并结果可在预览中查看');
    }
    openViewer(result.id, '合并结果');
  } catch (error) {
    notify('合并失败：' + error.message);
  }
}

function renderPreview(id, offset, length) {
  const preview = window.binMerger.getPreview(id, offset, length || 8192);
  viewerStart = preview.start;
  viewerMeta.textContent = formatSize(preview.total) + ' · 显示 0x' + preview.start.toString(16).toUpperCase() + ' - 0x' + preview.end.toString(16).toUpperCase();

  hexContent.innerHTML = '';
  for (const line of preview.lines) {
    const row = document.createElement('div');
    row.className = 'hex-line';
    row.dataset.offset = line.offset;

    const offsetSpan = document.createElement('span');
    offsetSpan.className = 'hex-offset';
    offsetSpan.textContent = line.offset.toString(16).padStart(8, '0').toUpperCase();

    const hexSpan = document.createElement('span');
    hexSpan.textContent = line.hex;

    const asciiSpan = document.createElement('span');
    asciiSpan.className = 'hex-ascii';
    asciiSpan.textContent = line.ascii;

    row.appendChild(offsetSpan);
    row.appendChild(hexSpan);
    row.appendChild(asciiSpan);
    hexContent.appendChild(row);
  }
  return preview;
}

function openViewer(id, title) {
  currentViewerId = id;
  viewerTitle.textContent = title || '数据预览';
  searchResult.textContent = '';
  searchInput.value = '';
  renderPreview(id, 0, 8192);
  viewerModal.classList.remove('hidden');
}

function doSearch() {
  if (!currentViewerId) return;
  const query = searchInput.value.trim();
  if (!query) {
    searchResult.textContent = '请输入搜索内容';
    return;
  }

  const result = window.binMerger.searchTarget(currentViewerId, query);
  if (result.count === 0) {
    searchResult.textContent = '未找到';
    return;
  }

  const first = result.matches[0];
  const preview = renderPreview(currentViewerId, Math.max(0, first - 512), 8192);
  const rows = hexContent.querySelectorAll('.hex-line');

  for (const row of rows) {
    const offset = Number(row.dataset.offset);
    const hit = result.matches.some(function (match) {
      return match >= offset && match < offset + 16;
    });
    if (hit) row.classList.add('match');
  }

  const firstRow = Array.from(rows).find(function (row) {
    return Number(row.dataset.offset) <= first && first < Number(row.dataset.offset) + 16;
  });
  if (firstRow) firstRow.scrollIntoView({ block: 'center' });

  searchResult.textContent = '找到 ' + result.count + ' 个结果（' + (result.mode === 'hex' ? 'HEX' : 'ASCII') + '）';
}

// 使用 ZTools 原生文件对话框：它与主窗口焦点集成，不会像
// <input type="file"> 那样让 ZTools 误判为失焦而自动隐藏窗口。
async function openFileDialog() {
  if (window.ztools && typeof window.ztools.showOpenDialog === 'function') {
    try {
      const selected = await window.ztools.showOpenDialog({
        title: '选择 BIN / HEX 文件',
        buttonLabel: '添加',
        filters: [
          { name: '固件文件 (BIN / HEX)', extensions: ['bin', 'hex'] },
          { name: '所有文件', extensions: ['*'] }
        ],
        properties: ['openFile', 'multiSelections']
      });
      if (selected && selected.length) {
        addPaths(selected);
      }
      // 对话框关闭后确保插件窗口仍停在前台，避免被判定为失焦而隐藏
      if (window.ztools.showMainWindow) {
        setTimeout(function () {
          try { window.ztools.showMainWindow(); } catch (error) { /* 忽略 */ }
        }, 60);
      }
      return;
    } catch (error) {
      // 原生对话框不可用时回退到隐藏的 input file
    }
  }
  fileInput.click();
}

addBtn.addEventListener('click', openFileDialog);

fileInput.addEventListener('change', function () {
  const files = Array.from(fileInput.files || []);
  const paths = files.map(toFilePath);
  addPaths(paths);
  fileInput.value = '';
});

dropZone.addEventListener('dragover', function (event) {
  event.preventDefault();
  dropZone.classList.add('dragover');
});

dropZone.addEventListener('dragleave', function (event) {
  if (!dropZone.contains(event.relatedTarget)) {
    dropZone.classList.remove('dragover');
  }
});

dropZone.addEventListener('drop', function (event) {
  event.preventDefault();
  dropZone.classList.remove('dragover');
  const files = Array.from(event.dataTransfer.files || []);
  const paths = files.map(toFilePath);
  addPaths(paths);
});

autoBtn.addEventListener('click', applyAutoLayout);
mergeBtn.addEventListener('click', mergeAndSave);
helpBtn.addEventListener('click', function () {
  helpModal.classList.remove('hidden');
});
helpClose.addEventListener('click', function () {
  helpModal.classList.add('hidden');
});
viewerClose.addEventListener('click', function () {
  viewerModal.classList.add('hidden');
});
searchBtn.addEventListener('click', doSearch);
searchInput.addEventListener('keydown', function (event) {
  if (event.key === 'Enter') doSearch();
});

viewerModal.addEventListener('click', function (event) {
  if (event.target === viewerModal) viewerModal.classList.add('hidden');
});
helpModal.addEventListener('click', function (event) {
  if (event.target === helpModal) helpModal.classList.add('hidden');
});

if (window.ztools && window.ztools.onPluginEnter) {
  window.ztools.onPluginEnter(function (action) {
    const code = action && action.code;
    const payload = action && action.payload;
    if (code === 'mergeFiles' && payload) {
      const raw = payload.files || payload.paths || [];
      const paths = raw.map(toFilePath);
      addPaths(paths);
    }
  });
}

if (!window.binMerger) {
  setStatus('插件环境未就绪：请确认 preload.js 已正确加载');
} else {
  render();
}
