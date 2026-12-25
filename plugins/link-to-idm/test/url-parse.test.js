'use strict'

const test = require('node:test')
const assert = require('node:assert')

const {
  extractUrl,
  parseDownloadUrl,
  trimUrlTail,
  sanitizeFileName,
  splitExtension,
  truncateFileName,
  fileNameFromContentDisposition,
  fileNameFromUrl,
  extensionFromContentType,
  buildTimestampFileName,
  looksLikeFileName,
  buildIdmArgs
} = require('../lib/url-parse')

test('extractUrl 从一段文字里取第一个链接', () => {
  assert.strictEqual(
    extractUrl('看看这个 https://example.com/a.zip 很好'),
    'https://example.com/a.zip'
  )
})

test('extractUrl 对非链接返回空串', () => {
  assert.strictEqual(extractUrl('纯文本没有链接'), '')
  assert.strictEqual(extractUrl(''), '')
  assert.strictEqual(extractUrl(null), '')
  assert.strictEqual(extractUrl(undefined), '')
})

test('extractUrl 去掉尾部中文标点和句号', () => {
  assert.strictEqual(
    extractUrl('下载 https://example.com/file.zip。'),
    'https://example.com/file.zip'
  )
  assert.strictEqual(
    extractUrl('https://example.com/file.zip，谢谢'),
    'https://example.com/file.zip'
  )
})

test('trimUrlTail 只去掉不配对的右括号', () => {
  assert.strictEqual(
    trimUrlTail('https://example.com/a_(b)'),
    'https://example.com/a_(b)'
  )
  assert.strictEqual(
    trimUrlTail('(https://example.com/a.zip)'),
    '(https://example.com/a.zip)'
  )
  assert.strictEqual(
    trimUrlTail('https://example.com/a.zip)'),
    'https://example.com/a.zip'
  )
})

test('trimUrlTail 处理全角括号与方括号', () => {
  assert.strictEqual(
    trimUrlTail('https://example.com/a.zip\uff09'),
    'https://example.com/a.zip'
  )
  assert.strictEqual(
    trimUrlTail('https://example.com/a.zip\u3011'),
    'https://example.com/a.zip'
  )
  assert.strictEqual(
    trimUrlTail('https://example.com/a[b]'),
    'https://example.com/a[b]'
  )
})

test('parseDownloadUrl 不会把尾部中文标点编码进 URL', () => {
  assert.strictEqual(
    parseDownloadUrl('https://example.com/x.zip\uff0c\u8c22\u8c22').url,
    'https://example.com/x.zip'
  )
  assert.strictEqual(
    parseDownloadUrl('https://example.com/x.zip\uff01').url,
    'https://example.com/x.zip'
  )
  assert.strictEqual(
    parseDownloadUrl('https://example.com/x.zip\uff09').url,
    'https://example.com/x.zip'
  )
})

test('parseDownloadUrl 保留链接内部的合法字符', () => {
  assert.strictEqual(
    parseDownloadUrl('https://example.com/a_(b).zip?x=1&y=2#frag').url,
    'https://example.com/a_(b).zip?x=1&y=2#frag'
  )
})

test('parseDownloadUrl 接受 http 与 https', () => {
  const https = parseDownloadUrl('https://example.com/a.zip')
  assert.strictEqual(https.ok, true)
  assert.strictEqual(https.url, 'https://example.com/a.zip')

  const http = parseDownloadUrl('http://example.com/a.zip')
  assert.strictEqual(http.ok, true)
})

test('parseDownloadUrl 拒绝非 http 协议与无效输入', () => {
  assert.strictEqual(parseDownloadUrl('ftp://example.com/a.zip').ok, false)
  assert.strictEqual(parseDownloadUrl('javascript:alert(1)').ok, false)
  assert.strictEqual(parseDownloadUrl('随便一段话').ok, false)
  assert.strictEqual(parseDownloadUrl('').ok, false)
})

