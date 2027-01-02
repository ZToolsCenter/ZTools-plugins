(function () {
  'use strict';

  var PANEL_HEIGHT = 480;
  var FEATURE_PREFIX = 'bm_';

  function createFallbackBridge() {
    var UrlParser = window.QuickUrlParser;
    var Bookmarks = window.QuickUrlBookmarks;
    var SearchEngines = window.QuickUrlSearchEngines;
    var store = Bookmarks.createBookmarkStore(window.localStorage);

    return {
      parseBrowserTarget: function (raw) {
        return UrlParser.parseBrowserTarget(raw);
      },
      matchBookmarks: function (raw, list, opts) {
        return Bookmarks.matchBookmarks(raw, list, opts);
      },
      isBlockedQuery: Bookmarks.isBlockedQuery,
      parseCustomKeywordsInput: Bookmarks.parseCustomKeywordsInput,
      bookmarkStore: store,
      addBookmarkAndSync: function (rawInput, extra) {
        return store.addFromInput(rawInput, extra);
      },
      updateBookmarkAndSync: function (id, patch) {
        return store.update(id, patch);
      },
      removeBookmarkAndSync: function (id) {
        return store.remove(id);
      },
      clearBookmarksAndSync: function () {
        return store.clear();
      },
      syncDynamicFeatures: function () {
        return { addedOrUpdated: 0, removed: 0, total: 0 };
      },
      removeDynamicFeature: function () {
        return false;
      },
      openTarget: function (target) {
        var parsed = typeof target === 'string' ? UrlParser.parseBrowserTarget(target) : target;
        if (!parsed || !parsed.ok) {
          return { ok: false, error: '无法识别的链接格式' };
        }
        try {
          if (parsed.scheme === 'http' || parsed.scheme === 'https') {
            window.open(parsed.openUrl, '_blank', 'noopener,noreferrer');
          }
          return { ok: true, method: 'browser-preview', openUrl: parsed.openUrl };
        } catch (e) {
          return { ok: false, error: '预览打开失败' };
        }
      },
      getSearchEngineByCode: function (code) {
        return SearchEngines ? SearchEngines.getEngineByCode(code) : null;
      },
      buildSearchUrl: function (engineOrCode, rawQuery) {
        return SearchEngines
          ? SearchEngines.buildSearchUrl(engineOrCode, rawQuery)
          : { ok: false, reason: 'unknown-engine', error: '未知的搜索引擎' };
      },
      readClipboardText: async function () {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
          try {
            return await navigator.clipboard.readText();
          } catch (e) {}
        }
        return '';
      },
      copyText: function () {
        return false;
      },
      showToast: function () {
        return Promise.resolve();
      },
      outPlugin: function () {
        return Promise.resolve(false);
      },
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
        var code = params.get('code') || 'manage-bookmarks';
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

  var bridge = window.quickUrlBridge || createFallbackBridge();
  var isHostRuntime = Boolean(window.quickUrlBridge && window.ztools);

  var urlForm = document.getElementById('url-form');
  var urlInput = document.getElementById('url-input');
  var clearInputBtn = document.getElementById('clear-input-btn');
  var targetPreview = document.getElementById('target-preview');
  var targetBadge = document.getElementById('target-badge');
  var targetDisplay = document.getElementById('target-display');
  var bookmarkBtn = document.getElementById('bookmark-btn');
  var bookmarkBtnLabel = document.getElementById('bookmark-btn-label');
  var visitBtn = document.getElementById('visit-btn');
  var tokenStrip = document.getElementById('token-strip');
  var tokenChips = document.getElementById('token-chips');

  var categoryTabs = document.querySelectorAll('.cat-tab');
  var filterInput = document.getElementById('filter-input');
  var clearAllBtn = document.getElementById('clear-all-btn');
  var bookmarksCountEl = document.getElementById('bookmarks-count');
  var bookmarkListEl = document.getElementById('bookmark-list');
  var bookmarksEmptyEl = document.getElementById('bookmarks-empty');
  var emptyPrimaryEl = document.getElementById('empty-primary');
  var emptyHintsEl = document.getElementById('empty-hints');
  var emptyExamplesEl = document.getElementById('empty-examples');
  var toastRegion = document.getElementById('toast-region');

  var editDialog = document.getElementById('edit-dialog');
  var editForm = document.getElementById('edit-form');
  var editTitleInput = document.getElementById('edit-title-input');
  var editUrlInput = document.getElementById('edit-url-input');
  var editKeywordsInput = document.getElementById('edit-keywords-input');
  var editAutoTokensEl = document.getElementById('edit-auto-tokens');
  var editErrorEl = document.getElementById('edit-error');
  var editCancelBtn = document.getElementById('edit-cancel-btn');
  var editCloseX = document.getElementById('edit-close-x');

  var allBookmarks = [];
  var activeCategory = 'all';
  var highlightedBookmarkId = '';
  var editingBookmarkId = '';
  var clearAllArmed = false;
  var clearAllTimer = null;
  var toastTimer = null;
  var copyTimers = new WeakMap();
  var lastAnnouncement = '';

  /* ==================== Theme Sync (modern-web-guidance: dark-mode) ==================== */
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

  /* ==================== Toast & Silent Exit Sequence ==================== */
  function showPanelToast(message, tone) {
    clearTimeout(toastTimer);
    toastRegion.textContent = message;
    if (tone) {
      toastRegion.setAttribute('data-tone', tone);
    } else {
      toastRegion.removeAttribute('data-tone');
    }
    toastRegion.setAttribute('data-visible', 'true');
    toastTimer = setTimeout(function () {
      toastRegion.removeAttribute('data-visible');
    }, 2200);
  }

  // Must exit plugin BEFORE hiding main window because ZTools outPlugin focuses mainWindow.
  async function finishSilentAction(restorePrevWindow) {
    try {
      await bridge.outPlugin(false);
    } catch (e) {}
    try {
      await bridge.hideMainWindow(restorePrevWindow);
    } catch (e2) {}
  }

  async function handleQuickSearch(code, action) {
    var queryText = '';
    if (action && action.type === 'over' && typeof action.payload === 'string' && action.payload.trim()) {
      queryText = action.payload;
    } else if (typeof bridge.readClipboardText === 'function') {
      try {
        queryText = await bridge.readClipboardText();
      } catch (e) {
        queryText = '';
      }
    }

    var built = bridge.buildSearchUrl(code, queryText);
    if (!built || !built.ok) {
      bridge.showToast((built && built.error) || '剪贴板暂无可搜索的文本', { type: 'warning' });
      await finishSilentAction(true);
      return;
    }

    var openRes = bridge.openTarget(built.openUrl);
    if (!openRes || !openRes.ok) {
      bridge.showToast((openRes && openRes.error) || '调用系统默认浏览器失败', { type: 'error' });
      await finishSilentAction(true);
      return;
    }

    await finishSilentAction(false);
  }

  function extractTargetFromAction(action) {
    if (!action) return '';
    if (Array.isArray(action.payload) && action.payload.length > 0) {
      var firstFile = action.payload[0];
      if (firstFile && typeof firstFile.path === 'string') {
        return firstFile.path.trim();
      }
    }
    if (typeof action.payload === 'string') {
      return action.payload.trim();
    }
    return '';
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
      } catch (e) {}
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

    if (tip) tip.textContent = '';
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
        if (tip) tip.textContent = '';
      }, 1800)
    );
  }

  async function copyFromTarget(button, targetEl) {
    if (!button || !targetEl) return;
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
          copyFromTarget(event.source, event.target);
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
        copyFromTarget(button, target);
      }
    });
  }

  /* ==================== Composer Preview & Actions ==================== */
  function renderTokenChips(container, tokens) {
    container.textContent = '';
    if (!Array.isArray(tokens) || tokens.length === 0) return;
    tokens.forEach(function (tok) {
      var chip = document.createElement('span');
      chip.className = 'token-chip';
      chip.textContent = tok;
      container.append(chip);
    });
  }

  function updateComposerState() {
    var raw = urlInput.value;
    var trimmed = raw.trim();
    clearInputBtn.hidden = raw.length === 0;

    if (!trimmed) {
      targetPreview.setAttribute('data-state', 'empty');
      targetBadge.textContent = '支持全类型';
      targetDisplay.textContent = '支持 http(s)、IP/端口、localhost、局域网及本地网页路径';
      visitBtn.setAttribute('aria-disabled', 'true');
      bookmarkBtn.setAttribute('aria-disabled', 'true');
      bookmarkBtn.setAttribute('data-bookmarked', 'false');
      bookmarkBtnLabel.textContent = '网址收藏';
      tokenStrip.hidden = true;
      return;
    }

    var parsed = bridge.parseBrowserTarget(trimmed);
    if (parsed && parsed.ok) {
      var existing = bridge.bookmarkStore.findByCanonicalKey(parsed.canonicalKey);
      targetPreview.setAttribute('data-state', 'ready');
      targetBadge.textContent = parsed.label;
      targetDisplay.textContent = parsed.openUrl;
      visitBtn.setAttribute('aria-disabled', 'false');
      bookmarkBtn.setAttribute('aria-disabled', 'false');

      if (existing) {
        bookmarkBtn.setAttribute('data-bookmarked', 'true');
        bookmarkBtnLabel.textContent = '已收藏';
      } else {
        bookmarkBtn.setAttribute('data-bookmarked', 'false');
        bookmarkBtnLabel.textContent = '网址收藏';
      }

      if (parsed.displayTokens && parsed.displayTokens.length > 0) {
        renderTokenChips(tokenChips, parsed.displayTokens);
        tokenStrip.hidden = false;
      } else {
        tokenStrip.hidden = true;
      }
      return;
    }

    visitBtn.setAttribute('aria-disabled', 'true');
    bookmarkBtn.setAttribute('aria-disabled', 'true');
    bookmarkBtn.setAttribute('data-bookmarked', 'false');
    bookmarkBtnLabel.textContent = '网址收藏';
    tokenStrip.hidden = true;

    if (bridge.isBlockedQuery(trimmed)) {
      targetPreview.setAttribute('data-state', 'blocked');
      targetBadge.textContent = '已屏蔽前缀';
      targetDisplay.textContent = '已屏蔽 http / 盘符 / 通用目录等噪音词，请继续输入域名、端口或文件夹名';
      return;
    }

    var matched = bridge.matchBookmarks(trimmed, allBookmarks, { limit: 6 });
    targetPreview.setAttribute('data-state', 'search');
    targetBadge.textContent = '匹配收藏';
    targetDisplay.textContent = matched.length > 0
      ? '匹配到 ' + matched.length + ' 条收藏，或继续输入完整链接/本地路径'
      : '未识别为网址或本地网页路径，请检查输入格式';
  }

  function handleVisitCurrent() {
    var raw = urlInput.value.trim();
    if (!raw) return;
    var parsed = bridge.parseBrowserTarget(raw);
    if (!parsed || !parsed.ok) {
      showPanelToast('请输入有效的网址或本地网页文件路径', 'error');
      urlInput.focus();
      return;
    }

    var res = bridge.openTarget(parsed);
    if (!res.ok) {
      showPanelToast(res.error || '调用系统默认浏览器失败', 'error');
      return;
    }

    var existing = bridge.bookmarkStore.findByCanonicalKey(parsed.canonicalKey);
    if (existing) {
      allBookmarks = bridge.bookmarkStore.markVisited(existing.id);
      renderBookmarks();
    }

    if (isHostRuntime) {
      finishSilentAction(false);
    } else {
      showPanelToast('已调用浏览器打开：' + parsed.displayUrl);
    }
  }

  function handleBookmarkCurrent() {
    var raw = urlInput.value.trim();
    if (!raw) return;
    var parsed = bridge.parseBrowserTarget(raw);
    if (!parsed || !parsed.ok) {
      showPanelToast('请输入有效的网址或本地网页文件路径后再收藏', 'error');
      return;
    }

    var existing = bridge.bookmarkStore.findByCanonicalKey(parsed.canonicalKey);
    if (existing) {
      openEditDialog(existing);
      return;
    }

    var res = bridge.addBookmarkAndSync(raw);
    if (!res.ok) {
      showPanelToast(res.error || '收藏失败', 'error');
      return;
    }

    allBookmarks = res.items;
    highlightedBookmarkId = res.bookmark.id;
    updateComposerState();
    renderBookmarks();

    var tokenPreview = (res.bookmark.displayTokens || []).slice(0, 3).join(' / ');
    showPanelToast('已收藏「' + res.bookmark.title + '」' + (tokenPreview ? ' · 快捷词：' + tokenPreview : ''));
  }

  /* ==================== Bookmarks Filtering & Rendering ==================== */
  function createKindIcon(kind) {
    var ns = 'http://www.w3.org/2000/svg';
    var wrap = document.createElement('span');
    wrap.className = 'bm-kind-icon';
    wrap.setAttribute('data-kind', kind || 'web');
    wrap.setAttribute('aria-hidden', 'true');

    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');

    if (kind === 'local-file') {
      var doc = document.createElementNS(ns, 'path');
      doc.setAttribute('d', 'M4 2.5H9.2L12 5.3V13.5H4V2.5Z');
      doc.setAttribute('stroke', 'currentColor');
      doc.setAttribute('stroke-width', '1.35');
      doc.setAttribute('stroke-linejoin', 'round');
      var fold = document.createElementNS(ns, 'path');
      fold.setAttribute('d', 'M9 2.5V5.5H12');
      fold.setAttribute('stroke', 'currentColor');
      fold.setAttribute('stroke-width', '1.35');
      fold.setAttribute('stroke-linejoin', 'round');
      svg.append(doc, fold);
    } else if (kind === 'localhost' || kind === 'lan-ip') {
      var box1 = document.createElementNS(ns, 'rect');
      box1.setAttribute('x', '2.5');
      box1.setAttribute('y', '3');
      box1.setAttribute('width', '11');
      box1.setAttribute('height', '4.2');
      box1.setAttribute('rx', '1.2');
      box1.setAttribute('stroke', 'currentColor');
      box1.setAttribute('stroke-width', '1.3');
      var box2 = document.createElementNS(ns, 'rect');
      box2.setAttribute('x', '2.5');
      box2.setAttribute('y', '8.8');
      box2.setAttribute('width', '11');
      box2.setAttribute('height', '4.2');
      box2.setAttribute('rx', '1.2');
      box2.setAttribute('stroke', 'currentColor');
      box2.setAttribute('stroke-width', '1.3');
      svg.append(box1, box2);
    } else {
      var circle = document.createElementNS(ns, 'circle');
      circle.setAttribute('cx', '8');
      circle.setAttribute('cy', '8');
      circle.setAttribute('r', '5.5');
      circle.setAttribute('stroke', 'currentColor');
      circle.setAttribute('stroke-width', '1.3');
      var hLine = document.createElementNS(ns, 'path');
      hLine.setAttribute('d', 'M2.7 8H13.3');
      hLine.setAttribute('stroke', 'currentColor');
      hLine.setAttribute('stroke-width', '1.2');
      var meridian = document.createElementNS(ns, 'ellipse');
      meridian.setAttribute('cx', '8');
      meridian.setAttribute('cy', '8');
      meridian.setAttribute('rx', '2.4');
      meridian.setAttribute('ry', '5.5');
      meridian.setAttribute('stroke', 'currentColor');
      meridian.setAttribute('stroke-width', '1.2');
      svg.append(circle, hLine, meridian);
    }

    wrap.append(svg);
    return wrap;
  }

  function createActionSvg(type) {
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
      var p = document.createElementNS(ns, 'path');
      p.setAttribute('d', 'M10.5 5.5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7');
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', '1.35');
      p.setAttribute('stroke-linecap', 'round');
      svg.append(rect, p);
    } else if (type === 'check') {
      svg.classList.add('icon-check');
      var check = document.createElementNS(ns, 'path');
      check.setAttribute('d', 'M3.5 8.5L6.5 11.5L12.5 4.8');
      check.setAttribute('stroke', 'currentColor');
      check.setAttribute('stroke-width', '1.6');
      check.setAttribute('stroke-linecap', 'round');
      check.setAttribute('stroke-linejoin', 'round');
      svg.append(check);
    } else if (type === 'edit') {
      var pen = document.createElementNS(ns, 'path');
      pen.setAttribute('d', 'M11.2 2.8L13.2 4.8L5.4 12.6L2.8 13.2L3.4 10.6L11.2 2.8Z');
      pen.setAttribute('stroke', 'currentColor');
      pen.setAttribute('stroke-width', '1.3');
      pen.setAttribute('stroke-linejoin', 'round');
      svg.append(pen);
    } else if (type === 'delete') {
      var cross = document.createElementNS(ns, 'path');
      cross.setAttribute('d', 'M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5');
      cross.setAttribute('stroke', 'currentColor');
      cross.setAttribute('stroke-width', '1.45');
      cross.setAttribute('stroke-linecap', 'round');
      svg.append(cross);
    }
    return svg;
  }

  function matchesCategory(bm, cat) {
    if (cat === 'all') return true;
    if (cat === 'web') return bm.kind === 'web' || bm.kind === 'browser-internal';
    if (cat === 'service') return bm.kind === 'localhost' || bm.kind === 'lan-ip';
    if (cat === 'local-file') return bm.kind === 'local-file';
    return true;
  }

  function getFilteredBookmarks() {
    var byCategory = allBookmarks.filter(function (bm) {
      return matchesCategory(bm, activeCategory);
    });

    var query = filterInput.value.trim();
    if (!query) {
      return { items: byCategory, blocked: false };
    }
    if (bridge.isBlockedQuery(query)) {
      return { items: [], blocked: true };
    }
    if (query.length < 2) {
      return { items: byCategory, blocked: false };
    }

    var matched = bridge.matchBookmarks(query, byCategory, { limit: 100 });
    return {
      items: matched.map(function (m) {
        return m.bookmark;
      }),
      blocked: false
    };
  }

  function renderBookmarks() {
    bookmarksCountEl.textContent = String(allBookmarks.length);
    clearAllBtn.setAttribute('aria-disabled', allBookmarks.length === 0 ? 'true' : 'false');

    var res = getFilteredBookmarks();
    var visible = res.items;

    bookmarkListEl.textContent = '';

    if (visible.length === 0) {
      bookmarkListEl.hidden = true;
      bookmarksEmptyEl.hidden = false;

      if (res.blocked) {
        emptyPrimaryEl.textContent = '已屏蔽「' + filterInput.value.trim() + '」等通用前缀或路径词';
        emptyHintsEl.textContent = '为防误匹配，请改搜域名（如 github）、端口（如 5173）、本地根文件夹名或备注名。';
        emptyExamplesEl.hidden = true;
      } else if (allBookmarks.length > 0) {
        emptyPrimaryEl.textContent = '当前筛选条件没有匹配的收藏';
        emptyHintsEl.textContent = '可尝试更换关键词、切换上方分类，或点编辑补充自定义关键词。';
        emptyExamplesEl.hidden = true;
      } else {
        emptyPrimaryEl.textContent = '暂无网址收藏，在 ZTools 输入框直接点「网址收藏」按钮或在此添加。';
        emptyHintsEl.textContent = '收藏后会自动注册快捷按钮：输入域名、端口或本地根文件夹名即可命中，自动屏蔽 http 与系统路径。';
        emptyExamplesEl.hidden = false;
      }
      return;
    }

    bookmarkListEl.hidden = false;
    bookmarksEmptyEl.hidden = true;

    visible.forEach(function (bm, index) {
      var li = document.createElement('li');
      li.className = 'bookmark-item';
      li.setAttribute('data-id', bm.id);
      if (bm.id === highlightedBookmarkId) {
        li.setAttribute('data-highlighted', 'true');
      }

      var openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'bookmark-open-btn';
      openBtn.title = '调用默认浏览器访问：' + bm.displayUrl;
      openBtn.addEventListener('click', function () {
        var openRes = bridge.openTarget(bm.url);
        if (!openRes.ok) {
          showPanelToast(openRes.error || '无法打开该收藏', 'error');
          return;
        }
        allBookmarks = bridge.bookmarkStore.markVisited(bm.id);
        renderBookmarks();
        if (isHostRuntime) {
          finishSilentAction(false);
        } else {
          showPanelToast('已调用浏览器打开：' + bm.displayUrl);
        }
      });

      var info = document.createElement('div');
      info.className = 'bm-info';

      var titleLine = document.createElement('div');
      titleLine.className = 'bm-title-line';

      var titleSpan = document.createElement('span');
      titleSpan.className = 'bm-title';
      titleSpan.textContent = bm.title;
      titleLine.append(titleSpan);

      var pills = [].concat(bm.customKeywords || [], bm.displayTokens || []);
      var uniquePills = [];
      var pillSeen = new Set();
      for (var p = 0; p < pills.length; p++) {
        var lower = String(pills[p]).toLowerCase();
        if (!pillSeen.has(lower)) {
          pillSeen.add(lower);
          uniquePills.push(pills[p]);
        }
        if (uniquePills.length >= 3) break;
      }
      if (uniquePills.length > 0) {
        var tokensWrap = document.createElement('div');
        tokensWrap.className = 'bm-tokens';
        uniquePills.forEach(function (tok) {
          var pill = document.createElement('span');
          pill.className = 'bm-token-pill';
          pill.textContent = tok;
          tokensWrap.append(pill);
        });
        titleLine.append(tokensWrap);
      }

      var urlSpan = document.createElement('span');
      urlSpan.className = 'bm-url';
      urlSpan.id = 'bm-url-' + index;
      urlSpan.textContent = bm.displayUrl;
      urlSpan.setAttribute('data-raw-value', bm.localPath || bm.url);

      info.append(titleLine, urlSpan);
      openBtn.append(createKindIcon(bm.kind), info);

      var actions = document.createElement('div');
      actions.className = 'row-actions';

      var copyWrap = document.createElement('span');
      copyWrap.className = 'copy-wrap';

      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'row-icon-btn row-copy-btn';
      copyBtn.setAttribute('command', '--copy');
      copyBtn.setAttribute('commandfor', urlSpan.id);
      copyBtn.setAttribute('aria-label', '复制链接 ' + bm.displayUrl);
      copyBtn.title = '复制链接';
      copyBtn.append(createActionSvg('copy'), createActionSvg('check'));

      var tip = document.createElement('span');
      tip.className = 'copy-tip';
      tip.setAttribute('role', 'status');
      copyWrap.append(copyBtn, tip);

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'row-icon-btn';
      editBtn.setAttribute('aria-label', '编辑收藏 ' + bm.title);
      editBtn.title = '编辑名称与自定义关键词';
      editBtn.append(createActionSvg('edit'));
      editBtn.addEventListener('click', function () {
        openEditDialog(bm);
      });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'row-icon-btn row-del-btn';
      delBtn.setAttribute('aria-label', '删除收藏 ' + bm.title);
      delBtn.title = '取消收藏';
      delBtn.append(createActionSvg('delete'));
      delBtn.addEventListener('click', function () {
        allBookmarks = bridge.removeBookmarkAndSync(bm.id);
        if (highlightedBookmarkId === bm.id) highlightedBookmarkId = '';
        updateComposerState();
        renderBookmarks();
      });

      actions.append(copyWrap, editBtn, delBtn);
      li.append(openBtn, actions);
      bookmarkListEl.append(li);
    });
  }

  /* ==================== Edit Modal Dialog (modern-web-guidance: dialog) ==================== */
  function openEditDialog(bookmark) {
    editingBookmarkId = bookmark.id;
    editTitleInput.value = bookmark.title || '';
    editUrlInput.value = bookmark.localPath || bookmark.displayUrl || bookmark.url || '';
    editKeywordsInput.value = (bookmark.customKeywords || []).join(' ');
    editErrorEl.hidden = true;
    editErrorEl.textContent = '';

    renderTokenChips(editAutoTokensEl, bookmark.displayTokens || []);
    if (editAutoTokensEl.childElementCount === 0) {
      var none = document.createElement('span');
      none.className = 'token-strip-label';
      none.textContent = '无（请在上方补充自定义关键词）';
      editAutoTokensEl.append(none);
    }

    editDialog.showModal();
    editTitleInput.focus();
  }

  editUrlInput.addEventListener('input', function () {
    var parsed = bridge.parseBrowserTarget(editUrlInput.value.trim());
    if (parsed && parsed.ok) {
      renderTokenChips(editAutoTokensEl, parsed.displayTokens || []);
    }
  });

  editForm.addEventListener('submit', function (event) {
    event.preventDefault();
    if (!editingBookmarkId) {
      editDialog.close('cancel');
      return;
    }

    var res = bridge.updateBookmarkAndSync(editingBookmarkId, {
      title: editTitleInput.value,
      url: editUrlInput.value,
      customKeywords: editKeywordsInput.value
    });

    if (!res.ok) {
      editErrorEl.textContent = res.error || '保存失败';
      editErrorEl.hidden = false;
      return;
    }

    allBookmarks = res.items;
    highlightedBookmarkId = editingBookmarkId;
    editDialog.close('save');
    updateComposerState();
    renderBookmarks();
    showPanelToast('已更新收藏「' + res.bookmark.title + '」');
  });

  editCancelBtn.addEventListener('click', function () {
    editDialog.close('cancel');
  });

  editCloseX.addEventListener('click', function () {
    editDialog.close('cancel');
  });

  editDialog.addEventListener('close', function () {
    var reason = editDialog.returnValue;
    editDialog.returnValue = '';
    editingBookmarkId = '';
    void reason;
  });

  // Fallback light dismiss when browser lacks <dialog closedby="any">
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    var outside = function (e, dialog) {
      var r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    var pressedOutside = false;
    editDialog.addEventListener('pointerdown', function (e) {
      pressedOutside = outside(e, editDialog);
    });
    editDialog.addEventListener('pointerup', function (e) {
      if (pressedOutside && outside(e, editDialog)) {
        editDialog.close('');
      }
    });
  }

  /* ==================== Event Wiring & IME-Safe Enter ==================== */
  urlForm.addEventListener('submit', function (event) {
    event.preventDefault();
    handleVisitCurrent();
  });

  urlInput.addEventListener('input', function () {
    updateComposerState();
  });

  // IME-safe Enter handling (modern-web-guidance: ime-safe-enter-submit)
  urlInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      urlForm.requestSubmit();
      return;
    }

    if ((event.ctrlKey || event.metaKey) && (event.key === 'd' || event.key === 'D' || event.key === 's' || event.key === 'S')) {
      event.preventDefault();
      handleBookmarkCurrent();
    }
  });

  clearInputBtn.addEventListener('click', function () {
    urlInput.value = '';
    updateComposerState();
    urlInput.focus();
  });

  bookmarkBtn.addEventListener('click', function () {
    if (bookmarkBtn.getAttribute('aria-disabled') === 'true') return;
    handleBookmarkCurrent();
  });

  categoryTabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      activeCategory = tab.getAttribute('data-cat') || 'all';
      categoryTabs.forEach(function (t) {
        t.setAttribute('aria-selected', t === tab ? 'true' : 'false');
      });
      renderBookmarks();
    });
  });

  filterInput.addEventListener('input', function () {
    renderBookmarks();
  });

  clearAllBtn.addEventListener('click', function () {
    if (clearAllBtn.getAttribute('aria-disabled') === 'true') return;
    if (!clearAllArmed) {
      clearAllArmed = true;
      clearAllBtn.textContent = '确认?';
      clearTimeout(clearAllTimer);
      clearAllTimer = setTimeout(function () {
        clearAllArmed = false;
        clearAllBtn.textContent = '清空';
      }, 2500);
      return;
    }
    clearAllArmed = false;
    clearTimeout(clearAllTimer);
    clearAllBtn.textContent = '清空';
    allBookmarks = bridge.clearBookmarksAndSync();
    highlightedBookmarkId = '';
    updateComposerState();
    renderBookmarks();
    showPanelToast('已清空全部收藏');
  });

  emptyExamplesEl.addEventListener('click', function (event) {
    var btn = event.target.closest('.example-chip');
    if (!btn) return;
    var sample = btn.getAttribute('data-fill') || '';
    if (!sample) return;
    urlInput.value = sample;
    updateComposerState();
    urlInput.focus();
  });

  document.addEventListener('keydown', function (event) {
    if ((event.ctrlKey || event.metaKey) && (event.key === 'f' || event.key === 'F')) {
      event.preventDefault();
      filterInput.focus();
      filterInput.select();
    }
  });

  function syncFromStore() {
    allBookmarks = bridge.bookmarkStore.getAll();
    updateComposerState();
    renderBookmarks();
  }

  window.addEventListener('quick-url:bookmarks-updated', syncFromStore);

  /* ==================== Init & ZTools Entry ==================== */
  initTheme();
  syncFromStore();

  bridge.onPluginEnter(function (action) {
    var code = action && action.code ? String(action.code) : '';
    var targetRaw = extractTargetFromAction(action);

    // 1. Silent shortcut button: 访问链接
    if (code === 'open-url') {
      var parsedOpen = bridge.parseBrowserTarget(targetRaw);
      var openRes = bridge.openTarget(parsedOpen && parsedOpen.ok ? parsedOpen : targetRaw);
      if (!openRes.ok) {
        bridge.showToast(openRes.error || '无法打开该链接', { type: 'error' });
      } else if (parsedOpen && parsedOpen.ok) {
        var existingOpen = bridge.bookmarkStore.findByCanonicalKey(parsedOpen.canonicalKey);
        if (existingOpen) {
          allBookmarks = bridge.bookmarkStore.markVisited(existingOpen.id);
          renderBookmarks();
        }
      }
      finishSilentAction(false);
      return;
    }

    // 2. Silent shortcut button: 网址收藏
    if (code === 'bookmark-url') {
      var saved = bridge.addBookmarkAndSync(targetRaw);
      if (!saved.ok) {
        bridge.showToast(saved.error || '收藏失败，请检查链接格式', { type: 'error' });
      } else {
        allBookmarks = saved.items;
        highlightedBookmarkId = saved.bookmark.id;
        updateComposerState();
        renderBookmarks();
        var tokenPreview = (saved.bookmark.displayTokens || []).slice(0, 3).join(' / ');
        if (saved.added) {
          bridge.showToast(
            '已收藏「' + saved.bookmark.title + '」' + (tokenPreview ? ' · 词：' + tokenPreview : '') + '（约3秒后快捷词生效）',
            { type: 'success' }
          );
        } else {
          bridge.showToast('已在收藏中：' + saved.bookmark.title + '（约3秒后快捷词生效）', { type: 'info' });
        }
      }
      finishSilentAction(true);
      return;
    }

    // 3. Silent dynamic bookmark shortcut button: bm_<id>
    if (code.startsWith(FEATURE_PREFIX)) {
      var bmId = code.slice(FEATURE_PREFIX.length);
      var currentList = bridge.bookmarkStore.getAll();
      var bm = currentList.find(function (item) {
        return item.id === bmId;
      });
      if (!bm) {
        bridge.removeDynamicFeature(code);
        bridge.showToast('该收藏已删除或失效', { type: 'warning' });
        finishSilentAction(true);
        return;
      }

      var bmRes = bridge.openTarget(bm.url);
      if (!bmRes.ok) {
        bridge.showToast(bmRes.error || '打开收藏失败', { type: 'error' });
      } else {
        allBookmarks = bridge.bookmarkStore.markVisited(bm.id);
        renderBookmarks();
      }
      finishSilentAction(false);
      return;
    }

    // 4. Silent clipboard / over-text quick search: search-google / search-bing / search-baidu
    if (bridge.getSearchEngineByCode && bridge.getSearchEngineByCode(code)) {
      handleQuickSearch(code, action);
      return;
    }

    // 5. Management panel: 网址快开 (manage-bookmarks)
    allBookmarks = bridge.bookmarkStore.getAll();
    bridge.syncDynamicFeatures();
    bridge.setExpendHeight(PANEL_HEIGHT);

    if (targetRaw) {
      var parsed = bridge.parseBrowserTarget(targetRaw);
      if (parsed && parsed.ok) {
        urlInput.value = targetRaw;
        var existing = bridge.bookmarkStore.findByCanonicalKey(parsed.canonicalKey);
        highlightedBookmarkId = existing ? existing.id : '';
      } else if (!bridge.isBlockedQuery(targetRaw) && bridge.matchBookmarks(targetRaw, allBookmarks, { limit: 1 }).length > 0) {
        filterInput.value = targetRaw;
      }
    }

    updateComposerState();
    renderBookmarks();
    urlInput.focus();
  });
})();
