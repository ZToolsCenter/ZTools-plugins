# 代理控制、测速与服务器分流规则同步指南

## 1. 先检查再切换（Authoritative Sync）

1. 涉及 VPS 已有代理配置时，先调用 `vps_discover_proxy({ server })` 确认：
   - 当前主服务（`mihomo` / `clash` / `sing-box` / `xray`）
   - 真实配置文件路径与格式（`clash-yaml` / `sing-box-json` / `xray-json`）
   - 若远端配置为 JSON 格式，切勿强行用 Clash YAML 覆盖。
2. 查询本地或远端 Clash Controller 状态：
   - `clash_get_status({ endpoint })` 查看运行模式、Mixed Port 及所有 Selector 策略组。
   - `clash_test_delay({ endpoint, groupName })` 获取各节点真实延迟排序。

## 2. 安全切换与规则修改

- **本地回环控制器（`127.0.0.1` / `localhost`）**：`clash_switch_proxy` 可直接切换节点、切换模式或触发热重载。
- **SSH 隧道或非回环远端控制器**：`clash_switch_proxy` 会返回 `requiresConfirmation: true`，向用户确认目标端点与变更项后再带 `confirm: true, confirmHost` 调用。
- **修改服务器分流规则（`vps_sync_rules`）**：
  1. 先调用 `vps_sync_rules({ server, action: "preview" })` 或拟定 `add_rule` / `remove_rule`（不传 `confirm`）查看校验与变更行数。
  2. 插件在写入远端前会执行 YAML 语法校验，并自动备份原文件为 `*.bak`。
  3. 用户确认 diff 与目标文件路径后，再带 `confirm: true, confirmHost` 执行写入并自动重载/重启服务。
