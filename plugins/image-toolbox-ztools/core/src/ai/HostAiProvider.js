/**
 * HostAiProvider — 宿主内置 AI 模型直连（uTools / ZTools 免用户配置 Key）
 *
 * 定位
 * ----
 * 与 OpenAiCompatProvider（用户自带 Key，浏览器直连第三方）、TeavenCloudProvider
 * （登录 + 积分中转）并列的第三条云端通道：直接调用宿主提供的 AI 能力——
 * uTools 的 `utools.ai()` / ZTools 的 `ztools.ai()`。用户无需填写服务地址、
 * Key 或模型，宿主已内置好模型并按自己的规则计费/配额。
 *
 * 两宿主 API 契约高度一致（官方文档 2026）：
 *   ai({ messages, model?, reasoning_effort? })  → Promise<{ content, ... }>
 *   allAiModels()                                → Promise<AiModel[]>
 * messages 的 content 支持多模态数组（text + image_url），与 OpenAI 兼容格式一致。
 *
 * 安全与出口
 * ----------
 * - 不经 AIPort.aiFetch，也不由 core 直接持有宿主 AI 对象；统一经 HostAdapter
 *   的 ai 能力域（底层是 preload 暴露的窄接口 hostAiChat / hostAiModels）；
 * - 发给模型的是 ≤256px 的 JPEG 缩略图（AIModule 生成），不是原图上传；
 * - 错误文案归一化成用户可读中文，不暴露宿主内部错误对象。
 */

import { buildAiSystemPrompt } from './AI_CONFIG.js';

/** 宿主 AI 虚拟服务商 id（与 AI_CONFIG 保持一致，这里不反向 import 避免循环）。 */
export const HOST_AI_PROVIDER_ID = 'host-ai';

/**
 * 把宿主 AI 抛出的异常规整为面向用户的 Error。
 * @param {*} err
 * @returns {Error}
 */
function _toUserError(err) {
  const text = String(err?.message || err || '').trim();
  if (!text) {
    return new Error('宿主 AI 调用失败，请稍后再试');
  }
  // 常见网络/配额类英文错误给中文兜底，其余透传宿主文案。
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(text)) {
    return new Error('网络连接失败，请检查网络后重试');
  }
  if (/quota|rate.?limit|429|额度|限流/i.test(text)) {
    return new Error('宿主 AI 额度不足或请求过于频繁，请稍后再试');
  }
  return new Error(text);
}

/**
 * 从宿主返回的助手消息里提取正文。
 * 宿主返回值形如 { role:'assistant', content:'...', reasoning_content:'...' }，
 * 部分场景 content 可能是多段数组，这里做一次宽松提取。
 * @param {*} result
 * @returns {string}
 */
function _extractText(result) {
  let text = result?.content;
  if (Array.isArray(text)) {
    text = text.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
  }
  return typeof text === 'string' ? text : '';
}

/**
 * 向宿主内置 AI 发起一次修图指令请求。
 *
 * @param {object} params
 * @param {object} params.host HostAdapter 实例（提供 ai.chat 能力域）
 * @param {string} params.prompt 用户提示词（右侧栏原文）
 * @param {string} [params.imageDataUrl] 当前图层缩略图 dataURL（JPEG/PNG）
 * @param {Array<{role:string, content:*}>} [params.history] 之前轮次对话
 * @param {string} [params.systemPrompt] 覆盖系统提示词（缺省用内置默认）
 * @param {string} [params.model] 模型 id；'auto' 或空表示用宿主默认模型
 * @returns {Promise<{text:string, model:string}>} 模型回复原文（指令 JSON 由调用方解析）
 * @throws {Error} 宿主不支持 / 网络失败 / 调用失败 / 响应格式异常
 */
export async function requestHostInstruction({
  host,
  prompt,
  imageDataUrl,
  history = [],
  systemPrompt,
  model
} = {}) {
  const chat = host?.ai?.chat;
  if (typeof chat !== 'function') {
    throw new Error('当前环境不支持宿主 AI 能力，请使用 uTools 或 ZTools 客户端');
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

  // auto / 空 → 不传 model，让宿主使用其默认模型（两宿主官方约定）。
  const chosenModel = String(model || '').trim();
  const option = { messages };
  if (chosenModel && chosenModel !== 'auto') {
    option.model = chosenModel;
  }

  let result;
  try {
    result = await chat(option);
  } catch (err) {
    throw _toUserError(err);
  }

  const text = _extractText(result);
  if (!text.trim()) {
    throw new Error('宿主 AI 未返回内容，请稍后再试');
  }

  return { text, model: result?.model || chosenModel || 'auto' };
}
