/**
 * scripts/verify-agreement-gate.mjs - 协议确认门禁（构建门禁第 12 项）。
 *
 * 防什么
 * ------
 * 协议确认是一条「客户端 ↔ 两个服务端」的链路，且带**离线降级**与**哈希口径**
 * 两个容易翻车的角落：
 *   1. 内置协议资源过期 —— 协议原文改了、生成模块没重新跑，用户弹窗里看到的
 *      就不是生效版本，且上报哈希必然 409；
 *   2. 判定规则回归 —— 改 AgreementGate 时把「已同意但版本过期」误判成
 *      「从未同意」，用户会被重复弹窗；把「离线 + 有缓存」误判成「需确认」，
 *      断网用户会被锁在弹窗里（策划 §6.2 明确禁止）；
 *   3. 上报契约漂移 —— 三个方法的 URL / 请求体字段 / 鉴权头与两个服务端的
 *      约定不一致，或 401 刷新重试 / 409 自愈路径断掉；
 *   4. 弹窗可交互性回归 —— 「同意」按钮忘了 disabled 初始态，或勾选文案丢失，
 *      用户可能没读协议就一键放行。
 *
 * 断言分六组：内置兜底资源合法性、判定规则决策表、上报契约（fetch 注入捕获
 * 请求形状）、服务层降级与补偿、协议热更新契约（TanStack Query）、源码级结构断言。
 *
 * 真相源变更（卡 t-mwz1n6b4-b61xjm）：内置资源从「唯一真相源」降级为
 * 「离线兜底 + 覆盖目标」；版本真相源 = 服务端。因此不再断言内置资源与
 * USER_AGREEMENT.md 逐字节一致，改为断言内置兜底文本合法 + 在线覆盖逻辑契约。
 *
 * 变异自检（--no-self-check 反向使用）
 * -----------------------------------
 * 与 mutation-check-sanitizers.mjs 同一纪律：默认模式下，断言全绿后把六份
 * 源文件各注入一个变异，逐个用**子进程**重跑本脚本，要求每个变异都被捕获。
 * 子进程是为了绕开 ESM import 缓存 —— 变异后的模块必须在全新进程里重新加载。
 * 恢复使用字节级回写（Buffer），保证变异前后源文件逐字节一致。
 *
 * 用法
 * ----
 *   node scripts/verify-agreement-gate.mjs                # 断言 + 变异自检
 *   node scripts/verify-agreement-gate.mjs --no-self-check # 只跑断言（变异子进程用）
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import {
  AGREEMENT_STATUS,
  AGREEMENT_REASON,
  HASH_RELATION,
  compareContentHash,
  evaluateAgreement,
  evaluateAgreements,
  readAcceptedVersion
} from '../core/src/identity/AgreementGate.js';
import AgreementService from '../core/src/identity/AgreementService.js';
import AgreementHotUpdater, { HOT_UPDATE_ERROR } from '../core/src/identity/AgreementHotUpdater.js';
import UnifiedAgreementClient from '../core/src/identity/UnifiedAgreementClient.js';
import IdentityClient from '../core/src/identity/IdentityClient.js';
import { IMAGE_TOOLBOX_AGREEMENT } from '../core/src/identity/generated/imageToolboxAgreement.js';
import { renderMarkdown } from '../core/src/utils/markdown.js';
import { resetQueryClient, QUERY_KEYS } from '../core/src/cache/queryClient.js';
import {
  AGREEMENT_CACHE_KEYS,
  removeCache,
  readAcceptedVersion as readCachedAcceptedVersion,
  writeAcceptedVersion,
  readPendingAcceptances,
  listUnifiedTextVersions,
  readUnifiedText,
  readImageToolboxOverlay
} from '../core/src/identity/agreementCache.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);

const failures = [];
let passed = 0;

function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  ✅ ${name}`);
  } else {
    failures.push({ name, detail });
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function readFile(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

/** 归一化协议文本（与生成器同一口径：去 BOM、统一 LF）。 */
function normalizeAgreementText(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

/** 从生成模块里抠出对象字面量（生成器保证键名带引号 → 合法 JSON）。 */
function extractGeneratedAgreement(source) {
  const match = /export const IMAGE_TOOLBOX_AGREEMENT = (\{[\s\S]*?\n\});/.exec(source);
  if (!match) {
    throw new Error('生成模块里找不到 IMAGE_TOOLBOX_AGREEMENT 对象字面量');
  }
  return JSON.parse(match[1]);
}

/** 从协议原文解析版本号（与生成器同一正则口径）。 */
function parseAgreementVersion(text) {
  const match = /协议版本[^\d\n]{0,12}?([0-9]+(?:\.[0-9]+)*(?:-[A-Za-z0-9.]+)?)/.exec(text);
  return match ? match[1] : null;
}

// ═══════════════════════════════════════════════════════════
// A. 内置兜底协议资源（离线兜底 + 覆盖目标，不再是哈希真相源）
// ═══════════════════════════════════════════════════════════

function assertBuiltinAsset() {
  console.log('\n[A] 内置兜底协议资源合法性');
  let asset = null;
  try {
    asset = extractGeneratedAgreement(readFile('core/src/identity/generated/imageToolboxAgreement.js'));
    check('生成模块可解析', true);
  } catch (error) {
    check('生成模块可解析', false, error.message);
    return;
  }

  // 热更新后真相源是服务端；内置资源只要求「存在且为合法协议」：
  // 版本号格式合法、文本是可读的协议全文（含标题与条款）、哈希是 64 位 hex。
  check('协议类型为 image_toolbox_agreement', asset.type === 'image_toolbox_agreement', asset.type);
  check('协议版本号格式合法', /^\d{4}\.\d{2}\.\d{2}(?:-[A-Za-z0-9.]+)?$/.test(asset.version || ''), asset.version);
  check('协议全文非空且为合法协议文本',
    typeof asset.text === 'string' && asset.text.length > 1000
    && /用户服务协议/.test(asset.text) && /协议版本/.test(asset.text),
    `length=${asset.text?.length}`);
  check('内置哈希是 64 位小写 hex', /^[0-9a-f]{64}$/.test(asset.contentHash || ''), asset.contentHash);
  check('内置哈希与内置文本自洽（LF 口径）', asset.contentHash === sha256Hex(normalizeAgreementText(asset.text)),
    `${asset.contentHash?.slice(0, 12)} vs ${sha256Hex(normalizeAgreementText(asset.text)).slice(0, 12)}`);
}

// ═══════════════════════════════════════════════════════════
// B. 判定规则决策表
// ═══════════════════════════════════════════════════════════

const HASH_LF = 'a'.repeat(64);
const HASH_CRLF = 'b'.repeat(64);

function assertGateRules() {
  console.log('\n[B] AgreementGate 判定规则');

  // B1. 在线 + 服务端记录=当前版本 → 放行
  let v = evaluateAgreement({
    type: 'image_toolbox_agreement',
    latest: { agreementVersion: '2026.11.02', contentHash: HASH_LF },
    mine: { accepted: true, acceptedVersion: '2026.11.02' },
    local: { version: '2026.11.02', contentHash: HASH_LF, rawContentHash: HASH_CRLF, text: 'TEXT', textSource: 'builtin' }
  });
  check('已确认当前版本 → ok/放行', v.status === AGREEMENT_STATUS.OK && v.released === true,
    `${v.status}/${v.released}`);

  // B2. 在线 + 服务端记录=旧版本 → 需确认 outdated
  v = evaluateAgreement({
    type: 'image_toolbox_agreement',
    latest: { agreementVersion: '2026.12.01', contentHash: HASH_LF },
    mine: { accepted: true, acceptedVersion: '2026.11.02' },
    local: { version: '2026.12.01', contentHash: HASH_LF, text: 'TEXT', textSource: 'builtin' }
  });
  check('已确认旧版本 → need-accept/outdated',
    v.status === AGREEMENT_STATUS.NEED_ACCEPT && v.reason === AGREEMENT_REASON.OUTDATED,
    `${v.status}/${v.reason}`);

  // B3. 在线 + 从未确认 → 需确认 never
  v = evaluateAgreement({
    type: 'image_toolbox_agreement',
    latest: { agreementVersion: '2026.11.02', contentHash: HASH_LF },
    mine: { accepted: false },
    local: { version: '2026.11.02', contentHash: HASH_LF, text: 'TEXT', textSource: 'builtin' }
  });
  check('从未确认 → need-accept/never',
    v.status === AGREEMENT_STATUS.NEED_ACCEPT && v.reason === AGREEMENT_REASON.NEVER,
    `${v.status}/${v.reason}`);

  // B4. 在线但 mine 接口失败 + 本地缓存=当前版本 → 降级放行（缓存仅作降级依据）
  v = evaluateAgreement({
    type: 'unified_account_agreement',
    latest: { agreementVersion: '2026.11.02', contentHash: HASH_LF, content: 'REMOTE' },
    mine: null,
    local: { version: '2026.11.02', contentHash: HASH_LF, text: 'CACHE', textSource: 'cache' },
    localAcceptedVersion: '2026.11.02'
  });
  check('mine 失败但本地缓存=当前版本 → 降级放行',
    v.status === AGREEMENT_STATUS.OFFLINE_FALLBACK && v.released === true,
    `${v.status}/${v.released}`);

  // B5. 离线（latest 失败）+ 本地缓存=内置版本 → 降级放行
  v = evaluateAgreement({
    type: 'image_toolbox_agreement',
    latest: null,
    mine: null,
    local: { version: '2026.11.02', contentHash: HASH_LF, text: 'TEXT', textSource: 'builtin' },
    localAcceptedVersion: '2026.11.02'
  });
  check('离线 + 缓存=内置版本 → 降级放行',
    v.status === AGREEMENT_STATUS.OFFLINE_FALLBACK && v.released === true && v.offline === true,
    `${v.status}/${v.released}/${v.offline}`);

  // B6. 离线 + 从未确认 + 有文本 → 需确认但可展示（图箱协议离线可判定）
  v = evaluateAgreement({
    type: 'image_toolbox_agreement',
    latest: null,
    mine: null,
    local: { version: '2026.11.02', contentHash: HASH_LF, text: 'TEXT', textSource: 'builtin' }
  });
  check('离线 + 未确认 + 有内置文本 → 需确认且可展示',
    v.released === false && v.confirmable === true && v.reason === AGREEMENT_REASON.NEVER,
    `${v.released}/${v.confirmable}/${v.reason}`);

  // B7. 离线 + 从未确认 + 无本地文本（统一协议没缓存）→ 不可确认，走「暂不」
  v = evaluateAgreement({
    type: 'unified_account_agreement',
    latest: null,
    mine: null,
    local: null
  });
  check('离线 + 无文本 → 不可确认（confirmable=false）',
    v.released === false && v.confirmable === false,
    `${v.released}/${v.confirmable}`);

  // B8. 本地缓存不是举证依据：mine 有记录且已同意当前版本时，本地旧缓存不能推翻
  v = evaluateAgreement({
    type: 'image_toolbox_agreement',
    latest: { agreementVersion: '2026.11.02', contentHash: HASH_LF },
    mine: { accepted: true, acceptedVersion: '2026.11.02' },
    local: { version: '2026.11.02', contentHash: HASH_LF, text: 'TEXT', textSource: 'builtin' },
    localAcceptedVersion: '2025.01.01'
  });
  check('服务端记录优先于本地缓存 → 放行',
    v.released === true && v.acceptedVersion === '2026.11.02',
    `${v.released}/${v.acceptedVersion}`);

  // B9. readAcceptedVersion：accepted=false 一律视为未同意
  check('accepted=false → 未同意',
    readAcceptedVersion({ accepted: false, acceptedVersion: '2026.11.02' }) === null);

  // B10. 哈希口径：服务端登记 LF 哈希、本地检出 CRLF → 等价（identical）
  check('CRLF 口径命中 rawContentHash → identical',
    compareContentHash(HASH_CRLF, { contentHash: HASH_LF, rawContentHash: HASH_CRLF }) === HASH_RELATION.IDENTICAL);
  check('LF 口径命中 contentHash → identical',
    compareContentHash(HASH_LF, { contentHash: HASH_LF, rawContentHash: HASH_CRLF }) === HASH_RELATION.IDENTICAL);
  check('两套口径都未命中 → different',
    compareContentHash('c'.repeat(64), { contentHash: HASH_LF, rawContentHash: HASH_CRLF }) === HASH_RELATION.DIFFERENT);
  check('服务端无哈希 → unknown',
    compareContentHash(null, { contentHash: HASH_LF, rawContentHash: HASH_CRLF }) === HASH_RELATION.UNKNOWN);

  // B11. textMismatch：内容真的不同才告警，仅行尾不同不告警
  const withCrlfServer = evaluateAgreement({
    type: 'image_toolbox_agreement',
    latest: { agreementVersion: '2026.11.02', contentHash: HASH_CRLF },
    mine: { accepted: false },
    local: { version: '2026.11.02', contentHash: HASH_LF, rawContentHash: HASH_CRLF, text: 'TEXT', textSource: 'builtin' }
  });
  check('仅行尾差异不标记 textMismatch', withCrlfServer.textMismatch === false,
    `${withCrlfServer.textMismatch}`);

  // B12. 汇总：一份未确认 → 不放行且在线服务受限
  const summary = evaluateAgreements([
    evaluateAgreement({
      type: 'image_toolbox_agreement',
      latest: { agreementVersion: '2026.11.02', contentHash: HASH_LF },
      mine: { accepted: true, acceptedVersion: '2026.11.02' },
      local: { version: '2026.11.02', contentHash: HASH_LF, text: 'TEXT', textSource: 'builtin' }
    }),
    evaluateAgreement({
      type: 'unified_account_agreement',
      latest: { agreementVersion: '2026.11.02', contentHash: HASH_LF, content: 'REMOTE' },
      mine: { accepted: false },
      local: null
    })
  ]);
  check('一份未确认 → 整体不放行且 onlineBlocked',
    summary.released === false && summary.onlineBlocked === true && summary.needConfirm.length === 1,
    `${summary.released}/${summary.onlineBlocked}/${summary.needConfirm.length}`);
}

// ═══════════════════════════════════════════════════════════
// C. 上报契约（fetch 注入，捕获真实请求形状）
// ═══════════════════════════════════════════════════════════

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    // identity-sdk 的默认请求适配器会遍历 response.headers（headers.forEach），
    // mock 响应必须带一个可遍历的 headers，否则 SDK 的 token 刷新路径会炸
    headers: new Map(),
    text: async () => JSON.stringify(body)
  };
}

