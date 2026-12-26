(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./bookmarks'));
  } else {
    root.QuickUrlDynamicFeatures = factory(root.QuickUrlBookmarks);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Bookmarks) {
  'use strict';

  var FEATURE_PREFIX = 'bm_';
  var MAX_TOKENS_PER_BOOKMARK = 24;
  var MAX_PREFIX_CHARS = 32;

  function escapeRegexChar(ch) {
    return ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }

  function escapeRegexString(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }

  function buildPrefixRegex(token) {
    var chars = Array.from(String(token || '').trim());
    if (chars.length < 2) return '';
    if (chars.length > MAX_PREFIX_CHARS) {
      chars = chars.slice(0, MAX_PREFIX_CHARS);
    }

    var head = escapeRegexChar(chars[0]) + escapeRegexChar(chars[1]);
    var tail = '';
    for (var i = chars.length - 1; i >= 2; i--) {
      tail = '(?:' + escapeRegexChar(chars[i]) + tail + ')?';
    }
    return head + tail;
  }

  function hasChinese(str) {
    return /[\u4e00-\u9fff]/.test(str);
  }

  function sanitizeCandidate(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^file:\/\//, '');
  }

  function collectCandidateTokens(bookmark) {
    var collected = [];
    var seen = new Set();

    function addCandidate(rawTok) {
      var trimmed = sanitizeCandidate(rawTok);
      if (!trimmed) return;
      var chars = Array.from(trimmed);
      if (chars.length < 2) return;
      if (Bookmarks.isBlockedTerm(trimmed)) return;
      if (trimmed.indexOf('\\') !== -1 || trimmed.indexOf('/') !== -1) return;
      if (/^[a-z]:/i.test(trimmed)) return;
      if (seen.has(trimmed)) return;
      seen.add(trimmed);
      collected.push(trimmed);
    }

    function addCompoundSegments(rawTok) {
      var trimmed = sanitizeCandidate(rawTok);
      if (!trimmed) return;
      // Do not split IPv4 or IPv6 into isolated octet tokens (avoids matching generic '168' or '1')
      if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(trimmed)) return;
      if (trimmed.indexOf('::') !== -1) return;

      var segments = trimmed.split(/[.\-_:\s/]+/).filter(Boolean);
      for (var i = 0; i < segments.length; i++) {
        var seg = segments[i];
        // Skip pure numeric segments from non-port tokens; port already exists as standalone token
        if (/^\d+$/.test(seg)) continue;
        addCandidate(seg);
      }
    }

    function addChineseSubPhrases(rawText) {
      var cleaned = sanitizeCandidate(rawText).replace(/\s+/g, '');
      if (!cleaned || !hasChinese(cleaned)) return;
      var chars = Array.from(cleaned);
      if (chars.length < 2) return;
      var maxStarts = Math.min(chars.length - 1, 14);
      for (var i = 0; i < maxStarts; i++) {
        if (!/[\u4e00-\u9fff]/.test(chars[i])) continue;
        var sub = chars.slice(i).join('');
        addCandidate(sub);
      }
    }

    var autoTokens = Array.isArray(bookmark && bookmark.autoTokens) ? bookmark.autoTokens : [];
    for (var i = 0; i < autoTokens.length; i++) {
      addCandidate(autoTokens[i]);
      addCompoundSegments(autoTokens[i]);
    }

    var customKeywords = Array.isArray(bookmark && bookmark.customKeywords) ? bookmark.customKeywords : [];
    for (var j = 0; j < customKeywords.length; j++) {
      addCandidate(customKeywords[j]);
      addCompoundSegments(customKeywords[j]);
      addChineseSubPhrases(customKeywords[j]);
    }

    if (bookmark && bookmark.hasCustomTitle && bookmark.title) {
      var titleParts = String(bookmark.title).trim().split(/\s+/).filter(Boolean);
      for (var k = 0; k < titleParts.length; k++) {
        addCandidate(titleParts[k]);
        addCompoundSegments(titleParts[k]);
        addChineseSubPhrases(titleParts[k]);
      }
    }

    return collected.slice(0, MAX_TOKENS_PER_BOOKMARK);
  }

  function buildBlockedLookahead() {
    var exactWords = [];
    Bookmarks.BLOCKED_EXACT_QUERIES.forEach(function (w) {
      if (!w) return;
      if (w.indexOf(':') !== -1 || w.indexOf('/') !== -1 || w.indexOf('\\') !== -1 || w.endsWith('.')) {
        return;
      }
      exactWords.push(escapeRegexString(w));
    });
    // Sort longest-first for deterministic alternation
    exactWords.sort(function (a, b) {
      return b.length - a.length;
    });

    return (
      '(?!(?:https?|file|ftp)(?:[:：]|$))' +
      '(?!www(?:\\.|$))' +
      '(?![a-z][:：])' +
      '(?!.*[\\\\/])' +
      '(?!~[\\\\/])' +
      '(?!(?:' + exactWords.join('|') + ')\\s*$)'
    );
  }

  var CACHED_BLOCKED_LOOKAHEAD = buildBlockedLookahead();

  function buildBookmarkRegex(bookmark) {
    var tokens = collectCandidateTokens(bookmark);
    if (tokens.length === 0) return '';

    var branches = [];
    for (var i = 0; i < tokens.length; i++) {
      var branch = buildPrefixRegex(tokens[i]);
      if (branch) branches.push(branch);
    }
    if (branches.length === 0) return '';

    var body = '^\\s*' + CACHED_BLOCKED_LOOKAHEAD + '(?:' + branches.join('|') + ')\\s*$';
    try {
      new RegExp(body, 'i');
    } catch (e) {
      return '';
    }
    return '/' + body + '/i';
  }

  function buildDynamicFeature(bookmark) {
    if (!bookmark || !bookmark.id) return null;
    var matchPattern = buildBookmarkRegex(bookmark);
    if (!matchPattern) return null;

    return {
      code: FEATURE_PREFIX + bookmark.id,
      explain: '访问收藏：' + (bookmark.displayUrl || bookmark.url),
      icon: 'icon-fav.png',
      mainHide: true,
      cmds: [
        {
          type: 'regex',
          label: bookmark.title || bookmark.displayUrl,
          match: matchPattern,
          minLength: 2
        }
      ]
    };
  }

  function featuresEqual(a, b) {
    if (!a || !b) return false;
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function syncDynamicFeatures(ztoolsApi, bookmarks) {
    if (!ztoolsApi || typeof ztoolsApi.setFeature !== 'function') {
      return { addedOrUpdated: 0, removed: 0, total: 0 };
    }

    var existingFeatures = [];
    if (typeof ztoolsApi.getFeatures === 'function') {
      try {
        existingFeatures = ztoolsApi.getFeatures() || [];
      } catch (e) {
        existingFeatures = [];
      }
    }

    var existingMap = new Map();
    for (var i = 0; i < existingFeatures.length; i++) {
      var feat = existingFeatures[i];
      if (feat && typeof feat.code === 'string' && feat.code.startsWith(FEATURE_PREFIX)) {
        existingMap.set(feat.code, feat);
      }
    }

    var list = Array.isArray(bookmarks) ? bookmarks : [];
    var targetCodes = new Set();
    var addedOrUpdated = 0;

    for (var j = 0; j < list.length; j++) {
      var nextFeat = buildDynamicFeature(list[j]);
      if (!nextFeat) continue;
      targetCodes.add(nextFeat.code);
      var prevFeat = existingMap.get(nextFeat.code);
      if (!prevFeat || !featuresEqual(prevFeat, nextFeat)) {
        ztoolsApi.setFeature(nextFeat);
        addedOrUpdated += 1;
      }
    }

    var removed = 0;
    if (typeof ztoolsApi.removeFeature === 'function') {
      existingMap.forEach(function (_feat, code) {
        if (!targetCodes.has(code)) {
          ztoolsApi.removeFeature(code);
          removed += 1;
        }
      });
    }

    return {
      addedOrUpdated: addedOrUpdated,
      removed: removed,
      total: targetCodes.size
    };
  }

  return {
    FEATURE_PREFIX: FEATURE_PREFIX,
    buildPrefixRegex: buildPrefixRegex,
    buildBookmarkRegex: buildBookmarkRegex,
    buildDynamicFeature: buildDynamicFeature,
    syncDynamicFeatures: syncDynamicFeatures
  };
});
