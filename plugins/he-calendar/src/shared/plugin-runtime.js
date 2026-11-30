/** 获取插件宿主 API；普通浏览器返回 null。 */
export function getPluginApi() {
  if (typeof window === 'undefined') return null
  return window.utools ?? window.ztools ?? null
}