/** 在 mock 期间替换全局 fetch，结束后恢复。返回调用记录与替换器。 */
function installFetchMock(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const record = { url: String(url), options: options || {} };
    calls.push(record);
    return handler(record, calls.length);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    }
  };
}

async function assertUploadContract() {
  console.log('\n[C] 协议上报契约');

  // C1. 图箱协议三方法的 URL / 请求体 / 鉴权头
  const identity = new IdentityClient();
  await identity.init();
  await identity._sdk.saveTokens({ accessToken: 'at-1', refreshToken: 'rt-1' });

  const mock = installFetchMock((record) => {
    const url = record.url;
    if (url.includes('/api/agreements/latest')) {
      return jsonResponse(200, {
        code: 'OK',
        data: {
          agreementType: 'image_toolbox_agreement',
          agreementVersion: '2026.11.02',
          contentHash: HASH_LF,
          viewUrl: 'https://api.image-toolbox.moruteaven.com/agreements/view'
        }
      });
    }
    if (url.includes('/api/me/agreements?')) {
      return jsonResponse(200, { code: 'OK', data: { accepted: false } });
    }
    return jsonResponse(200, { code: 'OK', data: { accepted: true, acceptedVersion: '2026.11.02' } });
  });

  try {
    const latest = await identity.fetchLatestAgreement();
    check('latest: GET /api/agreements/latest?type=',
      mock.calls[0].url === 'https://api.image-toolbox.moruteaven.com/api/agreements/latest?type=image_toolbox_agreement',
      mock.calls[0].url);
    check('latest: 带版本与哈希', latest.agreementVersion === '2026.11.02' && latest.contentHash === HASH_LF);

    const mine = await identity.getMyAgreement();
    check('mine: GET /api/me/agreements?type=',
      mock.calls[1].url === 'https://api.image-toolbox.moruteaven.com/api/me/agreements?type=image_toolbox_agreement',
      mock.calls[1].url);
    check('mine: 未确认归一化', mine.accepted === false);

    let accepted = null;
    let bodyKeys = null;
    const authHeader = [];
    globalThis.fetch = async (url, options) => {
      const record = { url: String(url), options: options || {} };
      mock.calls.push(record);
      accepted = JSON.parse(record.options.body || '{}');
      bodyKeys = Object.keys(accepted).sort().join(',');
      authHeader.push(record.options.headers?.Authorization || null);
      return jsonResponse(200, { code: 'OK', data: { accepted: true, acceptedVersion: '2026.11.02' } });
    };

    await identity.acceptAgreement({
      version: '2026.11.02',
      contentHash: HASH_LF,
      platform: 'utools',
      clientVersion: '3.0.1-dev'
    });
    check('accept: POST /api/me/agreements/acceptances',
      mock.calls[2].url === 'https://api.image-toolbox.moruteaven.com/api/me/agreements/acceptances' && mock.calls[2].options.method === 'POST',
      `${mock.calls[2].url} ${mock.calls[2].options.method}`);
    check('accept: 请求体字段 agreementType/agreementVersion/contentHash/platform/clientVersion',
      bodyKeys === 'agreementType,agreementVersion,clientVersion,contentHash,platform',
      bodyKeys);
    check('accept: 上报值取自入参', accepted.agreementVersion === '2026.11.02' && accepted.platform === 'utools');
    check('accept: Bearer 鉴权头', authHeader[0] === 'Bearer at-1', authHeader[0]);
  } finally {
    mock.restore();
  }

  // C2. 401 → 刷新 → 重试（与 uploadAvatar 同一模式）
  const identity2 = new IdentityClient();
  await identity2.init();
  await identity2._sdk.saveTokens({ accessToken: 'at-old', refreshToken: 'rt-old' });

  const mock2 = installFetchMock((record, nth) => {
    const url = record.url;
    if (url.includes('/auth/refresh')) {
      return jsonResponse(200, {
        code: 'OK',
        data: { accessToken: 'at-new', refreshToken: 'rt-new' }
      });
    }
    if (nth === 1) {
      return jsonResponse(401, { code: 'TOKEN_EXPIRED', message: 'token expired' });
    }
    return jsonResponse(200, { code: 'OK', data: { accepted: true, acceptedVersion: '2026.11.02' } });
  });

  try {
    let retried = false;
    try {
      await identity2.acceptAgreement({ version: '2026.11.02', contentHash: HASH_LF, platform: 'web', clientVersion: '3.0.1-dev' });
      retried = mock2.calls.length >= 3;
    } catch (error) {
      retried = false;
      check('401 → 刷新 → 重试成功', false, `抛错 ${error.code}`);
    }
    check('401 → 刷新 → 重试成功', retried, `calls=${mock2.calls.length}`);
    check('重试请求带新 token',
      mock2.calls[2]?.options?.headers?.Authorization === 'Bearer at-new',
      mock2.calls[2]?.options?.headers?.Authorization);
    check('刷新调用的是 Identity /auth/refresh',
      (mock2.calls[1]?.url || '').startsWith('https://identity.moruteaven.com/auth/refresh'),
      mock2.calls[1]?.url);
  } finally {
    mock2.restore();
  }

  // C3. 409 原样上抛且带 status（AgreementService 据此自愈，UI 据此刷新弹窗）
  const identity3 = new IdentityClient();
  await identity3.init();
  await identity3._sdk.saveTokens({ accessToken: 'at-1', refreshToken: 'rt-1' });
  const mock3 = installFetchMock(() => jsonResponse(409, {
    code: 'AGREEMENT_VERSION_MISMATCH',
    message: 'hash mismatch'
  }));
  try {
    let caught = null;
    try {
      await identity3.acceptAgreement({ version: '2026.11.02', contentHash: HASH_LF, platform: 'web', clientVersion: '3.0.1-dev' });
    } catch (error) {
      caught = error;
    }
    check('409 → 抛出且带 status=409', caught?.status === 409, `${caught?.status}/${caught?.code}`);
    check('409 → 错误码透传 AGREEMENT_VERSION_MISMATCH', caught?.code === 'AGREEMENT_VERSION_MISMATCH', caught?.code);
  } finally {
    mock3.restore();
  }

  // C4. 未登录（无 token）→ 不发 /api/me/agreements，直接返回 null
  const identityNoToken = new IdentityClient();
  await identityNoToken.init();
  const noTokenCalls = [];
  const mock4 = installFetchMock((record) => {
    noTokenCalls.push(record.url);
    return jsonResponse(200, { code: 'OK', data: { accepted: false } });
  });
  try {
    const mine = await identityNoToken.getMyAgreement();
    check('未登录: IdentityClient.getMyAgreement 不发请求且返回 null',
      noTokenCalls.length === 0 && mine === null,
      `calls=${noTokenCalls.length} result=${JSON.stringify(mine)}`);
  } finally {
    mock4.restore();
  }
}

