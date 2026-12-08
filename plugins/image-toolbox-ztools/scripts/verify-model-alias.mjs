/**
 * 模型别名验证 —— 独立门禁，不在 pnpm build 调用链里。
 *
 * 守护 core/src/ai/AI_CONFIG.js 的别名权威逻辑：
 *   1. 内置别名 auto→自动（Teaven Cloud 默认模型），无需存储；
 *   2. 用户自定义别名：存 provider.aliases，展示用别名、真实名不变；
 *   3. 虚拟服务商不可设别名、不可增删改模型；
 *   4. 老用户存的 'default' 平滑迁移到 'auto'；
 *   5. 别名只影响展示，resolveActiveTarget / getAiConfig 仍返回真实模型名。
 *
 * 用法：node scripts/verify-model-alias.mjs
 * 退出码 0 = 全部通过；非 0 = 有断言失败。
 */

import { installDom } from './test-env.mjs';
installDom();

const { setDomPort } = await import('../core/src/ports/DomPort.js');
const storage = globalThis.localStorage;
setDomPort({
  getStorage: () => storage,
  getHostGlobal: () => ({}),
});

const {
  addProvider,
  addModel,
  removeModel,
  getModelAlias,
  setModelAlias,
  getActiveSelection,
  setActiveSelection,
  getAiConfig,
  resolveActiveTarget,
  listProviders,
} = await import('../core/src/ai/AI_CONFIG.js');

const TEAVEN_CLOUD_PROVIDER_ID = 'teaven-cloud';

let failed = 0;
function check(name, cond, detail = '') {
  if (!cond) failed++;
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

// ── 1. 内置别名 auto→自动 ─────────────────────────────────
check('auto 内置别名 = 自动', getModelAlias(TEAVEN_CLOUD_PROVIDER_ID, 'auto') === '自动');

// ── 2. Teaven Cloud 默认模型是 auto，旧的 default 也迁移为 auto ──
setActiveSelection(TEAVEN_CLOUD_PROVIDER_ID, 'default');
const sel = getActiveSelection();
check('选中 Teaven Cloud 时模型 = auto（旧 default 迁移）',
  sel.providerId === TEAVEN_CLOUD_PROVIDER_ID && sel.model === 'auto', JSON.stringify(sel));
check('Teaven Cloud 展示别名 = 自动', getModelAlias(sel.providerId, sel.model) === '自动');

// ── 3. 虚拟服务商不可设别名 / 不可增删改模型 ───────────────
check('虚拟服务商不可设别名', setModelAlias(TEAVEN_CLOUD_PROVIDER_ID, 'auto', '随便') === false);
check('虚拟服务商不可加模型', addModel(TEAVEN_CLOUD_PROVIDER_ID, 'x') === false);
check('虚拟服务商不可删模型', removeModel(TEAVEN_CLOUD_PROVIDER_ID, 'auto') === false);

// ── 4. 自定义模型别名 ─────────────────────────────────────
const p = addProvider({ label: '测试服务商', baseUrl: 'https://api.example.com/v1' });
check('新增服务商成功', !!p?.id, p?.id);
check('添加模型成功', addModel(p.id, 'gpt-4o-mini') === true);
check('无别名时展示真实名', getModelAlias(p.id, 'gpt-4o-mini') === 'gpt-4o-mini');
check('设置别名成功', setModelAlias(p.id, 'gpt-4o-mini', '小模型') === true);
check('展示别名 = 小模型', getModelAlias(p.id, 'gpt-4o-mini') === '小模型');
check('别名不影响真实模型名（getAiConfig）', (() => {
  setActiveSelection(p.id, 'gpt-4o-mini');
  return getAiConfig().model === 'gpt-4o-mini';
})());
check('别名不影响真实模型名（resolveActiveTarget）',
  resolveActiveTarget()?.model === 'gpt-4o-mini');
check('清除别名（空串）恢复真实名', (() => {
  setModelAlias(p.id, 'gpt-4o-mini', '');
  return getModelAlias(p.id, 'gpt-4o-mini') === 'gpt-4o-mini';
})());
check('未配置的模型不可设别名', setModelAlias(p.id, 'not-exist', 'x') === false);
check('删除模型后别名随配置保留但不展示（模型列表不含它）', (() => {
  setModelAlias(p.id, 'gpt-4o-mini', '小模型');
  removeModel(p.id, 'gpt-4o-mini');
  return !listProviders().find((x) => x.id === p.id)?.models.includes('gpt-4o-mini');
})());

console.log(failed === 0 ? '\nMODEL ALIAS OK' : `\nMODEL ALIAS FAILED (${failed})`);
process.exit(failed === 0 ? 0 : 1);
