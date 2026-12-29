# FRPC 客户端 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建仅调用本机 frpc、连接用户已有 frps 的 ZTools 卡片式客户端。

**Architecture:** Vue 展示卡片及表单；可读的 CommonJS preload 封装配置、持久化、独立子进程和日志。前端通过类型明确的服务接口获取状态快照，不直接调用 Node。

**Tech Stack:** Vue 3、TypeScript、现有 Naive UI、Node 内置模块与 node:test、ZTools 插件 API。

**Spec:** `docs/superpowers/specs/2026-07-19-frp-client-design.md`

## Global Constraints

- 仅使用 frpc；用户已有 frps，插件不安装、启动或管理服务端。
- 一个隧道一张卡片，右上角提供新建入口。
- 首版支持 TCP、UDP、HTTP、HTTPS；frpc 需支持 TOML。
- 不下载可执行文件、不拼接 shell 命令、不模拟连接成功。
- preload 不压缩混淆；token 不宣称加密，日志脱敏。
- 普通离开页面不主动停止，宿主销毁会中断隧道；不提供系统后台服务。
- 当前目录没有 Git 仓库，不执行提交或创建工作树。

## Review Focus

1. 名称/token 中的引号与换行必须安全序列化，不能注入 TOML。
2. 重复启动、启动失败与停止中的操作不能产生重复进程或误报成功。
3. 停止一个隧道不得终止其他隧道；退出和日志缓冲需要有限清理。
4. frpc 路径不存在、包含空格或没有权限时应显示明确错误。
5. 空配置、损坏存储及无 ZTools 的浏览器环境不能白屏或显示虚假运行状态。

### Task 1: 可测试的 frpc 服务

**Files:** 新增 `src-ztools/preload/frpc.js`、`tests/frpc.test.cjs`；修改 `src-ztools/preload/services.js`。

**Interfaces:**
- `createFrpcService({ storage, configDir, spawn })` 返回服务实例。
- `load(): { executable: string, tunnels: Tunnel[] }`；`save(config): void`。
- `start(id): Promise<void>`；`stop(id): Promise<void>`；`snapshot(): Record<string, Runtime>`；`dispose(): Promise<void>`。
- `Tunnel`：id/name/type/serverAddr/serverPort/token/localIP/localPort/remotePort/domains；`Runtime`：status/error/logs。
- 导出 `validateTunnel(tunnel)`、`toToml(tunnel)` 供测试；窗口通过 `services.frp` 暴露实例。

- [ ] 先编写失败测试：拒绝非法端口、域名和协议；引号/换行字符串不改变 TOML 结构；storage round-trip 保留有效配置。
- [ ] 运行 `node --test tests/frpc.test.cjs`，确认服务模块缺失导致失败。
- [ ] 实现配置校验与序列化，使用独立临时目录和文件权限、版本化 dbStorage 数据、安全 spawn 参数。
- [ ] 增加并通过进程测试：包含空格的路径作为单独 executable；重复启动只 spawn 一次；成功标志之前保持启动中；异常退出转为错误；停止 A 不影响 B；日志限制与 token 脱敏；损坏配置安全报错。
- [ ] 实现 preload 适配：文件选择器、配置目录、生命周期清理与现有示例服务兼容。
- [ ] 运行 `node --test tests/frpc.test.cjs`，所有断言通过。

### Task 2: 卡片工作台与配置表单

**Files:** 修改 `src/App.vue`、`src/main.css`、`src/env.d.ts`；新增 `src/frp/types.ts`、`src/frp/client.ts`、`src/frp/TunnelCard.vue`、`src/frp/TunnelEditor.vue`。

**Interfaces:**
- `types.ts` 定义 Task 1 的 Tunnel/Runtime/Config/FrpService；client 使用 `window.services.frp`，浏览器预览明确禁用本机启动。
- `TunnelCard` 接收 tunnel/runtime，发出 start/stop/edit/remove/logs 事件。
- `TunnelEditor` 接收待编辑隧道，提交经校验的 Tunnel；TCP/UDP 与 HTTP/HTTPS 字段条件显示。

- [ ] 用 Context7 查阅实际使用的 Vue/Naive UI API，再实现组件。
- [ ] 实现页头、统计筛选、搜索、自适应卡片网格及空状态；右上角新建按钮始终可发现。
- [ ] 实现新建/编辑、设置 frpc 路径、删除确认和日志弹窗；持久化失败时不关闭表单或假装保存成功。
- [ ] 实现 onPluginEnter 刷新、受控轮询及卸载清理；运行中禁用编辑和删除，停止等待真实退出。
- [ ] 按宿主主题及系统主题渲染；提供可见焦点、表单标签、状态文本及加载反馈。
- [ ] 运行 `npm run build`，类型检查与生产构建通过。

### Task 3: 插件入口、说明与最终验收

**Files:** 修改 `src-ztools/plugin.json`、`README.md`、`package.json`。

**Interfaces:** 插件入口统一使用 `frp` 功能，触发词包括 `frp`、`frpc`、`隧道管理`；测试命令运行 Node 测试套件。

- [ ] 替换模板功能声明，保留宿主配置结构并更新插件描述。
- [ ] README 说明仅客户端、frpc 路径设置、连接已有 frps、协议要求、明文存储边界及退出生命周期。
- [ ] 增加 `npm test`；执行测试及 `npm run build`，记录结果。
- [ ] 自查表单取消、零隧道、搜索无结果、无宿主、异常启动和多隧道隔离路径；不将无法执行的真实连接测试报告为通过。
- [ ] 交付修改摘要与用户需在 ZTools + 已有 frps 上完成的实际连接验收步骤。