async function assertUnifiedContract() {
  console.log('\n[C2] 统一账号协议契约（UnifiedAgreementClient）');

  const identityStub = {
    token: 'at-1',
    refreshCount: 0,
    getAccessToken() {
      return this.token;
    },
    getIdentityBaseUrl() {
      return 'https://identity.moruteaven.com';
    },
    async refresh() {
      this.refreshCount += 1;
      this.token = 'at-2';
    },
    async clearTokens() {
      this.token = null;
    }
  };

  const unified = new UnifiedAgreementClient({ identityClient: identityStub });
  check('baseUrl 取自 IdentityClient', unified.baseUrl === 'https://identity.moruteaven.com', unified.baseUrl);

  // 文本+哈希一致 → 正常返回并写缓存
  const text = '《统一账号服务协议》全文内容。\n第二行。';
  const hash = sha256Hex(text);
  const mock = installFetchMock((record) => {
    const url = record.url;
    if (url.includes('/agreements/latest')) {
      return jsonResponse(200, {
        code: 'OK',
        data: {
          agreementType: 'unified_account_agreement',
          agreementVersion: '2026.11.02',
          contentHash: hash,
          content: text
        }
      });
    }
    if (url.includes('/agreements/me')) {
      return jsonResponse(200, { code: 'OK', data: { accepted: false } });
    }
    return jsonResponse(200, { code: 'OK', data: { accepted: true, acceptedVersion: '2026.11.02' } });
  });

  try {
    const latest = await unified.fetchLatestAgreement();
    check('latest: GET /agreements/latest?type=',
      mock.calls[0].url === 'https://identity.moruteaven.com/agreements/latest?type=unified_account_agreement',
      mock.calls[0].url);
    check('latest: 返回版本与全文', latest.agreementVersion === '2026.11.02' && latest.content === text);
    check('latest: 校验通过后写入文本缓存', readUnifiedText('2026.11.02') === text);

    const mine = await unified.getMyAgreement();
    check('mine: GET /agreements/me?type=',
      mock.calls[1].url === 'https://identity.moruteaven.com/agreements/me?type=unified_account_agreement',
      mock.calls[1].url);

    await unified.acceptAgreement({
      type: 'unified_account_agreement',
      version: '2026.11.02',
      contentHash: hash,
      platform: 'web',
      clientVersion: '3.0.1-dev'
    });

    const postRecord = mock.calls.find((c) => c.url.includes('/agreements/acceptances'));
    check('accept: POST /agreements/acceptances 存在', !!postRecord);
    const body = JSON.parse(postRecord?.options?.body || '{}');
    check('accept: 请求体字段与图箱侧同构',
      body.agreementType === 'unified_account_agreement' && body.agreementVersion === '2026.11.02'
      && body.platform === 'web' && body.clientVersion === '3.0.1-dev',
      JSON.stringify(body));
    check('accept: Bearer 鉴权头', postRecord?.options?.headers?.Authorization === 'Bearer at-1');

    // 文本与哈希不一致 → 拒绝展示
    const bad = new UnifiedAgreementClient({
      identityClient: identityStub,
      fetchImpl: async () => jsonResponse(200, {
        code: 'OK',
        data: { agreementVersion: '2026.12.01', contentHash: 'f'.repeat(64), content: '被篡改的文本' }
      })
    });
    let mismatch = null;
    try {
      await bad.fetchLatestAgreement();
    } catch (error) {
      mismatch = error;
    }
    check('文本与哈希不一致 → AGREEMENT_CONTENT_HASH_MISMATCH',
      mismatch?.code === 'AGREEMENT_CONTENT_HASH_MISMATCH', mismatch?.code);
  } finally {
    mock.restore();
  }

  // 401 → 借 IdentityClient 的刷新能力重试
  const retry = new UnifiedAgreementClient({
    identityClient: identityStub,
    fetchImpl: async (url, options) => {
      if (String(options?.headers?.Authorization || '').includes('at-1')) {
        return jsonResponse(401, { code: 'TOKEN_EXPIRED', message: 'expired' });
      }
      return jsonResponse(200, { code: 'OK', data: { accepted: true, acceptedVersion: '2026.11.02' } });
    }
  });
  const result = await retry.getMyAgreement();
  check('401 → 刷新后重试', identityStub.refreshCount === 1 && result.accepted === true,
    `refresh=${identityStub.refreshCount}`);

  // 未登录（无 token）→ 不发 /agreements/me，直接返回 null（消除无效 401 与告警）
  const noTokenStub = {
    token: null,
    getAccessToken() { return this.token; },
    getIdentityBaseUrl() { return 'https://identity.moruteaven.com'; },
    async refresh() {},
    async clearTokens() {}
  };
  const noTokenCalls = [];
  const noTokenClient = new UnifiedAgreementClient({
    identityClient: noTokenStub,
    fetchImpl: async (url, options) => {
      noTokenCalls.push(String(url));
      return jsonResponse(200, { code: 'OK', data: { accepted: false } });
    }
  });
  const noTokenMine = await noTokenClient.getMyAgreement();
  check('未登录: UnifiedAgreementClient.getMyAgreement 不发请求且返回 null',
    noTokenCalls.length === 0 && noTokenMine === null,
    `calls=${noTokenCalls.length} result=${JSON.stringify(noTokenMine)}`);
}

