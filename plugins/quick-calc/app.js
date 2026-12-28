(function () {
  'use strict';

  var PANEL_HEIGHT = 440;
  var STORAGE_FALLBACK_KEY = 'quick-calc-history-v1';

  function createFallbackBridge() {
    var Calculator = window.QuickCalcCalculator;
    var History = window.QuickCalcHistory;
    var Matcher = window.QuickCalcMatcher;
    var store = History.createHistoryStore(window.localStorage);

    return {
      evaluateExpression: Calculator.evaluateExpression,
      normalizeExpression: Calculator.normalizeExpression,
      classifyMainPushInput: Matcher.classifyMainPushInput,
      historyStore: store,
      copyText: function (text) {
        return false;
      },
      showToast: function () {},
      hideMainWindow: function () {
        return Promise.resolve();
      },
      setExpendHeight: function () {
        return Promise.resolve();
      },
      getThemeInfo: function () {
        var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
        return { isDark: dark };
      },
      onThemeChange: function () {},
      onPluginEnter: function (cb) {
        var params = new URLSearchParams(window.location.search);
        var payload = params.get('payload') || '';
        var code = params.get('code') || (payload ? 'quick-calc-push' : 'quick-calc-open');
        setTimeout(function () {
          cb({
            code: code,
            type: payload ? 'regex' : 'text',
            payload: payload,
            from: 'main'
          });
        }, 0);
      }
    };
  }

  var bridge = window.quickCalcBridge || createFallbackBridge();

  var exprInput = document.getElementById('expr-input');
  var calcForm = document.getElementById('calc-form');
  var liveResultEl = document.getElementById('live-result');
  var liveResultValueEl = document.getElementById('live-result-value');
  var copyMainBtn = document.getElementById('copy-main-btn');
  var symbolToolbar = document.getElementById('symbol-toolbar');
  var ansBtn = document.getElementById('ans-btn');
  var clearHistoryBtn = document.getElementById('clear-history-btn');
  var historyListEl = document.getElementById('history-list');
  var historyCountEl = document.getElementById('history-count');
  var historyEmptyEl = document.getElementById('history-empty');

  var currentEval = { ok: false, rawResult: '', displayResult: '', prettyExpr: '', error: '' };
  var historyItems = [];
  var historyCursor = -1;
  var lastAnnouncement = '';
  var copyTimers = new WeakMap();

  /* ==================== Theme Sync ==================== */
  function applyTheme(isDark) {
    if (typeof isDark !== 'boolean') return;
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  }

  function initTheme() {
    var info = bridge.getThemeInfo();
    if (info && typeof info.isDark === 'boolean') {
      applyTheme(info.isDark);
    }
    bridge.onThemeChange(function (nextInfo) {
      if (nextInfo && typeof nextInfo.isDark === 'boolean') {
        applyTheme(nextInfo.isDark);
      } else {
        var refreshed = bridge.getThemeInfo();
        if (refreshed && typeof refreshed.isDark === 'boolean') {
          applyTheme(refreshed.isDark);
        }
      }
    });

    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onMediaChange = function (evt) {
        var hostTheme = bridge.getThemeInfo();
        if (!hostTheme || typeof hostTheme.isDark !== 'boolean') {
          applyTheme(evt.matches);
        }
      };
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onMediaChange);
      }
    }
  }

  /* ==================== Copy Feedback (modern-web-guidance: copy-button) ==================== */
  function legacyCopy(text) {
    var previousFocus = document.activeElement;
    var field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
    document.body.append(field);
    field.select();
    try {
      return document.execCommand('copy');
    } catch (e) {
      return false;
    } finally {
      field.remove();
      if (previousFocus && typeof previousFocus.focus === 'function') {
        previousFocus.focus({ preventScroll: true });
      }
    }
  }

  async function writeClipboard(text) {
    if (bridge.copyText(text)) {
      return true;
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) {
        // Fallback below
      }
    }
    return legacyCopy(text);
  }

  function reportCopy(button, ok) {
    var tip = button.nextElementSibling;
    clearTimeout(copyTimers.get(button));
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');

    var message = ok ? '已复制' : '复制失败';
    if (message === lastAnnouncement) {
      message += '\u00A0';
    }
    lastAnnouncement = message;

    if (tip) {
      tip.textContent = '';
    }
    void button.offsetWidth;
    button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
    if (tip) {
      requestAnimationFrame(function () {
        tip.textContent = message;
      });
    }

    copyTimers.set(
      button,
      setTimeout(function () {
        button.removeAttribute('data-copied');
        button.removeAttribute('data-failed');
        if (tip) {
          tip.textContent = '';
        }
      }, 1800)
    );
  }

  async function copyFromCommandTarget(button, targetEl) {
    if (!button || button.getAttribute('aria-disabled') === 'true' || !targetEl) {
      return;
    }
    var rawAttr = targetEl.getAttribute('data-raw-value');
    var text = rawAttr ? rawAttr.trim() : targetEl.innerText.trim();
    if (!text) return;

    var ok = await writeClipboard(text);
    reportCopy(button, ok);
  }

  if ('CommandEvent' in window) {
    document.addEventListener(
      'command',
      function (event) {
        if (event.command && event.command.startsWith('--copy')) {
          copyFromCommandTarget(event.source, event.target);
        }
      },
      true
    );
  } else {
    document.addEventListener('click', function (event) {
      if (event.defaultPrevented) return;
      var button = event.target.closest('button[command^="--copy"]');
      if (!button) return;
      var targetId = button.getAttribute('commandfor');
      var target = targetId ? document.getElementById(targetId) : null;
      if (target) {
        copyFromCommandTarget(button, target);
      }
    });
  }

  /* ==================== Expression Evaluation & UI Sync ==================== */
  function updateLivePreview() {
    var raw = exprInput.value;
    var trimmed = raw.trim();

    if (!trimmed) {
      currentEval = { ok: false, rawResult: '', displayResult: '', prettyExpr: '', error: '' };
      liveResultEl.setAttribute('data-state', 'empty');
      liveResultValueEl.textContent = '等待输入算式';
      liveResultValueEl.removeAttribute('data-raw-value');
      copyMainBtn.setAttribute('aria-disabled', 'true');
      return;
    }

    var classified = bridge.classifyMainPushInput(trimmed);
    if (classified.kind === 'number') {
      currentEval = bridge.evaluateExpression(trimmed);
      liveResultEl.setAttribute('data-state', 'hint');
      liveResultValueEl.textContent = '点击下方符号继续编写算式';
      liveResultValueEl.removeAttribute('data-raw-value');
      copyMainBtn.setAttribute('aria-disabled', 'true');
      return;
    }

    var res = bridge.evaluateExpression(trimmed);
    currentEval = res;

    if (res.ok) {
      liveResultEl.setAttribute('data-state', 'ok');
      liveResultValueEl.textContent = res.displayResult;
      liveResultValueEl.setAttribute('data-raw-value', res.rawResult);
      copyMainBtn.setAttribute('aria-disabled', 'false');
    } else if (res.incomplete) {
      liveResultEl.setAttribute('data-state', 'hint');
      liveResultValueEl.textContent = res.error || '继续输入完成算式';
      liveResultValueEl.removeAttribute('data-raw-value');
      copyMainBtn.setAttribute('aria-disabled', 'true');
    } else {
      liveResultEl.setAttribute('data-state', 'error');
      liveResultValueEl.textContent = res.error || '算式格式有误';
      liveResultValueEl.removeAttribute('data-raw-value');
      copyMainBtn.setAttribute('aria-disabled', 'true');
    }
  }

  function setInputValueAndCaret(text, caretPos) {
    exprInput.value = text;
    var pos = typeof caretPos === 'number' ? caretPos : text.length;
    exprInput.focus();
    try {
      exprInput.setSelectionRange(pos, pos);
    } catch (e) {}
    updateLivePreview();
  }

  function insertAtSelection(insertText, kind) {
    var val = exprInput.value;
    var start = typeof exprInput.selectionStart === 'number' ? exprInput.selectionStart : val.length;
    var end = typeof exprInput.selectionEnd === 'number' ? exprInput.selectionEnd : val.length;

    // Smart continuation: if input is empty and user clicks binary operator, prepend latest result
    if (!val.trim() && (kind === 'binary' || kind === 'binary-tight') && historyItems.length > 0) {
      var prevResult = historyItems[0].rawResult;
      var combined = prevResult + insertText;
      setInputValueAndCaret(combined, combined.length);
      return;
    }

    // Wrap selected fragment when pressing '('
    if (kind === 'lparen' && end > start) {
      var selected = val.slice(start, end);
      var wrapped = '(' + selected + ')';
      var nextVal = val.slice(0, start) + wrapped + val.slice(end);
      setInputValueAndCaret(nextVal, start + wrapped.length);
      return;
    }

    // Normalize spacing around binary operators so we don't produce double spaces
    var before = val.slice(0, start);
    var after = val.slice(end);
    var textToInsert = insertText;
    if (kind === 'binary') {
      var trimmedBefore = before.replace(/\s+$/, '');
      var trimmedAfter = after.replace(/^\s+/, '');
      var opCore = insertText.trim();
      var isUnaryLeading = trimmedBefore.length === 0 || /[(\-√+×÷*/^]$/.test(trimmedBefore);
      if ((opCore === '-' || opCore === '+') && isUnaryLeading) {
        var nextUnaryText = trimmedBefore + opCore + trimmedAfter;
        var nextUnaryCaret = trimmedBefore.length + opCore.length;
        setInputValueAndCaret(nextUnaryText, nextUnaryCaret);
        return;
      }
      var prefixSpace = isUnaryLeading ? '' : ' ';
      var suffixSpace = ' ';
      var nextText = trimmedBefore + prefixSpace + opCore + suffixSpace + trimmedAfter;
      var nextCaret = trimmedBefore.length + prefixSpace.length + opCore.length + suffixSpace.length;
      setInputValueAndCaret(nextText, nextCaret);
      return;
    }

    var updated = before + textToInsert + after;
    setInputValueAndCaret(updated, start + textToInsert.length);
  }

  function handleBackspace() {
    var val = exprInput.value;
    var start = typeof exprInput.selectionStart === 'number' ? exprInput.selectionStart : val.length;
    var end = typeof exprInput.selectionEnd === 'number' ? exprInput.selectionEnd : val.length;
    if (end > start) {
      setInputValueAndCaret(val.slice(0, start) + val.slice(end), start);
      return;
    }
    if (start <= 0) {
      exprInput.focus();
      return;
    }
    // Remove surrounding spaces cleanly if deleting a spaced operator like ' + '
    var delStart = start - 1;
    if (val[delStart] === ' ' && delStart > 0 && /[+\-×÷*/]/.test(val[delStart - 1])) {
      delStart = delStart - 1;
      if (delStart > 0 && val[delStart - 1] === ' ') {
        delStart = delStart - 1;
      }
    }
    setInputValueAndCaret(val.slice(0, delStart) + val.slice(end), delStart);
  }

  function commitCurrentExpression() {
    var raw = exprInput.value.trim();
    if (!raw) return false;
    var res = bridge.evaluateExpression(raw);
    if (!res.ok) {
      updateLivePreview();
      return false;
    }

    historyItems = bridge.historyStore.add({
      expression: raw,
      prettyExpr: res.prettyExpr || raw,
      rawResult: res.rawResult,
      displayResult: res.displayResult,
      timestamp: Date.now()
    });
    historyCursor = -1;
    renderHistory();
    return true;
  }

  /* ==================== History List (Recent 6) ==================== */
  function createSvgIcon(type) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');

    if (type === 'copy') {
      svg.classList.add('icon-copy');
      var rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', '5.5');
      rect.setAttribute('y', '5.5');
      rect.setAttribute('width', '8');
      rect.setAttribute('height', '8');
      rect.setAttribute('rx', '1.5');
      rect.setAttribute('stroke', 'currentColor');
      rect.setAttribute('stroke-width', '1.35');
      var path = document.createElementNS(ns, 'path');
      path.setAttribute('d', 'M10.5 5.5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.35');
      path.setAttribute('stroke-linecap', 'round');
      svg.append(rect, path);
    } else if (type === 'check') {
      svg.classList.add('icon-check');
      var p2 = document.createElementNS(ns, 'path');
      p2.setAttribute('d', 'M3.5 8.5L6.5 11.5L12.5 4.8');
      p2.setAttribute('stroke', 'currentColor');
      p2.setAttribute('stroke-width', '1.6');
      p2.setAttribute('stroke-linecap', 'round');
      p2.setAttribute('stroke-linejoin', 'round');
      svg.append(p2);
    } else if (type === 'delete') {
      var p3 = document.createElementNS(ns, 'path');
      p3.setAttribute('d', 'M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5');
      p3.setAttribute('stroke', 'currentColor');
      p3.setAttribute('stroke-width', '1.45');
      p3.setAttribute('stroke-linecap', 'round');
      svg.append(p3);
    }
    return svg;
  }

  function renderHistory() {
    historyCountEl.textContent = historyItems.length + ' / 6';
    clearHistoryBtn.setAttribute('aria-disabled', historyItems.length === 0 ? 'true' : 'false');
    ansBtn.setAttribute('aria-disabled', historyItems.length === 0 ? 'true' : 'false');

    historyListEl.textContent = '';
    if (historyItems.length === 0) {
      historyListEl.hidden = true;
      historyEmptyEl.hidden = false;
      return;
    }

    historyListEl.hidden = false;
    historyEmptyEl.hidden = true;

    historyItems.forEach(function (item, index) {
      var li = document.createElement('li');
      li.className = 'history-item';

      var exprBtn = document.createElement('button');
      exprBtn.type = 'button';
      exprBtn.className = 'history-expr-btn';
      exprBtn.textContent = item.prettyExpr || item.expression;
      exprBtn.title = '点击回填算式继续编辑';
      exprBtn.setAttribute('aria-label', '回填算式 ' + (item.prettyExpr || item.expression));
      exprBtn.addEventListener('click', function () {
        setInputValueAndCaret(item.expression);
      });

      var resBtn = document.createElement('button');
      resBtn.type = 'button';
      resBtn.className = 'history-res-btn';
      resBtn.id = 'hist-val-' + index;
      resBtn.textContent = '= ' + item.displayResult;
      resBtn.setAttribute('data-raw-value', item.rawResult);
      resBtn.title = '点击将结果 ' + item.rawResult + ' 插入当前算式';
      resBtn.setAttribute('aria-label', '插入结果 ' + item.rawResult);
      resBtn.addEventListener('click', function () {
        insertAtSelection(item.rawResult, 'symbol');
      });

      var actions = document.createElement('div');
      actions.className = 'row-actions history-row-actions';

      var copyWrap = document.createElement('span');
      copyWrap.className = 'copy-wrap';

      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'row-icon-btn row-copy-btn';
      copyBtn.setAttribute('command', '--copy');
      copyBtn.setAttribute('commandfor', resBtn.id);
      copyBtn.setAttribute('aria-label', '复制结果 ' + item.rawResult);
      copyBtn.title = '复制结果';
      copyBtn.append(createSvgIcon('copy'), createSvgIcon('check'));

      var tip = document.createElement('span');
      tip.className = 'copy-tip';
      tip.setAttribute('role', 'status');
      copyWrap.append(copyBtn, tip);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'row-icon-btn row-del-btn';
      delBtn.setAttribute('aria-label', '删除记录 ' + (item.prettyExpr || item.expression));
      delBtn.title = '删除此条记录';
      delBtn.append(createSvgIcon('delete'));
      delBtn.addEventListener('click', function () {
        historyItems = bridge.historyStore.remove(item.id);
        renderHistory();
      });

      actions.append(copyWrap, delBtn);
      li.append(exprBtn, resBtn, actions);
      historyListEl.append(li);
    });
  }

  function refreshHistoryFromStore() {
    historyItems = bridge.historyStore.getAll();
    renderHistory();
  }

  /* ==================== Toolbar Roving Tabindex Fallback (modern-web-guidance: toolbar) ==================== */
  function initToolbar() {
    // Keep input focused when clicking toolbar buttons with mouse
    symbolToolbar.addEventListener('mousedown', function (event) {
      if (event.target.closest('button')) {
        event.preventDefault();
      }
    });

    symbolToolbar.addEventListener('click', function (event) {
      var btn = event.target.closest('button');
      if (!btn || btn.getAttribute('aria-disabled') === 'true') return;

      var action = btn.getAttribute('data-action');
      if (action === 'ans') {
        if (historyItems.length > 0) {
          insertAtSelection(historyItems[0].rawResult, 'symbol');
        }
        return;
      }
      if (action === 'backspace') {
        handleBackspace();
        return;
      }
      if (action === 'clear') {
        historyCursor = -1;
        setInputValueAndCaret('', 0);
        return;
      }

      var insertText = btn.getAttribute('data-insert');
      if (insertText) {
        insertAtSelection(insertText, btn.getAttribute('data-kind') || 'symbol');
      }
    });

    if (!('focusGroup' in HTMLElement.prototype)) {
      var items = Array.prototype.slice.call(symbolToolbar.querySelectorAll('button'));
      items.forEach(function (b, i) {
        b.tabIndex = i === 0 ? 0 : -1;
      });
      symbolToolbar.addEventListener('focusin', function (event) {
        if (items.indexOf(event.target) !== -1) {
          items.forEach(function (b) {
            b.tabIndex = b === event.target ? 0 : -1;
          });
        }
      });
      symbolToolbar.addEventListener('keydown', function (event) {
        var rtl = getComputedStyle(symbolToolbar).direction === 'rtl';
        var step = 0;
        if (event.key === 'ArrowRight') step = rtl ? -1 : 1;
        else if (event.key === 'ArrowLeft') step = rtl ? 1 : -1;
        else if (event.key === 'Home') step = -items.length;
        else if (event.key === 'End') step = items.length;
        else return;

        var currentIdx = items.indexOf(document.activeElement);
        if (currentIdx === -1) return;
        event.preventDefault();

        var nextIdx;
        if (event.key === 'Home') nextIdx = 0;
        else if (event.key === 'End') nextIdx = items.length - 1;
        else nextIdx = (currentIdx + step + items.length) % items.length;

        items[nextIdx].focus();
      });
    }
  }

  /* ==================== Form, IME-safe Enter, Keyboard Shortcuts ==================== */
  calcForm.addEventListener('submit', function (event) {
    event.preventDefault();
    if (commitCurrentExpression()) {
      exprInput.focus();
    }
  });

  exprInput.addEventListener('input', function () {
    historyCursor = -1;
    updateLivePreview();
  });

  // IME-safe Enter handling (modern-web-guidance: ime-safe-enter-submit)
  exprInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && currentEval.ok) {
        var resultText = currentEval.rawResult;
        commitCurrentExpression();
        writeClipboard(resultText).then(function (ok) {
          if (ok) {
            bridge.showToast('已复制结果: ' + resultText);
          }
          bridge.hideMainWindow(true);
        });
        return;
      }
      calcForm.requestSubmit();
      return;
    }

    if (event.key === 'ArrowUp' && historyItems.length > 0) {
      event.preventDefault();
      historyCursor = Math.min(historyCursor + 1, historyItems.length - 1);
      setInputValueAndCaret(historyItems[historyCursor].expression);
      return;
    }

    if (event.key === 'ArrowDown' && historyCursor >= 0) {
      event.preventDefault();
      historyCursor -= 1;
      if (historyCursor < 0) {
        setInputValueAndCaret('', 0);
      } else {
        setInputValueAndCaret(historyItems[historyCursor].expression);
      }
    }
  });

  clearHistoryBtn.addEventListener('click', function () {
    if (clearHistoryBtn.getAttribute('aria-disabled') === 'true') return;
    historyItems = bridge.historyStore.clear();
    historyCursor = -1;
    renderHistory();
    exprInput.focus();
  });

  window.addEventListener('quick-calc:history-updated', refreshHistoryFromStore);

  /* ==================== ZTools Entry Lifecycle ==================== */
  initTheme();
  initToolbar();
  refreshHistoryFromStore();

  bridge.onPluginEnter(function (action) {
    refreshHistoryFromStore();
    bridge.setExpendHeight(PANEL_HEIGHT);

    var payload = action && typeof action.payload === 'string' ? action.payload.trim() : '';
    var code = action && action.code ? action.code : '';

    if (code === 'quick-calc-push' && payload) {
      historyCursor = -1;
      setInputValueAndCaret(payload, payload.length);
      return;
    }

    // Entered via keyword ('速算', 'calc', etc.) or header click without push payload
    if (payload && bridge.classifyMainPushInput(payload).kind !== 'ignore') {
      historyCursor = -1;
      setInputValueAndCaret(payload, payload.length);
      return;
    }

    updateLivePreview();
    exprInput.focus();
  });
})();
