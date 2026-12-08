/**
 * TeavenCloudProvider — Teaven AI 免 Key 积分中转通道
 *
 * 定位
 * ----
 * 与 OpenAiCompatProvider（用户自带 Key，浏览器直连第三方）并列的第二条
 * 云端通道：登录 Teaven 账号后，请求发往业务后端 /api/ai/chat，
 * 由服务端持有模型配置并按次扣积分。客户端不接触任何 API Key，
 * 也就不存在浏览器 CORS 与 Key 泄露问题（Web 端同样可用）。
 *
 * 安全与出口
 * ----------
 * - 网络统一经 getSharedIdentity().apiFetch（内部复用 401 刷新重试），
 *   不在本模块裸 fetch 后端，也不复制鉴权逻辑；
 * - 发出的图片是 ≤777px 的 JPEG 缩略图 dataURL，不是原图；
 * - 错误文案透传后端面向用户的 message，不含 Key 与内部配置。
 */

import { getSharedIdentity } from '../identity/IdentityClient.js';
import { buildAiSystemPrompt } from './AI_CONFIG.js';
import { uuidv7 } from '../utils/uuid.js';

/** 虚拟 provider id：不存本机配置、不需要 Key，仅靠登录态与积分。 */
export const TEAVEN_CLOUD_PROVIDER_ID = 'teaven-cloud';

/**
 * 把 apiFetch 抛出的错误规整为面向用户的 Error。
 *
 * IdentityClient._apiFetch 在响应壳 code !== 'OK' 时抛出的是整个壳对象
 * {code, message, ...}（不是 Error），这里取出 message 转成 Error；
 * 网络层原生异常则给一句通用文案，不暴露内部地址与配置。
 * @param {*} err 捕获到的异常
 * @returns {Error}
 */
function _toUserError(err) {
  const text = String(err?.message || '').trim();
  // 先识别网络层原生异常：TypeError 同样带 message，若先按后端响应壳透传，
  // 用户会看到英文的「Failed to fetch」。
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(text)) {
    return new Error('网络连接失败，请检查网络后重试');
  }
  // 后端 code 非 OK 的响应壳 {code,message,...}：message 已是给用户看的文案
  if (typeof err?.code === 'string' && text) {
    return new Error(text);
  }
  return new Error(text || '请求失败，请稍后再试');
}

/**
 * 向 Teaven AI 中转发起一次修图指令请求。
 *
 * @param {object} params
 * @param {string} params.prompt 用户提示词（右侧栏原文）
 * @param {string} [params.imageDataUrl] 当前图层缩略图 dataURL（JPEG/PNG/WebP）
 * @param {Array<{role:string, content:*}>} [params.history] 之前轮次对话
 * @param {string} [params.systemPrompt] 覆盖系统提示词（缺省用内置默认）
 * @returns {Promise<{text:string, model:string, account:object, charged:boolean, rate:string, refunded:boolean}>}
 * @throws {Error} 未登录 / 积分不足 / 后端错误 / 网络失败
 */
export async function requestTeavenInstruction({ prompt, imageDataUrl, history = [], systemPrompt } = {}) {
  const identity = getSharedIdentity();
  if (!identity.isAuthenticated()) {
    throw new Error('请先登录账号后使用 AI 修图，登录用户每天有 7 积分免费额度');
  }

  const userContent = [];
  if (prompt) {
    userContent.push({ type: 'text', text: String(prompt).slice(0, 7777) });
  }
  if (imageDataUrl) {
    userContent.push({ type: 'image_url', image_url: { url: imageDataUrl } });
  }
  if (userContent.length === 0) {
    throw new Error('提示词为空');
  }

  const messages = [
    { role: 'system', content: String(systemPrompt || '').trim() || buildAiSystemPrompt() },
    ...history.slice(-7),
    { role: 'user', content: userContent }
  ];

  // sourceId 为幂等键：所有新生成的 UUID 一律 v7
  const body = {
    messages,
    sourceId: uuidv7()
  };

  let data;
  try {
    data = await identity.apiFetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  } catch (err) {
    throw _toUserError(err);
  }

  // apiFetch 已解包响应壳；这里只校验业务 data 结构。
  if (!data || typeof data !== 'object') {
    throw new Error('服务返回异常，请稍后再试');
  }
  if (typeof data.text !== 'string' || !data.text.trim()) {
    throw new Error('服务未返回可执行的编辑指令，请稍后再试');
  }

  return {
    text: data.text,
    model: data.model || '',
    account: data.account || {},
    charged: Boolean(data.charged),
    rate: String(data.rate || ''),
    refunded: Boolean(data.refunded)
  };
}

/**
 * 测试 Teaven AI 通道：验证登录态与积分接口均可用。
 * @returns {Promise<{ok:boolean, message:string}>}
 */
export async function testTeavenConnection() {
  const identity = getSharedIdentity();
  if (!identity.isAuthenticated()) {
    return { ok: false, message: '请先登录账号再使用 Teaven AI' };
  }
  try {
    const credits = await identity.getCredits();
    const balance = credits && typeof credits === 'object'
      ? (credits.balance ?? credits.credits ?? credits.remaining)
      : undefined;
    const suffix = balance === undefined ? '' : `，当前可用积分 ${balance}`;
    return { ok: true, message: `连接成功${suffix}` };
  } catch (err) {
    return { ok: false, message: _toUserError(err).message };
  }
}