// ═══════════════════════════════════════════════════════════
// D. 服务层：降级、补偿、缓存纪律
// ═══════════════════════════════════════════════════════════

function clearAgreementCaches() {
  removeCache(AGREEMENT_CACHE_KEYS.pending);
  removeCache(AGREEMENT_CACHE_KEYS.accepted('image_toolbox_agreement'));
  removeCache(AGREEMENT_CACHE_KEYS.accepted('unified_account_agreement'));
  for (const version of listUnifiedTextVersions()) {
    removeCache(AGREEMENT_CACHE_KEYS.unifiedText(version));
  }
}

function makeFakeBackend({ latestFail = false, mineFail = false, acceptError = null } = {}) {
  const calls = { latest: 0, mine: 0, accept: [] };
  return {
    calls,
    async fetchLatestAgreement(type) {
      calls.latest += 1;
      if (latestFail) {
        throw { code: 'NETWORK_ERROR', message: 'offline' };
      }
      const data = {
        agreementVersion: '2026.11.02',
        contentHash: HASH_LF,
        viewUrl: `https://backend.example/${type}`
      };
      if (type === 'unified_account_agreement') {
        data.content = '《统一账号服务协议》全文内容。\n第二行。';
      }
      return data;
    },
    async getMyAgreement() {
      calls.mine += 1;
      if (mineFail) {
        throw { code: 'NETWORK_ERROR', message: 'offline' };
      }
      return { accepted: false };
    },
    async acceptAgreement(payload) {
      calls.accept.push(payload);
      if (acceptError) {
        throw acceptError;
      }
      return { accepted: true, acceptedVersion: payload.version };
    }
  };
}

