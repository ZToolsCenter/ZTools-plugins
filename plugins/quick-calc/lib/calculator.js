(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QuickCalcCalculator = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_DEC_SCALE = 24;
  var RAW_RESULT_DECIMALS = 12;
  var DISPLAY_RESULT_DECIMALS = 10;

  var DECIMAL_ZERO = { coef: 0n, scale: 0 };
  var DECIMAL_ONE = { coef: 1n, scale: 0 };
  var DECIMAL_HUNDRED = { coef: 100n, scale: 0 };

  function pow10(n) {
    if (n <= 0) return 1n;
    return 10n ** BigInt(n);
  }

  function absBigInt(x) {
    return x < 0n ? -x : x;
  }

  function normalizeDecimal(d) {
    var coef = d.coef;
    var scale = d.scale;
    if (coef === 0n) {
      return DECIMAL_ZERO;
    }
    while (scale > 0 && coef % 10n === 0n) {
      coef /= 10n;
      scale -= 1;
    }
    if (scale < 0) {
      coef *= pow10(-scale);
      scale = 0;
    }
    return { coef: coef, scale: scale };
  }

  function roundDecimal(d, maxScale) {
    var norm = normalizeDecimal(d);
    if (norm.scale <= maxScale) return norm;
    var diff = norm.scale - maxScale;
    var factor = pow10(diff);
    var sign = norm.coef < 0n ? -1n : 1n;
    var absCoef = absBigInt(norm.coef);
    var q = absCoef / factor;
    var r = absCoef % factor;
    if (r * 2n >= factor) {
      q += 1n;
    }
    return normalizeDecimal({ coef: sign * q, scale: maxScale });
  }

  function parseNumberToDecimal(rawStr) {
    var s = String(rawStr).trim();
    if (!s) throw createCalcError('数字格式无效', false);

    // Support scientific notation e.g. 1.2e-4
    var m = s.match(/^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/);
    if (!m) {
      throw createCalcError('数字格式无效: ' + rawStr, false);
    }

    var sign = m[1] === '-' ? -1n : 1n;
    var intPart = m[2] || '';
    var fracPart = m[3] !== undefined ? m[3] : (m[4] || '');
    var expPart = m[5] ? parseInt(m[5], 10) : 0;

    var digits = (intPart + fracPart).replace(/^0+/, '');
    if (!digits) return DECIMAL_ZERO;

    var scale = fracPart.length - expPart;
    if (scale > 60 || scale < -60) {
      throw createCalcError('数值超出支持范围', false);
    }

    var coef = sign * BigInt(digits);
    if (scale < 0) {
      coef *= pow10(-scale);
      scale = 0;
    }
    return normalizeDecimal({ coef: coef, scale: scale });
  }

  function decAdd(a, b) {
    var maxScale = Math.max(a.scale, b.scale);
    var ac = a.coef * pow10(maxScale - a.scale);
    var bc = b.coef * pow10(maxScale - b.scale);
    return normalizeDecimal({ coef: ac + bc, scale: maxScale });
  }

  function decSub(a, b) {
    return decAdd(a, { coef: -b.coef, scale: b.scale });
  }

  function decMul(a, b) {
    var prod = { coef: a.coef * b.coef, scale: a.scale + b.scale };
    return roundDecimal(prod, MAX_DEC_SCALE);
  }

  function decDiv(a, b) {
    if (b.coef === 0n) {
      throw createCalcError('除数不能为 0', false);
    }
    var sign = (a.coef < 0n) !== (b.coef < 0n) ? -1n : 1n;
    var absA = absBigInt(a.coef);
    var absB = absBigInt(b.coef);

    // Scale numerator to obtain MAX_DEC_SCALE precision after aligning scales
    var shift = MAX_DEC_SCALE + b.scale - a.scale;
    var scaledNum = shift >= 0 ? absA * pow10(shift) : absA / pow10(-shift);
    var q = scaledNum / absB;
    var r = scaledNum % absB;
    if (r * 2n >= absB) {
      q += 1n;
    }
    return normalizeDecimal({ coef: sign * q, scale: MAX_DEC_SCALE });
  }

  function decToNumber(d) {
    if (d.coef === 0n) return 0;
    return Number(d.coef.toString() + 'e-' + d.scale);
  }

  function numberToDecimal(n) {
    if (!Number.isFinite(n)) {
      throw createCalcError('结果超出计算范围', false);
    }
    if (Object.is(n, -0) || n === 0) return DECIMAL_ZERO;
    // Use 15 significant digits to avoid binary floating-point tail artifacts
    var cleaned = Number(n.toPrecision(15));
    return parseNumberToDecimal(String(cleaned));
  }

  function decimalToPlainString(d, maxDecimals) {
    var rounded = roundDecimal(d, typeof maxDecimals === 'number' ? maxDecimals : RAW_RESULT_DECIMALS);
    if (rounded.coef === 0n) return '0';

    var sign = rounded.coef < 0n ? '-' : '';
    var digits = absBigInt(rounded.coef).toString();
    var scale = rounded.scale;

    if (scale === 0) {
      return sign + digits;
    }

    if (digits.length <= scale) {
      var zeros = '0'.repeat(scale - digits.length);
      return sign + '0.' + zeros + digits;
    }

    var splitAt = digits.length - scale;
    return sign + digits.slice(0, splitAt) + '.' + digits.slice(splitAt);
  }

  function formatDecimalResult(d, maxDecimals) {
    if (d.coef === 0n) return '0';

    var approx = decToNumber(d);
    var absNum = Math.abs(approx);
    if (absNum !== 0 && (absNum >= 1e15 || absNum < 1e-9)) {
      var expStr = absNum.toExponential(8).replace(/(?:\.0+|(\.\d+?)0+)e/, '$1e');
      return (d.coef < 0n ? '-' : '') + expStr;
    }

    var rounded = roundDecimal(d, maxDecimals);
    if (rounded.coef === 0n) return '0';
    return decimalToPlainString(rounded, maxDecimals);
  }

  function createCalcError(message, incomplete) {
    var err = new Error(message);
    err.isCalcError = true;
    err.incomplete = !!incomplete;
    return err;
  }

  /**
   * Standardize full-width symbols, Chinese periods between digits, and sqrt aliases.
   * Keeps comma separators intact for strict lexer validation.
   */
  function normalizeExpression(raw) {
    if (typeof raw !== 'string') return '';
    var s = raw.trim();
    if (!s) return '';

    // Replace full-width ASCII digits
    s = s.replace(/[０-９]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });

    // Replace full-width and typographic math operators
    s = s
      .replace(/[＋]/g, '+')
      .replace(/[－−—–]/g, '-')
      .replace(/[×✕＊]/g, '*')
      .replace(/[÷／]/g, '/')
      .replace(/[（]/g, '(')
      .replace(/[）]/g, ')')
      .replace(/[％]/g, '%')
      .replace(/[＾]/g, '^')
      .replace(/[．]/g, '.');

    // Convert Chinese period 。 to . only when adjacent to a digit
    s = s.replace(/(?<=\d)。|。(?=\d)/g, '.');

    // Convert ** power operator to ^ and sqrt(...) to √(...)
    s = s.replace(/\*\*/g, '^');
    s = s.replace(/sqrt\s*\(/gi, '√(');

    return s;
  }

  function buildPrettyExpression(tokens) {
    var parts = [];
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      var prev = i > 0 ? tokens[i - 1] : null;
      var isUnaryContext = !prev || prev.type === 'lparen' || (prev.type === 'op' && prev.value !== '%');

      if (t.type === 'number') {
        parts.push(t.raw);
      } else if (t.type === 'op') {
        if (t.value === '*') {
          parts.push(' × ');
        } else if (t.value === '/') {
          parts.push(' ÷ ');
        } else if (t.value === '+') {
          parts.push(isUnaryContext ? '+' : ' + ');
        } else if (t.value === '-') {
          parts.push(isUnaryContext ? '-' : ' - ');
        } else if (t.value === '^') {
          parts.push('^');
        } else if (t.value === '%') {
          parts.push('%');
        } else if (t.value === '√') {
          if (!isUnaryContext) {
            parts.push(' × √');
          } else {
            parts.push('√');
          }
        }
      } else if (t.type === 'lparen') {
        if (!isUnaryContext) {
          parts.push(' × (');
        } else {
          parts.push('(');
        }
      } else if (t.type === 'rparen') {
        parts.push(')');
      }
    }
    return parts.join('').replace(/\s{2,}/g, ' ').trim();
  }

  function tokenize(normalized) {
    var tokens = [];
    var i = 0;
    var len = normalized.length;

    while (i < len) {
      var ch = normalized[i];

      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }

      if ((ch >= '0' && ch <= '9') || ch === '.') {
        var start = i;
        var rawNum = '';
        var hasDot = false;
        var hasDigit = false;
        var lastCommaGroup = false;

        while (i < len) {
          var c = normalized[i];
          if (c >= '0' && c <= '9') {
            rawNum += c;
            hasDigit = true;
            lastCommaGroup = false;
            i += 1;
          } else if (c === '.') {
            if (hasDot) {
              throw createCalcError('数字包含多个小数点', false);
            }
            hasDot = true;
            rawNum += c;
            i += 1;
          } else if (c === ',') {
            // Thousands separator must appear before decimal point and precede exactly 3 digits
            if (hasDot || !hasDigit) {
              throw createCalcError('数字逗号分隔格式无效', false);
            }
            var lookahead = normalized.slice(i + 1, i + 5);
            if (!/^\d{3}(?:$|[^\d])/.test(lookahead)) {
              throw createCalcError('千分位格式无效', false);
            }
            lastCommaGroup = true;
            i += 1;
          } else {
            break;
          }
        }

        if (!hasDigit || rawNum === '.') {
          throw createCalcError('数字格式不完整', true);
        }

        // Support optional scientific notation e.g. 1e5 or 1.2e-3
        if (i < len && (normalized[i] === 'e' || normalized[i] === 'E')) {
          var expMatch = normalized.slice(i).match(/^[eE][+-]?\d+/);
          if (expMatch) {
            rawNum += expMatch[0];
            i += expMatch[0].length;
          }
        }

        tokens.push({
          type: 'number',
          raw: normalized.slice(start, i),
          clean: rawNum
        });
        continue;
      }

      if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^' || ch === '%' || ch === '√') {
        tokens.push({ type: 'op', value: ch });
        i += 1;
        continue;
      }

      if (ch === '(') {
        tokens.push({ type: 'lparen', value: '(' });
        i += 1;
        continue;
      }

      if (ch === ')') {
        tokens.push({ type: 'rparen', value: ')' });
        i += 1;
        continue;
      }

      throw createCalcError('包含不支持的字符 "' + ch + '"', false);
    }

    return tokens;
  }

  function parseAndEvaluate(tokens) {
    var pos = 0;

    function peek() {
      return pos < tokens.length ? tokens[pos] : null;
    }

    function consume() {
      return tokens[pos++];
    }

    function isImplicitMultStart(tok) {
      if (!tok) return false;
      return tok.type === 'lparen' || (tok.type === 'op' && tok.value === '√');
    }

    // Additive level with commercial calculator percentage semantics:
    //   base + P%  => base * (1 + P/100)
    //   base - P%  => base * (1 - P/100)
    //   A% +/- B%  => (A +/- B)%
    function parseAddSub() {
      var left = parseMulDiv();

      while (true) {
        var tok = peek();
        if (!tok || tok.type !== 'op' || (tok.value !== '+' && tok.value !== '-')) {
          break;
        }
        var op = consume().value;
        var next = peek();
        if (!next || next.type === 'rparen') {
          throw createCalcError('算式尚未写完', true);
        }
        var right = parseMulDiv();

        if (!left.isPercent && right.isPercent) {
          var factor = op === '+' ? decAdd(DECIMAL_ONE, right.val) : decSub(DECIMAL_ONE, right.val);
          left = { val: decMul(left.val, factor), isPercent: false };
        } else if (left.isPercent && right.isPercent) {
          left = {
            val: op === '+' ? decAdd(left.val, right.val) : decSub(left.val, right.val),
            isPercent: true
          };
        } else {
          left = {
            val: op === '+' ? decAdd(left.val, right.val) : decSub(left.val, right.val),
            isPercent: false
          };
        }
      }

      return left;
    }

    function parseMulDiv() {
      var left = parseUnary();

      while (true) {
        var tok = peek();
        if (tok && tok.type === 'op' && (tok.value === '*' || tok.value === '/')) {
          var op = consume().value;
          var next = peek();
          if (!next || next.type === 'rparen') {
            throw createCalcError('算式尚未写完', true);
          }
          var right = parseUnary();
          if (op === '*') {
            left = { val: decMul(left.val, right.val), isPercent: false };
          } else {
            left = { val: decDiv(left.val, right.val), isPercent: false };
          }
        } else if (isImplicitMultStart(tok)) {
          var impRight = parseUnary();
          left = { val: decMul(left.val, impRight.val), isPercent: false };
        } else {
          break;
        }
      }

      return left;
    }

    function parseUnary() {
      var tok = peek();
      if (!tok) {
        throw createCalcError('算式尚未写完', true);
      }

      if (tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        var op = consume().value;
        if (!peek() || peek().type === 'rparen') {
          throw createCalcError('算式尚未写完', true);
        }
        var operand = parseUnary();
        return {
          val: op === '-' ? normalizeDecimal({ coef: -operand.val.coef, scale: operand.val.scale }) : operand.val,
          isPercent: operand.isPercent
        };
      }

      if (tok.type === 'op' && tok.value === '√') {
        consume();
        if (!peek() || peek().type === 'rparen') {
          throw createCalcError('算式尚未写完', true);
        }
        var inner = parseUnary();
        var num = decToNumber(inner.val);
        if (num < 0) {
          throw createCalcError('负数不能开平方根', false);
        }
        var rootNum = Math.sqrt(num);
        return { val: numberToDecimal(rootNum), isPercent: false };
      }

      return parsePower();
    }

    function parsePower() {
      var base = parsePostfix();
      var tok = peek();
      if (tok && tok.type === 'op' && tok.value === '^') {
        consume();
        if (!peek() || peek().type === 'rparen') {
          throw createCalcError('算式尚未写完', true);
        }
        var exp = parseUnary();
        var expNum = decToNumber(exp.val);
        var resVal;
        if (Number.isInteger(expNum) && Math.abs(expNum) <= 50 && base.val.scale <= 6) {
          if (expNum === 0) {
            resVal = DECIMAL_ONE;
          } else if (expNum > 0) {
            resVal = DECIMAL_ONE;
            for (var k = 0; k < expNum; k++) {
              resVal = decMul(resVal, base.val);
            }
          } else {
            var posPow = DECIMAL_ONE;
            for (var j = 0; j < -expNum; j++) {
              posPow = decMul(posPow, base.val);
            }
            resVal = decDiv(DECIMAL_ONE, posPow);
          }
        } else {
          var baseNum = decToNumber(base.val);
          var powResult = Math.pow(baseNum, expNum);
          resVal = numberToDecimal(powResult);
        }
        return { val: resVal, isPercent: false };
      }
      return base;
    }

    function parsePostfix() {
      var node = parsePrimary();
      while (peek() && peek().type === 'op' && peek().value === '%') {
        consume();
        node = {
          val: decDiv(node.val, DECIMAL_HUNDRED),
          isPercent: true
        };
      }
      return node;
    }

    function parsePrimary() {
      var tok = peek();
      if (!tok) {
        throw createCalcError('算式尚未写完', true);
      }

      if (tok.type === 'number') {
        consume();
        return {
          val: parseNumberToDecimal(tok.clean),
          isPercent: false
        };
      }

      if (tok.type === 'lparen') {
        consume();
        if (!peek()) {
          throw createCalcError('算式尚未写完', true);
        }
        if (peek().type === 'rparen') {
          throw createCalcError('括号内不能为空', false);
        }
        var inner = parseAddSub();
        var closing = peek();
        if (!closing || closing.type !== 'rparen') {
          throw createCalcError('括号未闭合', true);
        }
        consume();
        return inner;
      }

      if (tok.type === 'rparen') {
        throw createCalcError('存在多余的右括号 ")"', false);
      }

      throw createCalcError('算式格式有误', false);
    }

    var result = parseAddSub();
    if (pos < tokens.length) {
      var leftover = tokens[pos];
      if (leftover.type === 'rparen') {
        throw createCalcError('存在多余的右括号 ")"', false);
      }
      throw createCalcError('算式格式有误，缺少运算符', false);
    }
    return result;
  }

  function evaluateExpression(raw) {
    var normalized = normalizeExpression(raw);
    if (!normalized) {
      return {
        ok: false,
        rawResult: '',
        displayResult: '',
        normalizedExpr: '',
        prettyExpr: '',
        error: '',
        incomplete: true
      };
    }

    var tokens;
    try {
      tokens = tokenize(normalized);
    } catch (err) {
      return {
        ok: false,
        rawResult: '',
        displayResult: '',
        normalizedExpr: normalized,
        prettyExpr: normalized,
        error: err.message || '算式格式有误',
        incomplete: !!err.incomplete
      };
    }

    if (tokens.length === 0) {
      return {
        ok: false,
        rawResult: '',
        displayResult: '',
        normalizedExpr: '',
        prettyExpr: '',
        error: '',
        incomplete: true
      };
    }

    var prettyExpr = buildPrettyExpression(tokens);

    try {
      var evaluated = parseAndEvaluate(tokens);
      var rawResult = formatDecimalResult(evaluated.val, RAW_RESULT_DECIMALS);
      var displayResult = formatDecimalResult(evaluated.val, DISPLAY_RESULT_DECIMALS);
      return {
        ok: true,
        rawResult: rawResult,
        displayResult: displayResult,
        normalizedExpr: normalized,
        prettyExpr: prettyExpr,
        error: '',
        incomplete: false
      };
    } catch (err2) {
      return {
        ok: false,
        rawResult: '',
        displayResult: '',
        normalizedExpr: normalized,
        prettyExpr: prettyExpr,
        error: err2.message || '计算出错',
        incomplete: !!err2.incomplete
      };
    }
  }

  return {
    normalizeExpression: normalizeExpression,
    evaluateExpression: evaluateExpression,
    formatNumber: function (str) {
      return formatDecimalResult(parseNumberToDecimal(str), DISPLAY_RESULT_DECIMALS);
    }
  };
});
