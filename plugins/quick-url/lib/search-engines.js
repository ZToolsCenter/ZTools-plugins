(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QuickUrlSearchEngines = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_QUERY_CHARS = 500;
  var MAX_SEARCH_URL_LENGTH = 2000;

  var SEARCH_ENGINES = [
    {
      id: 'google',
      code: 'search-google',
      name: 'Google',
      label: 'Google 搜索',
      icon: 'icon-google.png',
      buildUrl: function (query) {
        return 'https://www.google.com/search?q=' + encodeURIComponent(query);
      }
    },
    {
      id: 'bing',
      code: 'search-bing',
      name: 'Bing',
      label: 'Bing 搜索',
      icon: 'icon-bing.png',
      buildUrl: function (query) {
        return 'https://www.bing.com/search?q=' + encodeURIComponent(query);
      }
    },
    {
      id: 'baidu',
      code: 'search-baidu',
      name: '百度',
      label: '百度搜索',
      icon: 'icon-baidu.png',
      buildUrl: function (query) {
        return 'https://www.baidu.com/s?wd=' + encodeURIComponent(query);
      }
    }
  ];

  function getEngineByCode(code) {
    if (typeof code !== 'string' || !code) return null;
    for (var i = 0; i < SEARCH_ENGINES.length; i++) {
      if (SEARCH_ENGINES[i].code === code) {
        return SEARCH_ENGINES[i];
      }
    }
    return null;
  }

  function getEngineById(id) {
    if (typeof id !== 'string' || !id) return null;
    var lower = id.toLowerCase();
    for (var i = 0; i < SEARCH_ENGINES.length; i++) {
      if (SEARCH_ENGINES[i].id === lower) {
        return SEARCH_ENGINES[i];
      }
    }
    return null;
  }

  function cleanSearchText(raw) {
    if (raw === null || raw === undefined) return '';
    return String(raw)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeSearchQuery(raw) {
    var cleaned = cleanSearchText(raw);
    if (!cleaned) return '';
    var chars = Array.from(cleaned);
    if (chars.length > MAX_QUERY_CHARS) {
      return chars.slice(0, MAX_QUERY_CHARS).join('').trim();
    }
    return cleaned;
  }

  function resolveEngine(engineOrCode) {
    if (!engineOrCode) return null;
    if (typeof engineOrCode === 'string') {
      return getEngineByCode(engineOrCode) || getEngineById(engineOrCode);
    }
    if (typeof engineOrCode === 'object' && typeof engineOrCode.buildUrl === 'function') {
      return engineOrCode;
    }
    return null;
  }

  function fitQueryToUrlLimit(engine, query) {
    var url = engine.buildUrl(query);
    if (url.length <= MAX_SEARCH_URL_LENGTH) {
      return { query: query, openUrl: url };
    }

    var chars = Array.from(query);
    var low = 1;
    var high = chars.length;
    var bestQuery = '';
    var bestUrl = '';

    while (low <= high) {
      var mid = Math.floor((low + high) / 2);
      var candidate = chars.slice(0, mid).join('').trim();
      if (!candidate) {
        low = mid + 1;
        continue;
      }
      var candidateUrl = engine.buildUrl(candidate);
      if (candidateUrl.length <= MAX_SEARCH_URL_LENGTH) {
        bestQuery = candidate;
        bestUrl = candidateUrl;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    return { query: bestQuery, openUrl: bestUrl };
  }

  function buildSearchUrl(engineOrCode, rawQuery) {
    var engine = resolveEngine(engineOrCode);
    if (!engine) {
      return {
        ok: false,
        reason: 'unknown-engine',
        error: '未知的搜索引擎'
      };
    }

    var fullCleaned = cleanSearchText(rawQuery);
    if (!fullCleaned) {
      return {
        ok: false,
        reason: 'empty-query',
        error: '剪贴板暂无可搜索的文本'
      };
    }

    var normalized = normalizeSearchQuery(fullCleaned);
    var fitted = fitQueryToUrlLimit(engine, normalized);
    if (!fitted.query || !fitted.openUrl) {
      return {
        ok: false,
        reason: 'empty-query',
        error: '剪贴板暂无可搜索的文本'
      };
    }

    return {
      ok: true,
      engine: engine,
      query: fitted.query,
      truncated: fitted.query !== fullCleaned,
      openUrl: fitted.openUrl
    };
  }

  return {
    MAX_QUERY_CHARS: MAX_QUERY_CHARS,
    MAX_SEARCH_URL_LENGTH: MAX_SEARCH_URL_LENGTH,
    SEARCH_ENGINES: SEARCH_ENGINES,
    getEngineByCode: getEngineByCode,
    getEngineById: getEngineById,
    normalizeSearchQuery: normalizeSearchQuery,
    buildSearchUrl: buildSearchUrl
  };
});
