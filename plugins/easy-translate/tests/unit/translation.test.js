import assert from 'node:assert/strict'
import test from 'node:test'
import { getProviderLimit, truncateToLimit } from '../../src/shared/translation-limits.js'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { createRequire } from 'node:module'
import { PassThrough } from 'node:stream'

const require = createRequire(import.meta.url)
const { translate } = require('../../src-ztools/preload/providers.cjs')
const { loadSettings, saveSettings } = require('../../src-ztools/preload/config.cjs')
const { exportBackup, importBackup } = require('../../src-ztools/preload/backup.cjs')
const { decodeImage, translateImage } = require('../../src-ztools/preload/image.cjs')

function store(initial = {}) {
  const items = new Map(Object.entries(initial))
  return { getItem: key => items.get(key), setItem: (key, value) => items.set(key, value), removeItem: key => items.delete(key) }
}

test('读取旧设置并保留上屏行为', () => {
  const db = store({
    keyConfig: JSON.stringify({ baidu: { appid: 'fixture-id', token: 'fixture-token' } }),
    baseConfig: JSON.stringify({ homeOption: ['baidu', 'deepl'], defaultApi: 'baidu', copyBtnBehavior: 'closeInput' }),
    namingModeConfig: JSON.stringify([{ name: 'camelCase', anyKeyEnable: true, keyConfig: { cmds: ['fixture'] } }]),
  })
  const previous = loadSettings(db)
  assert.equal(previous.baseConfig.copyBtnBehavior, 'closeInput')
  assert.equal(previous.namingModeConfig[0].keyConfig.cmds[0], 'fixture')
  assert.equal(previous.namingModeConfig[0].anyKeyEnable, true)
  assert.equal(previous.keyConfig.baidu.token, 'fixture-token')
  assert.deepEqual(saveSettings(db, previous), previous)
})

test('可导入原版 CryptoJS OpenSSL 格式及旧字段', () => {
  const salt = Buffer.alloc(8, 7)
  const password = 'old-pass'
  const keyParts = []
  for (let index = 0; index < 3; index += 1) {
    keyParts.push(crypto.createHash('md5').update(keyParts.at(-1) ?? Buffer.alloc(0)).update(password).update(salt).digest())
  }
  const key = Buffer.concat(keyParts)
  const cipher = crypto.createCipheriv('aes-256-cbc', key.subarray(0, 32), key.subarray(32))
  const flat = { homeHasApi: ['baidu'], defaultApi: 'baidu', textFont: 19, appid: 'fixture-app', token: 'fixture-token' }
  const legacy = Buffer.concat([Buffer.from('Salted__'), salt, cipher.update(JSON.stringify(flat)), cipher.final()]).toString('base64')
  assert.deepEqual(importBackup(legacy, password), flat)
  const exported = exportBackup(flat, password)
  assert.match(exported, /^U2FsdGVkX1/)
  assert.doesNotMatch(exported, /fixture-token/)
  assert.deepEqual(importBackup(exported, password), flat)
  assert.deepEqual(importBackup(exportBackup(flat)), flat)
  assert.throws(() => importBackup(exported, 'wrong'), /无法导入/)
})

test('免密钥谷歌翻译使用原版中转和繁体语种代码', async t => {
  t.mock.method(https, 'request', (url, options, onResponse) => {
    assert.equal(url.href, 'https://ef-google-cf.eeff.fun/api/graphql')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['User-Agent'], 'uTools')
    assert.equal(options.headers['Content-Type'], 'application/json')
    assert.ok(options.signal)

    const req = new EventEmitter()
    req.end = body => {
      const payload = JSON.parse(body)
      assert.match(payload.query, /translation\(source: \$source, target: \$target, query: \$query\)/)
      assert.deepEqual(payload.variables, { source: 'auto', target: 'zh_HANT', query: '電腦' })
      const response = new PassThrough()
      response.statusCode = 200
      onResponse(response)
      response.end(JSON.stringify({
        data: { translation: { source: { detected: { code: 'zh-Hant-TW' } }, target: { text: '電腦' } } },
      }))
    }
    return req
  })

  assert.deepEqual(await translate({ provider: 'google', text: '電腦', from: 'auto', to: 'cht' }, {}),
    { text: '電腦', from: 'cht' })
})

