export const providerCredentialFields = [
  {
    id: 'ali',
    label: '阿里翻译',
    fields: [
      {
        key: 'accessKeyId',
        label: 'AccessKey ID',
        placeholder: '请输入阿里云AccessKey ID',
      },
      {
        key: 'accessKeySecret',
        label: 'AccessKey Secret',
        placeholder: '请输入阿里云AccessKey Secret',
        secret: true,
      },
    ],
  },
  {
    id: 'baidu',
    label: '百度翻译',
    fields: [
      {
        key: 'appid',
        label: 'APP ID',
        placeholder: '请输入百度翻译的APP ID',
      },
      {
        key: 'token',
        label: '密钥',
        placeholder: '请输入百度翻译的密钥',
        secret: true,
      },
    ],
  },
  {
    id: 'huoshan',
    label: '火山翻译',
    fields: [
      {
        key: 'huoshanAccessKeyId',
        label: 'AccessKeyID',
        placeholder: '请输入火山翻译AccessKeyID',
      },
      {
        key: 'huoshanSecretAccessKey',
        label: 'SecretAccessKey',
        placeholder: '请输入火山翻译SecretAccessKey',
        secret: true,
      },
    ],
  },
  {
    id: 'tencent',
    label: '腾讯云翻译',
    fields: [
      {
        key: 'secretId',
        label: 'Secret Id',
        placeholder: '请输入腾讯翻译Secret Id',
      },
      {
        key: 'secretKey',
        label: 'Secret Key',
        placeholder: '请输入腾讯翻译Secret Key',
        secret: true,
      },
    ],
  },
  {
    id: 'transmart',
    label: '腾讯交互',
    fields: [
      {
        key: 'transmartName',
        label: '用户名',
        placeholder: '请输入腾讯交互-账号信息-用户名',
        inputLabel: 'Token',
      },
      {
        key: 'transmartToken',
        label: 'Token',
        placeholder: '请输入腾讯交互的Token',
        secret: true,
      },
    ],
  },
  {
    id: 'xiaoniu',
    label: '小牛翻译',
    fields: [
      {
        key: 'xiaoniuApiKey',
        label: 'API-KEY',
        placeholder: '请输入小牛翻译API-KEY',
        secret: true,
      },
    ],
  },
  {
    id: 'youdao',
    label: '有道翻译',
    fields: [
      {
        key: 'youdaoId',
        label: '应用ID',
        placeholder: '请输入有道智云应用ID',
      },
      {
        key: 'youdaoSecret',
        label: '应用密钥',
        placeholder: '请输入有道智云应用密钥',
        secret: true,
      },
    ],
  },
  {
    id: 'deepl',
    label: 'DeepL',
  },
  {
    id: 'caiyun',
    label: '彩云小译',
    fields: [
      {
        key: 'caiyunToken',
        label: '令牌',
        placeholder: '请输入彩云小译令牌',
        secret: true,
      },
    ],
  },
]
