export const providers = [
  {
    id: 'qq',
    title: '腾讯翻译',
    url: 'https://fanyi.qq.com/',
    selectors: ['textarea', '[contenteditable="true"]'],
    sendSpace: true,
  },
  {
    id: 'youdao',
    title: '有道翻译',
    url: 'https://fanyi.youdao.com/index.html#/TextTranslate',
    selectors: ['#js_fanyi_input', '.text-input textarea', 'textarea', '[contenteditable="true"]'],
    scrollContainer: '.web-frame-content-scroll-container',
  },
  {
    id: 'sogou',
    title: '搜狗翻译',
    url: 'https://fanyi.sogou.com/text',
    selectors: ['textarea', '[contenteditable="true"]'],
  },
  {
    id: 'baidu',
    title: '百度翻译',
    url: 'https://fanyi.baidu.com/mtpe-individual/transText#/',
    selectors: ['[data-slate-editor="true"][contenteditable="true"]'],
  },
  {
    id: 'deepl',
    title: 'DeepL 翻译',
    url: 'https://www.deepl.com/zh/translator',
    selectors: ['[data-testid="translator-source-input"]', 'd-textarea', 'textarea'],
  },
  {
    id: 'bing',
    title: '微软翻译',
    url: 'https://cn.bing.com/translator',
    hosts: ['cn.bing.com', 'www.bing.com', 'bing.com'],
    selectors: ['#tta_input_ta', 'textarea'],
  },
  {
    id: 'caiyunapp',
    title: '彩云小译',
    url: 'https://fanyi.caiyunapp.com/#/',
    selectors: ['textarea', '[contenteditable="true"]'],
  },
  {
    id: 'cnki',
    title: 'CNKI 学术翻译',
    url: 'https://dict.cnki.net/index/',
    selectors: ['textarea', '[contenteditable="true"]'],
  },
  {
    id: 'google',
    title: 'Google 翻译',
    url: 'https://translate.google.com/',
    selectors: ['textarea', '[contenteditable="true"]'],
  },
]

export const providerById = new Map(providers.map(provider => [provider.id, provider]))

export function enabledProviders(stored) {
  if (typeof stored === 'string') {
    try { stored = JSON.parse(stored) } catch { stored = null }
  }
  const ids = Array.isArray(stored)
    ? [...new Set(stored.filter(id => providerById.has(id)))]
    : []
  return ids.length ? ids : providers.slice(0, 3).map(provider => provider.id)
}

export function isProviderPage(provider, value) {
  try {
    const url = new URL(value)
    const allowedHosts = provider.hosts ?? [new URL(provider.url).hostname]
    return url.protocol === 'https:' && !url.username && !url.password && allowedHosts.includes(url.hostname)
  } catch {
    return false
  }
}
