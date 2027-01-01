import test from 'node:test'
import assert from 'node:assert/strict'
import { reactive } from 'vue'
import { classifyText, getTextCategory } from '../src/utils/classifyText.js'

test('仅完整、无内部空白且可解析的 HTTP(S) 地址归入链接', () => {
  for (const [input, hostname, host = hostname] of [
    [' \tHTTPS://Example.COM:8443/docs?id=1#api\r\n', 'example.com', 'example.com:8443'],
    ['http://localhost:5178/中文%20路径', 'localhost', 'localhost:5178'],
    ['https://[::1]/a?x=1&y=2', '[::1]'],
    ['http://[::1]:8080/path', '[::1]', '[::1]:8080'],
    ['https://example.org:443/', 'example.org'],
    ['https://example.org/?next=https://example.net/', 'example.org']
  ]) {
    assert.deepEqual(classifyText(input), { kind: 'link', hostname, host })
  }
  for (const text of [
    '参考 https://example.com', 'example.com', 'ftp://example.com', '//example.com',
    'https://example.com\nhttp://other.com', 'https://example.com/a b', 'https://',
    'https://example.com，https://other.com',
    'http:///missing-host', 'https:example.com', 'https://x:abc', 'https://ex\\ample.org'
  ]) assert.equal(classifyText(text).kind, 'text', text)
})

test('识别声明、函数、SQL、命令、带语言的代码围栏和完整 JSON', () => {
  for (const text of [
    "const url = 'https://example.com'", 'let count: number = 0', 'var x=1;',
    'function visibleRows(items) { return items }', 'export async function load() {',
    '# 计算总数\r\n\tdef total(items):\n    return sum(items)',
    'SELECT id FROM notes', 'select\n  id, name\nfrom notes;',
    'INSERT INTO notes (id) VALUES (1)', 'UPDATE notes SET title = 1',
    'DELETE FROM notes WHERE id = 2', 'CREATE TABLE notes(id int)',
    'npm run build', 'pnpm run test:unit -- --watch', 'git status',
    '```js\nalert(1)\n```', '~~~c++\nint x = 0;\n~~~',
    ' {"a":[1,2]}\r\n', '[true, null, {"a": "https://example.com"}]'
  ]) assert.equal(classifyText(text).kind, 'code', text)
})

test('常见语言、框架和命令行片段无需完整声明即可归入代码', () => {
  for (const text of [
    'items.filter(x => x.active)', 'async (ctx) => await next()', 'return a + b;', 'let mut n = 2;',
    'foo(bar)', 'return true', 'if (x) return true;', 'x = a + b', 'git commit -m "修改样式"', 'npm install',
    'export interface User { name: string }', 'type User = Pick<Person, "name">', 'useEffect(() => {',
    'if (ok) {\n  run();\n}', 'function add(\n a, b\n) {', '/* 标题 */\n' + '// 注释\n'.repeat(16) + 'foo.bar(baz)',
    'import numpy as np', 'from pathlib import Path', 'for i in range(3):\n    print(i)', 'print("你好")',
    'x = 0\ny = 1\nreturn x', 'data = requests.get(url)', 'class User(Base):',
    'public static void main(String[] args) {', 'System.out.println("ok");', '#include <stdio.h>',
    'int main() {', 'std::cout << result;', 'public class Demo {', 'Console.WriteLine(value);',
    'func main() {', 'x := 1', 'pub fn add(a: i32, b: i32) -> i32 {', 'use std::io;', '<?php echo 1;',
    '<template>\n  <div>{{ name }}</div>\n</template>', '<input v-model="name" />', '<div>内容</div>',
    '.item:hover {\n color: red;\n}', 'display: flex;', '@media (width < 600px) {',
    'npm install vue', 'git clone https://example.com/x', 'curl -L https://example.org',
    '$env:PATH = "C:\\Tools"', 'Get-ChildItem -Recurse', '#!/usr/bin/env bash\necho hello'
  ]) assert.equal(classifyText(text).kind, 'code', text)
})

test('日常文字、单个关键词、路径、无效 JSON 和不完整语法保留为文本', () => {
  for (const text of [
    undefined, null, '', '  ', '周五 15:00 开会', '[重要] 更新方案', 'C:\\Work\\demo.js',
    'const url', 'let me know', 'functional(x) {', 'def total(items)', 'SELECT id',
    '注意：if (ok) { … }', 'Schedule (draft)', '1 + 2 = 3', '版本 1.3.16', 'name: Alice',
    '会议时间: 14:00\n地点: 一楼', 'Alice <a@example.com>', 'foo.js', 'x = 1',
    'Select a date from the calendar', 'Delete from the list',
    'npm run', 'npm run build on friday', 'git status report', '请执行 npm run build',
    '```\nhello\n```', '{"a":}', '{"a":"x",}', '[1,2,]', '"hello"', '42', 'true',
    'select' + ' '.repeat(2000) + 'x', 'function' + '\t'.repeat(2000) + 'x'
  ]) assert.equal(classifyText(text).kind, 'text', String(text).slice(0, 40))
})

test('仅验证上限内的完整 URL 和 JSON，超长记录只读取前缀及有限行', () => {
  const url = 'https://example.com/'.padEnd(2048, 'a')
  const json = '["'.padEnd(2046, 'a') + '"]'
  assert.equal(classifyText(url).kind, 'link')
  assert.equal(classifyText(json).kind, 'code')
  assert.equal(classifyText(url + ' ').kind, 'text')
  assert.equal(classifyText(json + ' ').kind, 'text')
  assert.equal(classifyText('const a = "' + 'x'.repeat(100000) + '"').kind, 'code')
  assert.equal(classifyText('a'.repeat(2048) + '\nconst a = 1').kind, 'text')
  assert.equal(classifyText('注释\n'.repeat(12) + 'npm run build').kind, 'text')
})

test('只读文字原文，原对象与 Vue 代理共享缓存，修改同一条内容后重新识别', () => {
  const item = { type: 'text', content: 'https://one.example', remark: 'npm run test' }
  const row = reactive(item)
  const original = getTextCategory(item)
  assert.strictEqual(getTextCategory(row), original)
  row.content = 'https://two.example'
  assert.equal(getTextCategory(row).hostname, 'two.example')
  row.content = '普通笔记'
  assert.equal(getTextCategory(row).kind, 'text')
  assert.equal(getTextCategory({ type: 'text', preview: 'https://one.example' }).kind, 'text')
  assert.equal(getTextCategory({ type: 'file', content: 'npm run build' }).kind, 'text')
  assert.deepEqual(Object.keys(item), ['type', 'content', 'remark'])
})
