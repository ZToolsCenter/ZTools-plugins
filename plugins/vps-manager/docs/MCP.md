# VPS 代理与运维管家 — 内置 MCP Tools & Skills 使用说明

本插件原生内置 **ZTools HTTP MCP Tools** 与 **Agent Skill（`skills/vps-manager/`）**，支持在 ZTools AI / 外部编码 Agent（Claude Code、Codex、Cursor、Antigravity 等）中直接调用服务器运维、代理调控、分流编排与 IP 诊断能力。

## 启用方法（ZTools 3.0+）

1. 在 ZTools 中安装或加载本插件（开发加载根目录 `plugin.json`，打包加载 `dist/plugin.json`）。
2. 打开 **ZTools 设置 → MCP 服务** 并启用内置 HTTP MCP Server，复制服务地址（endpoint）与 API Key（使用 `Authorization: Bearer <KEY>`）。
3. 外部 MCP 客户端执行 `tools/list` 后即可看到以插件为前缀的 12 个工具（例如 `vps_manager_vps_list_servers`）。
4. 插件右上角点击 **`MCP / Skills`** 按钮可随时查看全部工具状态、权限级别与内置 Skill 文档内容。

## 内置工具列表

### 只读 / 诊断类工具
- `vps_list_servers`：列出已保存 VPS（密码/私钥全脱敏）、SSH 隧道与本机 `~/.ssh/config` 主机。
- `vps_get_metrics`：采集 VPS CPU、内存、磁盘、网速、BBR、端口与代理 systemd 服务状态。
- `vps_discover_proxy`：扫描服务器上已有代理内核、配置文件路径、端口及分流规则摘要。
- `clash_get_status`：查看 Clash / Mihomo 控制器运行模式、端口、策略组与当前节点。
- `clash_test_delay`：对指定代理或策略组并发测速。
- `ip_check`：执行多维度 IP 纯净度、Claude AI 信任评分、流媒体解锁、网站真实分流与 DNS 泄露检测。
- `vps_load_skill`：读取插件内置 `SKILL.md` 及场景操作指南。

### 修改类工具（强制两步二次确认）
- `vps_manage_service`：`start` / `stop` / `restart` 必须传 `confirm: true` 且 `confirmHost` 等于目标 VPS 主机地址，否则仅返回确认预览。
- `vps_deploy_proxy`：`execute: false` 仅生成预览；`execute: true` 必须同时携带 `confirm: true` 与 `confirmHost`。
- `vps_exec_command`：执行 SSH Shell 命令前必须先预览并由用户在对话中明确确认，再携带 `confirm: true` 与 `confirmHost` 调用。
- `clash_switch_proxy`：本地回环控制可直接执行；涉及 SSH 隧道或非回环远端服务器控制器时强制要求 `confirm: true` 与 `confirmHost`。
- `vps_sync_rules`：`preview` 为只读；`add_rule` / `remove_rule` / `push_yaml` 必须携带 `confirm: true` 与 `confirmHost`，并在远端自动备份 `.bak` 后重载服务。

## 使用内置 Skills

可将插件目录下的 `skills/vps-manager` 软链或复制到你的 Agent Skills 目录（例如 `~/.agents/skills/vps-manager`），或在对话中直接调用 MCP 工具 `vps_load_skill({ skill: "overview" })` 读取完整工作流与安全协议。
