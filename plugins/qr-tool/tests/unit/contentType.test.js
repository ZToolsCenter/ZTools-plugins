import assert from "node:assert/strict";
import test from "node:test";
import {
  contentLabel,
  detectContentType,
  isOpenableUrl,
  normalizeUrl,
} from "../../src/core/contentType.js";

test("识别空内容", () => {
  assert.equal(detectContentType(""), "empty");
  assert.equal(detectContentType("   "), "empty");
  assert.equal(detectContentType(null), "empty");
});

test("识别网址", () => {
  assert.equal(detectContentType("https://example.com"), "url");
  assert.equal(detectContentType("http://example.com/a?b=1"), "url");
  assert.equal(detectContentType("www.example.com"), "url");
  assert.equal(detectContentType("ftp://example.com/file"), "url");
});

test("识别 WiFi / 名片 / 邮件 / 电话", () => {
  assert.equal(detectContentType("WIFI:T:WPA;S:MyNet;P:12345678;;"), "wifi");
  assert.equal(detectContentType("BEGIN:VCARD\nVERSION:3.0\nFN:张三\nEND:VCARD"), "vcard");
  assert.equal(detectContentType("MECARD:N:张三;;"), "vcard");
  assert.equal(detectContentType("mailto:hi@example.com"), "mail");
  assert.equal(detectContentType("tel:10086"), "tel");
});

test("普通文本与其他协议", () => {
  assert.equal(detectContentType("这是一段普通文本"), "text");
  assert.equal(detectContentType("https://"), "text");
  assert.equal(detectContentType("weixin://dl/chat"), "text");
});

test("类型标签与可打开判断", () => {
  assert.equal(contentLabel("url"), "网址");
  assert.equal(contentLabel("unknown"), "文本");

  assert.equal(isOpenableUrl("url", "https://example.com"), true);
  assert.equal(isOpenableUrl("url", "www.example.com"), false);
  assert.equal(isOpenableUrl("text", "https://example.com"), false);
});

test("补全省略协议的网址", () => {
  assert.equal(normalizeUrl("www.example.com"), "https://www.example.com");
  assert.equal(normalizeUrl(" https://example.com "), "https://example.com");
  assert.equal(normalizeUrl(""), "");
});
