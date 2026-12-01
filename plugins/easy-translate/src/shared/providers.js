export const providers = [
  {
    label: `谷歌翻译`,
    value: `google`,
    sortOrder: 0,
  },
  {
    label: `阿里翻译`,
    value: `ali`,
    sortOrder: 10,
  },
  {
    label: `百度翻译`,
    value: `baidu`,
    sortOrder: 10,
  },
  {
    label: `火山翻译`,
    value: `huoshan`,
    sortOrder: 10,
  },
  {
    label: `腾讯翻译`,
    value: `tencent`,
    sortOrder: 10,
  },
  {
    label: `腾讯交互`,
    value: `transmart`,
    sortOrder: 10,
  },
  {
    label: `小牛翻译`,
    value: `xiaoniu`,
    sortOrder: 10,
  },
  {
    label: `有道翻译`,
    value: `youdao`,
    sortOrder: 10,
  },
  {
    label: `DeepL`,
    value: `deepl`,
    sortOrder: 10,
  },
  {
    label: `彩云小译`,
    value: `caiyun`,
    sortOrder: 20,
  },
].sort((first, second) => first.sortOrder - second.sortOrder || first.label.localeCompare(second.label))

export const providerLabels = new Map(providers.map((provider) => [provider.value, provider]))
