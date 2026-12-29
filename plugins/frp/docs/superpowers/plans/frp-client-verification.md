# 实施与验证记录

## 已完成

- 仅调用本机 frpc，连接现有 frps，不管理服务端。
- 卡片式面板、右上角新建、设置、编辑、删除、筛选、搜索、日志、复制地址。
- TCP / UDP / HTTP / HTTPS TOML 配置，独立进程与真实日志就绪判定。
- ZTools dbStorage 存储、损坏数据防覆盖、Token 脱敏、临时配置删除。
- 重试进程仍可停止、禁止活跃进程配置变更、Vue Proxy 保存兼容。
- 插件入口与 README 已更新，构建产物在 src-ztools/dist。

## 自动化验证

- `npm test`：6 项通过，覆盖校验、TOML、持久化、独立进程、日志边界、重试状态与停止。
- `npm run build`：Vue 类型检查及 Vite 生产构建通过，无构建警告。

## 尚待实际环境验证

当前环境没有用户的 frpc / frps 或可用的 GUI 浏览器测试工具。
尚未进行 ZTools 内手动操作、实际跨网连接、截图视觉验证。
请导入插件后选择 frpc，创建一条指向已有 frps 的隧道，确认日志中的
`start proxy success`，再从外部访问服务，最后检查停止及临时文件清理。