async function assertServiceBehaviour() {
  console.log('\n[D] AgreementService 降级与补偿');

  clearAgreementCaches();

  // D1. 双端在线、从未确认 → 两份都需确认，图箱份可用内置文本确认
  const backendImage = makeFakeBackend();
  const backendUnified = makeFakeBackend();
  const service = new AgreementService({
    identityClient: backendImage,
    unifiedClient: backendUnified,
    host: { platform: { id: 'utools', appVersion: '3.0.1-dev' } }
  });
  let report = await service.check();
  check('首次判定 → 两份 need-accept', report.needConfirm.length === 2 && report.onlineBlocked === true,
    `${report.needConfirm.length}`);
  check('图箱份可离线判定（confirmable）',
    report.items[0].confirmable === true && report.items[0].textSource === 'builtin',
    `${report.items[0].confirmable}/${report.items[0].textSource}`);
  check('上报口径来自 HostAdapter', service.platformId === 'utools' && service.clientVersion === '3.0.1-dev');

  // D2. 双端离线、无任何缓存 → 图箱份降级为可判定，统一份不可判定 → 汇总不放行
  const offlineImage = makeFakeBackend({ latestFail: true, mineFail: true });
  const offlineUnified = makeFakeBackend({ latestFail: true, mineFail: true });
  const offlineService = new AgreementService({
    identityClient: offlineImage,
    unifiedClient: offlineUnified,
    host: { platform: { id: 'utools', appVersion: '3.0.1-dev' } }
  });
  report = await offlineService.check();
  check('离线 → offline 标记', report.offline === true);
  check('离线 + 无缓存 → 图箱份需确认、统一份不可确认',
    report.items[0].confirmable === true && report.items[1].confirmable === false && report.released === false,
    `${report.items[0].confirmable}/${report.items[1].confirmable}/${report.released}`);

  // D3. 离线 + 本地缓存已同意 → 降级放行（不死锁，本地编辑可用）
  writeAcceptedVersion('image_toolbox_agreement', '2026.11.02');
  writeAcceptedVersion('unified_account_agreement', '2026.11.02');
  report = await offlineService.check();
  check('离线 + 双份缓存=当前版本 → 放行',
    report.released === true && report.onlineBlocked === false,
    `${report.released}/${report.onlineBlocked}`);
  check('降级放行不打扰用户（不进 needConfirm）', report.needConfirm.length === 0);
  clearAgreementCaches();

  // D4. 上报网络失败 → 入待补偿队列；恢复联网后幂等补报并清队列
  const failingBackend = makeFakeBackend({ acceptError: { code: 'NETWORK_ERROR', message: 'offline' } });
  const failingService = new AgreementService({
    identityClient: failingBackend,
    unifiedClient: makeFakeBackend({ acceptError: { code: 'NETWORK_ERROR', message: 'offline' } }),
    host: { platform: { id: 'utools', appVersion: '3.0.1-dev' } }
  });
  report = await failingService.check();
  let enqueued = false;
  try {
    await failingService.submit(report.items[0]);
  } catch {}
  enqueued = readPendingAcceptances().some((p) => p.type === 'image_toolbox_agreement' && p.version === '2026.11.02');
  check('网络失败 → 待补偿队列', enqueued === true, JSON.stringify(readPendingAcceptances()));

  const healedBackend = makeFakeBackend();
  const healedService = new AgreementService({
    identityClient: healedBackend,
    unifiedClient: makeFakeBackend(),
    host: { platform: { id: 'utools', appVersion: '3.0.1-dev' } }
  });
  const retryResult = await healedService.retryPending();
  check('恢复联网 → 补报成功并清队列',
    retryResult.succeeded === 1 && readPendingAcceptances().length === 0,
    `${retryResult.succeeded}/${readPendingAcceptances().length}`);
  check('补报后写入本地缓存（降级依据）',
    readCachedAcceptedVersion('image_toolbox_agreement') === '2026.11.02');
  check('补报请求体与首次上报同构（AgreementService 侧口径）',
    healedBackend.calls.accept[0]?.type === 'image_toolbox_agreement'
    && healedBackend.calls.accept[0]?.version === '2026.11.02'
    && healedBackend.calls.accept[0]?.platform === 'utools',
    JSON.stringify(healedBackend.calls.accept[0] || {}));

  // D5. 409 不入补偿队列（等自愈流程重新判定，而不是重放同一个失败请求）
  const conflictBackend = makeFakeBackend({ acceptError: { code: 'AGREEMENT_VERSION_MISMATCH', message: 'hash', status: 409 } });
  const conflictService = new AgreementService({
    identityClient: conflictBackend,
    unifiedClient: makeFakeBackend(),
    host: { platform: { id: 'utools', appVersion: '3.0.1-dev' } }
  });
  const freshReport = await conflictService.check();
  let conflictThrown = false;
  try {
    await conflictService.submit(freshReport.items[0]);
  } catch (error) {
    conflictThrown = error?.status === 409;
  }
  check('409 → 原样上抛且不入补偿队列',
    conflictThrown && readPendingAcceptances().length === 0,
    `${conflictThrown}/${readPendingAcceptances().length}`);

  // D6. 上报成功 → 服务端确认后写本地缓存
  const okBackend = makeFakeBackend();
  const okService = new AgreementService({
    identityClient: okBackend,
    unifiedClient: makeFakeBackend(),
    host: { platform: { id: 'utools', appVersion: '3.0.1-dev' } }
  });
  const okReport = await okService.check();
  await okService.submit(okReport.items[0]);
  check('上报成功 → 写本地缓存',
    readCachedAcceptedVersion('image_toolbox_agreement') === '2026.11.02',
    readCachedAcceptedVersion('image_toolbox_agreement'));

  clearAgreementCaches();

  // D7. 未登录（两个客户端都无 token）→ check() 跳过两个 mine 请求
  const guestImage = Object.assign(makeFakeBackend(), { getAccessToken: () => null });
  const guestUnified = Object.assign(makeFakeBackend(), { getAccessToken: () => null });
  const guestService = new AgreementService({
    identityClient: guestImage,
    unifiedClient: guestUnified,
    host: { platform: { id: 'web', appVersion: '3.1.0' } }
  });
  const guestReport = await guestService.check();
  check('未登录: AgreementService.check 不发 mine 请求',
    guestImage.calls.mine === 0 && guestUnified.calls.mine === 0,
    `image=${guestImage.calls.mine} unified=${guestUnified.calls.mine}`);
  check('未登录: latest 仍查询（在线版本判定不依赖登录）',
    guestImage.calls.latest > 0 && guestUnified.calls.latest > 0,
    `image=${guestImage.calls.latest} unified=${guestUnified.calls.latest}`);
  check('未登录: 两份判定为需确认/降级，本地编辑不受影响',
    guestReport.released === false && guestReport.items.length === 2,
    `released=${guestReport.released} items=${guestReport.items.length}`);

  // D8. 401 不被误报为「协议接口不可用」（静默降级，不产生误导告警）
  const unauthorizedBackend = Object.assign(makeFakeBackend(), {
    async getMyAgreement() {
      this.calls.mine += 1;
      throw { code: 'Missing token', message: 'Missing token', status: 401 };
    }
  });
  const warns = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warns.push(args.join(' ')); };
  try {
    const svc = new AgreementService({
      identityClient: unauthorizedBackend,
      unifiedClient: makeFakeBackend(),
      host: { platform: { id: 'web', appVersion: '3.1.0' } }
    });
    await svc.check();
  } finally {
    console.warn = originalWarn;
  }
  check('401: 不打「协议接口不可用」误导告警',
    !warns.some((w) => w.includes('协议接口不可用')),
    JSON.stringify(warns));

  clearAgreementCaches();
}

// ═══════════════════════════════════════════════════════════
// D2. 协议热更新契约（版本比对零流量 / 不一致拉全文 / 哈希失败拒绝覆盖 / queryKey）
// ═══════════════════════════════════════════════════════════

