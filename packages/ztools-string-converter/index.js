// ===== ZTools String Converter — Modern Card UI =====

const FORMAT_TYPES = [
  { key: 'lines',     label: '多行文本',          icon: '📄', tint: '#4A90D9', fmt: (i) => i.join('\n') },
  { key: 'comma',     label: '逗号分隔',          icon: '🔸', tint: '#34A853', fmt: (i) => i.join(', ') },
  { key: 'semicolon', label: '分号分隔',          icon: '🔹', tint: '#E8853D', fmt: (i) => i.join('; ') },
  { key: 'regex',     label: '正则 | 分隔',        icon: '🧩', tint: '#7A5AF8', fmt: (i) => i.join('|') },
  { key: 'dq',        label: '双引号 "a","b"',     icon: '📝', tint: '#0FA3A3', fmt: (i) => i.map(x => '"' + x + '"').join(',') },
  { key: 'sq',        label: "单引号 'a','b'",      icon: '📋', tint: '#E05299', fmt: (i) => i.map(x => "'" + x + "'").join(',') },
  { key: 'tab',       label: '制表符 (TSV)',        icon: '📊', tint: '#F59E0B', fmt: (i) => i.join('\t') },
  { key: 'space',     label: '空格分隔',           icon: '␣',  tint: '#64748B', fmt: (i) => i.join(' ') },
];

const SAMPLE_TEXT = 'Apple\nBanana\nCherry\nDragon Fruit';

