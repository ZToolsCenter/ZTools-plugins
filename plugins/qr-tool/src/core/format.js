/**
 * 记录列表使用的时间与文本格式化工具。
 */

function pad2(value) {
  return String(value).padStart(2, "0");
}

/**
 * 相对时间：刚刚 / N 分钟前 / 今天 HH:mm / 昨天 HH:mm / YYYY-MM-DD HH:mm。
 * @param {number|string} ts 毫秒时间戳或可解析时间字符串
 * @param {number} [now] 当前时间，便于测试
 */
export function formatTime(ts, now = Date.now()) {
  const time = typeof ts === "number" ? ts : Date.parse(String(ts));
  if (!time || Number.isNaN(time)) return "";

  const diff = now - time;
  if (diff >= 0 && diff < 60_000) return "刚刚";
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;

  const date = new Date(time);
  const today = new Date(now);
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

  if (date.toDateString() === today.toDateString()) return `今天 ${hm}`;

  const yesterday = new Date(now - 86_400_000);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;

  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hm}`;
}

/**
 * 单行摘要，超出长度时截断。
 * @param {string} text
 * @param {number} [max]
 */
export function truncate(text, max = 72) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

/**
 * 生成保存文件名，如 qrcode-20241201-101530.png。
 * @param {string} [prefix]
 */
export function stampName(prefix = "qrcode") {
  const date = new Date();
  const day = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
  const clock = `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  return `${prefix}-${day}-${clock}.png`;
}
