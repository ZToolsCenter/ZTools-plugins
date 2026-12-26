(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./calculator'));
  } else {
    root.QuickCalcMatcher = factory(root.QuickCalcCalculator);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Calculator) {
  'use strict';

  var MAX_INPUT_LENGTH = 160;

  // Reject non-arithmetic patterns that frequently appear in launcher inputs
  var DATE_FULL_RE = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/;
  var YEAR_MONTH_RE = /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/;
  var VERSION_OR_IP_RE = /^\d+(?:\.\d+){2,}$/;
  var PURE_NUMBER_RE = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;

  function hasMathOperator(normalized) {
    if (/[*\/^%√]/.test(normalized)) return true;
    // Plus or minus beyond an optional leading sign
    if (/^[+-]/.test(normalized)) {
      return /[+\-]/.test(normalized.slice(1));
    }
    return /[+\-]/.test(normalized);
  }

  function hasAllowedCharsOnly(normalized) {
    // Allow digits, whitespace, dot, comma, math operators, parens, and sqrt
    var stripped = normalized.replace(/sqrt/gi, '');
    return /^[\d\s.,+\-*\/^%()√]+$/.test(stripped);
  }

  function looksLikeIncompleteEnding(normalized) {
    if (/[+\-*\/^√(]$/.test(normalized)) return true;
    var openCount = (normalized.match(/\(/g) || []).length;
    var closeCount = (normalized.match(/\)/g) || []).length;
    return openCount > closeCount;
  }

  function classifyMainPushInput(raw) {
    if (typeof raw !== 'string') {
      return { kind: 'ignore' };
    }
    var trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_INPUT_LENGTH) {
      return { kind: 'ignore' };
    }

    // Reject time strings like 14:30 or URLs/paths
    if (trimmed.indexOf(':') !== -1) {
      return { kind: 'ignore' };
    }

    var normalized = Calculator.normalizeExpression(trimmed);
    if (!normalized || !/\d/.test(normalized)) {
      // Allow partial √( even before digits? Check plan: regex requires at least one digit,
      // but direct API check can ignore pure symbols like '+' alone
      return { kind: 'ignore' };
    }

    if (!hasAllowedCharsOnly(normalized)) {
      return { kind: 'ignore' };
    }

    // Exclude ISO/common dates, year-month strings without spaces, multi-dot versions, IPv4
    var compact = normalized.replace(/\s+/g, '');
    if (DATE_FULL_RE.test(compact)) {
      return { kind: 'ignore' };
    }
    if (YEAR_MONTH_RE.test(trimmed)) {
      return { kind: 'ignore' };
    }
    if (VERSION_OR_IP_RE.test(compact)) {
      return { kind: 'ignore' };
    }

    // Check pure number vs arithmetic expression
    var isPureNumber = PURE_NUMBER_RE.test(compact);
    if (isPureNumber) {
      var intDigits = compact.replace(/^[+-]/, '').split('.')[0].replace(/,/g, '');
      // Ignore 10+ digit integers (phone numbers, timestamps, order IDs)
      if (intDigits.length >= 10) {
        return { kind: 'ignore' };
      }
      return {
        kind: 'number',
        expression: trimmed,
        normalized: normalized
      };
    }

    // Also allow "(123)" without outer operator? Only classify as expression when it actually has an operator or parens wrapping a number
    var evalRes = Calculator.evaluateExpression(trimmed);
    if (evalRes.ok) {
      if (!hasMathOperator(normalized) && !/[()]/.test(normalized)) {
        return { kind: 'ignore' };
      }
      return {
        kind: 'expression',
        expression: trimmed,
        evalResult: evalRes
      };
    }

    if (evalRes.incomplete || looksLikeIncompleteEnding(normalized)) {
      if (hasMathOperator(normalized) || /[()]/.test(normalized)) {
        return {
          kind: 'partial',
          expression: trimmed,
          normalized: normalized,
          error: evalRes.error
        };
      }
    }

    return { kind: 'ignore' };
  }

  function buildMainPushItems(raw, icons) {
    var safeIcons = icons || {};
    var classified = classifyMainPushInput(raw);

    if (classified.kind === 'expression') {
      var res = classified.evalResult;
      return [
        {
          text: '= ' + res.displayResult,
          title: res.prettyExpr + ' · 点击或回车复制结果',
          icon: safeIcons.result || '',
          action: 'copy',
          expression: classified.expression,
          prettyExpr: res.prettyExpr,
          rawResult: res.rawResult,
          displayResult: res.displayResult
        },
        {
          text: '打开计算组件继续编辑',
          title: '带入「' + res.prettyExpr + ' = ' + res.displayResult + '」并查看最近 6 条记录',
          icon: safeIcons.open || '',
          action: 'open',
          expression: classified.expression,
          prettyExpr: res.prettyExpr,
          rawResult: res.rawResult,
          displayResult: res.displayResult
        }
      ];
    }

    if (classified.kind === 'partial') {
      return [
        {
          text: '在计算组件中继续编写「' + classified.expression + '」',
          title: '点击打开计算组件，使用快捷算术符号补全算式并查看最近 6 条记录',
          icon: safeIcons.open || '',
          action: 'open',
          expression: classified.expression
        }
      ];
    }

    if (classified.kind === 'number') {
      return [
        {
          text: '在计算组件中编辑数字「' + classified.expression + '」',
          title: '点击打开计算组件，搭配快捷算术符号开始计算或查看最近 6 条记录',
          icon: safeIcons.open || '',
          action: 'open',
          expression: classified.expression
        }
      ];
    }

    return [];
  }

  return {
    classifyMainPushInput: classifyMainPushInput,
    buildMainPushItems: buildMainPushItems
  };
});
