'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Calculator = require('../lib/calculator');
const Matcher = require('../lib/matcher');
const History = require('../lib/history');
const pluginJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8')
);

test('basic arithmetic, precedence, parentheses, unary sign and implicit multiplication', () => {
  assert.equal(Calculator.evaluateExpression('1 + 2 * 3').rawResult, '7');
  assert.equal(Calculator.evaluateExpression('(1 + 2) * 3').rawResult, '9');
  assert.equal(Calculator.evaluateExpression('2(3 + 4)').rawResult, '14');
  assert.equal(Calculator.evaluateExpression('(1 + 2)(3 + 4)').rawResult, '21');
  assert.equal(Calculator.evaluateExpression('2√9').rawResult, '6');
  assert.equal(Calculator.evaluateExpression('-5 + 12').rawResult, '7');
  assert.equal(Calculator.evaluateExpression('2 * (-3)').rawResult, '-6');
  assert.equal(Calculator.evaluateExpression('2^10').rawResult, '1024');
  assert.equal(Calculator.evaluateExpression('2**3').rawResult, '8');
  assert.equal(Calculator.evaluateExpression('sqrt(144)').rawResult, '12');
});

test('decimal precision avoids IEEE-754 floating-point drift', () => {
  assert.equal(Calculator.evaluateExpression('0.1 + 0.2').rawResult, '0.3');
  assert.equal(Calculator.evaluateExpression('0.3 - 0.1').rawResult, '0.2');
  assert.equal(Calculator.evaluateExpression('19.9 * 100').rawResult, '1990');
  assert.equal(Calculator.evaluateExpression('1.005 * 100').rawResult, '100.5');
});

test('commercial calculator percentage semantics', () => {
  assert.equal(Calculator.evaluateExpression('200 - 15%').rawResult, '170');
  assert.equal(Calculator.evaluateExpression('200 + 15%').rawResult, '230');
  assert.equal(Calculator.evaluateExpression('100 + 50 - 10%').rawResult, '135');
  assert.equal(Calculator.evaluateExpression('100 - 20% + 10%').rawResult, '88');
  assert.equal(Calculator.evaluateExpression('200 * 15%').rawResult, '30');
  assert.equal(Calculator.evaluateExpression('200 / 50%').rawResult, '400');
  assert.equal(Calculator.evaluateExpression('50%').rawResult, '0.5');
  assert.equal(Calculator.evaluateExpression('50% + 25%').rawResult, '0.75');
  assert.equal(Calculator.evaluateExpression('200 * (1 - 15%)').rawResult, '170');
  assert.equal(Calculator.evaluateExpression('200 + 100 * 15%').rawResult, '215');
  assert.equal(Calculator.evaluateExpression('200 - (10 + 5)%').rawResult, '170');
});

test('full-width symbols and thousands separators', () => {
  const res = Calculator.evaluateExpression('（１００＋２０）×３÷４');
  assert.equal(res.ok, true);
  assert.equal(res.rawResult, '90');
  assert.equal(Calculator.evaluateExpression('1,200 + 3,500').rawResult, '4700');
  assert.equal(Calculator.evaluateExpression('1,250.50 * 2').rawResult, '2501');
});

test('invalid and incomplete expressions return structured errors', () => {
  const divZero = Calculator.evaluateExpression('10 / 0');
  assert.equal(divZero.ok, false);
  assert.match(divZero.error, /0/);

  const negSqrt = Calculator.evaluateExpression('√(-9)');
  assert.equal(negSqrt.ok, false);

  const openParen = Calculator.evaluateExpression('(10 + 5');
  assert.equal(openParen.ok, false);
  assert.equal(openParen.incomplete, true);

  const trailingOp = Calculator.evaluateExpression('120 +');
  assert.equal(trailingOp.ok, false);
  assert.equal(trailingOp.incomplete, true);
});

test('matcher prevents false positives and aligns with plugin.json regex', () => {
  const pushFeature = pluginJson.features.find((f) => f.code === 'quick-calc-push');
  const rawMatch = pushFeature.cmds[0].match;
  // Replicate ZTools parseMatchPattern stripping flags
  const matchPattern = rawMatch.slice(1, rawMatch.lastIndexOf('/'));
  const ztoolsRegex = new RegExp(matchPattern);

  const ignoredInputs = [
    '2026-11-25',
    '2026/11/25',
    '2026-11',
    '192.168.1.1',
    '1.0.1',
    '14:30',
    '13800138000',
    '1700000000',
    'chrome',
    '7zip',
    '微信'
  ];
  for (const input of ignoredInputs) {
    assert.equal(Matcher.buildMainPushItems(input).length, 0, 'should ignore ' + input);
  }

  // Valid arithmetic expression: returns 2 items (copy + open) and passes plugin.json regex
  for (const expr of ['200 - 15%', '(1280 + 320) * 0.85', '2√9', 'sqrt(16) + 1', '-50 + 20']) {
    assert.equal(ztoolsRegex.test(expr), true, 'plugin.json regex should match ' + expr);
    const items = Matcher.buildMainPushItems(expr);
    assert.equal(items.length, 2, 'should return 2 items for ' + expr);
    assert.equal(items[0].action, 'copy');
    assert.equal(items[1].action, 'open');
  }

  // Partial expression or short number: returns 1 item (open)
  const partialItems = Matcher.buildMainPushItems('120 +');
  assert.equal(ztoolsRegex.test('120 +'), true);
  assert.equal(partialItems.length, 1);
  assert.equal(partialItems[0].action, 'open');

  const numberItems = Matcher.buildMainPushItems('1280');
  assert.equal(ztoolsRegex.test('1280'), true);
  assert.equal(numberItems.length, 1);
  assert.equal(numberItems[0].action, 'open');
});

