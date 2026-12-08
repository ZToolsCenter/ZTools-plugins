// 子窗口(截图覆盖层/编辑器/贴图)页面地址的基址选择。
//
// 宿主 createBrowserWindow 只接受 file:// 地址(非 file 协议直接被拒)。正式版页面本身
// 就加载自 file://,相对解析即可;开发模式页面由 vite(http://127.0.0.1:5173)服务,
// 相对解析会得到 http:// 地址——窗口创建失败,截图/编辑页面退化进主窗口(尺寸被
// 主窗口限制)。开发模式下改用 preload 暴露的插件安装目录(dist)基址。
export function resolveChildWindowBase({ protocol, pageHref, pluginDirUrl } = {}) {
  if (protocol !== 'file:' && pluginDirUrl) return pluginDirUrl;
  return pageHref;
}
