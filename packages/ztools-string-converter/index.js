// ===== ZTools String Converter — Compact UI =====

const FORMAT_TYPES = [
  { key: 'lines',     label: '多行文本',          fmt: (i) => i.join('\n'),       icon: '📄' },
  { key: 'comma',     label: '逗号分隔',          fmt: (i) => i.join(', '),        icon: '🔸' },
  { key: 'semicolon', label: '分号分隔',          fmt: (i) => i.join('; '),        icon: '🔹' },
  { key: 'regex',    label: '正则 | 分隔',       fmt: (i) => i.join('|'),         icon: '🧩' },
  { key: 'dq',       label: '双引号 "a","b"',    fmt: (i) => i.map(x => '"' + x + '"').join(','), icon: '📝' },
  { key: 'sq',       label: "单引号 'a','b'",     fmt: (i) => i.map(x => "'" + x + "'").join(','), icon: '📋' },
  { key: 'tab',      label: '制表符 (TSV)',       fmt: (i) => i.join('\t'),       icon: '📊' },
  { key: 'space',    label: '空格分隔',          fmt: (i) => i.join(' '),         icon: '␣' },
];

function parseInput(input) {
  if (!input || !input.trim()) return [];
  
  function tryParseQuoted(str, quoteChar) {
    var escapedQuote = quoteChar === '"' ? '\\"' : "\\'";
    var pattern = new RegExp(quoteChar + '([^' + escapedQuote + ']*)' + quoteChar, 'g');
    var matches = [];
    var match;
    while ((match = pattern.exec(str)) !== null) {
      matches.push(match[1]);
    }
    if (matches.length > 1) {
      var withoutQuotes = str.replace(pattern, '').replace(/[,，\s]/g, '').trim();
      if (!withoutQuotes || /^[,\s]*$/.test(withoutQuotes)) {
        return matches;
      }
    }
    return null;
  }
  
  var dqResult = tryParseQuoted(input, '"');
  if (dqResult) return dqResult;
  
  var sqResult = tryParseQuoted(input, "'");
  if (sqResult) return sqResult;
  
  var looseQuoted = input.match(/['"]([^'"]*)['"]/g);
  if (looseQuoted && looseQuoted.length > 1) {
    var remaining = input.replace(/['"][^'"]*['"]/g, '').replace(/[,，\s]/g, '').trim();
    if (!remaining || /^[,\s]*$/.test(remaining)) {
      return looseQuoted.map(function(m) { return m.slice(1, -1); });
    }
  }

  var lines = input.split(/\r?\n/).map(function(x) { return x.trim(); }).filter(Boolean);
  if (lines.length > 1) {
    return lines.map(function(x) { return x.replace(/^[\-\*>]+\s*/, '').trim(); }).filter(Boolean);
  }
  var comma = input.split(/,|，/).map(function(x) { return x.trim(); }).filter(Boolean);
  if (comma.length > 1) return comma;
  var semicolon = input.split(/;|；/).map(function(x) { return x.trim(); }).filter(Boolean);
  if (semicolon.length > 1) return semicolon;
  var tab = input.split(/\t/).map(function(x) { return x.trim(); }).filter(Boolean);
  if (tab.length > 1) return tab;
  var space = input.split(/\s+/).map(function(x) { return x.trim(); }).filter(Boolean);
  if (space.length > 1) return space;
  return lines.length ? lines : [input.trim()];
}

function formatItems(items, type) {
  for (var idx = 0; idx < FORMAT_TYPES.length; idx++) {
    if (FORMAT_TYPES[idx].key === type) return FORMAT_TYPES[idx].fmt(items);
  }
  return items.join('\n');
}

// ===== UI rendering =====

