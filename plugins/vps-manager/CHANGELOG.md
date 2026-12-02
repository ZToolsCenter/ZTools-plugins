# Changelog

## 0.1.0 - 2026-12-01

### Added
- 新增 VPS 运维台与操作安全门禁：支持密码、SSH Key、本地 `~/.ssh` 自动扫描与 `~/.ssh/config` 导入，提供 1s 实时资源监控、systemd 代理服务启停与日志查看，以及针对所有修改服务器操作（部署、写入配置、服务控制、Shell 执行、远端控制器修改）的强制二次确认弹窗。
- 新增内置零依赖一键代理与智能无感切换：不依赖本机外部代理客户端与固定 `7890` 端口，支持 macOS / Windows / Linux 三端系统代理自动接管与退出清理；支持 SSH 隧道与原生高速协议（VLESS / Hysteria2 / SS）测速自动无感切换，并自动将服务端 `sing-box` / `Xray` / `MATCH,DIRECT` 配置适配为客户端安全分流。
- 新增一键代理部署中心：支持在 Debian / Ubuntu / CentOS / Alpine VPS 部署 `sing-box`（VLESS+Vision+Reality / Hysteria2）、`Xray-core`、`Mihomo`、`Hysteria2` 与 `Shadowsocks-rust`，部署后自动生成 Shadowrocket 分享链接、二维码与 Clash/Mihomo YAML 配置。
- 新增真实服务器分流分组与规则编排：按服务器现有真实 `proxy-groups` 与规则动态渲染分组卡片与筛选（无服务部署时回退标准模板），支持本地文件、VPS SFTP、订阅链接及非 YAML 原始 JSON 配置编辑。
- 新增多维度 IP 纯净度与分流检测：提供出口 IP / IPv4 / IPv6 双栈探测、归属地与 ASN 风险评估、Claude AI 与流媒体解锁矩阵、国内/海外双出口分流对比及 DNS / WebRTC 泄露自查。
- 新增内置 MCP Tools 与 Agent Skills 能力中心：暴露 12 个 `vps_*` 工具（所有写操作均强制 `confirm + confirmHost` 两步确认并自动脱敏凭据），内置 5 份可随时加载的运维与诊断 Skill 文档。
- 优化交互与多页面体验：全量支持一级 Tab 与子 Tab 状态保活、滚动位置记忆、切回静默刷新、丝滑入场动效及单入口按钮精简。