function hexToRgba(hex, a) {
  var h = hex.replace('#', '');
  var n = parseInt(h, 16);
  var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
}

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
      --bg: #f4f6fb;
      --bg-soft: #eaeef6;
      --card: #ffffff;
      --border: #e5e9f2;
      --border-strong: #d2d8e6;
      --text: #171a24;
      --text-muted: #5b616f;
      --text-faint: #9aa0ae;
      --accent: #4A90D9;
      --accent-2: #6B73FF;
      --accent-soft: rgba(74,144,217,.10);
      --success: #22a55b;
      --success-bg: #e8f7ef;
      --code-bg: #eef1f7;
      --shadow-sm: 0 1px 2px rgba(16,24,40,.05);
      --shadow: 0 1px 3px rgba(16,24,40,.07), 0 1px 2px rgba(16,24,40,.05);
      --shadow-hover: 0 10px 24px rgba(74,144,217,.18);
      --ring: rgba(74,144,217,.16);
      --radius: 16px;
      --radius-md: 12px;
      --radius-sm: 9px;
      --transition: 160ms cubic-bezier(.4,0,.2,1);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #12131a;
        --bg-soft: #1a1b24;
        --card: #1d1f29;
        --border: #2b2e3a;
        --border-strong: #3a3d4d;
        --text: #f1f2f6;
        --text-muted: #a6abb8;
        --text-faint: #71758a;
        --code-bg: #171820;
        --success-bg: rgba(52,168,83,.16);
        --accent-soft: rgba(74,144,217,.18);
        --shadow-sm: 0 1px 2px rgba(0,0,0,.32);
        --shadow: 0 1px 3px rgba(0,0,0,.35), 0 1px 2px rgba(0,0,0,.28);
        --shadow-hover: 0 10px 24px rgba(0,0,0,.45);
        --ring: rgba(74,144,217,.26);
      }
    }

    body { margin: 0; padding: 0; background: var(--bg); color: var(--text); }

    #zsc-app {
      font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
      max-width: 780px;
      margin: 0 auto;
      padding: 18px 18px 24px;
      color: var(--text);
      background: var(--bg);
      min-height: 100vh;
      box-sizing: border-box;
    }

    /* Hero — gradient band */
    .zsc-hero {
      display: flex; align-items: center; justify-content: space-between; gap: 16px;
      padding: 18px 20px; margin-bottom: 16px;
      border-radius: var(--radius);
      background: linear-gradient(120deg, var(--accent), var(--accent-2));
      color: #fff;
      box-shadow: 0 10px 26px rgba(74,144,217,.26);
    }
    .zsc-hero-left { display: flex; align-items: center; gap: 13px; min-width: 0; }
    .zsc-logo {
      width: 46px; height: 46px; border-radius: 13px;
      display: flex; align-items: center; justify-content: center;
      font-size: 22px; color: #fff;
      background: rgba(255,255,255,.18);
      border: 1px solid rgba(255,255,255,.28);
      box-shadow: inset 0 1px 0 rgba(255,255,255,.25);
      flex-shrink: 0; user-select: none;
    }
    .zsc-title { font-size: 19px; font-weight: 800; letter-spacing: -.02em; margin: 0; line-height: 1.2; }
    .zsc-subtitle { font-size: 12px; color: rgba(255,255,255,.85); margin-top: 3px; line-height: 1.3; }
    .zsc-count {
      font-size: 12px; font-weight: 700; color: #fff;
      background: rgba(255,255,255,.16);
      border: 1px solid rgba(255,255,255,.32);
      padding: 7px 14px; border-radius: 999px;
      white-space: nowrap; flex-shrink: 0;
      box-shadow: inset 0 1px 0 rgba(255,255,255,.2);
    }
    .zsc-count strong { color: #fff; }

    /* Input panel */
    .zsc-panel { margin-bottom: 16px; }
    .zsc-input {
      width: 100%; min-height: 96px; max-height: 240px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
      font-size: 13px; line-height: 1.6; padding: 14px 16px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--text);
      resize: vertical; outline: none;
      box-shadow: var(--shadow);
      transition: border-color var(--transition), box-shadow var(--transition), background var(--transition);
      box-sizing: border-box;
    }
    .zsc-input::placeholder { color: var(--text-faint); }
    .zsc-input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--ring), var(--shadow); }

    .zsc-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 10px; flex-wrap: wrap; }
    .zsc-toolbar-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .zsc-btn {
      display: inline-flex; align-items: center; gap: 6px;
      font-family: inherit; font-size: 11.5px; font-weight: 650;
      color: var(--text-muted);
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 7px 13px;
      cursor: pointer;
      transition: color var(--transition), background var(--transition), border-color var(--transition), box-shadow var(--transition), transform var(--transition);
      box-shadow: var(--shadow-sm);
    }
    .zsc-btn:hover { color: var(--text); border-color: var(--border-strong); background: var(--bg-soft); }
    .zsc-btn:active { transform: translateY(1px); }
    .zsc-btn.primary { color: #fff; background: linear-gradient(135deg, var(--accent), var(--accent-2)); border-color: transparent; box-shadow: 0 4px 12px rgba(74,144,217,.25); }
    .zsc-btn.primary:hover { filter: brightness(1.06); }
    .zsc-btn:disabled { opacity: .5; cursor: default; }
    .zsc-btn:focus-visible, .zsc-copy:focus-visible, .zsc-card:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--ring); }
    .zsc-meta { font-size: 10.5px; color: var(--text-faint); }

    .zsc-hint { display: flex; gap: 14px; margin-top: 10px; font-size: 10.5px; color: var(--text-faint); flex-wrap: wrap; }
    .zsc-hint kbd { background: var(--code-bg); border: 1px solid var(--border); border-bottom-width: 2px; padding: 1px 6px; border-radius: 5px; font-family: inherit; font-size: 9.5px; color: var(--text-muted); }

    /* Results — card grid */
    .zsc-results { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; }
    .zsc-card {
      position: relative; display: flex; flex-direction: column; gap: 11px;
      padding: 15px 15px 13px;
      border-radius: var(--radius);
      background: var(--card);
      border: 1px solid var(--border);
      box-shadow: var(--shadow-sm);
      cursor: pointer; overflow: hidden;
      transition: border-color var(--transition), box-shadow var(--transition), background var(--transition), transform var(--transition);
    }
    .zsc-card::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: var(--tint); opacity: .85; }
    .zsc-card:hover, .zsc-card:focus-visible { border-color: var(--tint); box-shadow: var(--shadow-hover); transform: translateY(-2px); }
    .zsc-card.copied { background: var(--success-bg); border-color: var(--success); }
    .zsc-card.copied::before { background: var(--success); }
    .zsc-card-top { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .zsc-icon {
      width: 34px; height: 34px; border-radius: 10px; flex-shrink: 0;
      display: flex; align-items: center; justify-content: center; font-size: 15px;
      background: var(--tint-soft, var(--accent-soft));
      border: 1px solid var(--tint);
      color: var(--tint);
      user-select: none;
      transition: transform var(--transition);
    }
    .zsc-card:hover .zsc-icon { transform: scale(1.06); }
    .zsc-card-label { font-size: 11.5px; font-weight: 750; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .zsc-card-value {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
      font-size: 11.5px; line-height: 1.5; color: var(--text-muted);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;
    }
    .zsc-card-value.empty { color: var(--text-faint); font-style: italic; }
    .zsc-card-bottom { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: auto; }
    .zsc-card-hint { font-size: 10px; color: var(--text-faint); }
    .zsc-copy {
      flex-shrink: 0;
      font-family: inherit; font-size: 11px; font-weight: 700;
      color: var(--text-muted);
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 6px 11px;
      cursor: pointer;
      transition: color var(--transition), background var(--transition), border-color var(--transition), transform var(--transition);
    }
    .zsc-card:hover .zsc-copy { color: var(--tint); border-color: var(--tint); }
    .zsc-copy:hover { background: var(--tint-soft, var(--accent-soft)); transform: translateY(-1px); }
    .zsc-copy.copied { color: var(--success); background: var(--success-bg); border-color: var(--success); }

    /* Empty state */
    .zsc-empty {
      grid-column: 1 / -1;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      padding: 46px 20px; text-align: center;
      background: var(--card); border: 1px dashed var(--border-strong); border-radius: var(--radius);
    }
    .zsc-empty-icon { width: 56px; height: 56px; border-radius: 16px; display: flex; align-items: center; justify-content: center; font-size: 28px; background: linear-gradient(135deg, rgba(74,144,217,.14), rgba(107,115,255,.12)); border: 1px solid rgba(74,144,217,.2); margin-bottom: 14px; }
    .zsc-empty-title { font-size: 15px; font-weight: 700; color: var(--text); margin-bottom: 4px; }
    .zsc-empty-desc { font-size: 11.5px; max-width: 300px; line-height: 1.5; color: var(--text-muted); }

    /* Footer */
    .zsc-footer { margin-top: 20px; padding-top: 14px; border-top: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 10.5px; color: var(--text-faint); }
    .zsc-footer a { color: var(--accent); text-decoration: none; }
    .zsc-footer a:hover { text-decoration: underline; }

    /* Toast */
    #zsc-toast {
      position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%) translateY(10px);
      background: var(--text); color: var(--bg);
      font-size: 12px; font-weight: 600;
      padding: 8px 16px; border-radius: 999px;
      box-shadow: var(--shadow-hover);
      opacity: 0; pointer-events: none;
      transition: opacity var(--transition), transform var(--transition);
      z-index: 999;
    }
    #zsc-toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

    /* Responsive: stack results on narrow screens */
    @media (max-width: 620px) {
      .zsc-results { grid-template-columns: 1fr; }
    }

    /* Reduce motion */
    @media (prefers-reduced-motion: reduce) {
      .zsc-card, .zsc-input, .zsc-copy, .zsc-btn, #zsc-toast { transition: none !important; }
    }
  `;
  document.head.appendChild(styleEl);

  container.innerHTML = `
    <div id="zsc-app">
      <header class="zsc-hero">
        <div class="zsc-hero-left">
          <div class="zsc-logo">⇄</div>
          <div>
            <h1 class="zsc-title">字符串格式转换器</h1>
            <div class="zsc-subtitle">粘贴任意分隔文本 → 自动识别 → 8 种格式一键复制</div>
          </div>
        </div>
        <div class="zsc-count">识别到 <strong id="zsc-count-num">0</strong> 项</div>
      </header>

      <section class="zsc-panel">
        <textarea id="zsc-input" class="zsc-input" placeholder="在此粘贴文本...（多行、逗号、分号、制表符、空格、带引号均可）" spellcheck="false"></textarea>
        <div class="zsc-toolbar">
          <div class="zsc-toolbar-left">
            <button type="button" class="zsc-btn primary" id="zsc-copy-all">复制全部</button>
            <button type="button" class="zsc-btn" id="zsc-sample">填入示例</button>
            <button type="button" class="zsc-btn" id="zsc-clear">清空</button>
          </div>
          <span class="zsc-meta" id="zsc-char-count">0 字符</span>
        </div>
        <div class="zsc-hint">
          <span>💡 点击任意卡片即可复制</span>
          <span>⌨️ <kbd>Ctrl/Cmd</kbd>+<kbd>Enter</kbd> 聚焦</span>
        </div>
      </section>

      <section class="zsc-results" id="zsc-results" aria-label="转换结果"></section>

      <footer class="zsc-footer">
        <span>v1.6.0</span>
        <span>ZTools 插件</span>
      </footer>

      <div id="zsc-toast" role="status" aria-live="polite"></div>
    </div>
  `;

  var inputEl = container.querySelector('#zsc-input');
  var resultsEl = container.querySelector('#zsc-results');
  var countEl = container.querySelector('#zsc-count-num');
  var charCountEl = container.querySelector('#zsc-char-count');
  var copyAllBtn = container.querySelector('#zsc-copy-all');
  var sampleBtn = container.querySelector('#zsc-sample');
  var clearBtn = container.querySelector('#zsc-clear');
  var toastEl = container.querySelector('#zsc-toast');

  var currentItems = [];
  var toastTimer = null;

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function() { toastEl.classList.remove('show'); }, 1400);
  }

  function doConvert(text) {
    var items = parseInput(text);
    currentItems = items;
    countEl.textContent = items.length;
    charCountEl.textContent = text.length + ' 字符';
    copyAllBtn.disabled = items.length === 0;

    resultsEl.innerHTML = '';
    if (!items.length) {
      resultsEl.innerHTML = `
        <div class="zsc-empty" role="status">
          <div class="zsc-empty-icon">⇄</div>
          <div class="zsc-empty-title">等待输入</div>
          <div class="zsc-empty-desc">粘贴文本，或点击「填入示例」试试看。将自动识别分隔符并生成所有格式。</div>
        </div>
      `;
      return;
    }

    var fragment = document.createDocumentFragment();
    FORMAT_TYPES.forEach(function(ft) {
      var value = ft.fmt(items);

      var card = document.createElement('div');
      card.className = 'zsc-card';
      card.style.setProperty('--tint', ft.tint);
      card.style.setProperty('--tint-soft', hexToRgba(ft.tint, 0.14));
      card.dataset.value = value;
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.setAttribute('aria-label', ft.label + '，点击复制：' + (value.length > 80 ? value.slice(0, 80) + '…' : value));

      var top = document.createElement('div');
      top.className = 'zsc-card-top';
      var icon = document.createElement('div');
      icon.className = 'zsc-icon';
      icon.textContent = ft.icon;
      var label = document.createElement('span');
      label.className = 'zsc-card-label';
      label.textContent = ft.label;
      top.appendChild(icon);
      top.appendChild(label);

      var val = document.createElement('div');
      val.className = 'zsc-card-value' + (value ? '' : ' empty');
      val.textContent = value || '(空)';
      val.title = value;

      var bottom = document.createElement('div');
      bottom.className = 'zsc-card-bottom';
      var hint = document.createElement('span');
      hint.className = 'zsc-card-hint';
      hint.textContent = '点击卡片复制';
      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'zsc-copy';
      copyBtn.textContent = '复制';
      copyBtn.setAttribute('aria-label', '复制 ' + ft.label);
      bottom.appendChild(hint);
      bottom.appendChild(copyBtn);

      card.appendChild(top);
      card.appendChild(val);
      card.appendChild(bottom);

      function doCopy() {
        copyText(value);
        card.classList.add('copied');
        copyBtn.textContent = '已复制';
        copyBtn.classList.add('copied');
        showToast('已复制 · ' + ft.label);
        setTimeout(function() {
          card.classList.remove('copied');
          copyBtn.textContent = '复制';
          copyBtn.classList.remove('copied');
        }, 900);
      }

      copyBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        doCopy();
      });
      card.addEventListener('click', doCopy);
      card.addEventListener('dblclick', doCopy);
      card.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); doCopy(); }
      });

      fragment.appendChild(card);
    });
    resultsEl.appendChild(fragment);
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

  copyAllBtn.addEventListener('click', function() {
    if (!currentItems.length) return;
    var joined = FORMAT_TYPES.map(function(ft) { return ft.fmt(currentItems); }).join('\n\n');
    copyText(joined);
    showToast('已复制全部 ' + currentItems.length + ' 项 · ' + FORMAT_TYPES.length + ' 种格式');
  });

  sampleBtn.addEventListener('click', function() {
    inputEl.value = SAMPLE_TEXT;
    inputEl.dispatchEvent(new Event('input'));
    inputEl.focus();
  });

  clearBtn.addEventListener('click', function() {
    inputEl.value = '';
    inputEl.dispatchEvent(new Event('input'));
    inputEl.focus();
  });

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
