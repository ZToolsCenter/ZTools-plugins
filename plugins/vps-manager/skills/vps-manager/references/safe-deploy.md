# VPS 代理一键部署安全手册

## 支持协议与适用场景

| 协议 | 默认端口 | 特点 |
|---|---|---|
| `singbox-reality` | 443 | VLESS + Vision + Reality，抗主动探测，无需域名与证书 |
| `xray-reality` | 443 | Xray + VLESS Reality，生态兼容性高 |
| `hysteria2` | 8443 | 基于 QUIC 拥塞控制，适合跨海丢包高或高延迟链路 |
| `mihomo-node` | 8388 | Clash Meta/Mihomo 服务端 + 仅回环监听的外部控制器 |
| `ss-rust` | 8388 | Shadowsocks 2022 (`2022-blake3-aes-128-gcm` / `256-gcm`)，极低内存占用 |

## 两步部署流程

1. **生成预览（零副作用）**：
   - 先调用 `vps_discover_proxy({ server })` 确认服务器上是否已有运行中的代理服务。
   - 调用 `vps_deploy_proxy({ server, protocol, port, execute: false })` 生成配置摘要、`shadowrocketUri` 与 `clashMetaProxy`，核对端口与防火墙策略。
2. **确认部署**：
   - 如服务器上已有同名服务，必须特别提醒用户将被覆盖。
   - 用户确认目标 IP、协议、端口、防火墙设置后，调用 `vps_deploy_proxy({ server, protocol, port, execute: true, confirm: true, confirmHost })` 完成部署。
