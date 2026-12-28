// inject-zh-locale.cjs — 把官方简体中文语言包注入 keeweb-bundle.js（v1.18.7 webpack 产物）
// 原理：KeeWeb 的 SettingsManager.setLocale 会走 webpack 上下文模块(3267)动态
// require("./<locale>.json")；官方产物只带 base/de-DE/fr-FR。本脚本：
//   1) 在 __webpack_modules__ 前部插入新模块 6847 = zh-CN.json 的 JSON.parse(...)
//   2) 在上下文映射里注册 "./zh-CN.json": 6847
//   3) 在 SettingsManager.allLocales 里注册 "zh-CN":"简体中文"（设置页语言下拉可见）
//   4) 断言每处替换恰好命中一次，幂等（重复执行不叠加）
// 用法: node scripts/inject-zh-locale.cjs [distDir]
//   distDir 默认 ../dist（相对本脚本）
'use strict';
const fs = require('fs');
const path = require('path');

const scriptDir = __dirname;
const distDir = path.resolve(process.argv[2] || path.join(scriptDir, '..', 'dist'));
const bundlePath = path.join(distDir, 'keeweb-bundle.js');
const localePath = path.join(scriptDir, '..', 'locales', 'zh-CN.json');

const bundle = fs.readFileSync(bundlePath, 'utf8');
const localeJson = fs.readFileSync(localePath, 'utf8').trim();

// ---- 校验语言包 JSON 合法且为对象 ----
let localeObj;
try {
  localeObj = JSON.parse(localeJson);
} catch (e) {
  throw new Error('zh-CN.json is not valid JSON: ' + e.message);
}
if (typeof localeObj !== 'object' || Array.isArray(localeObj) || !localeObj) {
  throw new Error('zh-CN.json must be a flat object');
}
const keyCount = Object.keys(localeObj).length;
if (keyCount < 400) {
  throw new Error('zh-CN.json looks too small (' + keyCount + ' keys), refusing to inject');
}

// ---- 生成嵌入用的单引号安全字符串 ----
// bundle 内是 JSON.parse('...')：JSON 文本中的 ' 需转义，换行/制表必须转义，
// U+2028/U+2029 在 JS 字符串字面量里也必须转义。
function escapeForJsSingleQuoted(s) {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
const embedded = escapeForJsSingleQuoted(localeJson);

const MODULE_ID = '6847';
const moduleFactory = `${MODULE_ID}:e=>{"use strict";e.exports=JSON.parse('${embedded}')},`;

// ---- 幂等检查：如果已经注入过，直接退出 ----
if (bundle.includes(`"./zh-CN.json":${MODULE_ID}`)) {
  console.log('[inject] zh-CN already injected, nothing to do');
  process.exit(0);
}

let out = bundle;
let patches = 0;

function replaceOnce(from, to, label) {
  const count = out.split(from).length - 1;
  if (count !== 1) {
    throw new Error(`patch anchor "${label}" matched ${count} times (expected 1)`);
  }
  out = out.replace(from, to);
  patches++;
}

// ---- 1. 插入模块工厂（紧跟 var __webpack_modules__={ 之后）----
replaceOnce(
  'var __webpack_modules__={',
  `var __webpack_modules__={${moduleFactory}`,
  'webpack modules head'
);

// ---- 2. 上下文映射注册 zh-CN（模块 3267 的 var s={...}）----
replaceOnce(
  'var s={"./base.json":6846,"./de-DE.json":582,"./fr-FR.json":8515};',
  `var s={"./base.json":6846,"./de-DE.json":582,"./fr-FR.json":8515,"./zh-CN.json":${MODULE_ID}};`,
  'locale context map'
);

// ---- 3. 设置页语言列表 ----
replaceOnce(
  'allLocales:{"en-US":"English","de-DE":"Deutsch","fr-FR":"Français"}',
  'allLocales:{"en-US":"English","de-DE":"Deutsch","fr-FR":"Français","zh-CN":"简体中文"}',
  'allLocales list'
);

// ---- 4. 默认语言钉为 zh-CN（DefaultAppSettings.locale=null 时走浏览器语言，
//      ZTools 若报告 en 语言环境界面仍是英文；钉死保证首次启动即中文）----
replaceOnce(
  'theme:null,autoSwitchTheme:!1,locale:null,',
  'theme:null,autoSwitchTheme:!1,locale:"zh-CN",',
  'DefaultAppSettings.locale'
);

// ---- 5. 写回并验证 ----
fs.writeFileSync(bundlePath, out, 'utf8');
console.log(`[inject] applied ${patches} patches, module ${MODULE_ID} (${keyCount} keys) -> ${bundlePath}`);

// 语法冒烟测试：node 直接 parse 整个 bundle
try {
  new Function(out);
  console.log('[inject] bundle syntax OK');
} catch (e) {
  throw new Error('bundle syntax check failed after injection: ' + e.message);
}
