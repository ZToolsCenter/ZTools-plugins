'use strict';

const Calculator = require('./lib/calculator');
const Matcher = require('./lib/matcher');
const History = require('./lib/history');

function buildSvgDataUri(svgMarkup) {
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svgMarkup);
}

const PUSH_ICONS = {
  result: buildSvgDataUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
      '<rect x="2" y="2" width="20" height="20" rx="6" fill="#2563EB"/>' +
      '<path d="M7.5 9.5H16.5M7.5 14.5H16.5" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round"/>' +
    '</svg>'
  ),
  open: buildSvgDataUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
      '<rect x="2" y="2" width="20" height="20" rx="6" fill="#1E293B"/>' +
      '<path d="M7 8H17M7 12H12M7 16H11M14.5 13V17M12.5 15H16.5" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round"/>' +
    '</svg>'
  )
};

function getStorageAdapter() {
  if (typeof window !== 'undefined' && window.ztools && window.ztools.dbStorage) {
    return window.ztools.dbStorage;
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

const historyStore = History.createHistoryStore(getStorageAdapter());

function notifyHistoryUpdated() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('quick-calc:history-updated'));
  }
}

// Register mainPush immediately at top level so background preload responds on first query.
if (typeof window !== 'undefined' && window.ztools && typeof window.ztools.onMainPush === 'function') {
  window.ztools.onMainPush(
    function onMainPushQuery(action) {
      try {
        var payload = action && typeof action.payload === 'string' ? action.payload : '';
        return Matcher.buildMainPushItems(payload, PUSH_ICONS);
      } catch (err) {
        console.error('[quick-calc] onMainPush query error:', err);
        return [];
      }
    },
    function onMainPushSelect(action) {
      try {
        var option = action && action.option ? action.option : null;
        if (!option) return true;

        if (option.action === 'copy' && option.rawResult) {
          if (window.ztools.copyText) {
            window.ztools.copyText(option.rawResult);
          }
          historyStore.add({
            expression: option.expression || (action && action.payload) || '',
            prettyExpr: option.prettyExpr || option.expression || '',
            rawResult: option.rawResult,
            displayResult: option.displayResult || option.rawResult,
            timestamp: Date.now()
          });
          notifyHistoryUpdated();
          if (typeof window.ztools.showToast === 'function') {
            window.ztools.showToast('已复制结果: ' + option.rawResult);
          }
          if (typeof window.ztools.hideMainWindow === 'function') {
            window.ztools.hideMainWindow();
          }
          return false;
        }

        // Open the plugin panel for 'open' or fallback actions
        return true;
      } catch (err) {
        console.error('[quick-calc] onMainPush select error:', err);
        return true;
      }
    }
  );
}

// Do NOT register onPluginEnter here; ZTools keeps a single enter callback (owned by app.js).
if (typeof window !== 'undefined') {
  window.quickCalcBridge = {
    evaluateExpression: Calculator.evaluateExpression,
    normalizeExpression: Calculator.normalizeExpression,
    classifyMainPushInput: Matcher.classifyMainPushInput,
    historyStore: historyStore,
    copyText: function (text) {
      if (window.ztools && typeof window.ztools.copyText === 'function') {
        return !!window.ztools.copyText(String(text));
      }
      return false;
    },
    showToast: function (msg) {
      if (window.ztools && typeof window.ztools.showToast === 'function') {
        window.ztools.showToast(String(msg));
      }
    },
    hideMainWindow: function (restorePrev) {
      if (window.ztools && typeof window.ztools.hideMainWindow === 'function') {
        return window.ztools.hideMainWindow(restorePrev !== false);
      }
      return Promise.resolve();
    },
    setExpendHeight: function (height) {
      if (window.ztools && typeof window.ztools.setExpendHeight === 'function') {
        return window.ztools.setExpendHeight(height);
      }
      return Promise.resolve();
    },
    getThemeInfo: function () {
      if (window.ztools && typeof window.ztools.getThemeInfo === 'function') {
        try {
          return window.ztools.getThemeInfo();
        } catch (e) {}
      }
      if (window.ztools && typeof window.ztools.isDarkColors === 'function') {
        try {
          return { isDark: !!window.ztools.isDarkColors() };
        } catch (e2) {}
      }
      return null;
    },
    onThemeChange: function (cb) {
      if (window.ztools && typeof window.ztools.onThemeChange === 'function') {
        window.ztools.onThemeChange(cb);
      }
    },
    onPluginEnter: function (cb) {
      if (window.ztools && typeof window.ztools.onPluginEnter === 'function') {
        window.ztools.onPluginEnter(cb);
      }
    }
  };
}
