'use strict'

const { randomUUID } = require('node:crypto')
const { languages, providers, wireLanguages } = require('./catalog.json')
const { md5, sha256, endpoint, request, signedTencent, signedVolc, signedAlibaba } = require('./transport.cjs')

const specs = new Map(providers.map(provider => [provider.id, provider]))
const googleRelayQuery = `query Translate($source: String!, $target: String!, $query: String!) {
  translation(source: $source, target: $target, query: $query) {
    source { detected { code } }
    target { text }
  }
}`

const googleRelayLanguage = code => code === 'zh-TW' ? 'zh_HANT' : code

function result(text, from) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('服务没有返回有效译文')
  return { text, from }
}

function providerFailure(code) {
  if (['54003', '411', '10001', 'FlowLimitExceeded'].includes(String(code)) ||
      String(code).startsWith('RequestLimitExceeded')) throw new Error('服务限流，请稍后再试')
  if (['52003', '54001', '108', '202', '13001', '13002'].includes(String(code)) ||
      /auth|credential|invalidkey|signature/i.test(String(code))) throw new Error('服务鉴权失败，请检查账号和密钥')
  const safeCode = String(code ?? '').match(/^[\w.-]{1,48}$/)?.[0]
  throw new Error('翻译服务返回错误' + (safeCode ? '（' + safeCode + '）' : ''))
}

function language(provider, code, config) {
  if (provider === 'deepl' && config.apiType === 'deeplx' && code === 'auto') return 'auto'
  return wireLanguages[code]?.[provider] || code
}

function detected(provider, value) {
  if (!value || typeof value !== 'string') return undefined
  const valueLower = value.toLowerCase()
  return Object.keys(wireLanguages).find(key => wireLanguages[key][provider]?.toLowerCase() === valueLower)
    ?? Object.keys(languages).find(key => key === valueLower)
}

function hasCredentials(id, config) {
  if (id === 'google') return true
  if (id === 'deepl') return Boolean(config.apiType === 'deeplx' ? config.deeplxUrl : config.key)
  return Boolean(specs.get(id)?.fields.every(({ name }) => config[name]))
}