test('各翻译服务均有独立的请求和结果转换', async t => {
  const cases = [
    ['google', { apiKey: 'test' }, 'translation.googleapis.com', { data: { translations: [{ translatedText: '译文' }] } }],
    ['baidu', { appid: 'id', token: 'secret' }, 'fanyi-api.baidu.com', { trans_result: [{ dst: '译文' }] }],
    ['ali', { accessKeyId: 'id', accessKeySecret: 'secret' }, 'mt.cn-hangzhou.aliyuncs.com', { Code: '200', Data: { Translated: '译文' } }],
    ['youdao', { appid: 'id', appkey: 'secret' }, 'openapi.youdao.com', { errorCode: '0', translation: ['译文'] }],
    ['deepl', { key: 'secret', apiType: 'Free' }, 'api-free.deepl.com', { translations: [{ text: '译文' }] }],
    ['deepl', { key: 'secret', apiType: 'Pro' }, 'api.deepl.com', { translations: [{ text: '译文' }] }],
    ['deepl', { apiType: 'deeplx', deeplxUrl: 'http://localhost/translate' }, 'localhost', { data: '译文' }],
    ['caiyun', { token: 'secret' }, 'api.interpreter.caiyunai.com', { target: '译文' }],
    ['xiaoniu', { xiaoniuApiKey: 'secret' }, 'api.niutrans.com', { tgt_text: '译文' }],
    ['tencent', { secretId: 'id', secretKey: 'secret' }, 'tmt.tencentcloudapi.com', { Response: { TargetText: '译文' } }],
    ['huoshan', { accessKeyId: 'id', secretAccessKey: 'secret' }, 'translate.volcengineapi.com', { TranslationList: [{ Translation: '译文' }] }],
    ['transmart', { token: 'secret', user: 'sample' }, 'transmart.qq.com', { header: { ret_code: 'succ' }, auto_translation: '译文' }],
  ]
  for (const [provider, keys, domain, response] of cases) {
    await t.test(domain, async context => {
      context.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url.hostname, domain)
        assert.ok(options.signal)
        return new Response(JSON.stringify(response))
      })
      const output = await translate({ provider, text: 'Hello', from: 'en', to: 'zh' }, { [provider]: keys })
      assert.equal(output.text, '译文')
    })
  }
  await assert.rejects(translate({ provider: 'baidu', text: 'a', from: 'en', to: 'zh' }, {}), /填写/)
})

test('图片类型校验和百度图片请求保留文字与贴合图', async t => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jqiwAAAAASUVORK5CYII='
  assert.equal(decodeImage(png).type, 'image/png')
  assert.throws(() => decodeImage('data:image/png;base64,eHl6'), /格式无效/)
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/api/trans/sdk/picture')
    assert.equal(options.body.get('image').type, 'image/png')
    return new Response(JSON.stringify({ error_code: '0', data: { sumDst: '样例', pasteImg: png.split(',')[1] } }))
  })
  assert.deepEqual(await translateImage({ data: png, from: 'auto', to: 'zh' }, { appid: 'fixture', token: 'sample' }),
    { text: '样例', image: png })
})


test('文本长度按服务的请求格式计算，截断时保留完整字符', () => {
  const deepL = getProviderLimit('deepl', { from: 'auto', to: 'ZH', apiType: 'Free' })
  assert.equal(deepL.measure('你好 &'), 'text=%E4%BD%A0%E5%A5%BD%20%26&source_lang=&target_lang=ZH'.length)
  assert.equal(getProviderLimit('deepl', { from: 'auto', to: 'ZH', apiType: 'deeplx' }), undefined)

  const google = getProviderLimit('google', { from: 'auto', to: 'zh' })
  assert.equal(truncateToLimit('a'.repeat(4999) + '😀', google), 'a'.repeat(4999))
})
