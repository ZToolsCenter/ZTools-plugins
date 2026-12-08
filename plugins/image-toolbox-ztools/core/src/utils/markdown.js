/**
 * markdown.js — 安全地把 Markdown 渲染成 HTML。
 *
 * 用途：用户协议等「来自服务端、可能含 HTML 的不可信文本」需要渲染成
 * 可读的标题/表格/加粗，但绝不能让里面的 <script>/onerror/javascript: 被执行。
 *
 * 安全模型（不依赖 DOMPurify，Node 桩件环境也能测）：
 * 1. 先把原文里的 `& < > " '` 转义成 HTML 实体 —— 原文中的任何标签/属性
 *    在交给 marked 之前就已失去「标签」语义，只可能是字面文本。
 * 2. 再交给 marked 解析 Markdown；生成的 HTML 只来自我们控制的 marked 模板。
 * 3. 自定义 renderer.link / renderer.image：只放行安全协议（http/https/
 *    mailto/相对路径/锚点），拦掉 javascript:/data:/vbscript: 等危险链接。
 *
 * 注意：调用方必须用 innerHTML 写入渲染结果（这是「我们生成的 HTML」，
 * 不是「远程原文」），且渲染前已经过本模块的转义，符合安全门禁的诉求。
 */

import { marked } from 'marked';

/** 转义 HTML 特殊字符，让不可信文本变成纯字面文本。 */
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 只放行安全协议；其余（javascript:/data:/vbscript: 等）返回 null。 */
function safeHref(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const value = raw.trim().replace(/[\u0000-\u001f\u007f]/g, '');
  if (!value) {
    return null;
  }
  // 相对路径 / 锚点 / 根路径 / 协议相对 URL 都安全
  if (/^(#|\/|\.\/|\.\.\/)/.test(value)) {
    return value;
  }
  // 绝对 URL：只允许安全协议
  if (/^(https?:|mailto:)/i.test(value)) {
    return value;
  }
  return null;
}

// 只配置一次：gfm 支持表格/删除线，breaks 让单换行生效；
// renderer 覆盖拦危险链接；silent 避免解析异常抛到 UI。
const renderer = new marked.Renderer();
renderer.link = function safeLink({ href, title, text, tokens }) {
  const label = tokens ? this.parser.parseInline(tokens) : escapeHtml(text || '');
  const safe = safeHref(href);
  if (!safe) {
    // 危险协议：降级为纯文本，不产出 <a>
    return label;
  }
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${label}</a>`;
};
renderer.image = function safeImage({ href, text }) {
  const safe = safeHref(href);
  if (!safe) {
    return escapeHtml(text || '');
  }
  return `<img src="${escapeHtml(safe)}" alt="${escapeHtml(text || '')}">`;
};

const OPTIONS = { gfm: true, breaks: true, silent: true, renderer };

/**
 * 把不可信的 Markdown 文本安全渲染为 HTML。
 * @param {string} text 原始 Markdown（可能来自服务端，不可信）
 * @returns {string} 可安全写入 innerHTML 的 HTML
 */
export function renderMarkdown(text) {
  if (typeof text !== 'string' || !text) {
    return '';
  }
  // 先转义不可信原文，再解析 Markdown —— 原文中的 HTML 永远只是文本。
  return marked.parse(escapeHtml(text), OPTIONS);
}

export default { renderMarkdown };
