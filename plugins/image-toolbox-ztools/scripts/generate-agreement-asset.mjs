/**
 * scripts/generate-agreement-asset.mjs — 生成内置协议资源模块
 *
 * 做什么
 * ------
 * 读仓库根目录的 USER_AGREEMENT.md（《图片工具箱用户服务协议》原文），算出
 * SHA-256，生成 core/src/identity/generated/imageToolboxAgreement.js：
 * 协议全文 + 版本号 + 预计算哈希一起进 bundle，uTools/ZTools 断网也能读全文。
 *
 * 真相源说明（卡 t-mwz1n6b4-b61xjm 热更新后）
 * --------------------------------------------
 * 本模块是**离线兜底 + 在线覆盖目标**，不再是哈希真相源：服务端公开最新
 * 版本号，客户端启动时比对，不一致才拉全文 + SHA-256 校验后覆盖本地运行时
 * 缓存（见 core/src/identity/AgreementHotUpdater.js）。--check 只验证兜底
 * 资源自身与仓库原文自洽，不用于判定「当前生效版本」。
 *
 * 为什么是「生成 JS 模块」而不是 esbuild loader
 * --------------------------------------------
 * 协议确认需要的不只是文本，还有**预计算的哈希**：上报给服务端的哈希必须
 * 与服务端登记值逐字节一致，而服务端登记的是协议原文的 SHA-256。esbuild 的
 * text loader 只能把文件内容塞进 bundle，没法顺带注入哈希；用插件又得把
 * build.mjs 从「调 esbuild CLI」改成「调 esbuild JS API」，代价远大于收益。
 * 生成模块则是纯文件操作：可 diff、可 review、可被门禁逐字节校验。
 *
 * 行尾与哈希口径（CRLF 陷阱）
 * --------------------------
 * 仓库原文在 Windows 上检出为 CRLF、在 Linux 上检出为 LF，同一份内容两套
 * 字节、两个 SHA-256。服务端登记的是 LF 口径的哈希，所以本脚本：
 *   1. 把文本统一归一化成 LF 再哈希（contentHash，服务端口径）；
 *   2. 生成的模块里放的文本也是 LF 版本 → 产物在 Windows / Linux 上逐字节
 *      一致，不会因为「谁检出的」而让门禁时红时绿。
 * 客户端运行时另外会算一份 CRLF 口径的哈希，用于识别「服务端登记值与本地
 * 文本只是行尾不同」这种等价情形（见 core/src/identity/AgreementGate.js）。
 *
 * 用法
 * ----
 *   node scripts/generate-agreement-asset.mjs           # 重新生成
 *   node scripts/generate-agreement-asset.mjs --check    # 校验兜底资源与原文自洽（门禁用）
 *
 * 退出码：0 = 通过；1 = 校验失败或生成失败。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'USER_AGREEMENT.md');
const TARGET = path.join(ROOT, 'core', 'src', 'identity', 'generated', 'imageToolboxAgreement.js');
const AGREEMENT_TYPE = 'image_toolbox_agreement';

const checkOnly = process.argv.includes('--check');

/**
 * 归一化文本：去 BOM、统一 LF 行尾。
 * @param {string} text
 * @returns {string}
 */
export function normalizeAgreementText(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

/**
 * 从协议原文头部解析版本号。
 * 形如：> **协议版本**：2026.11.02 版　**生效日期**：2026 年 11 月 2 日
 * @param {string} text
 * @returns {string|null}
 */
export function parseAgreementVersion(text) {
  // 原文写作 `> **协议版本**：2026.11.02 版`，中间夹着 markdown 强调标记，
  // 所以这里允许「协议版本」与版本号之间出现少量非数字字符。
  const match = /协议版本[^\d\n]{0,12}?([0-9]+(?:\.[0-9]+)*(?:-[A-Za-z0-9.]+)?)/.exec(text);
  return match ? match[1] : null;
}

/**
 * 生成模块源码。
 * @param {object} data
 * @returns {string}
 */
export function renderModule({ type, version, contentHash, text }) {
  return `/**
 * 自动生成文件 —— 请勿手工编辑。
 *
 * 由 scripts/generate-agreement-asset.mjs 从仓库根目录的 USER_AGREEMENT.md 生成：
 *   协议全文（LF 归一化）+ 协议版本 + 预计算 SHA-256。
 *
 * 改协议原文后必须重新运行：
 *   node scripts/generate-agreement-asset.mjs
 * 构建门禁 scripts/verify-agreement-gate.mjs 会校验本文件与原文一致。
 */

/** 《图片工具箱用户服务协议》内置资源（离线可读）。 */
export const IMAGE_TOOLBOX_AGREEMENT = {
  "type": ${JSON.stringify(type)},
  "version": ${JSON.stringify(version)},
  "contentHash": ${JSON.stringify(contentHash)},
  "text": ${JSON.stringify(text)}
};

export default IMAGE_TOOLBOX_AGREEMENT;
`;
}

function build() {
  if (!fs.existsSync(SOURCE)) {
    throw new Error(`协议原文不存在：${SOURCE}`);
  }

  const raw = fs.readFileSync(SOURCE, 'utf8');
  const text = normalizeAgreementText(raw);
  const version = parseAgreementVersion(text);
  if (!version) {
    throw new Error('协议原文里找不到「协议版本：」，无法生成版本号');
  }

  const contentHash = crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

  return renderModule({ type: AGREEMENT_TYPE, version, contentHash, text });
}

let content;
try {
  content = build();
} catch (error) {
  console.error(`❌ 生成内置协议资源失败：${error.message}`);
  process.exit(1);
}

if (checkOnly) {
  const current = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf8') : '';
  if (current !== content) {
    console.error('❌ 内置兜底协议资源与 USER_AGREEMENT.md 不自洽：请运行 node scripts/generate-agreement-asset.mjs 重新生成。');
    console.error('   请运行：node scripts/generate-agreement-asset.mjs');
    process.exit(1);
  }
  console.log('✅ 内置兜底协议资源与 USER_AGREEMENT.md 自洽（在线版本以服务端为准）');
  process.exit(0);
}

fs.mkdirSync(path.dirname(TARGET), { recursive: true });
fs.writeFileSync(TARGET, content, 'utf8');
console.log(`✅ 已生成 ${path.relative(ROOT, TARGET)}（协议版本 ${/"version": "([^"]+)"/.exec(content)?.[1] || '?'}）`);
