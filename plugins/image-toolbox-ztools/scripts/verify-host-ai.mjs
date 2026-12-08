/**
 * 宿主内置 AI 门禁 —— 独立门禁，不在 pnpm build 调用链里。
 *
 * 守护 core/src/ai/HostAiProvider.js 与 AI_CONFIG 的宿主虚拟服务商逻辑：
 *   1. requestHostInstruction 正常返回 { text, model }，且 messages 顺序正确
 *      （system → history → user，user.content 含 text + image_url）；
 *   2. 显式 model 透传，auto/空不传 model（走宿主默认）；
 *   3. 多模态 content 为数组时宽松提取正文，空内容抛错；
 *   4. 宿主不支持 / 网络类错误归一化为中文文案；
 *   5. setHostAiSupport 装配虚拟服务商，未装配时不出现；虚拟项不可增删改；
 *   6. getAiConfigStatus / validateAiConfig 对宿主 AI 判就绪（baseUrl 可为空）。
 *
 * 用法：node scripts/verify-host-ai.mjs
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

const { requestHostInstruction } = await import('../core/src/ai/HostAiProvider.js');
const aiConfig = await import('../core/src/ai/AI_CONFIG.js');
const {
  setHostAiSupport,
  listProviders,
  getProvider,
  getActiveSelection,
  setActiveSelection,
  setModelAlias,
  addModel,
  removeModel,
  updateProvider,
  removeProvider,
  getAiConfigStatus,
  validateAiConfig,
  getAiConfig,
  AI_CONFIG_STATUS,
} = aiConfig;

let failed = 0;
function check(name, cond, detail = '') {
  if (!cond) failed++;
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

const makeHost = (chatImpl) => ({ ai: { chat: chatImpl, models: () => Promise.resolve([]) } });

// ── 1. 正常路径：messages 顺序与多模态结构 ──────────────────
{
  let captured = null;
  const host = makeHost((option) => {
    captured = option;
    return Promise.resolve({ role: 'assistant', content: '{"actions":[]}' });
  });
  const res = await requestHostInstruction({
    host,
    prompt: '提亮一点',
    imageDataUrl: 'data:image/jpeg;base64,AAAA',
    history: [{ role: 'assistant', content: '上一轮' }],
    model: 'model-x'
  });
  check('返回 text 正确', res.text === '{"actions":[]}', res.text);
  check('返回 model 正确', res.model === 'model-x', res.model);
  check('system 消息在首位', captured?.messages?.[0]?.role === 'system');
  check('history 在中间', captured?.messages?.[1]?.content === '上一轮');
  const userPart = captured?.messages?.[captured.messages.length - 1];
  check('user.content 为数组且含 text', Array.isArray(userPart?.content) && userPart.content[0]?.text === '提亮一点');
  check('user.content 含 image_url', userPart?.content?.[1]?.image_url?.url?.startsWith('data:image/jpeg'));
  check('显式 model 透传', captured?.model === 'model-x', String(captured?.model));
}

// ── 2. auto / 空 → 不传 model ──────────────────────────────
{
  let captured = null;
  const host = makeHost((option) => { captured = option; return Promise.resolve({ content: 'ok' }); });
  await requestHostInstruction({ host, prompt: 'x', model: 'auto' });
  check('auto 不传 model', !Object.prototype.hasOwnProperty.call(captured, 'model'));
  await requestHostInstruction({ host, prompt: 'x', model: '' });
  check('空 model 不传 model', !Object.prototype.hasOwnProperty.call(captured, 'model'));
}

// ── 3. 数组 content 提取 / 空内容抛错 ────────────────────────
{
  const host = makeHost(() => Promise.resolve({ content: [{ text: 'a' }, { text: 'b' }] }));
  const res = await requestHostInstruction({ host, prompt: 'x' });
  check('数组 content 拼接为 ab', res.text === 'ab', res.text);

  const emptyHost = makeHost(() => Promise.resolve({ content: '' }));
  let threw = false;
  try { await requestHostInstruction({ host: emptyHost, prompt: 'x' }); } catch (e) { threw = true; }
  check('空内容抛错', threw);
}

// ── 4. 宿主不支持 / 错误归一化 ──────────────────────────────
{
  let threw = false;
  let msg = '';
  try { await requestHostInstruction({ host: null, prompt: 'x' }); } catch (e) { threw = true; msg = e.message; }
  check('无宿主能力抛错', threw && /不支持/.test(msg), msg);

  const netHost = makeHost(() => Promise.reject(new Error('Failed to fetch')));
  let netMsg = '';
  try { await requestHostInstruction({ host: netHost, prompt: 'x' }); } catch (e) { netMsg = e.message; }
  check('网络错误归一化中文', /网络连接失败/.test(netMsg), netMsg);
}

// ── 5. 宿主虚拟服务商装配与不可变守卫 ────────────────────────
check('未装配时无 host-ai', !listProviders().some((p) => p.id === 'host-ai'));

setHostAiSupport({
  hostName: 'uTools',
  models: [
    { id: 'm1', label: '模型一', value: 'm1' },
    { id: 'm2', label: '模型二', value: 'm2' }
  ]
});
const hostProvider = getProvider('host-ai');
check('装配后出现 host-ai', !!hostProvider);
check('宿主名写入 label', hostProvider?.label === 'uTools AI（免配置）', hostProvider?.label);
check('模型列表来自宿主', hostProvider?.models?.join(',') === 'm1,m2', hostProvider?.models?.join(','));
check('别名取宿主 label', aiConfig.getModelAlias('host-ai', 'm1') === '模型一');

check('宿主项不可设别名', setModelAlias('host-ai', 'm1', 'x') === false);
check('宿主项不可加模型', addModel('host-ai', 'm3') === false);
check('宿主项不可删模型', removeModel('host-ai', 'm1') === false);
check('宿主项不可改名', updateProvider('host-ai', { label: 'x' }) === false);
check('宿主项不可删除', removeProvider('host-ai') === false);

// 显式选中 host-ai（即使没有任何持久化服务商）也要生效
setActiveSelection('host-ai', 'm2');
const sel = getActiveSelection();
check('显式选中 host-ai 生效', sel.providerId === 'host-ai' && sel.model === 'm2', JSON.stringify(sel));

// ── 6. 虚拟项就绪判定（baseUrl 可为空） ──────────────────────
{
  const status = getAiConfigStatus();
  check('getAiConfigStatus 判就绪', status.ready === true && status.code === AI_CONFIG_STATUS.READY, JSON.stringify(status));
  const cfg = getAiConfig();
  check('宿主 AI baseUrl 为空', cfg.baseUrl === '');
  check('validateAiConfig 通过', validateAiConfig(cfg).ok === true, JSON.stringify(validateAiConfig(cfg)));
}

// ── 7. 未装配时显式选 host-ai 不生效（不误判为就绪） ─────────
setHostAiSupport({ hostName: '' });
check('卸载后 host-ai 从列表消失', !listProviders().some((p) => p.id === 'host-ai'));

console.log(failed === 0 ? '\nHOST AI OK' : `\nHOST AI FAILED (${failed})`);
process.exit(failed === 0 ? 0 : 1);