test('history keeps max 6 items, deduplicates to top, supports remove and clear', () => {
  let mem = {};
  const store = History.createHistoryStore({
    getItem: (k) => mem[k] || null,
    setItem: (k, v) => { mem[k] = v; },
    removeItem: (k) => { delete mem[k]; }
  });

  for (let i = 1; i <= 7; i++) {
    store.add({
      expression: `${i} + ${i}`,
      prettyExpr: `${i} + ${i}`,
      rawResult: String(i * 2),
      displayResult: String(i * 2),
      timestamp: 1000 + i
    });
  }

  let items = store.getAll();
  assert.equal(items.length, 6);
  assert.equal(items[0].expression, '7 + 7');
  assert.equal(items[5].expression, '2 + 2');

  // Adding an existing normalized expression moves it to top without creating duplicate
  store.add({
    expression: '2+2',
    prettyExpr: '2 + 2',
    rawResult: '4',
    displayResult: '4',
    timestamp: 2000
  });
  items = store.getAll();
  assert.equal(items.length, 6);
  assert.equal(items[0].rawResult, '4');

  store.remove(items[0].id);
  assert.equal(store.getAll().length, 5);

  store.clear();
  assert.equal(store.getAll().length, 0);
});

test('preload registers onMainPush immediately and handles copy vs open select callbacks', () => {
  const vm = require('node:vm');
  const preloadCode = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  let registeredQuery = null;
  let registeredSelect = null;
  let enterRegisteredInPreload = false;
  let copiedText = '';
  let toasted = '';
  let hidden = false;
  const dbMem = {};

  const fakeWindow = {
    ztools: {
      dbStorage: {
        getItem: (k) => dbMem[k] || null,
        setItem: (k, v) => { dbMem[k] = v; },
        removeItem: (k) => { delete dbMem[k]; }
      },
      onMainPush: (q, s) => {
        registeredQuery = q;
        registeredSelect = s;
      },
      onPluginEnter: () => {
        enterRegisteredInPreload = true;
      },
      copyText: (t) => {
        copiedText = t;
        return true;
      },
      showToast: (m) => {
        toasted = m;
      },
      hideMainWindow: () => {
        hidden = true;
      }
    },
    dispatchEvent: () => {},
    CustomEvent: function (name) { this.type = name; }
  };

  const sandbox = {
    window: fakeWindow,
    globalThis: fakeWindow,
    console,
    Date,
    CustomEvent: fakeWindow.CustomEvent,
    require: (id) => require(path.resolve(__dirname, '..', id))
  };
  vm.runInNewContext(preloadCode, sandbox);

  assert.equal(enterRegisteredInPreload, false, 'preload must NOT overwrite onPluginEnter');
  assert.equal(typeof registeredQuery, 'function');
  assert.equal(typeof registeredSelect, 'function');
  assert.ok(fakeWindow.quickCalcBridge, 'quickCalcBridge should be exposed');

  const items = registeredQuery({ payload: '200 - 15%' });
  assert.equal(items.length, 2);
  assert.equal(items[0].text, '= 170');

  // Selecting copy item copies result, writes history, hides main window, returns false
  const enterFromCopy = registeredSelect({ payload: '200 - 15%', option: items[0] });
  assert.equal(enterFromCopy, false);
  assert.equal(copiedText, '170');
  assert.match(toasted, /170/);
  assert.equal(hidden, true);
  assert.equal(fakeWindow.quickCalcBridge.historyStore.getAll().length, 1);

  // Selecting open item returns true to enter plugin UI
  const enterFromOpen = registeredSelect({ payload: '200 - 15%', option: items[1] });
  assert.equal(enterFromOpen, true);
});


test('search results match the discount, decimal and root examples in the store listing', () => {
  const rule = pluginJson.features.find((item) => item.code === 'quick-calc-push').cmds[0].match;
  const matches = new RegExp(rule.slice(1, rule.lastIndexOf('/')));
  const examples = [
    ['1280−15%', '1088'], ['1280 × 15%', '192'], ['1280 + 15%', '1472'],
    ['100 + 50 - 10%', '135'], ['100 - 20% + 10%', '88'],
    ['1,200.50 + 9.5', '1210'], ['（36＋12）÷ 4', '12'], ['2(3 + 4)', '14'],
    ['2**10', '1024'], ['√144', '12'], ['sqrt(144)', '12'], ['2√9', '6']
  ];
  for (const [expr, expected] of examples) {
    assert.ok(matches.test(expr), expr);
    assert.equal(Matcher.buildMainPushItems(expr)[0].rawResult, expected, expr);
  }
  assert.equal(Calculator.evaluateExpression('１２８０－１５％').rawResult, '1088');
});