test('sanitizeFileName 替换 Windows 非法字符', () => {
  assert.strictEqual(sanitizeFileName('a\\b/c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j')
})

test('sanitizeFileName 去掉结尾的点和空格', () => {
  assert.strictEqual(sanitizeFileName('report.pdf. . '), 'report.pdf')
})

test('sanitizeFileName 处理保留设备名', () => {
  assert.strictEqual(sanitizeFileName('CON.txt'), '_CON.txt')
  assert.strictEqual(sanitizeFileName('normal.txt'), 'normal.txt')
})

test('splitExtension 正确拆分扩展名', () => {
  assert.deepStrictEqual(splitExtension('a.zip'), { base: 'a', ext: 'zip' })
  assert.deepStrictEqual(splitExtension('archive.tar.gz'), { base: 'archive.tar', ext: 'gz' })
  assert.deepStrictEqual(splitExtension('noext'), { base: 'noext', ext: '' })
  assert.deepStrictEqual(splitExtension('.gitignore'), { base: '.gitignore', ext: '' })
  assert.deepStrictEqual(splitExtension('a.'), { base: 'a.', ext: '' })
})

test('truncateFileName 截断但保留扩展名', () => {
  const long = 'x'.repeat(200) + '.zip'
  const result = truncateFileName(long, 60)
  assert.strictEqual(result.length, 60)
  assert.ok(result.endsWith('.zip'))
})

test('truncateFileName 短名字原样返回', () => {
  assert.strictEqual(truncateFileName('a.zip', 60), 'a.zip')
})

test('fileNameFromContentDisposition 解析 filename', () => {
  assert.strictEqual(
    fileNameFromContentDisposition('attachment; filename="report.pdf"'),
    'report.pdf'
  )
  assert.strictEqual(
    fileNameFromContentDisposition('attachment; filename=report.pdf'),
    'report.pdf'
  )
})

test('fileNameFromContentDisposition 解析 filename* 并解码', () => {
  assert.strictEqual(
    fileNameFromContentDisposition("attachment; filename*=UTF-8''%E4%B8%AD%E6%96%87.zip"),
    '中文.zip'
  )
})

test('fileNameFromContentDisposition 无文件名返回空串', () => {
  assert.strictEqual(fileNameFromContentDisposition('attachment'), '')
  assert.strictEqual(fileNameFromContentDisposition(''), '')
  assert.strictEqual(fileNameFromContentDisposition(null), '')
})

test('fileNameFromUrl 从路径取文件名', () => {
  assert.deepStrictEqual(
    fileNameFromUrl('https://example.com/dir/report.pdf'),
    { fileName: 'report.pdf', source: 'path' }
  )
})

test('fileNameFromUrl 解码百分号编码', () => {
  const result = fileNameFromUrl('https://example.com/%E4%B8%AD%E6%96%87.zip')
  assert.strictEqual(result.fileName, '中文.zip')
  assert.strictEqual(result.source, 'path')
})

test('fileNameFromUrl 忽略 query 和 fragment', () => {
  assert.deepStrictEqual(
    fileNameFromUrl('https://example.com/a.zip?token=1#frag'),
    { fileName: 'a.zip', source: 'path' }
  )
})

test('fileNameFromUrl 在路径无名字时看 query 参数', () => {
  const result = fileNameFromUrl('https://example.com/download?filename=setup.exe')
  assert.strictEqual(result.fileName, 'setup.exe')
  assert.strictEqual(result.source, 'query')
})

test('fileNameFromUrl 完全取不到时返回空', () => {
  assert.deepStrictEqual(
    fileNameFromUrl('https://example.com/'),
    { fileName: '', source: 'none' }
  )
})

test('extensionFromContentType 映射常见类型', () => {
  assert.strictEqual(extensionFromContentType('application/zip'), 'zip')
  assert.strictEqual(extensionFromContentType('text/plain; charset=utf-8'), 'txt')
  assert.strictEqual(extensionFromContentType('image/jpeg'), 'jpg')
  assert.strictEqual(extensionFromContentType('application/octet-stream'), '')
  assert.strictEqual(extensionFromContentType('unknown/type'), '')
  assert.strictEqual(extensionFromContentType(''), '')
})

test('buildTimestampFileName 生成稳定格式', () => {
  const fixed = new Date(2026, 11, 3, 15, 4, 5)
  assert.strictEqual(buildTimestampFileName(fixed), 'download_20261203_150405')
})

test('looksLikeFileName 判断是否带扩展名', () => {
  assert.strictEqual(looksLikeFileName('a.zip'), true)
  assert.strictEqual(looksLikeFileName('a'), false)
  assert.strictEqual(looksLikeFileName(''), false)
})

test('buildIdmArgs 只带 url 时最小参数', () => {
  assert.deepStrictEqual(
    buildIdmArgs({ url: 'https://example.com/a.zip' }),
    ['/d', 'https://example.com/a.zip', '/n']
  )
})

test('buildIdmArgs 带上目录和文件名', () => {
  assert.deepStrictEqual(
    buildIdmArgs({
      url: 'https://example.com/a.zip',
      saveDir: 'D:\\Downloads',
      fileName: 'a.zip'
    }),
    ['/d', 'https://example.com/a.zip', '/p', 'D:\\Downloads', '/f', 'a.zip', '/n']
  )
})

test('buildIdmArgs queueOnly 追加 /a 且不出现 /q', () => {
  const args = buildIdmArgs({
    url: 'https://example.com/a.zip',
    saveDir: 'D:\\My Files',
    fileName: 'a b.zip',
    queueOnly: true
  })
  assert.deepStrictEqual(args, [
    '/d', 'https://example.com/a.zip',
    '/p', 'D:\\My Files',
    '/f', 'a b.zip',
    '/n', '/a'
  ])
  assert.ok(!args.includes('/q'))
})

test('buildIdmArgs 含空格的路径作为单个 argv 元素', () => {
  const args = buildIdmArgs({
    url: 'https://example.com/a.zip',
    saveDir: 'C:\\Program Files\\My App'
  })
  assert.ok(args.includes('C:\\Program Files\\My App'))
  // 参数数组长度必须是 5：/d url /p dir /n
  assert.strictEqual(args.length, 5)
})

test('buildIdmArgs url 为空时抛错', () => {
  assert.throws(() => buildIdmArgs({}), TypeError)
  assert.throws(() => buildIdmArgs({ url: '' }), TypeError)
})

test('buildIdmArgs 去掉目录末尾多余反斜杠', () => {
  assert.deepStrictEqual(
    buildIdmArgs({ url: 'https://example.com/a.zip', saveDir: 'D:\\Downloads\\' }),
    ['/d', 'https://example.com/a.zip', '/p', 'D:\\Downloads', '/n']
  )
})

test('buildIdmArgs 保留盘符根目录', () => {
  assert.deepStrictEqual(
    buildIdmArgs({ url: 'https://example.com/a.zip', saveDir: 'D:\\' }),
    ['/d', 'https://example.com/a.zip', '/p', 'D:\\', '/n']
  )
})

test('buildIdmArgs 把正斜杠统一成反斜杠', () => {
  assert.deepStrictEqual(
    buildIdmArgs({ url: 'https://example.com/a.zip', saveDir: 'D:/My Files' }),
    ['/d', 'https://example.com/a.zip', '/p', 'D:\\My Files', '/n']
  )
})