async function assertHotUpdateContract() {
  console.log('\n[D2] 协议热更新契约（TanStack Query）');

  const localVersion = IMAGE_TOOLBOX_AGREEMENT.version;
  const nextVersion = '2099.12.31';
  const nextHash = sha256Hex(normalizeAgreementText(IMAGE_TOOLBOX_AGREEMENT.text));

  /** 造一个只实现协议方法的 IdentityClient 替身。 */
  function makeIdentity(versionPayload, contentPayload) {
    let latestCalls = 0;
    return {
      get latestCalls() {
        return latestCalls;
      },
      async fetchAgreementVersion() {
        return versionPayload;
      },
      async fetchLatestAgreement() {
        latestCalls += 1;
        if (contentPayload === undefined) {
          throw new Error('不应拉全文');
        }
        return contentPayload;
      }
    };
  }

  // 1) 本地版本 == 服务端版本：零全文请求
  resetQueryClient();
  removeCache(AGREEMENT_CACHE_KEYS.imageToolboxOverlay);
  let identity = makeIdentity({ agreementVersion: localVersion, contentHash: IMAGE_TOOLBOX_AGREEMENT.contentHash });
  let result = await new AgreementHotUpdater({ identityClient: identity }).start();
  check('本地版本一致 → 不拉全文', identity.latestCalls === 0 && result.updated === false,
    `latestCalls=${identity.latestCalls}`);
  check('本地版本一致 → 沿用内置兜底', result.local?.textSource === 'builtin', result.local?.textSource);

  // 2) 版本不一致 + 哈希通过：拉全文并覆盖本地
  resetQueryClient();
  removeCache(AGREEMENT_CACHE_KEYS.imageToolboxOverlay);
  identity = makeIdentity(
    { agreementVersion: nextVersion, contentHash: nextHash },
    { agreementVersion: nextVersion, contentHash: nextHash, content: IMAGE_TOOLBOX_AGREEMENT.text }
  );
  result = await new AgreementHotUpdater({ identityClient: identity }).start();
  check('版本不一致 → 拉全文', identity.latestCalls === 1 && result.updated === true,
    `latestCalls=${identity.latestCalls}/updated=${result.updated}`);
  check('哈希校验通过 → 覆盖本地运行时缓存', readImageToolboxOverlay()?.version === nextVersion,
    readImageToolboxOverlay()?.version);
  check('覆盖后本地文本取自 overlay', result.local?.textSource === 'overlay', result.local?.textSource);

  // 3) 版本不一致 + 哈希失败：拒绝覆盖并报错
  resetQueryClient();
  removeCache(AGREEMENT_CACHE_KEYS.imageToolboxOverlay);
  identity = makeIdentity(
    { agreementVersion: nextVersion, contentHash: '0'.repeat(64) },
    { agreementVersion: nextVersion, contentHash: '0'.repeat(64), content: IMAGE_TOOLBOX_AGREEMENT.text }
  );
  result = await new AgreementHotUpdater({ identityClient: identity }).start();
  check('哈希不匹配 → 报错 HASH_MISMATCH', result.error?.code === HOT_UPDATE_ERROR.HASH_MISMATCH,
    result.error?.code);
  check('哈希不匹配 → 拒绝覆盖本地', readImageToolboxOverlay() === null && result.local?.textSource === 'builtin',
    String(readImageToolboxOverlay()?.version));

  // 4) 离线：version 接口不可用 → 用本地版本，不死锁
  resetQueryClient();
  removeCache(AGREEMENT_CACHE_KEYS.imageToolboxOverlay);
  identity = {
    async fetchAgreementVersion() {
      throw new Error('offline');
    },
    async fetchLatestAgreement() {
      throw new Error('不应拉全文');
    }
  };
  result = await new AgreementHotUpdater({ identityClient: identity }).start();
  check('离线 → 用本地版本且不拉全文', result.updated === false && result.local?.textSource === 'builtin',
    result.local?.textSource);

  resetQueryClient();
  removeCache(AGREEMENT_CACHE_KEYS.imageToolboxOverlay);
}

// ═══════════════════════════════════════════════════════════
// Markdown 渲染安全（运行时实测：协议原文不可信）
// ═══════════════════════════════════════════════════════════

