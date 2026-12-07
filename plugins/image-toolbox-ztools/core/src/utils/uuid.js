/**
 * uuid — UUID 生成工具
 *
 * 项目约定：所有新生成的 UUID 一律使用 v7（时间有序），
 * 不用 crypto.randomUUID()（那是 v4，无法按时间排序）。
 */

/**
 * 生成 UUIDv7：毫秒时间戳 + 版本位 7 + 变体位 + 随机位。
 *
 * 布局（32 位十六进制）：
 *   xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx
 *   - 前 12 位十六进制（48 bit）：Unix 毫秒时间戳
 *   - 第 13 位固定 '7'（version 7）
 *   - 第 17 位为变体：8/9/a/b（RFC 4122，这里用 8 + 随机高位）
 *   - 其余位由随机数填充
 *
 * 使用非加密安全的 Math.random 即可：UUIDv7 只作幂等键，
 * 不承担安全凭据职责。
 * @returns {string} 形如 0199a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b 的字符串
 */
export function uuidv7() {
  const now = Date.now();
  const hex = (value, length) => (value >>> 0).toString(16).padStart(length, '0');

  // 48 bit 毫秒时间戳
  const timeHex = hex(Math.floor(now / 0x100000000), 8) + hex(now % 0x100000000, 8);
  // 74 bit 随机（此处用 4 段 32 位随机拼接后取所需位数，足够幂等键的唯一性）
  const rand = () => Math.floor(Math.random() * 0x100000000);

  const a = timeHex.slice(0, 8);
  const b = timeHex.slice(8, 12);
  // 版本位 7 + 12 bit 随机
  const c = '7' + hex(rand(), 8).slice(1, 4);
  // 变体位（0b10xx => 8/9/a/b）+ 12 bit 随机
  const d = (8 + (rand() % 4)).toString(16) + hex(rand(), 8).slice(1, 4);
  // 末段 62 bit 随机
  const e = hex(rand(), 8) + hex(rand(), 8).slice(0, 4);

  return `${a}-${b}-${c}-${d}-${e}`;
}
