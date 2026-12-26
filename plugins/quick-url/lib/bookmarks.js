(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./url-parser'));
  } else {
    root.QuickUrlBookmarks = factory(root.QuickUrlParser);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (UrlParser) {
  'use strict';

  var STORAGE_KEY = 'quick-url-bookmarks-v1';

  var BLOCKED_EXACT_QUERIES = new Set([
    'http', 'https', 'http:', 'https:', 'http://', 'https://',
    'file', 'file:', 'file://', 'file:///',
    'ftp', 'ftp:', 'ftp://',
    'www', 'www.',
    'html', 'htm', 'xhtml', 'mhtml', 'mht', 'shtml', 'svg', 'pdf', 'xml',
    'index', 'index.html', 'default', 'home', 'main',
    'com', 'cn', 'net', 'org', 'gov', 'edu', 'io', 'ai', 'app', 'dev',
    'co', 'uk', 'hk', 'tw', 'jp', 'xyz', 'top', 'vip',
    'users', 'desktop', 'documents', 'downloads', 'appdata', 'roaming',
    'windows', 'program files', 'program files (x86)', 'programdata',
    'volumes', 'var', 'tmp', 'temp', 'opt', 'usr', 'etc',
    'dist', 'build', 'public', 'out', 'web', 'site', 'pages', 'page',
    'src', 'static', 'assets', 'output', 'release', 'preview', 'docs',
    'views', 'templates', 'wwwroot', 'htdocs'
  ]);

  function normalizeQueryTerm(term) {
    return String(term || '').trim().toLowerCase();
  }

  function isBlockedTerm(term) {
    var lower = normalizeQueryTerm(term);
    if (!lower) return true;

    // Protocol or www prefix patterns
    if (/^(?:https?|file|ftp)(?::(?:\/{0,3})?)?$/i.test(lower)) return true;
    if (/^https?:\/\//i.test(lower) || /^file:\/\//i.test(lower) || /^ftp:\/\//i.test(lower)) return true;
    if (/^www\.?$/i.test(lower)) return true;

    // Local drive / slash / UNC / home path patterns
    if (/^[a-z]:(?:[\\/]|$)/i.test(lower)) return true;
    if (lower.indexOf('\\') !== -1) return true;
    if (lower.startsWith('/') || lower.startsWith('~/')) return true;

    if (BLOCKED_EXACT_QUERIES.has(lower)) return true;

    return false;
  }

  function isBlockedQuery(rawQuery) {
    if (typeof rawQuery !== 'string') return true;
    var trimmed = rawQuery.trim();
    if (!trimmed) return true;
    if (isBlockedTerm(trimmed)) return true;

    // Check individual space-separated tokens: if all tokens are blocked, reject
    var parts = trimmed.split(/\s+/).filter(Boolean);
    if (parts.length === 0) return true;
    for (var i = 0; i < parts.length; i++) {
      if (isBlockedTerm(parts[i])) {
        return true;
      }
    }
    return false;
  }

  function hasChineseChars(str) {
    return /[\u4e00-\u9fff]/.test(str);
  }

  function isPureAscii(str) {
    return /^[\x20-\x7e]+$/.test(str);
  }

  function tokenizeQuery(rawQuery) {
    if (isBlockedQuery(rawQuery)) return [];
    var parts = rawQuery.trim().split(/\s+/).filter(Boolean);
    var result = [];
    for (var i = 0; i < parts.length; i++) {
      var term = parts[i].toLowerCase();
      // Minimum length guard: 2 chars (or 1 Chinese char? Plan says min length 2)
      if (term.length < 2) return [];
      result.push(term);
    }
    return result;
  }

  function sanitizeTitleForSearch(title) {
    return String(title || '')
      .toLowerCase()
      .replace(/https?:\/\//g, ' ')
      .replace(/file:\/\//g, ' ')
      .replace(/[a-z]:[\\/]/gi, ' ')
      .replace(/\b(?:html|htm|xhtml|mhtml|mht|shtml|index|dist|build|public|desktop|users)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseCustomKeywordsInput(raw) {
    if (Array.isArray(raw)) {
      return dedupeKeywords(raw);
    }
    if (typeof raw !== 'string') return [];
    return dedupeKeywords(raw.split(/[\s,，、;；]+/));
  }

  function dedupeKeywords(list) {
    var out = [];
    var seen = new Set();
    for (var i = 0; i < list.length; i++) {
      var val = String(list[i] || '').trim();
      if (!val) continue;
      var lower = val.toLowerCase();
      if (isBlockedTerm(lower)) continue;
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(val);
    }
    return out;
  }

  function scoreCandidateAgainstTerm(candidateLower, term) {
    if (!candidateLower || !term) return 0;
    if (candidateLower === term) return 100;
    if (candidateLower.startsWith(term)) return 80;

    // 2-char pure ASCII queries only allow exact or prefix match (prevents 'it' hitting 'github')
    if (term.length === 2 && isPureAscii(term) && !hasChineseChars(term)) {
      // Allow word boundary after ':' for port searches like ':5' (already min len 2) or segment boundary after '-' / '.'?
      // Plan: "2 字符纯 ASCII 查询仅允许精确或前缀匹配（防止 `it` 误命中 `github`）"
      return 0;
    }

    // Word boundary match (after . - _ : /)
    var escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    var boundaryRe = new RegExp('(?:^|[.\\-_:/\\s])' + escaped);
    if (boundaryRe.test(candidateLower)) {
      return 65;
    }

    // Substring match for >= 3 ASCII or >= 2 Chinese
    if (term.length >= 3 || hasChineseChars(term)) {
      if (candidateLower.indexOf(term) !== -1) {
        return 45;
      }
    }
    return 0;
  }

  function matchSingleBookmark(bookmark, queryTerms) {
    if (!bookmark || !queryTerms || queryTerms.length === 0) return null;

    var candidates = [];
    var autoTokens = Array.isArray(bookmark.autoTokens) ? bookmark.autoTokens : [];
    for (var i = 0; i < autoTokens.length; i++) {
      var tok = String(autoTokens[i] || '').trim();
      if (tok && !isBlockedTerm(tok)) {
        candidates.push({ text: tok, lower: tok.toLowerCase(), weight: 1.0 });
      }
    }

    var customKws = Array.isArray(bookmark.customKeywords) ? bookmark.customKeywords : [];
    for (var j = 0; j < customKws.length; j++) {
      var kw = String(customKws[j] || '').trim();
      if (kw && !isBlockedTerm(kw)) {
        candidates.push({ text: kw, lower: kw.toLowerCase(), weight: 1.05 });
      }
    }

    if (bookmark.hasCustomTitle) {
      var cleanTitle = sanitizeTitleForSearch(bookmark.title);
      if (cleanTitle && !isBlockedTerm(cleanTitle)) {
        candidates.push({ text: bookmark.title, lower: cleanTitle, weight: 0.92 });
      }
    }

    if (candidates.length === 0) return null;

    var totalScore = 0;
    var bestMatchLabel = '';

    for (var t = 0; t < queryTerms.length; t++) {
      var term = queryTerms[t];
      var bestTermScore = 0;
      var termMatchedLabel = '';

      for (var c = 0; c < candidates.length; c++) {
        var cand = candidates[c];
        var base = scoreCandidateAgainstTerm(cand.lower, term);
        if (base > 0) {
          var weighted = Math.round(base * cand.weight);
          if (weighted > bestTermScore) {
            bestTermScore = weighted;
            termMatchedLabel = cand.text;
          }
        }
      }

      if (bestTermScore === 0) {
        return null; // AND semantics across space-separated terms
      }
      totalScore += bestTermScore;
      if (!bestMatchLabel) bestMatchLabel = termMatchedLabel;
    }

    return {
      bookmark: bookmark,
      score: Math.round(totalScore / queryTerms.length),
      matchedToken: bestMatchLabel
    };
  }

  function matchBookmarks(rawQuery, bookmarks, options) {
    var list = Array.isArray(bookmarks) ? bookmarks : [];
    var limit = options && typeof options.limit === 'number' ? options.limit : 6;
    var terms = tokenizeQuery(rawQuery);
    if (terms.length === 0) return [];

    var matches = [];
    for (var i = 0; i < list.length; i++) {
      var m = matchSingleBookmark(list[i], terms);
      if (m) matches.push(m);
    }

    matches.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      var va = typeof a.bookmark.visitCount === 'number' ? a.bookmark.visitCount : 0;
      var vb = typeof b.bookmark.visitCount === 'number' ? b.bookmark.visitCount : 0;
      if (vb !== va) return vb - va;
      var ta = typeof a.bookmark.lastVisitedAt === 'number' && a.bookmark.lastVisitedAt > 0
        ? a.bookmark.lastVisitedAt
        : (a.bookmark.updatedAt || a.bookmark.createdAt || 0);
      var tb = typeof b.bookmark.lastVisitedAt === 'number' && b.bookmark.lastVisitedAt > 0
        ? b.bookmark.lastVisitedAt
        : (b.bookmark.updatedAt || b.bookmark.createdAt || 0);
      return tb - ta;
    });

    if (limit > 0 && matches.length > limit) {
      return matches.slice(0, limit);
    }
    return matches;
  }

  function sanitizeBookmarkRecord(raw, parserOptions) {
    if (!raw || typeof raw !== 'object') return null;
    var rawUrl = typeof raw.url === 'string' ? raw.url.trim() : '';
    var rawInput = typeof raw.rawInput === 'string' && raw.rawInput.trim() ? raw.rawInput.trim() : rawUrl;
    if (!rawUrl && !rawInput) return null;

    var parsed = UrlParser.parseBrowserTarget(rawUrl || rawInput, parserOptions);
    if (!parsed || !parsed.ok) return null;

    var now = Date.now();
    var rawTitle = typeof raw.title === 'string' ? raw.title.trim() : '';
    var title = rawTitle || parsed.defaultTitle;
    var hasCustomTitle = typeof raw.hasCustomTitle === 'boolean'
      ? raw.hasCustomTitle
      : Boolean(rawTitle && rawTitle !== parsed.defaultTitle);
    var customKeywords = parseCustomKeywordsInput(raw.customKeywords || []);

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : 'bm_' + now + '_' + Math.random().toString(36).slice(2, 8),
      url: parsed.openUrl,
      displayUrl: parsed.displayUrl,
      localPath: parsed.localPath || '',
      canonicalKey: parsed.canonicalKey,
      kind: parsed.kind,
      title: title,
      hasCustomTitle: hasCustomTitle,
      autoTokens: parsed.autoTokens,
      displayTokens: parsed.displayTokens,
      customKeywords: customKeywords,
      createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
      updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
      lastVisitedAt: typeof raw.lastVisitedAt === 'number' && Number.isFinite(raw.lastVisitedAt) ? raw.lastVisitedAt : 0,
      visitCount: typeof raw.visitCount === 'number' && Number.isFinite(raw.visitCount) ? raw.visitCount : 0
    };
  }

  function sanitizeBookmarkList(list, parserOptions) {
    if (!Array.isArray(list)) return [];
    var seen = new Set();
    var cleaned = [];
    for (var i = 0; i < list.length; i++) {
      var item = sanitizeBookmarkRecord(list[i], parserOptions);
      if (!item) continue;
      if (seen.has(item.canonicalKey)) continue;
      seen.add(item.canonicalKey);
      cleaned.push(item);
    }
    return cleaned;
  }

  function createBookmarkStore(storageAdapter, parserOptions) {
    function readRaw() {
      if (!storageAdapter || typeof storageAdapter.getItem !== 'function') {
        return [];
      }
      try {
        var raw = storageAdapter.getItem(STORAGE_KEY);
        if (!raw) return [];
        var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return sanitizeBookmarkList(parsed, parserOptions);
      } catch (e) {
        return [];
      }
    }

    function writeRaw(items) {
      var sanitized = sanitizeBookmarkList(items, parserOptions);
      if (!storageAdapter || typeof storageAdapter.setItem !== 'function') {
        return sanitized;
      }
      try {
        storageAdapter.setItem(STORAGE_KEY, JSON.stringify(sanitized));
      } catch (e) {
        // Ignore quota failures gracefully
      }
      return sanitized;
    }

    function findByCanonicalKey(key) {
      if (!key) return null;
      var items = readRaw();
      for (var i = 0; i < items.length; i++) {
        if (items[i].canonicalKey === key) return items[i];
      }
      return null;
    }

    function findByInput(rawInput) {
      var parsed = UrlParser.parseBrowserTarget(rawInput, parserOptions);
      if (!parsed || !parsed.ok) return null;
      return findByCanonicalKey(parsed.canonicalKey);
    }

    function addFromInput(rawInput, extra) {
      var parsed = UrlParser.parseBrowserTarget(rawInput, parserOptions);
      if (!parsed || !parsed.ok) {
        return { ok: false, error: '无法识别为有效的网址或本地网页路径', items: readRaw() };
      }

      var items = readRaw();
      var existingIdx = -1;
      for (var i = 0; i < items.length; i++) {
        if (items[i].canonicalKey === parsed.canonicalKey) {
          existingIdx = i;
          break;
        }
      }

      var now = Date.now();
      var titleInput = extra && typeof extra.title === 'string' && extra.title.trim() ? extra.title.trim() : '';
      var customKwInput = extra && extra.customKeywords ? parseCustomKeywordsInput(extra.customKeywords) : [];

      if (existingIdx !== -1) {
        var existing = items[existingIdx];
        var nextTitle = titleInput || existing.title;
        var nextHasCustom = titleInput ? (titleInput !== parsed.defaultTitle) : existing.hasCustomTitle;
        var updatedItem = Object.assign({}, existing, {
          url: parsed.openUrl,
          displayUrl: parsed.displayUrl,
          localPath: parsed.localPath || '',
          kind: parsed.kind,
          title: nextTitle,
          hasCustomTitle: nextHasCustom,
          autoTokens: parsed.autoTokens,
          displayTokens: parsed.displayTokens,
          customKeywords: customKwInput.length > 0 ? dedupeKeywords(existing.customKeywords.concat(customKwInput)) : existing.customKeywords,
          updatedAt: now
        });
        var nextItems = [updatedItem].concat(items.slice(0, existingIdx), items.slice(existingIdx + 1));
        return {
          ok: true,
          added: false,
          bookmark: updatedItem,
          items: writeRaw(nextItems)
        };
      }

      var created = sanitizeBookmarkRecord({
        url: parsed.openUrl,
        rawInput: rawInput,
        title: titleInput || parsed.defaultTitle,
        hasCustomTitle: Boolean(titleInput && titleInput !== parsed.defaultTitle),
        customKeywords: customKwInput,
        createdAt: now,
        updatedAt: now
      }, parserOptions);

      var all = writeRaw([created].concat(items));
      return {
        ok: true,
        added: true,
        bookmark: created,
        items: all
      };
    }

    function update(id, patch) {
      var items = readRaw();
      var idx = -1;
      for (var i = 0; i < items.length; i++) {
        if (items[i].id === id) {
          idx = i;
          break;
        }
      }
      if (idx === -1) {
        return { ok: false, error: '收藏条目不存在', items: items };
      }

      var current = items[idx];
      var nextUrl = patch && typeof patch.url === 'string' && patch.url.trim() ? patch.url.trim() : current.url;
      var parsed = UrlParser.parseBrowserTarget(nextUrl, parserOptions);
      if (!parsed || !parsed.ok) {
        return { ok: false, error: '链接格式无效，无法保存修改', items: items };
      }

      // Prevent duplicate canonicalKey collision with a different bookmark
      for (var j = 0; j < items.length; j++) {
        if (j !== idx && items[j].canonicalKey === parsed.canonicalKey) {
          return { ok: false, error: '已存在相同链接的收藏记录', items: items };
        }
      }

      var hasTitlePatch = patch && typeof patch.title === 'string';
      var trimmedPatchTitle = hasTitlePatch ? patch.title.trim() : '';
      var nextTitle = hasTitlePatch
        ? (trimmedPatchTitle || parsed.defaultTitle)
        : (current.hasCustomTitle ? current.title : parsed.defaultTitle);
      var nextHasCustomTitle = hasTitlePatch
        ? Boolean(trimmedPatchTitle && trimmedPatchTitle !== parsed.defaultTitle)
        : Boolean(current.hasCustomTitle);
      var nextKeywords = patch && Object.prototype.hasOwnProperty.call(patch, 'customKeywords')
        ? parseCustomKeywordsInput(patch.customKeywords)
        : current.customKeywords;

      var updated = sanitizeBookmarkRecord(Object.assign({}, current, {
        url: parsed.openUrl,
        rawInput: nextUrl,
        title: nextTitle,
        hasCustomTitle: nextHasCustomTitle,
        customKeywords: nextKeywords,
        updatedAt: Date.now()
      }), parserOptions);

      var nextList = items.slice();
      nextList[idx] = updated;
      return {
        ok: true,
        bookmark: updated,
        items: writeRaw(nextList)
      };
    }

    function remove(id) {
      var current = readRaw();
      var filtered = current.filter(function (item) {
        return item.id !== id;
      });
      return writeRaw(filtered);
    }

    function clear() {
      if (storageAdapter && typeof storageAdapter.removeItem === 'function') {
        try {
          storageAdapter.removeItem(STORAGE_KEY);
        } catch (e) {
          writeRaw([]);
        }
      } else {
        writeRaw([]);
      }
      return [];
    }

    function markVisited(id) {
      var items = readRaw();
      var idx = -1;
      for (var i = 0; i < items.length; i++) {
        if (items[i].id === id) {
          idx = i;
          break;
        }
      }
      if (idx === -1) return items;
      var now = Date.now();
      var next = items.slice();
      next[idx] = Object.assign({}, next[idx], {
        visitCount: (next[idx].visitCount || 0) + 1,
        lastVisitedAt: now
      });
      return writeRaw(next);
    }

    return {
      getAll: readRaw,
      findByCanonicalKey: findByCanonicalKey,
      findByInput: findByInput,
      addFromInput: addFromInput,
      update: update,
      remove: remove,
      clear: clear,
      markVisited: markVisited
    };
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    BLOCKED_EXACT_QUERIES: BLOCKED_EXACT_QUERIES,
    isBlockedTerm: isBlockedTerm,
    isBlockedQuery: isBlockedQuery,
    tokenizeQuery: tokenizeQuery,
    parseCustomKeywordsInput: parseCustomKeywordsInput,
    matchBookmarks: matchBookmarks,
    sanitizeBookmarkRecord: sanitizeBookmarkRecord,
    createBookmarkStore: createBookmarkStore
  };
});
