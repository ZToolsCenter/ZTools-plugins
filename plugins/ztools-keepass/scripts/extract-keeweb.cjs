// extract-keeweb.cjs — 从 KeeWeb 官方单文件发行版中按字节精确提取运行资源
// 用法: node scripts/extract-keeweb.cjs <官方index.html路径> <输出目录dist>
// 注意：必须使用 .cjs 扩展名——中心仓库根 package.json 含 "type": "module"，
// .js 的 CommonJS 脚本在 CI 会被当作 ES 模块导致 require is not defined。
//
// 产出（dist/）:
//   keeweb-bundle.js  — 官方内联主脚本（应用 WebDAV 兼容补丁 + 注入 zh-CN 语言包）
//   keeweb.css        — 官方全部内联样式合并
//   及插件壳文件的拷贝（index.html/index.js/preload.js/plugin.json/logo/icons/文档）
//
// 不得人工改动的二进制内容一律由本脚本在构建时生成，仓库中不存编译产物。
const fs = require("fs");
const path = require("path");

const htmlPath = process.argv[2];
const outDir = process.argv[3];
if (!htmlPath || !outDir) {
  console.error("usage: node scripts/extract-keeweb.cjs <index.html> <outDir>");
  process.exit(1);
}

const html = fs.readFileSync(htmlPath, "utf8");

// ---- 1. 提取主脚本（字节精确边界）----
const MARKER = "<script>(()=>{var __webpack_modules__";
const si = html.indexOf(MARKER);
if (si < 0) throw new Error("bundle marker not found in official dist");
const jsStart = si + "<script>".length;
const jsEnd = html.lastIndexOf("</script>");
if (jsEnd <= jsStart) throw new Error("closing </script> not found");
let bundle = html.slice(jsStart, jsEnd);

// ---- 2. 应用 WebDAV 兼容补丁（极空间等 NAS 不返回 Last-Modified 头）----
// 将 KeeWeb 设置开关 webdavStatReload 钉死为 true：
// load/stat/Save:stat 全走 GET + nostat + 按内容计算校验值。
const PATCH = "this.appSettings.webdavStatReload";
const patchCount = bundle.split(PATCH).length - 1;
if (patchCount !== 4) {
  throw new Error("unexpected webdavStatReload occurrences: " + patchCount + " (expected 4)");
}
bundle = bundle.split(PATCH).join("!0");

// ---- 3. 提取全部内联样式 ----
const styles = [];
const re = /<style[^>]*>([\s\S]*?)<\/style>/g;
let m;
while ((m = re.exec(html)) !== null) styles.push(m[1]);
if (styles.length === 0) throw new Error("no <style> blocks found");
const css = styles.join("\n");

// ---- 4. 组装 dist/ ----
fs.mkdirSync(path.join(outDir, "icons"), { recursive: true });

fs.writeFileSync(path.join(outDir, "keeweb-bundle.js"), bundle, "utf8");
fs.writeFileSync(path.join(outDir, "keeweb.css"), css, "utf8");

const shellFiles = [
  "index.html", "index.js", "preload.js", "plugin.json",
  "logo.png", "CHANGELOG.md", "THIRD-PARTY-NOTICE.md"
];
for (const f of shellFiles) {
  fs.copyFileSync(path.join(__dirname, "..", f), path.join(outDir, f));
}
for (const f of ["favicon-32x32.png", "apple-touch-icon.png"]) {
  fs.copyFileSync(path.join(__dirname, "..", "icons", f), path.join(outDir, "icons", f));
}

console.log("[extract] bundle: " + bundle.length + " chars (patched x" + patchCount + ")");
console.log("[extract] css: " + css.length + " chars (" + styles.length + " blocks)");

// ---- 5. 注入简体中文语言包（模块 6847 + 默认语言 zh-CN，由独立脚本完成并自检语法）----
const r = require("child_process").spawnSync(
  process.execPath,
  [path.join(__dirname, "inject-zh-locale.cjs"), outDir],
  { stdio: "inherit" }
);
if (r.status !== 0) {
  throw new Error("inject-zh-locale failed with exit code " + r.status);
}

console.log("[extract] dist/ ready at " + outDir);
