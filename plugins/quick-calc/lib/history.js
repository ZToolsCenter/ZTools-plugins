(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./calculator'));
  } else {
    root.QuickCalcHistory = factory(root.QuickCalcCalculator);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Calculator) {
  'use strict';

  var MAX_HISTORY = 6;
  var STORAGE_KEY = 'quick-calc-history-v1';

  function makeNormalizedKey(expression, rawResult) {
    var normExpr = Calculator.normalizeExpression(expression || '').replace(/\s+/g, '');
    return normExpr + '=>' + String(rawResult || '');
  }

  function sanitizeEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var expression = typeof raw.expression === 'string' ? raw.expression.trim() : '';
    var rawResult = typeof raw.rawResult === 'string' ? raw.rawResult.trim() : '';
    if (!expression || !rawResult) return null;

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : 'h_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      expression: expression,
      prettyExpr: typeof raw.prettyExpr === 'string' && raw.prettyExpr ? raw.prettyExpr : expression,
      rawResult: rawResult,
      displayResult: typeof raw.displayResult === 'string' && raw.displayResult ? raw.displayResult : rawResult,
      timestamp: typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp) ? raw.timestamp : Date.now()
    };
  }

  function sanitizeHistory(list) {
    if (!Array.isArray(list)) return [];
    var seen = new Set();
    var cleaned = [];
    for (var i = 0; i < list.length; i++) {
      var item = sanitizeEntry(list[i]);
      if (!item) continue;
      var key = makeNormalizedKey(item.expression, item.rawResult);
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push(item);
      if (cleaned.length >= MAX_HISTORY) break;
    }
    return cleaned;
  }

  function pushHistory(list, entryInput) {
    var nextItem = sanitizeEntry(entryInput);
    if (!nextItem) return sanitizeHistory(list);

    var targetKey = makeNormalizedKey(nextItem.expression, nextItem.rawResult);
    var current = sanitizeHistory(list);
    var filtered = current.filter(function (item) {
      return makeNormalizedKey(item.expression, item.rawResult) !== targetKey;
    });

    return [nextItem].concat(filtered).slice(0, MAX_HISTORY);
  }

  function removeHistoryById(list, id) {
    var current = sanitizeHistory(list);
    return current.filter(function (item) {
      return item.id !== id;
    });
  }

  function createHistoryStore(storageAdapter) {
    function readRaw() {
      if (!storageAdapter || typeof storageAdapter.getItem !== 'function') {
        return [];
      }
      try {
        var raw = storageAdapter.getItem(STORAGE_KEY);
        if (!raw) return [];
        var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return sanitizeHistory(parsed);
      } catch (e) {
        return [];
      }
    }

    function writeRaw(items) {
      var sanitized = sanitizeHistory(items);
      if (!storageAdapter || typeof storageAdapter.setItem !== 'function') {
        return sanitized;
      }
      try {
        storageAdapter.setItem(STORAGE_KEY, JSON.stringify(sanitized));
      } catch (e) {
        // Ignore storage write quota errors gracefully
      }
      return sanitized;
    }

    return {
      getAll: function () {
        return readRaw();
      },
      add: function (entry) {
        var updated = pushHistory(readRaw(), entry);
        return writeRaw(updated);
      },
      remove: function (id) {
        var updated = removeHistoryById(readRaw(), id);
        return writeRaw(updated);
      },
      clear: function () {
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
    };
  }

  return {
    MAX_HISTORY: MAX_HISTORY,
    STORAGE_KEY: STORAGE_KEY,
    sanitizeHistory: sanitizeHistory,
    pushHistory: pushHistory,
    removeHistoryById: removeHistoryById,
    createHistoryStore: createHistoryStore
  };
});
