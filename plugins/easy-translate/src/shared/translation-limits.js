import qs from 'qs'

const characterLimits = {
  google: 5000,
  ali: 5000,
  huoshan: 5000,
  xiaoniu: 5000,
  youdao: 5000,
  tencent: 6000,
  transmart: 6000,
}

const baiduByteLimit = 18000
const deepLByteLimit = 131072
const encoder = new TextEncoder()

export function getProviderLimit(provider, { from, to, apiType }) {
  const maxCharacters = characterLimits[provider]
  if (maxCharacters) {
    return { max: maxCharacters, unit: '字符', measure: (text) => text.length }
  }
  if (provider === 'baidu') {
    return { max: baiduByteLimit, unit: '字节', measure: (text) => encoder.encode(text).length }
  }
  if (provider === 'deepl' && apiType !== 'deeplx') {
    return {
      max: deepLByteLimit,
      unit: '字节',
      measure: (text) =>
        qs.stringify({
          text,
          source_lang: from === 'auto' ? '' : from,
          target_lang: to,
        }).length,
    }
  }
}

function sliceCompleteCharacters(text, end) {
  const lastCodeUnit = text.charCodeAt(end - 1)
  const splitsSurrogatePair = lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff
  return text.slice(0, splitsSurrogatePair ? end - 1 : end)
}

export function truncateToLimit(text, limit) {
  if (!limit || limit.measure(text) <= limit.max) return text
  if (limit.unit === '字符') return sliceCompleteCharacters(text, limit.max)

  let lower = 0
  let upper = text.length
  while (lower < upper) {
    const offset = Math.ceil((lower + upper) / 2)
    if (limit.measure(text.slice(0, offset)) <= limit.max) lower = offset
    else upper = offset - 1
  }
  return sliceCompleteCharacters(text, lower)
}

export function getLimitHelp(provider) {
  if (characterLimits[provider]) return `单次最多翻译 ${characterLimits[provider]} 个字符。`
  if (provider === 'baidu') {
    return `单次原文最多 ${baiduByteLimit} 字节。常用汉字通常占 3 字节，英文字母占 1 字节，约可输入 6000 个汉字或 18000 个英文字母。中英文混合按实际 UTF-8 字节数计算，输入框右下角显示已用字节数。`
  }
  if (provider === 'deepl') {
    return `官方 Free / Pro 接口单次请求最多 128 KiB（${deepLByteLimit} 字节）。输入框右下角显示编码后的请求体大小，包含文本和语言参数，因此可输入的字符数随内容变化。`
  }
  return ''
}
