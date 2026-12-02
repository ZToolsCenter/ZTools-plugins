# VPS 日常运维与服务控制指南

## 标准排查工作流

1. 调用 `vps_list_servers` 获取可用服务器清单（注意返回值中密码、私钥均已脱敏，只含 `id`、`name`、`host`、`username`、`port`）。
2. 调用 `vps_get_metrics({ server })` 查看实时负载、内存/磁盘占比、网络接口流量、BBR 状态与 systemd 服务列表。
3. 需要查看日志或服务状态时，调用只读模式：
   - `vps_manage_service({ server, serviceName: "sing-box", action: "status" })`
   - `vps_manage_service({ server, serviceName: "sing-box", action: "logs" })`

## 服务启停与自定义命令（强制二次确认）

1. **重启/停止/启动服务**：
   - 第一步先不传 `confirm` 调用 `vps_manage_service({ server, serviceName, action: "restart" })`。
   - 将工具返回的 `target` 与 `impact` 提示给用户确认。
   - 用户明确同意后，再传入 `confirm: true, confirmHost: "<profile.host>"` 执行。
2. **执行 SSH 命令**：
   - 先把拟执行命令用 `vps_exec_command({ server, command })`（不传 `confirm`）生成待确认预览。
   - 严禁未经确认直接批量清理防火墙、重启机器或覆盖 `/etc/` 下配置文件。
