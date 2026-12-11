'use strict'

/**
 * 校验开发者接口的 HTTP(S) Server 地址，不补全或转换协议。
 * @param {unknown} rawValue 带 http 或 https 协议的地址。
 * @returns {URL} 可直接供 HTTP 客户端使用的 Server 地址。
 * @throws {Error} 地址协议、凭据、路径或其他部分不合法时拒绝配置。
 */
function resolveDeveloperServerOrigin(rawValue) {
  const value =
    typeof rawValue === 'string' && rawValue.trim() ? rawValue.trim() : 'https://z.zosen.link'
  const parsed = new URL(value)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('ZTOOLS_OFFICIAL_SYNC_SERVER_URL 必须使用 http:// 或 https://')
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== '/'
  ) {
    throw new Error('ZTOOLS_OFFICIAL_SYNC_SERVER_URL 不能包含凭据、子路径、查询参数或锚点')
  }
  return parsed
}

module.exports = { resolveDeveloperServerOrigin }
