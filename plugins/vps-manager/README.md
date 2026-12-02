# VPS 代理与运维管家 (`vps-manager`)

面向开发者与运维人员的 ZTools 跨平台（macOS / Windows / Linux）VPS 管理与代理编排插件，集成了 **SSH 服务器运维**、**零依赖内置一键代理与智能通道切换**、**一键部署代理服务端 & Shadowrocket/Clash 导出**、**真实服务器分流编排**、**多维度 IP 纯净度检测** 以及 **内置 MCP Tools & Agent Skills**。

## 核心功能

1. **VPS 运维台与强制二次确认**
   - 多服务器档案管理（支持密码、私钥文本或本地 `~/.ssh` 私钥自动扫描，以及 `~/.ssh/config` 主机导入与一键 SSH 端口转发隧道）。
   - 实时系统监控：OS / 内核、运行时长、CPU 核心与使用率、内存 / Swap、磁盘、网卡实时 RX/TX 速率、监听端口与常见代理服务状态。
   - `systemd` 服务管理：一键启停/重启 `sing-box`、`xray`、`mihomo`、`hysteria-server`、`shadowsocks-rust` 并查看 `journalctl` 最近日志。
   - **安全门禁**：所有修改远端服务器配置、文件、服务状态或执行命令行操作前均强制弹出二次确认对话框。

2. **内置零依赖一键代理 & 智能无感切换**
   - 不依赖本机额外运行 `7890` 客户端，开启即自动分配空闲本地端口提供 HTTP / HTTPS / SOCKS5 混合代理，并自动接管 macOS / Windows / Linux 系统代理（关闭或退出插件自动还原）。
   - 支持 **纯 SSH 通道**、**原生高速协议（VLESS / Hysteria2 / SS）** 及 **智能切换**（SSH 高延迟或连续受阻时自动无感切换至原生协议）。
   - 自动将服务端 `sing-box` / `Xray` / `MATCH,DIRECT` 规则适配为客户端分流（「国内与局域网直连、海外走 VPS」），防止海外流量漏回本地网关。

3. **一键部署代理服务端 + Shadowrocket / Clash 导出**
   - 支持一键在 Debian / Ubuntu / CentOS / Alpine VPS 上安装配置 `sing-box`、`Xray-core`、`Mihomo (Clash Meta)`、`Hysteria 2` 与 `Shadowsocks-rust`。
   - 自动生成 UUID、Reality x25519 密钥对与随机密码，支持部署前脚本与服务端配置预览。
   - 部署后立即生成 **Shadowrocket 分享链接与二维码** 与 **Clash / Mihomo YAML 配置**，并自动绑定原生高速节点。

4. **真实服务器分流分组与规则编排 + Clash 控制**
   - 自动同步并按服务器真实 `proxy-groups` 与规则动态构建分组开关（服务器未部署代理时才回退预设模板），支持可视化规则增删改查、批量策略切换与原始 JSON 源码编辑。
   - 外部 Clash 控制器模式支持直连或经 SSH 隧道连接 REST API，控制运行模式、策略组节点切换、并发测速、活跃连接与实时规则。

5. **多维度 IP 纯净度与分流检测**
   - 支持「本机代理」「本机直连」「VPS 出口实测」「查指定 IP」四模式独立结果保留。
   - 检查真实出口 IPv4 / IPv6、ASN 机房/住宅归属、Claude AI 信任评分、ChatGPT / Gemini / Netflix / YouTube 等解锁状态、国内直连与代理分流对比，以及 DNS / WebRTC 泄露自查。

6. **内置 MCP Tools & Agent Skills**
   - 内置 12 个 `vps_*` MCP 工具，外部 Agent 调用远端修改类工具时强制经过 `confirm + confirmHost` 二次确认与凭据脱敏保护；插件内附 5 份系统化 Agent Skill 文档。

## 开发与构建

```bash
# 安装前端开发依赖与 preload 运行时依赖
npm install
npm run ensure:preload

# 开发模式
npm run dev

# 类型检查与完整测试（Preload + Unit）
npm run typecheck
npm test

# 构建并校验 dist/ 发布产物（含 5MB 体积门禁）
npm run build
```
