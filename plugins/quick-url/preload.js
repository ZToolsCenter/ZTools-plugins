'use strict';

var os = require('node:os');
var UrlParser = require('./lib/url-parser');
var Bookmarks = require('./lib/bookmarks');
var DynamicFeatures = require('./lib/dynamic-features');
var Opener = require('./lib/opener');
var SearchEngines = require('./lib/search-engines');
var Clipboard = require('./lib/clipboard');

function getStorageAdapter() {
  if (typeof window !== 'undefined' && window.ztools && window.ztools.dbStorage) {
    return window.ztools.dbStorage;
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

function getParserOptions() {
  var home = '';
  try {
    home = os.homedir();
  } catch (e) {}
  return { homedir: home };
}

var parserOptions = getParserOptions();
var bookmarkStore = Bookmarks.createBookmarkStore(getStorageAdapter(), parserOptions);

function getZtoolsApi() {
  return typeof window !== 'undefined' && window.ztools ? window.ztools : null;
}

function syncAllDynamicFeatures(list) {
  var api = getZtoolsApi();
  var items = Array.isArray(list) ? list : bookmarkStore.getAll();
  return DynamicFeatures.syncDynamicFeatures(api, items);
}

function notifyBookmarksUpdated() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('quick-url:bookmarks-updated'));
  }
}

function showToastSafe(msg, options) {
  var api = getZtoolsApi();
  if (api && typeof api.showToast === 'function') {
    try {
      return api.showToast(String(msg), options || {});
    } catch (e) {
      return Promise.resolve();
    }
  }
  return Promise.resolve();
}

function outPluginSafe(isKill) {
  var api = getZtoolsApi();
  if (api && typeof api.outPlugin === 'function') {
    try {
      return Promise.resolve(api.outPlugin(Boolean(isKill)));
    } catch (e) {
      return Promise.resolve(false);
    }
  }
  return Promise.resolve(false);
}

function hideWindowSafe(restorePrev) {
  var api = getZtoolsApi();
  if (api && typeof api.hideMainWindow === 'function') {
    try {
      return Promise.resolve(api.hideMainWindow(restorePrev !== false));
    } catch (e) {
      return Promise.resolve();
    }
  }
  return Promise.resolve();
}

function openTargetWithRuntime(target) {
  return Opener.openInDefaultBrowser(target, {
    ztools: getZtoolsApi(),
    parserOptions: parserOptions
  });
}

// Sync saved bookmarks to native ZTools dynamic shortcut features immediately on preload load.
try {
  syncAllDynamicFeatures();
} catch (err) {
  console.error('[quick-url] initial dynamic feature sync error:', err);
}

// Do NOT register onPluginEnter here; ZTools keeps a single enter callback (owned by app.js).
if (typeof window !== 'undefined') {
  window.quickUrlBridge = {
    parseBrowserTarget: function (raw) {
      return UrlParser.parseBrowserTarget(raw, parserOptions);
    },
    matchBookmarks: function (raw, list, opts) {
      return Bookmarks.matchBookmarks(raw, list, opts);
    },
    isBlockedQuery: Bookmarks.isBlockedQuery,
    parseCustomKeywordsInput: Bookmarks.parseCustomKeywordsInput,
    bookmarkStore: bookmarkStore,
    addBookmarkAndSync: function (rawInput, extra) {
      var res = bookmarkStore.addFromInput(rawInput, extra);
      if (res.ok) {
        syncAllDynamicFeatures(res.items);
        notifyBookmarksUpdated();
      }
      return res;
    },
    updateBookmarkAndSync: function (id, patch) {
      var res = bookmarkStore.update(id, patch);
      if (res.ok) {
        syncAllDynamicFeatures(res.items);
        notifyBookmarksUpdated();
      }
      return res;
    },
    removeBookmarkAndSync: function (id) {
      var items = bookmarkStore.remove(id);
      syncAllDynamicFeatures(items);
      notifyBookmarksUpdated();
      return items;
    },
    clearBookmarksAndSync: function () {
      var items = bookmarkStore.clear();
      syncAllDynamicFeatures(items);
      notifyBookmarksUpdated();
      return items;
    },
    syncDynamicFeatures: function () {
      return syncAllDynamicFeatures();
    },
    removeDynamicFeature: function (code) {
      var api = getZtoolsApi();
      if (api && typeof api.removeFeature === 'function') {
        try {
          return api.removeFeature(code);
        } catch (e) {}
      }
      return false;
    },
    openTarget: openTargetWithRuntime,
    getSearchEngineByCode: SearchEngines.getEngineByCode,
    buildSearchUrl: SearchEngines.buildSearchUrl,
    readClipboardText: function () {
      return Clipboard.readClipboardText({
        ztools: getZtoolsApi(),
        navigator: typeof navigator !== 'undefined' ? navigator : null
      });
    },
    copyText: function (text) {
      var api = getZtoolsApi();
      if (api && typeof api.copyText === 'function') {
        return !!api.copyText(String(text));
      }
      return false;
    },
    showToast: showToastSafe,
    outPlugin: outPluginSafe,
    hideMainWindow: hideWindowSafe,
    setExpendHeight: function (height) {
      var api = getZtoolsApi();
      if (api && typeof api.setExpendHeight === 'function') {
        return api.setExpendHeight(height);
      }
      return Promise.resolve();
    },
    getThemeInfo: function () {
      var api = getZtoolsApi();
      if (api && typeof api.getThemeInfo === 'function') {
        try {
          return api.getThemeInfo();
        } catch (e) {}
      }
      if (api && typeof api.isDarkColors === 'function') {
        try {
          return { isDark: !!api.isDarkColors() };
        } catch (e2) {}
      }
      return null;
    },
    onThemeChange: function (cb) {
      var api = getZtoolsApi();
      if (api && typeof api.onThemeChange === 'function') {
        api.onThemeChange(cb);
      }
    },
    onPluginEnter: function (cb) {
      var api = getZtoolsApi();
      if (api && typeof api.onPluginEnter === 'function') {
        api.onPluginEnter(cb);
      }
    }
  };
}
