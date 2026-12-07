/**
 * scripts/package-plugin.mjs — 生成可提交审核的 uTools/ZTools 发行包。
 *
 * 背景（uTools 自查整改，2026-12-07）：
 *   dist/ 根目录同时放着构建中间产物（.build/、.meta/、probe/、
 *   security-gate.log、screenshots/）和多平台产物（web/、zTools/）。
 *   真正要提交的只有 dist/<platform>/ 这一个目录。若把整个 dist/ 打包外发，
 *   会夹带调试残留、探针输出（可能含开发机路径）与开发者向文件。
 *   本脚本只把发行目录里的内容打成一个 zip，并在打包前做静态自检，
 *   任一项「必须整改」命中即拒绝出包。
 *
 * 用法：
 *   node scripts/package-plugin.mjs            # 默认打 uTools
 *   node scripts/package-plugin.mjs zTools     # 打 ZTools
 *   node scripts/package-plugin.mjs uTools zTools
 *
 * 输出：dist/release/<platform>-<version>.zip
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const RELEASE = path.join(DIST, 'release');

// uTools 默认 logo 的 SHA-256；命中即必须整改
const DEFAULT_LOGO_SHA256 = 'c4a8ac6e06310f40e2512d44f5eace46376351f769ac689519a8ff486c18fe62';

const BLOCKED_EXT = new Set(['.exe', '.dll', '.so', '.dylib', '.node', '.map', '.jsc']);
const BLOCKED_NAMES = new Set(['.git', '.github', '.vscode', '.idea', 'test', 'tests', '__tests__', 'output', 'scripts']);

/** 递归列文件，返回相对 sourceDir 的 POSIX 路径。 */
function listFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (BLOCKED_NAMES.has(entry.name)) {
      throw new Error(`发行目录含禁用条目：${path.relative(base, path.join(dir, entry.name))}`);
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listFiles(full, base, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (BLOCKED_EXT.has(ext)) {
        throw new Error(`发行目录含可执行文件/调试残留：${path.relative(base, full)}`);
      }
      out.push({ full, rel: path.relative(base, full).split(path.sep).join('/') });
    }
  }
  return out;
}

/** 静态自检：plugin.json 必备字段、logo 非默认。 */
function audit(sourceDir, files) {
  const pluginPath = path.join(sourceDir, 'plugin.json');
  if (!fs.existsSync(pluginPath)) throw new Error('缺 plugin.json');
  const plugin = JSON.parse(fs.readFileSync(pluginPath, 'utf8'));
  if (!plugin.main || !plugin.logo) throw new Error('plugin.json 缺 main 或 logo');
  if (!plugin.preload) throw new Error('plugin.json 缺 preload');

  const logoPath = path.join(sourceDir, plugin.logo);
  if (!fs.existsSync(logoPath)) throw new Error(`logo 文件不存在：${plugin.logo}`);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(logoPath)).digest('hex');
  if (hash === DEFAULT_LOGO_SHA256) throw new Error('使用了 uTools 默认 logo，必须更换');

  const mainRel = plugin.main.split(/[\\/]/).join('/');
  if (!files.some((f) => f.rel === mainRel)) throw new Error(`main 指向的文件不存在：${plugin.main}`);
  return plugin;
}

function pack(platform) {
  const sourceDir = path.join(DIST, platform);
  if (!fs.existsSync(sourceDir)) throw new Error(`发行目录不存在：dist/${platform}`);

  const files = listFiles(sourceDir);
  if (files.length === 0) throw new Error(`发行目录为空：dist/${platform}`);
  const plugin = audit(sourceDir, files);

  const entries = {};
  for (const { full, rel } of files) {
    entries[rel] = new Uint8Array(fs.readFileSync(full));
  }
  const zipped = zipSync(entries, { level: 6 });
  fs.mkdirSync(RELEASE, { recursive: true });
  const out = path.join(RELEASE, `${platform}-${plugin.version}.zip`);
  fs.writeFileSync(out, Buffer.from(zipped));

  const kb = (zipped.length / 1024).toFixed(1);
  console.log(`✓ dist/${platform}/ → dist/release/${platform}-${plugin.version}.zip (${files.length} 文件, ${kb} KB)`);
}

const platforms = process.argv.slice(2).length ? process.argv.slice(2) : ['uTools'];
try {
  for (const p of platforms) pack(p);
  console.log('全部发行包已生成。提交审核时只上传 dist/release/ 下的 zip，不要打包整个 dist/。');
} catch (e) {
  console.error(`出包失败：${e.message}`);
  process.exit(1);
}
