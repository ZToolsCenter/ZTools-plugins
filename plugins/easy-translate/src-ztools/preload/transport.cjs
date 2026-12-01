'use strict'

const { randomUUID, createHash, createHmac } = require('node:crypto')
const https = require('node:https')

const digest = (algorithm, value) => createHash(algorithm).update(value).digest('hex')
const hmac = (key, value) => createHmac('sha256', key).update(value).digest()
const sha256 = value => digest('sha256', value)
const md5 = value => digest('md5', value)

function endpoint(value) {
  let url
  try { url = new URL(value) } catch { throw new Error('接口地址无效') }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请输入有效的 HTTP 或 HTTPS 接口地址')
  }
  return url
}

function checkStatus(status) {
  if (status === 401 || status === 403) throw new Error('鉴权失败，请检查服务配置')
  if (status === 429) throw new Error('请求频率受限，请稍后再试')
  if (status < 200 || status >= 300) throw new Error('服务返回 HTTP ' + status)
}

function requestViaHttps(url, { method, headers, signal }, body) {
  return new Promise((resolve, reject) => {
    const fail = error => reject(signal.aborted ? signal.reason : error)
    const req = https.request(url, { method, headers, signal }, async response => {
      try {
        checkStatus(response.statusCode)
        response.setEncoding('utf8')
        let data = ''
        for await (const chunk of response) data += chunk
        resolve(JSON.parse(data))
      } catch (error) {
        response.resume()
        fail(error)
      }
    })
    req.once('error', fail)
    req.end(body)
  })
}

async function request(url, { signal, method = 'POST', json, form, body, headers, useNodeHttps = false } = {}) {
  url = endpoint(url)
  const metadata = { ...headers }
  if (json !== undefined) {
    body = JSON.stringify(json)
    metadata['Content-Type'] = 'application/json'
  } else if (form) {
    body = new URLSearchParams(form).toString()
    metadata['Content-Type'] = 'application/x-www-form-urlencoded;charset=utf-8'
  }
  const timeout = AbortSignal.timeout(18000)
  const options = {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    method,
    headers: metadata,
  }
  if (useNodeHttps) return requestViaHttps(url, options, body)
  const response = await fetch(url, { ...options, body, redirect: 'error' })
  checkStatus(response.status)
  return response.json()
}

function signedTencent(body, credentials, time = new Date()) {
  const timestamp = Math.floor(time.valueOf() / 1000)
  const date = time.toISOString().slice(0, 10)
  const host = 'tmt.tencentcloudapi.com'
  const type = 'application/json; charset=utf-8'
  const headers = 'content-type;host'
  const canonical = ['POST', '/', '', 'content-type:' + type + '\nhost:' + host + '\n', headers, sha256(body)].join('\n')
  const scope = date + '/tmt/tc3_request'
  const key = hmac(hmac(hmac('TC3' + credentials.secretKey, date), 'tmt'), 'tc3_request')
  const signature = hmac(key, ['TC3-HMAC-SHA256', timestamp, scope, sha256(canonical)].join('\n')).toString('hex')
  return {
    'Content-Type': type, 'X-TC-Action': 'TextTranslate', 'X-TC-Version': '2018-03-21',
    'X-TC-Region': 'ap-guangzhou', 'X-TC-Timestamp': String(timestamp),
    Authorization: 'TC3-HMAC-SHA256 Credential=' + credentials.secretId + '/' + scope +
      ', SignedHeaders=' + headers + ', Signature=' + signature,
  }
}

function signedVolc(query, body, credentials, time = new Date()) {
  const date = time.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  const day = date.slice(0, 8)
  const region = 'cn-north-1'
  const type = 'application/json'
  const contentHash = sha256(body)
  const headers = 'content-type;host;x-content-sha256;x-date'
  const host = 'translate.volcengineapi.com'
  const canonicalHeaders = 'content-type:' + type + '\nhost:' + host + '\nx-content-sha256:' + contentHash + '\nx-date:' + date + '\n'
  const canonical = ['POST', '/', query, canonicalHeaders, headers, contentHash].join('\n')
  const scope = day + '/' + region + '/translate/request'
  const key = hmac(hmac(hmac(hmac(credentials.secretAccessKey, day), region), 'translate'), 'request')
  const signature = hmac(key, ['HMAC-SHA256', date, scope, sha256(canonical)].join('\n')).toString('hex')
  return {
    'Content-Type': type, 'X-Content-Sha256': contentHash, 'X-Date': date,
    Authorization: 'HMAC-SHA256 Credential=' + credentials.accessKeyId + '/' + scope +
      ', SignedHeaders=' + headers + ', Signature=' + signature,
  }
}

function signedAlibaba(body, credentials, time = new Date(), nonce = randomUUID()) {
  const date = time.toUTCString()
  const contentMd5 = createHash('md5').update(body).digest('base64')
  const type = 'application/json;charset=utf-8'
  const canonical = ['POST', 'application/json', contentMd5, type, date,
    'x-acs-signature-method:HMAC-SHA1', 'x-acs-signature-nonce:' + nonce,
    'x-acs-version:2019-01-02', '/api/translate/web/general'].join('\n')
  const signature = createHmac('sha1', credentials.accessKeySecret).update(canonical).digest('base64')
  return { Accept: 'application/json', 'Content-Type': type, 'Content-MD5': contentMd5,
    Date: date, 'x-acs-signature-method': 'HMAC-SHA1', 'x-acs-signature-nonce': nonce,
    'x-acs-version': '2019-01-02', Authorization: 'acs ' + credentials.accessKeyId + ':' + signature }
}

module.exports = { md5, sha256, endpoint, request, signedTencent, signedVolc, signedAlibaba }