const adapters = {
  async google({ text, source, target, config, signal }) {
    if (config.apiKey) {
      const data = await request('https://translation.googleapis.com/language/translate/v2', {
        json: { q: text, target, format: 'text', ...(source === 'auto' ? {} : { source }) },
        headers: { 'X-Goog-Api-Key': config.apiKey }, signal,
      })
      const entry = data?.data?.translations?.[0]
      return result(entry?.translatedText, detected('google', entry?.detectedSourceLanguage))
    }
    // Chromium fetch drops the User-Agent required by the original relay.
    const data = await request('https://ef-google-cf.eeff.fun/api/graphql', {
      json: {
        query: googleRelayQuery,
        variables: { source: googleRelayLanguage(source), target: googleRelayLanguage(target), query: text },
      },
      headers: { 'User-Agent': 'uTools' },
      useNodeHttps: true,
      signal,
    })
    if (data?.errors?.length) throw new Error('谷歌翻译中转返回错误')
    const entry = data?.data?.translation
    const sourceCode = entry?.source?.detected?.code
    const [tag, ...variants] = typeof sourceCode === 'string'
      ? sourceCode.trim().toLowerCase().split(/[-_]/)
      : []
    const from = tag === 'zh' && variants.some(variant => ['hant', 'tw', 'hk', 'mo'].includes(variant))
      ? 'cht'
      : detected('google', tag)
    return result(entry?.target?.text, from)
  },
  async baidu({ text, source, target, config, signal }) {
    const salt = randomUUID()
    const form = { q: text, from: source, to: target, appid: config.appid, salt,
      sign: md5(config.appid + text + salt + config.token) }
    const data = await request('https://fanyi-api.baidu.com/api/trans/vip/translate', { form, signal })
    if (data.error_code && Number(data.error_code)) providerFailure(data.error_code)
    return result(data.trans_result?.map(entry => entry.dst).join('\n'), detected('baidu', data.from))
  },
  async ali({ text, source, target, config, signal }) {
    const body = JSON.stringify({ Action: 'TranslateGeneral', SourceText: encodeURIComponent(text),
      SourceLanguage: source, TargetLanguage: target, FormatType: 'text', Scene: 'general' })
    const data = await request('https://mt.cn-hangzhou.aliyuncs.com/api/translate/web/general',
      { body, headers: signedAlibaba(body, config), signal })
    if (Number(data.Code) !== 200) providerFailure(data.Code)
    return result(data.Data?.Translated, detected('ali', data.Data?.DetectedLanguage))
  },
  async youdao({ text, source, target, config, signal }) {
    const salt = randomUUID()
    const curtime = Math.floor(Date.now() / 1000)
    const summary = text.length > 20 ? text.slice(0, 10) + text.length + text.slice(-10) : text
    const sign = sha256(config.appid + summary + salt + curtime + config.appkey)
    const data = await request('https://openapi.youdao.com/api', {
      form: { q: text, from: source, to: target, appKey: config.appid, salt, sign, signType: 'v3', curtime }, signal,
    })
    if (String(data.errorCode) !== '0') providerFailure(data.errorCode)
    return result(data.translation?.join('\n'), detected('youdao', data.l?.split('2')[0]))
  },
  async deepl({ text, source, target, config, signal }) {
    if (config.apiType === 'deeplx') {
      const data = await request(endpoint(config.deeplxUrl), {
        json: { text, source_lang: source === 'auto' ? '' : source, target_lang: target },
        headers: config.deeplxToken ? { Authorization: 'Bearer ' + config.deeplxToken } : {}, signal,
      })
      return result(data.data ?? data.translations?.[0]?.text)
    }
    const url = config.apiType === 'Pro' ? 'https://api.deepl.com/v2/translate' : 'https://api-free.deepl.com/v2/translate'
    const form = { text, target_lang: target, ...(source === 'auto' ? {} : { source_lang: source }) }
    const data = await request(url, { form, headers: { Authorization: 'DeepL-Auth-Key ' + config.key }, signal })
    const entry = data.translations?.[0]
    return result(entry?.text, detected('deepl', entry?.detected_source_language))
  },
  async caiyun({ text, source, target, config, signal }) {
    const data = await request('https://api.interpreter.caiyunai.com/v1/translator', {
      json: { source: text, trans_type: source + '2' + target, request_id: randomUUID(), detect: source === 'auto' },
      headers: { 'X-Authorization': 'token ' + config.token }, signal,
    })
    return result(Array.isArray(data.target) ? data.target.join('\n') : data.target)
  },
  async xiaoniu({ text, source, target, config, signal }) {
    const data = await request('https://api.niutrans.com/NiuTransServer/translation', {
      json: { src_text: text, from: source, to: target, apikey: config.xiaoniuApiKey }, signal,
    })
    if (data.error_code && Number(data.error_code)) providerFailure(data.error_code)
    return result(data.tgt_text, detected('xiaoniu', data.from))
  },
  async tencent({ text, source, target, config, signal }) {
    const body = JSON.stringify({ SourceText: text, Source: source, Target: target, ProjectId: 0 })
    const data = await request('https://tmt.tencentcloudapi.com',
      { body, headers: signedTencent(body, config), signal })
    if (data.Response?.Error) providerFailure(data.Response.Error.Code)
    return result(data.Response?.TargetText, detected('tencent', data.Response?.Source))
  },
  async huoshan({ text, source, target, config, signal }) {
    const query = 'Action=TranslateText&Version=2020-06-01'
    const body = JSON.stringify({ TextList: [text], TargetLanguage: target,
      ...(source === 'auto' ? {} : { SourceLanguage: source }) })
    const data = await request('https://translate.volcengineapi.com/?' + query,
      { body, headers: signedVolc(query, body, config), signal })
    const error = (data.ResponseMetadata || data.ResponseMetaData)?.Error
    if (error) providerFailure(error.Code)
    const entry = data.TranslationList?.[0]
    return result(entry?.Translation, detected('huoshan', entry?.DetectedSourceLanguage))
  },
  async transmart({ text, source, target, config, signal }) {
    const endpoint = 'https://transmart.qq.com/api/imt'
    const account = { token: config.token, user: config.user }
    if (source === 'auto') {
      const data = await request(endpoint, { json: { header: { ...account, fn: 'text_analysis' }, text, type: 'plain' }, signal })
      source = data.language
      if (!source || !detected('transmart', source)) throw new Error('腾讯交互无法识别源语言，请手动选择')
    }
    if (source === target) return result(text, detected('transmart', source))
    const data = await request(endpoint, {
      json: { header: { ...account, fn: 'auto_translation_block' }, type: 'plain', model_category: 'normal',
        source: { lang: source, text_block: text }, target: { lang: target } }, signal,
    })
    if (data.header?.ret_code !== 'succ') providerFailure(data.header?.ret_code)
    return result(data.auto_translation, detected('transmart', source))
  },
}

function validateDirection(spec, from, to) {
  const valid = code => Object.hasOwn(languages, code) &&
    (code === 'auto' || (!spec.exclude?.includes(code) && (!spec.only || spec.only.includes(code))))
  if (!valid(from) || !valid(to) || to === 'auto') throw new Error('当前服务不支持这个语种')
  if (from === to) throw new Error('原文和译文语种相同')
}

async function translate(input, config, signal) {
  const { provider, text, from, to } = input ?? {}
  const spec = specs.get(provider)
  if (!spec) throw new Error('请选择有效的翻译服务')
  if (typeof text !== 'string' || !text.trim()) throw new Error('请输入要翻译的内容')
  const credentials = config[provider] ?? {}
  if (!hasCredentials(provider, credentials)) throw new Error('请先在设置中填写' + spec.label + '的接入信息')
  validateDirection(spec, from, to)
  const source = language(provider, from, credentials), target = language(provider, to, credentials)
  const size = spec.unit === 'bytes' ? Buffer.byteLength(text)
    : spec.unit === 'requestBytes' ? Buffer.byteLength(new URLSearchParams({
      text, source_lang: source === 'auto' ? '' : source, target_lang: target,
    }).toString()) : text.length
  if (size > spec.limit) throw new Error('原文超过服务的单次请求限制')
  return adapters[provider]({ text: text.trim(), source, target, config: credentials, signal })
}

module.exports = { translate, hasCredentials }
