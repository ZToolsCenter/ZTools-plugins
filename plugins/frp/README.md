# FRP 隧道管理 · ZTools 插件

仅管理 **本机 frpc 客户端**，连接你已有的 frps 服务端，不安装或管理服务端。

## 功能

- 一隧道一卡片，右上角新建，支持 TCP / UDP / HTTP / HTTPS。
- 单击卡片的远端地址即可复制，Ctrl + 单击用默认浏览器打开网页。TCP / UDP 显示 `服务器地址:远程端口`；TCP 代理网页时可用浏览器打开（默认 HTTP，443 用 HTTPS），UDP 地址用于对应的客户端。
- 每条隧道独立 frpc 进程，启动、停止、编辑、删除、复制访问地址。
- 搜索、状态筛选、实时日志、连接错误反馈、深浅主题。
- 默认手动启动。需要登录 Windows 后恢复隧道时，开启 ZTools 的开机启动、在 ZTools 插件管理中开启本插件的自动启动，再到插件设置勾选需要恢复的隧道。每次插件重新加载都会恢复这些隧道；取消全部勾选即可关闭。
- 设置及新建/编辑隧道提供「测试连接」：检测 TCP 可达性并使用无代理的临时 frpc 验证登录认证，不占用隧道端口。测试当前表单，无需保存。
- 卡片的网络图标提供「检测隧道连通性」：检测本地 TCP 服务和远端 TCP 入口；HTTP/HTTPS 对每个具体域名发送 HEAD 请求（默认 80/443，HTTPS 验证证书）。自定义 vhost 端口需另行验证。
- 端口可达和 HTTP 响应不等于完整业务端到端成功；UDP 及通配域名会提示使用应用客户端/具体域名验证，不误报连通。

## 使用

1. Windows x64 已内置官方 frpc v0.72.0，无需另行安装；其他平台需自行准备 frpc。
2. 导入 `src-ztools/plugin.json` 到 ZTools，搜索 `frp` 或「隧道管理」。
3. 右上角「设置」填写默认 frps 地址、端口和 Token（可选）。客户端路径留空使用内置 frpc，也可指定与服务端版本匹配的本机客户端。
4. 新建隧道默认使用已设置的服务器，也可选择「新建 / 其他服务器」单独填写；然后填写本地服务地址。修改默认服务器不会更改已有隧道。
5. TCP / UDP 填写远程端口；HTTP / HTTPS 填写域名，访问端口必须与 frps vhost 端口一致。
6. 保存后手动启动。只有识别到 frpc 的 `start proxy success` 日志才标记运行中。

HTTP / HTTPS 需要你已有的 frps 开启相应 vhost 端口，并将域名解析到服务器。
HTTPS 是 FRP 的 HTTPS 虚拟主机转发，本地服务需自行提供 TLS；插件不签发证书。

## 安全及生命周期

### 导入已有 frpc.toml

设置中选择自定义 frpc 后，自动查找同目录的 `frpc.toml`；也可以点击「导入配置（TOML）」手动选择。预览服务器、隐藏的 Token、隧道及不支持字段的警告，确认后新增保存，不修改原文件、不覆盖现有隧道、不自动启动。重名隧道自动追加编号。可选择将导入服务器设为默认值。

首版仅支持 TOML 的 Token 认证及 TCP/UDP/HTTP/HTTPS 基础转发。TLS、OIDC、访问者、插件、负载均衡等高级字段不会完整迁移；高级字段会提示未导入，OIDC 认证拒绝导入。导入后由插件生成独立配置，**不是直接使用原文件启动**。

preload 的 TOML 解析依赖位于 `src-ztools/preload/node_modules`，交付插件时需一同包含；重新安装可运行 `npm ci --prefix src-ztools/preload`。

- Token 保存在插件数据库中，**不是加密存储**；运行时 TOML 临时文件包含 Token。
- 临时目录位于系统临时目录，使用随机目录和受限文件权限（POSIX 0700 / 0600）；Windows 实际保护取决于用户目录 ACL。
- 停止或进程退出后删除临时配置；插件常规隐藏不停止隧道，页面卸载/强制退出时尽力停止。
- 宿主进程被系统直接结束等情况不保证清理成功，应通过系统任务管理器检查遗留 frpc 进程。
- 日志有容量限制，按当前 Token 脱敏；登录自启依赖 ZTools 宿主。
- 不要在生产环境启用 Vite 调试服务；仅使用可信的本地 frpc 可执行文件。

## 开发与验证

```sh
npm install
npm run dev
npm test
npm run build
```

产物输出到 `src-ztools/dist`。浏览器提供只读界面预览，不保存配置、不模拟启动成功；完整交互和真实进程功能需在 ZTools 内运行。

默认 `plugin.json` 直接加载构建产物，不依赖 Vite 服务。首次导入前或修改源码后先执行 `npm run build`。
如需热更新开发，可临时在 `plugin.json` 添加 `"development": { "main": "http://localhost:5173" }`，并保持 `npm run dev` 正在运行；结束开发后移除此项并重新构建。
如果 ZTools 已缓存旧配置，请在插件管理中重新加载/重新导入插件。界面启动异常会显示错误提示，不应静默空白。

自动化测试使用假的 frpc 子进程覆盖配置校验、TOML、存储、日志脱敏、独立启停、失败退出；不代表与实际 frps 完成过端到端连接测试。

## 结构与参考

- `src/frp/`：类型、桥接、卡片和表单。
- `src/App.vue`、`src/main.css`：管理面板与主题。
- `src-ztools/preload/frpc.js`：可读 CommonJS 进程管理，不打包、不压缩。
- `src-ztools/bin/`：内置 Windows x64 frpc、上游许可证、版本与 SHA256 校验来源。
- [ZTools 插件 API](https://ztoolscenter.github.io/ZTools-doc/plugin-api.html)
- [ZTools preload 文档](https://ztoolscenter.github.io/ZTools-doc/preload-js.html)
