/**
 * 二维码内容类型识别。
 * 生成与解析两侧共用同一套判断，保证类型徽章与可用操作一致。
 */

const URL_PATTERN = /^(https?:\/\/|ftp:\/\/|www\.)\S+$/i;
const MAIL_PATTERN = /^mailto:/i;
const TEL_PATTERN = /^tel:/i;
const WIFI_PATTERN = /^WIFI:/i;
const VCARD_PATTERN = /^BEGIN:VCARD/i;
const MECARD_PATTERN = /^MECARD:/i;

const TYPE_LABELS = {
  empty: "",
  text: "文本",
  url: "网址",
  wifi: "WiFi",
  vcard: "名片",
  mail: "邮件",
  tel: "电话",
};

/**
 * @param {unknown} text
 * @returns {'empty'|'text'|'url'|'wifi'|'vcard'|'mail'|'tel'}
 */
export function detectContentType(text) {
  const value = typeof text === "string" ? text.trim() : "";
  if (!value) return "empty";
  if (VCARD_PATTERN.test(value) || MECARD_PATTERN.test(value)) return "vcard";
  if (WIFI_PATTERN.test(value) && value.includes(";")) return "wifi";
  if (MAIL_PATTERN.test(value)) return "mail";
  if (TEL_PATTERN.test(value)) return "tel";
  if (URL_PATTERN.test(value)) return "url";
  return "text";
}

/**
 * @param {string} type
 * @returns {string}
 */
export function contentLabel(type) {
  return TYPE_LABELS[type] ?? "文本";
}

/**
 * 只有 http(s)/ftp 链接可以直接用系统浏览器打开。
 * @param {string} type
 * @param {string} text
 */
export function isOpenableUrl(type, text) {
  return type === "url" && /^(https?:\/\/|ftp:\/\/)/i.test(String(text || "").trim());
}

/**
 * 补全省略协议的网址，便于打开。
 * @param {string} text
 */
export function normalizeUrl(text) {
  const value = String(text || "").trim();
  if (!value) return "";
  if (/^www\./i.test(value)) return `https://${value}`;
  return value;
}
