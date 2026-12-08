import assert from "node:assert/strict";
import test from "node:test";
import { formatTime, stampName, truncate } from "../../src/core/format.js";

const NOW = new Date(2026, 11, 2, 10, 30, 0).getTime();

test("相对时间格式化", () => {
  assert.equal(formatTime(NOW - 5_000, NOW), "刚刚");
  assert.equal(formatTime(NOW - 5 * 60_000, NOW), "5 分钟前");
  assert.equal(formatTime(new Date(2026, 11, 2, 9, 5).getTime(), NOW), "今天 09:05");
  assert.equal(formatTime(new Date(2026, 11, 1, 21, 8).getTime(), NOW), "昨天 21:08");
  assert.equal(formatTime(new Date(2026, 10, 20, 8, 0).getTime(), NOW), "2026-11-20 08:00");
  assert.equal(formatTime("not-a-date", NOW), "");
});

test("文本截断", () => {
  assert.equal(truncate("  hello   world  "), "hello world");
  assert.equal(truncate("abcdef", 4), "abc…");
  assert.equal(truncate("abc", 4), "abc");
});

test("保存文件名包含时间戳与扩展名", () => {
  assert.match(stampName(), /^qrcode-\d{8}-\d{6}\.png$/);
  assert.match(stampName("custom"), /^custom-\d{8}-\d{6}\.png$/);
});