function assertMarkdownRender() {
  console.log('\n[D] Markdown 渲染安全（运行时）');
  const md = renderMarkdown('# 标题\n\n这是 **加粗**。\n\n| A | B |\n| - | - |\n| 1 | 2 |');
  check('Markdown: 标题/加粗/表格正常渲染',
    md.includes('<h1>') && md.includes('<strong>加粗</strong>') && md.includes('<table>'));
  const xss = renderMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(2)>');
  check('Markdown: 原文 HTML 被转义（无可执行 script/img）',
    !xss.includes('<script>') && !xss.includes('<img') && xss.includes('&lt;script&gt;'));
  const evil = renderMarkdown('[点我](javascript:alert(1))');
  check('Markdown: javascript: 链接被降级为纯文本',
    !/href\s*=\s*["']javascript:/i.test(evil));
  const okLink = renderMarkdown('[官网](https://example.com)');
  check('Markdown: https 链接保留', okLink.includes('href="https://example.com"'));
}

// ═══════════════════════════════════════════════════════════
// E. 源码级结构断言（接线、弹窗可交互性、缓存键、门禁接线）
// ═══════════════════════════════════════════════════════════

function assertSourceStructure() {
  console.log('\n[E] 源码级结构断言');

  const shell = readFile('core/src/app/EditorShell.js');
  const app = readFile('core/src/app/App.js');
  const identityClientSrc = readFile('core/src/identity/IdentityClient.js');
  const unifiedSrc = readFile('core/src/identity/UnifiedAgreementClient.js');
  const cacheSrc = readFile('core/src/identity/agreementCache.js');
  const gateSrc = readFile('core/src/identity/AgreementGate.js');
  const serviceSrc = readFile('core/src/identity/AgreementService.js');
  const accountPage = readFile('core/src/ui/AccountPage.js');
  const toolbar = readFile('core/src/ui/Toolbar.js');
  const buildScript = readFile('scripts/build.mjs');
  const markdownSrc = readFile('core/src/utils/markdown.js');

  // E1. 弹窗可交互性：确认按钮初始禁用，勾选后才可用
  check('弹窗：同意按钮初始 disabled', /data-role="accept"[^>]*disabled/.test(shell));
  check('弹窗：每份协议独立勾选文案', shell.includes('我已阅读并同意'));
  check('弹窗：Esc 视作「暂不」（不锁死用户）', shell.includes("event?.key !== 'Escape'"));
  check('弹窗：协议正文经安全 Markdown 渲染后再进 innerHTML（远程原文不直接 innerHTML）',
    shell.includes('renderMarkdown(item.text)')
    && /textEl\.innerHTML\s*=/.test(shell)
    && !/innerHTML\s*=\s*item\.text/.test(shell)
    && !/innerHTML\s*=\s*[`'"][^`'"]*\$\{item\./.test(shell));
  check('Markdown 渲染：先转义 HTML 原文',
    markdownSrc.includes('escapeHtml(text)')
    && markdownSrc.includes(".replace(/</g, '&lt;')")
    && markdownSrc.includes(".replace(/>/g, '&gt;')"));
  check('Markdown 渲染：拦危险链接协议（javascript/data/vbscript）',
    markdownSrc.includes('safeHref') && /https\?:|mailto:/.test(markdownSrc)
    && !/href\s*=\s*["']\s*\$\{href\}/.test(markdownSrc));
  check('弹窗：点遮罩不产生决定', !/backdrop[^>]*data-modal-action/.test(shell));
  check('弹窗：closeAgreementModal 可被编排层调用', shell.includes('closeAgreementModal()'));
  check('弹窗：动作 promise 可重复等待（409 自愈需要）', shell.includes('nextAction'));

  // E2. App 接线
  check('App: 构造 AgreementService', app.includes('new AgreementService('));
  check('App: 订阅登录成功事件', app.includes("'account:loginSuccess'"));
  check('App: 订阅退出登录事件且复位协议状态',
    /eventBus\.on\('account:logout',\s*\(\)\s*=>\s*this\._resetAgreementGate\(\)\)/.test(app));
  check('App: 打开协议弹窗', app.includes('openAgreementModal('));
  check('App: 409 自愈分支存在', app.includes('status === 409'));
  check('App: 「暂不」分支存在', app.includes("'deferred'"));
  check('App: 拒绝分支存在', app.includes("'declined'"));
  check('App: 共享 IdentityClient 单例注入 Toolbar/AccountPage',
    app.includes('new Toolbar(mounts.toolbar, this.toolManager, this.hostAdapter, this.identityClient)')
    && /new AccountPage\([\s\S]*?this\.identityClient\s*\n\s*\)/.test(app)
    && app.includes('getSharedIdentity()'));
  check('App: 广播 agreement:stateChanged', app.includes("'agreement:stateChanged'"));

  // E2b. 登录页勾选 + 主动查看（不再登录后自动弹授权弹窗）
  check('登录页: 协议勾选框存在', accountPage.includes('id="login-agreement-check"'));
  check('登录页: 未勾选拦截登录', accountPage.includes('_checkLoginAgreement()'));
  check('登录页: 协议链接点击主动查看', accountPage.includes("data-modal-action=\"view-agreement\""));
  check('登录页: 勾选状态默认未勾', accountPage.includes('this._loginAgreementChecked = false'));
  check('App: 订阅协议查看请求', app.includes("'agreement:viewRequested'"));
  check('App: 只读查看弹窗（readOnly）', app.includes('readOnly: true'));
  check('App: 登录后不再自动弹授权弹窗（_runAgreementGate 不调 _openAgreementFlow）',
    !/await this\._openAgreementFlow\(report\)/.test(app));
  check('EditorShell: 只读模式隐藏决策按钮', shell.includes('options.readOnly'));
  check('EditorShell: 只读模式勾选框不渲染', shell.includes('item.status !== \'ok\' && !readOnly'));
  check('查看器: type 归一化短名→完整名（点统一协议不再弹图箱协议）',
    app.includes('_normalizeAgreementType') && app.includes('AGREEMENT_TYPES.UNIFIED_ACCOUNT'));
  check('查看器: 同步先弹不等 check（点击零等待）',
    /_openAgreementViewer\(type\)\s*\{[\s\S]{0,600}?this\.shell\.openAgreementModal/.test(app)
    && !/async _openAgreementViewer/.test(app));
  check('查看器: 统一协议读本地缓存全文',
    app.includes('listUnifiedTextVersions()') && app.includes('readUnifiedText(unifiedVersion)'));
  check('查看器: 异步 check 后刷新正文',
    app.includes('controller.update({'));

  // E3. IdentityClient 契约（图箱协议）
  check('IdentityClient: latest 接口路径', identityClientSrc.includes('/api/agreements/latest?type='));
  check('IdentityClient: mine 接口路径', identityClientSrc.includes('/api/me/agreements?type='));
  check('IdentityClient: acceptances 接口路径', identityClientSrc.includes('/api/me/agreements/acceptances'));
  check('IdentityClient: 上报体含 platform/clientVersion',
    /platform,\s*\n\s*clientVersion/.test(identityClientSrc));
  check('IdentityClient: 暴露 getAccessToken 供复用', identityClientSrc.includes('getAccessToken()'));

  // E4. UnifiedAgreementClient 契约（统一账号协议）
  check('UnifiedAgreementClient: latest 接口路径', unifiedSrc.includes('/agreements/latest?type='));
  check('UnifiedAgreementClient: mine 接口路径', unifiedSrc.includes('/agreements/me?type='));
  check('UnifiedAgreementClient: acceptances 接口路径', unifiedSrc.includes('/agreements/acceptances'));
  check('UnifiedAgreementClient: 文本哈希复算校验', unifiedSrc.includes('AGREEMENT_CONTENT_HASH_MISMATCH'));

  // E5. 缓存键与纪律
  check('缓存键: agreement_accepted_{type}', cacheSrc.includes('`agreement_accepted_${type}`'));
  check('缓存键: unified_agreement_text_{version}', cacheSrc.includes('`unified_agreement_text_${version}`'));
  check('缓存键: 待补偿队列', cacheSrc.includes("'agreement_pending_acceptances'"));
  check('缓存经 DomPort 存储（非 UI 层禁直读 localStorage）', cacheSrc.includes('getDomPort()?.getStorage?.()'));

  // E6. 判定层与服务层
  check('AgreementGate: 三态口径齐备',
    gateSrc.includes("OK: 'ok'") && gateSrc.includes("NEED_ACCEPT: 'need-accept'")
    && gateSrc.includes("OFFLINE_FALLBACK: 'offline-fallback'"));
  check('AgreementService: 使用生成模块', serviceSrc.includes('./generated/imageToolboxAgreement.js'));
  check('AgreementService: 待补偿队列入口', serviceSrc.includes('enqueuePendingAcceptance'));
  check('AgreementService: 未登录门控 mine 请求（_hasNoToken）',
    serviceSrc.includes('_hasNoToken') && serviceSrc.includes('imageMineDisabled'));
  check('AgreementService: 401 静默降级，不误报接口不可用',
    serviceSrc.includes('error?.status === 401'));
  check('IdentityClient/UnifiedAgreementClient: 无 token 时不发 mine 请求',
    identityClientSrc.includes('if (!this.getAccessToken())') && unifiedSrc.includes('if (!this.getAccessToken())'));

  // E7. 登录态事件
  check('AccountPage: 注入共享 IdentityClient',
    accountPage.includes('this._identity = identity || getSharedIdentity()'));
  check('AccountPage: 登录成功广播（两条登录路径）',
    (accountPage.match(/eventBus\.emit\('account:loginSuccess'\)/g) || []).length >= 2);
  check('AccountPage: 退出登录广播', accountPage.includes("eventBus.emit('account:logout')"));
  check('Toolbar: 注入共享 IdentityClient', toolbar.includes('this._identity = identity || getSharedIdentity()'));

  // E8. 热更新接线（真相源=服务端；内置资源仅兜底）
  const hotSrc = readFile('core/src/identity/AgreementHotUpdater.js');
  check('热更新: 使用 QueryObserver + 共享 QueryClient',
    hotSrc.includes('QueryObserver') && hotSrc.includes('getQueryClient()'));
  check('热更新: queryKey 走 QUERY_KEYS 约定',
    hotSrc.includes('QUERY_KEYS.agreementVersion') && hotSrc.includes('QUERY_KEYS.agreementContent'));
  check('热更新: 不一致才拉全文、哈希校验失败拒绝覆盖',
    hotSrc.includes('HOT_UPDATE_ERROR.HASH_MISMATCH') && hotSrc.includes('writeImageToolboxOverlay'));
  check('热更新: 覆盖后 invalidateAgreementQueries',
    hotSrc.includes('invalidateAgreementQueries()'));
  check('IdentityClient: 轻量版本接口', identityClientSrc.includes('/api/agreements/version?type='));
  check('AgreementService: 接入 hotUpdater 并以覆盖文本为本地真相',
    serviceSrc.includes('options.hotUpdater') && serviceSrc.includes('getLocalAgreement?.()'));
  check('App: 装配 AgreementHotUpdater', app.includes('new AgreementHotUpdater('));
  check('App: 登出清空 Query 缓存', app.includes('clearQueryCache()'));
  check('缓存键: 图箱协议运行时覆盖', cacheSrc.includes('image_toolbox_agreement_overlay'));

  // E9. 门禁接线（本门禁要被构建调用；生成器 --check 退化为兜底自洽检查）
  check('build: 协议兜底资源检查（--check）',
    /generate-agreement-asset\.mjs['"],\s*'--check'/.test(buildScript.replace(/\n\s*/g, ' ')) ||
    (buildScript.includes('generate-agreement-asset.mjs') && buildScript.includes("'--check'")));
  check('build: 协议确认门禁已接线', buildScript.includes("node('verify-agreement-gate.mjs')"));
}

// ═══════════════════════════════════════════════════════════
// 变异自检：证明上面的断言能被证伪
// ═══════════════════════════════════════════════════════════

const MUTATIONS = [
  {
    name: 'M1 内置资源哈希被改动',
    file: 'core/src/identity/generated/imageToolboxAgreement.js',
    from: '"contentHash": "9',
    to: '"contentHash": "8',
    skipIfMissing: true
  },
  {
    name: 'M2 过期判定误报为「从未同意」',
    file: 'core/src/identity/AgreementGate.js',
    from: 'reason = AGREEMENT_REASON.OUTDATED;',
    to: 'reason = AGREEMENT_REASON.NEVER;'
  },
  {
    name: 'M3 弹窗勾选文案丢失',
    file: 'core/src/app/EditorShell.js',
    from: '我已阅读并同意',
    to: '已阅读'
  },
  {
    name: 'M4 上报路径漂移',
    file: 'core/src/identity/IdentityClient.js',
    from: "'/api/me/agreements/acceptances'",
    to: "'/api/me/agreements/accept'"
  },
  {
    name: 'M5 退出登录不再复位协议状态',
    file: 'core/src/app/App.js',
    from: "eventBus.on('account:logout', () => this._resetAgreementGate())",
    to: "eventBus.on('account:logout', () => {})"
  },
  {
    name: 'M6 网络失败不再入补偿队列',
    file: 'core/src/identity/AgreementService.js',
    from: 'enqueuePendingAcceptance({ type: verdict.type, version, contentHash });',
    to: ';'
  },
  {
    name: 'M7 协议热更新哈希校验失败仍覆盖本地',
    file: 'core/src/identity/AgreementHotUpdater.js',
    from: 'code: HOT_UPDATE_ERROR.HASH_MISMATCH,',
    to: 'code: \'BYPASS\','
  },
  {
    name: 'M8 协议热更新 queryKey 漂移',
    file: 'core/src/identity/AgreementHotUpdater.js',
    from: 'QUERY_KEYS.agreementContent(version.agreementVersion)',
    to: "['agreement','wrong']"
  },
  {
    name: 'M9 未登录门控被移除（仍发 mine 请求）',
    file: 'core/src/identity/AgreementService.js',
    from: 'imageMineDisabled ? null : _safe(() => this._identity?.getMyAgreement?.(IMAGE_TYPE))',
    to: '_safe(() => this._identity?.getMyAgreement?.(IMAGE_TYPE))'
  },
  {
    name: 'M10 401 静默降级被移除（误报接口不可用）',
    file: 'core/src/identity/AgreementService.js',
    from: 'if (error?.status === 401) {',
    to: 'if (false) {'
  },
  {
    name: 'M11 UnifiedAgreementClient 无 token 短路被移除',
    file: 'core/src/identity/UnifiedAgreementClient.js',
    from: 'if (!this.getAccessToken()) {',
    to: 'if (false) {'
  }
];

function runSelfCheck() {
  console.log('\n[F] 变异自检（证明断言可证伪）');
  let allCaught = true;

  for (const mutation of MUTATIONS) {
    const target = path.join(ROOT, mutation.file);
    const original = fs.readFileSync(target);
    const originalText = original.toString('utf8');

    if (mutation.skipIfMissing && !originalText.includes(mutation.from)) {
      // 生成模块的哈希前缀可能变化，退化为「替换哈希开头一个字符」
      const hashMatch = /"contentHash": "([0-9a-f]{4})/.exec(originalText);
      if (!hashMatch) {
        console.log(`  ❌ ${mutation.name} — 找不到变异锚点`);
        allCaught = false;
        continue;
      }
      mutation.from = `"contentHash": "${hashMatch[1]}`;
      mutation.to = `"contentHash": "${hashMatch[1].slice(0, 3)}${hashMatch[1].slice(3) === 'a' ? 'b' : 'a'}`;
    }

    if (!originalText.includes(mutation.from)) {
      console.log(`  ❌ ${mutation.name} — 变异锚点失效（重构后必须同步本脚本，静默失效的自验比没有更危险）`);
      allCaught = false;
      continue;
    }

    try {
      fs.writeFileSync(target, Buffer.from(originalText.replace(mutation.from, mutation.to), 'utf8'));
      const result = spawnSync(process.execPath, [SELF, '--no-self-check'], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120000
      });
      if (result.status === 0) {
        console.log(`  ❌ ${mutation.name} — 变异未被捕获：断言是空洞的`);
        allCaught = false;
      } else {
        console.log(`  ✅ ${mutation.name} — 被捕获（exit ${result.status}）`);
      }
    } finally {
      // 字节级恢复：变异前的原始 Buffer 原样写回
      fs.writeFileSync(target, original);
    }
  }

  // 恢复后必须全绿，否则说明恢复不彻底
  const restore = spawnSync(process.execPath, [SELF, '--no-self-check'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000
  });
  if (restore.status !== 0) {
    console.log('  ❌ 变异恢复后断言未全绿 —— 恢复不彻底，请检查 worktree 状态');
    allCaught = false;
  } else {
    console.log('  ✅ 变异恢复后断言全绿（源文件逐字节复原）');
  }

  return allCaught;
}

// ═══════════════════════════════════════════════════════════
// 主流程
// ═══════════════════════════════════════════════════════════

const selfCheck = !process.argv.includes('--no-self-check');

assertBuiltinAsset();
assertGateRules();
await assertUploadContract();
await assertUnifiedContract();
await assertServiceBehaviour();
await assertHotUpdateContract();
assertMarkdownRender();
assertSourceStructure();

console.log(`\n断言 ${passed} 项通过，${failures.length} 项失败`);

let selfCheckOk = true;
if (selfCheck && failures.length === 0) {
  clearAgreementCaches();
  selfCheckOk = runSelfCheck();
  clearAgreementCaches();
}

if (failures.length > 0) {
  console.log('\n失败项:');
  for (const failure of failures) {
    console.log(`  - ${failure.name}${failure.detail ? ` — ${failure.detail}` : ''}`);
  }
}

if (failures.length > 0 || !selfCheckOk) {
  process.exit(1);
}

console.log('✅ 协议确认门禁通过');
