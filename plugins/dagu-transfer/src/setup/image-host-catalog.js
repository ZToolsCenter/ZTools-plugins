// 内置的热门图床目录：选择后仅做表单预填，不参与任何上传/解析逻辑——这些值只是「当时验证过的
// 初始默认」，图床网站改了形态时用户在高级选项里自己改（通用配置不受影响）。
// 字段：name 名称（预填可改）、api 上传接口、fileNameField 文件参数名、responsePath 返回里地址的
// 位置、urlPrefix 相对地址前缀、needsToken 是否需要 Token（提醒用，不阻断保存）、note 一句说明、
// verified 实测验证的年月。免 Token 的排前面。customHeaders 目前各站都不需要，留空。
// 收录标准：本机直连实测可用（含到认证层）。实测网络不可达的站点不进目录——
// 「点开就能用」的承诺优先于条目数量（telegra.ph 在国内直连超时，手配说明在 README）。

export const IMAGE_HOST_CATALOG = Object.freeze([
  {
    id: 'imgloc',
    name: 'ImgLoc',
    api: 'https://imgloc.com/upload.php',
    fileNameField: 'image',
    responsePath: '',
    urlPrefix: '',
    needsToken: false,
    note: '匿名上传，无需注册',
    verified: '2026-12'
  },
  {
    id: 'imgbb',
    name: 'ImgBB',
    api: 'https://api.imgbb.com/1/upload?key=',
    fileNameField: 'image',
    responsePath: '',
    urlPrefix: '',
    needsToken: true,
    note: '在 imgbb.com 的 API 页面拿 key，填到 API 地址「?key=」的后面',
    verified: '2026-12'
  },
  {
    id: 'smms',
    name: 'SM.MS (s.ee)',
    api: 'https://s.ee/api/v1/file/upload',
    fileNameField: '',
    responsePath: '',
    urlPrefix: '',
    needsToken: true,
    note: '在 sm.ms 或 s.ee 的设置页生成 Token，粘进 Token 框',
    verified: '2026-12'
  },
  {
    id: 'freeimage',
    name: 'FreeImage',
    api: 'https://freeimage.host/api/1/upload?key=',
    fileNameField: 'image',
    responsePath: '',
    urlPrefix: '',
    needsToken: true,
    note: '在 freeimage.host 注册后拿免费 key，填到 API 地址「?key=」的后面',
    verified: '2026-12'
  }
]);