function buildUI(container, initialInput) {
  var styleEl = document.createElement('style');
  styleEl.textContent = `
    :root {
      --bg: #fafafa;
      --card: #ffffff;
      --border: #e5e5e5;
      --border-hover: #4A90D9;
      --text: #1a1a2e;
      --text-muted: #6b6b7a;
      --accent: #4A90D9;
      --success: #34A853;
      --success-bg: #e6f4ea;
      --code-bg: #f4f4f5;
      --shadow: 0 1px 2px rgba(0,0,0,.04);
      --shadow-hover: 0 2px 8px rgba(74,144,217,.12);
      --radius: 8px;
      --radius-sm: 5px;
      --transition: 120ms cubic-bezier(.4,0,.2,1);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #18181b;
        --card: #27272a;
        --border: #3f3f46;
        --text: #fafafa;
        --text-muted: #a1a1aa;
        --code-bg: #1f1f23;
        --success-bg: rgba(52,168,83,.15);
        --shadow: 0 1px 2px rgba(0,0,0,.3);
        --shadow-hover: 0 2px 8px rgba(74,144,217,.15);
      }
    }

    #zsc-app { font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; max-width: 760px; margin: 0 auto; padding: 12px 12px 16px; color: var(--text); background: var(--bg); min-height: 100vh; box-sizing: border-box; }

    /* Header - compact */
    .zsc-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
    .zsc-title-row { display: flex; align-items: center; gap: 8px; }
    .zsc-icon { width: 28px; height: 28px; border-radius: 7px; background: linear-gradient(135deg, var(--accent), #6B73FF); display: flex; align-items: center; justify-content: center; font-size: 14px; color: white; box-shadow: 0 1px 4px rgba(74,144,217,.3); flex-shrink: 0; }
    .zsc-title { font-size: 16px; font-weight: 700; letter-spacing: -0.02em; margin: 0; line-height: 1.2; }
    .zsc-subtitle { font-size: 11px; color: var(--text-muted); margin-top: 1px; line-height: 1.2; }
    .zsc-stats { font-size: 10px; color: var(--text-muted); padding: 2px 8px; background: var(--card); border: 1px solid var(--border); border-radius: 999px; white-space: nowrap; }

    /* Input Area - compact */
    .zsc-input-section { margin-bottom: 10px; }
    .zsc-input { width: 100%; min-height: 56px; max-height: 120px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5; padding: 10px 12px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--card); color: var(--text); resize: vertical; outline: none; box-shadow: var(--shadow); transition: border-color var(--transition), box-shadow var(--transition); box-sizing: border-box; }
    .zsc-input::placeholder { color: var(--text-muted); opacity: 0.5; }
    .zsc-input:focus { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(74,144,217,.1), var(--shadow); }
    .zsc-input-hint { display: flex; gap: 12px; margin-top: 6px; font-size: 10px; color: var(--text-muted); flex-wrap: wrap; opacity: 0.8; }
    .zsc-input-hint kbd { background: var(--code-bg); border: 1px solid var(--border); padding: 1px 5px; border-radius: 3px; font-family: inherit; font-size: 9px; }

    /* Results - compact grid */
    .zsc-results { display: grid; grid-template-columns: 1fr; gap: 5px; }
    .zsc-row { display: grid; grid-template-columns: 32px 120px 1fr; gap: 8px; align-items: center; padding: 8px 10px; border-radius: var(--radius); background: var(--card); border: 1px solid var(--border); cursor: copy; transition: border-color var(--transition), background var(--transition), box-shadow var(--transition); box-shadow: var(--shadow); }
    .zsc-row:hover { border-color: var(--accent); box-shadow: var(--shadow-hover); }
    .zsc-row.copied { background: var(--success-bg); border-color: var(--success); }

    .zsc-icon-col { display: flex; align-items: center; justify-content: center; font-size: 13px; width: 32px; height: 32px; border-radius: var(--radius-sm); background: var(--code-bg); border: 1px solid var(--border); flex-shrink: 0; }
    .zsc-label { font-size: 11px; font-weight: 600; color: var(--text-muted); white-space: nowrap; user-select: none; }
    .zsc-value { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.4; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .zsc-value.empty { color: var(--text-muted); font-style: italic; }
    .zsc-copy-indicator { display: flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: var(--radius-sm); background: transparent; color: var(--text-muted); font-size: 12px; opacity: 0; transition: opacity var(--transition), background var(--transition), color var(--transition); flex-shrink: 0; }
    .zsc-row:hover .zsc-copy-indicator { opacity: 1; }
    .zsc-row.copied .zsc-copy-indicator { opacity: 1; color: var(--success); background: var(--success-bg); }

    .zsc-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 32px 16px; text-align: center; color: var(--text-muted); }
    .zsc-empty-icon { font-size: 32px; margin-bottom: 8px; opacity: 0.4; }
    .zsc-empty-title { font-size: 13px; font-weight: 600; color: var(--text); margin-bottom: 2px; }
    .zsc-empty-desc { font-size: 11px; max-width: 260px; line-height: 1.4; }

    /* Footer - minimal */
    .zsc-footer { margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 10px; color: var(--text-muted); }
    .zsc-footer a { color: var(--accent); text-decoration: none; }
    .zsc-footer a:hover { text-decoration: underline; }

    /* Reduced motion */
    @media (prefers-reduced-motion: reduce) {
      .zsc-row, .zsc-input, .zsc-copy-indicator { transition: none !important; }
    }
  `;
  document.head.appendChild(styleEl);

  container.innerHTML = `
    <div id="zsc-app">
      <header class="zsc-header">
        <div class="zsc-title-row">
          <div class="zsc-icon">⇄</div>
          <div>
            <h1 class="zsc-title">字符串格式转换器</h1>
            <div class="zsc-subtitle">粘贴任意分隔文本 → 自动识别 → 8 种格式一键复制</div>
          </div>
        </div>
        <div class="zsc-stats" id="zsc-stats">识别到 <span id="zsc-count">0</span> 项</div>
      </header>

      <section class="zsc-input-section">
        <textarea id="zsc-input" class="zsc-input" placeholder="在此粘贴文本...（多行、逗号、分号、制表符、空格、带引号均可）" spellcheck="false"></textarea>
        <div class="zsc-input-hint">
          <span>💡 点击/双击行 = 复制</span>
          <span>⌨️ <kbd>Ctrl/Cmd</kbd>+<kbd>Enter</kbd> 聚焦</span>
        </div>
      </section>

      <section class="zsc-results" id="zsc-results" aria-label="转换结果"></section>

      <footer class="zsc-footer">
        <span>v1.5.1</span>
        <span>ZTools 插件</span>
      </footer>
    </div>
  `;

  var inputEl = container.querySelector('#zsc-input');
  var resultsEl = container.querySelector('#zsc-results');
  var statsEl = container.querySelector('#zsc-count');

  function doConvert(text) {
    var items = parseInput(text);
    statsEl.textContent = items.length;

    resultsEl.innerHTML = '';
    if (!items.length) {
      resultsEl.innerHTML = `
        <div class="zsc-empty" role="status">
          <div class="zsc-empty-icon">⇄</div>
          <div class="zsc-empty-title">等待输入</div>
          <div class="zsc-empty-desc">粘贴或在 ZTools 主输入框输入文本，将自动识别分隔符并生成所有格式</div>
        </div>
      `;
      return;
    }

    var fragment = document.createDocumentFragment();
    FORMAT_TYPES.forEach(function(ft) {
      var value = ft.fmt(items);
      var row = document.createElement('div');
      row.className = 'zsc-row';
      row.dataset.value = value;
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      row.setAttribute('aria-label', ft.label + '，点击复制：' + (value.length > 80 ? value.slice(0, 80) + '…' : value));

      var iconCol = document.createElement('div');
      iconCol.className = 'zsc-icon-col';
      iconCol.textContent = ft.icon;

      var label = document.createElement('span');
      label.className = 'zsc-label';
      label.textContent = ft.label;

      var val = document.createElement('span');
      val.className = 'zsc-value' + (value ? '' : ' empty');
      val.textContent = value || '(空)';
      val.title = value;

      var copyIndicator = document.createElement('span');
      copyIndicator.className = 'zsc-copy-indicator';
      copyIndicator.textContent = '✓';
      copyIndicator.setAttribute('aria-hidden', 'true');

      row.appendChild(iconCol);
      row.appendChild(label);
      row.appendChild(val);
      row.appendChild(copyIndicator);

      var copyFn = function(e) {
        e.preventDefault();
        copyText(value);
        flashCopied(row);
      };
      row.addEventListener('click', copyFn);
      row.addEventListener('dblclick', copyFn);
      row.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') { copyFn(e); }
      });

      fragment.appendChild(row);
    });
    resultsEl.appendChild(fragment);
  }

  function flashCopied(row) {
    row.classList.add('copied');
    setTimeout(function() { row.classList.remove('copied'); }, 700);
  }

  function copyText(text) {
    if (window.ztools && typeof window.ztools.copyText === 'function') {
      window.ztools.copyText(text);
      return;
    }
    if (window.ztoolsPlugin && typeof window.ztoolsPlugin.copyText === 'function') {
      window.ztoolsPlugin.copyText(text);
      return;
    }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(function(e) { console.error(e); });
    }
  }

  inputEl.addEventListener('input', function() {
    doConvert(inputEl.value);
  });

  document.addEventListener('keydown', function(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      inputEl.focus();
      inputEl.select();
    }
  });

  if (initialInput) {
    inputEl.value = initialInput;
    doConvert(initialInput);
  }

  return { inputEl: inputEl, doConvert: doConvert };
}

// ===== ZTools API integration =====

window.ZSC_START = function(initialInput) {
  var container = document.getElementById('app') || document.body;
  buildUI(container, initialInput);
};

if (window.ztools && typeof window.ztools.onPluginEnter === 'function') {
  window.ztools.onPluginEnter(function(param) {
    var payload = '';
    if (param && param.payload) {
      payload = String(param.payload);
    }
    if (window.ZSC_BUILT) {
      var inputEl = document.getElementById('zsc-input');
      if (inputEl) {
        inputEl.value = payload;
        inputEl.dispatchEvent(new Event('input'));
        inputEl.focus();
      }
    } else {
      window.ZSC_BUILT = true;
      window.ZSC_START(payload);
    }
    if (window.ztools && typeof window.ztools.setSubInput === 'function') {
      window.ztools.setSubInput(function(text) {
        var el = document.getElementById('zsc-input');
        if (el) { el.value = text; el.dispatchEvent(new Event('input')); }
      }, '输入或粘贴要转换的文本...');
    }
  });
} else {
  window.ZSC_START('');
}
