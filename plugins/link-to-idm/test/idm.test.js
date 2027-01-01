'use strict'

const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')

const {
  decodeRegHexPath,
  normalizeDir,
  resolveIdmExe,
  resolveDefaultSaveDir,
  sendToIdm,
  EXIT_WINDOW_MS
} = require('../lib/idm')

// 取自本机真实注册表：
// reg query "HKCU\Software\DownloadManager" /v LocalPathW
const REAL_LOCAL_PATH_W =
  '43003A005C00550073006500720073005C0071006900780069006E005C0044006F0077006E006C006F006100640073005C000000'

test('decodeRegHexPath 解码本机真实 LocalPathW', () => {
  assert.strictEqual(decodeRegHexPath(REAL_LOCAL_PATH_W), 'C:\\Users\\qixin\\Downloads\\')
})

test('decodeRegHexPath 允许带空格的十六进制串', () => {
  const spaced = REAL_LOCAL_PATH_W.replace(/(.{8})/g, '$1 ')
  assert.strictEqual(decodeRegHexPath(spaced), 'C:\\Users\\qixin\\Downloads\\')
})

test('decodeRegHexPath 对非法输入返回空串', () => {
  assert.strictEqual(decodeRegHexPath(''), '')
  assert.strictEqual(decodeRegHexPath(null), '')
  assert.strictEqual(decodeRegHexPath('abc'), '')
  assert.strictEqual(decodeRegHexPath('zzzz'), '')
})

test('normalizeDir 去掉末尾反斜杠但保留盘符根', () => {
  assert.strictEqual(normalizeDir('C:\\Users\\qixin\\Downloads\\'), 'C:\\Users\\qixin\\Downloads')
  assert.strictEqual(normalizeDir('D:\\'), 'D:\\')
  assert.strictEqual(normalizeDir('D:/My Files/'), 'D:\\My Files')
  assert.strictEqual(normalizeDir(''), '')
  assert.strictEqual(normalizeDir(null), '')
})

test('resolveIdmExe 返回结构合法', () => {
  const result = resolveIdmExe()
  assert.strictEqual(typeof result.exePath, 'string')
  assert.ok(['registry', 'fallback', 'path', 'none'].includes(result.source))
})

test('resolveDefaultSaveDir 返回结构合法且目录非空', () => {
  const result = resolveDefaultSaveDir()
  assert.strictEqual(typeof result.saveDir, 'string')
  assert.ok(result.saveDir.length > 0)
  assert.ok(['registry', 'default'].includes(result.source))
})

// ---------------------------------------------------------------------------
// sendToIdm 的退出码判定
//
// 用 node 自身当「假的 IDMan.exe」，避免测试真的去启动 IDM。
// ---------------------------------------------------------------------------

test('sendToIdm 可执行文件不存在时返回失败', async () => {
  const result = await sendToIdm({
    url: 'https://example.com/a.zip',
    exePath: 'Z:\\definitely-not-here\\IDMan.exe'
  })
  assert.strictEqual(result.ok, false)
  assert.ok(/不存在|失败/.test(result.error), result.error)
})

test('sendToIdm 子进程以 0 退出时判定成功但标记未确证', async () => {
  const result = await sendToIdm({
    url: 'https://example.com/a.zip',
    exePath: process.execPath,
    args: ['-e', 'process.exit(0)']
  })
  assert.strictEqual(result.ok, true, result.error)
  // exit 0 只说明启动器没崩，任务是否入队无法据此判断
  assert.strictEqual(result.unverified, true)
})

test('sendToIdm 子进程以非 0 退出时判定失败', async () => {
  const result = await sendToIdm({
    url: 'https://example.com/a.zip',
    exePath: process.execPath,
    args: ['-e', 'process.exit(3)']
  })
  assert.strictEqual(result.ok, false)
  assert.ok(/退出异常/.test(result.error), result.error)
})

test('sendToIdm 子进程长时间不退出时判定成功但标记未确证', async () => {
  const started = Date.now()
  const result = await sendToIdm({
    url: 'https://example.com/a.zip',
    exePath: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 60000)']
  })
  const elapsed = Date.now() - started
  assert.strictEqual(result.ok, true, result.error)
  assert.strictEqual(result.unverified, true)
  // 应在观察窗口附近返回，而不是等满 60 秒
  assert.ok(elapsed < EXIT_WINDOW_MS + 3000, '耗时 ' + elapsed + 'ms 超过预期')
})

test('sendToIdm 缺少 url 时返回失败', async () => {
  const result = await sendToIdm({})
  assert.strictEqual(result.ok, false)
  assert.strictEqual(result.error, '链接为空')
})

test('sendToIdm 会带上构造好的参数', async () => {
  const result = await sendToIdm({
    url: 'https://example.com/a.zip',
    saveDir: 'D:\\Downloads',
    fileName: 'a.zip',
    queueOnly: true,
    exePath: process.execPath,
    args: ['-e', 'process.exit(0)']
  })
  assert.strictEqual(result.ok, true, result.error)
  // 显式传 args 时按传入执行；这里只验证结构
  assert.ok(Array.isArray(result.args))
  assert.ok(result.exePath.toLowerCase().endsWith(path.basename(process.execPath).toLowerCase()))
})
