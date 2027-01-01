# 剪贴簿（clipbook）插件开发规则

## 结构与构建

- 插件是 Vue 3 + Vite 页面应用，源码位于 `src/`，ZTools 清单与 CommonJS preload 位于 `src-ztools/`。文档分工：`README.md` 为开发与使用总览，`src-ztools/README.md` 为随包分发的插件说明，`docs/architecture.md` 为模块与流程说明，`CHANGELOG.md` 记录版本变更，`LICENSE` 与 `src-ztools/LICENSE` 为许可证；修改行为时同步对应文档。
- `plugin.json` 的生产页面指向 `dist/index.html`，开发页面为 `http://127.0.0.1:5179/`；Vite 构建写入 `src-ztools/dist/`。交付插件时使用完整的 `src-ztools/` 目录。
- 根目录 `package.json` 声明 ESM；`src-ztools/preload/` 是 CommonJS，修改 preload 时保持 `require()` 语法，不要改成 ESM。
- 页面入口是 `src/main.js`，Vue 应用挂载到 `#app`；清单、logo 与 preload 由宿主从 `src-ztools/` 加载，Vite 页面构建不复制它们。不要为了套用常见 Vite 项目模板新增无用的 `public/package.json`。
- 依赖与命令以本目录 `package.json` 为准。常用命令：`npm run dev`、`npm run build`、`npm test`；E2E 另需按 README 配置 ZTools 可执行文件环境变量。
- 本目录 package 声明 Node `^20.19.0 || >=22.12.0`；不要把根仓库 Node 要求或文档中的宿主 Node 版本误当成本插件开发工具链版本。

## 生命周期与宿主交互

- 页面初始化和 ZTools 生命周期由 `src/App.vue` 管理。保持首次挂载、`onPluginEnter`、`onPluginOut`、卸载之间状态一致；重复进入不得累加监听器或重复执行首屏查询，退出时需停止定时任务、取消延迟操作并阻止迟到响应更新界面。
- 这是带 `main` 页面的 UI 插件，继续通过 `window.ztools.onPluginEnter` / `onPluginOut` 管理生命周期，不使用 `window.exports` + `mode: "none"`。若增加基于启动参数的功能，在进入回调中处理 `LaunchParam` 的 `payload`、`type`、`code`，并校验类型。
- 宿主事件注册是异步边界。处理注册失败、注册期间退出或卸载，以及初始化工作尚未完成时收到进入/退出事件的情况。按现有 `registerHostEvent` 和 composable 结构扩展，避免把生命周期逻辑散落到组件中。
- clipboard 历史读取、变更订阅、写入和删除只能经 `window.ztools.clipboard`；正确处理返回失败值、异常、空页和乱序响应。保护用户选区、滚动位置和失效记录写回。
- 偏好存储封装位于 `src-ztools/preload/`，页面通过 preload 提供的窄接口访问；不要直接暴露 Node.js 通用能力。
- 工具注册和剪贴板数据映射在 preload 中完成。限制查询输入、返回数量、文本长度和文件项数量；日志不得输出剪贴板正文、关键词或本地路径。

## 测试与数据边界

- 逻辑单测位于 `tests/*.test.js`，使用 Node 内置测试运行器。测试改动优先覆盖生命周期重复进入/退出、异步注册竞争、宿主失败和迟到响应。
- Chrome 冒烟测试与 Electron E2E 的先决条件和安全范围见 `README.md`。E2E 应使用模拟宿主、临时数据和 IPC 拦截，不读取或改写用户真实剪贴板历史。
- 不在日志、截图、测试夹具或文档中加入真实剪贴板内容、路径、账号或令牌。
- 维持现有 Vue 组件与 composable 的职责边界、可访问性和主题变量。避免与任务无关的 UI 或依赖改动。
- ZTools 主窗口支持透明材质和深浅主题；新增样式优先使用 `src/styles/global.css` 中已有的主题变量，不给主背景添加固定大面积纯色，并为暗色外观检查对比度。
- 清单当前包含 MCP `search_clipbook_history` 工具；修改 `plugin.json` 的 `tools` schema 时同步检查 `src-ztools/preload/preload.js` 中同名 `registerTool` 实现，确保参数、返回结构和限制一致。

## 文档同步与术语

- 术语：插件名与指令为「剪贴簿」/`clipbook`；「剪贴板」只指系统剪贴板、剪贴板历史或内容，插件设置对话框统一称「剪贴簿设置」。新增文案不要回退为「剪贴板插件」「Clipboard 1.x」等旧表述。
- 快捷键跳转：`src/App.vue` 的 `openHotkeySetting` 调用 `redirectHotKeySetting('clipbook/剪贴簿')` 预选本插件指令；修改插件名或指令时同步更新参数、回退提示、文档与测试。
- 偏好、置顶与收藏键名使用 `clipbook-*` / `clipbook_favorites`（见 `README.md` 配置表），与 `clipboard` 插件隔离。改键名需同步 preload、文档、测试与 `CHANGELOG.md`，并考虑已安装用户的迁移。
- 改 `plugin.json` 的名称、指令或 `tools` 时，同步 `src-ztools/README.md`、根 `README.md`、`CHANGELOG.md` 与 `docs/architecture.md` 中的对应描述。

## 交付检查

- 运行 `npm run build`，确认 `src-ztools/dist/index.html` 及其引用资源存在；同时确认 `src-ztools/plugin.json`、`logo.png` 和 `preload/preload.js` 仍位于宿主预期位置。
- 按任务需要运行 `npm test` 或 README 指定的 E2E；E2E 需要的 ZTools 环境变量未配置时，说明阻塞项，不用真实用户剪贴板数据替代测试夹具。
- 交付说明列出实现内容、运行方式和实际执行的验证结果；没有执行的验证明确标注。
