---
name: vps-manager
description: "通过 ZTools vps-manager 插件的内置 MCP Tools 安全管理 VPS 服务器、SSH 运维、sing-box / Xray / Mihomo / Hysteria2 / SS-2022 部署、Clash 分流规则同步及 IP 纯净度/Claude 解锁诊断。所有修改远端服务器的写操作均强制两步二次确认（confirm + confirmHost）。"
---

# VPS 代理与运维管家（内置 Skill）

当你调用 `vps-manager` 插件通过 ZTools HTTP MCP 暴露的工具（在外部 MCP 客户端中通常带插件前缀，例如 `vps_manager_vps_list_servers`）执行服务器巡检、代理调度、分流编排或 IP 检测时，**必须遵守以下流程与安全边界**。

## 1. 强制安全规范：任何修改服务器操作必须两步二次确认

1. **禁止跳过预览直接写**：调用任何可能变更远端服务器状态的工具前，第一次调用**不得**传 `confirm: true`，或先调用对应的只读/预览参数。
2. **向用户清晰展示变更摘要**：从工具返回结果中提取并告知用户：
   - 目标服务器名称、SSH 主机/IP（`target`）与配置文件路径或服务名
   - 将执行的具体动作、Shell 命令或规则 Diff
   - 影响范围（是否会重启/中断当前代理连接、是否放行防火墙端口、是否覆盖已有代理配置）
3. **仅在用户明确同意后二次执行**：收到用户明确确认后，再携带 `confirm: true` 与精确匹配的 `confirmHost` 重新调用。如果插件内部状态与用户意图不一致，必须先通过只读工具重新核对。

## 2. 工具清单与权限分级

| 工具名 | 权限级别 | 用途 | 二次确认要求 |
|---|---|---|---|
| `vps_list_servers` | 只读 | 列出已保存的 VPS（敏感凭据自动脱敏）、活跃 SSH 隧道及可选本机 `~/.ssh/config` 主机 | 无需 |
| `vps_get_metrics` | 只读 | 采集目标 VPS 的 CPU、内存、磁盘、网速、BBR、监听端口及 systemd 代理服务状态 | 无需 |
| `vps_discover_proxy` | 只读 | 扫描服务器已有代理内核、配置文件路径、端口、节点数与前 50 条规则摘要 | 无需 |
| `clash_get_status` | 只读 | 查询本地或 SSH 隧道/远端 Clash 控制器版本、运行模式、策略组与当前选中节点 | 无需 |
| `clash_test_delay` | 只读 | 对单个代理节点或整个策略组批量测速并返回排序结果 | 无需 |
| `ip_check` | 只读 | 运行本机代理 / 本机直连 / VPS 出口实测 / 指定 IP 查验（Claude 风险评分、流媒体解锁、分流、DNS 泄露） | 无需 |
| `vps_load_skill` | 只读 | 读取本插件内置 `SKILL.md` 及场景参考文档（`vps-ops` / `proxy-routing` / `safe-deploy` / `ip-diagnostics`） | 无需 |
| `vps_manage_service` | 混合 | `status` / `logs` 为只读；`start` / `stop` / `restart` 修改远端服务状态 | 启停/重启强制 `confirm + confirmHost` |
| `vps_deploy_proxy` | 写操作 | 生成部署脚本、服务端配置、Shadowrocket URI 与 Clash YAML，并在确认后 SSH 一键部署 | `execute: true` 时强制 `confirm + confirmHost` |
| `vps_exec_command` | 写操作 | 在指定 VPS 上通过 SSH 执行运维 Shell 命令 | 始终强制 `confirm + confirmHost` |
| `clash_switch_proxy` | 混合 | 切换运行模式（`rule`/`direct`/`global`）、策略组选节点或重载配置；本地回环可直接执行 | 远端或隧道端点强制 `confirm + confirmHost` |
| `vps_sync_rules` | 混合 | `preview` 为只读；`add_rule` / `remove_rule` / `push_yaml` 修改远端配置并自动 `.bak` 备份后重载 | 写入远端强制 `confirm + confirmHost` |

## 3. 按场景加载参考文档

在执行具体复杂任务前，可调用 `vps_load_skill` 加载对应的详细手册：

- **日常运维与服务排障**：`vps_load_skill({ skill: "vps-ops" })` → [references/vps-ops.md](references/vps-ops.md)
- **Clash 切换节点、测速与分流同步**：`vps_load_skill({ skill: "proxy-routing" })` → [references/proxy-routing.md](references/proxy-routing.md)
- **安全部署 sing-box / Xray / Hysteria2 / Mihomo / SS-2022**：`vps_load_skill({ skill: "safe-deploy" })` → [references/safe-deploy.md](references/safe-deploy.md)
- **IP 纯净度、Claude AI 风险评估、流媒体解锁与防泄露诊断**：`vps_load_skill({ skill: "ip-diagnostics" })` → [references/ip-diagnostics.md](references/ip-diagnostics.md)
