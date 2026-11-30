# ZTools Vibe Coding

ZVC 是一个通用 AI 助手插件，可用于日常对话、信息搜索、本地文件处理和命令执行。ZTools 插件开发是其中一项可按需开启的能力。

## 截图

![界面](screenshot.png)

## 当前能力

- 管理多个通用工作区；托管工作区默认保存在 ZTools 分配给插件的数据目录下。
- 按工作区组织会话，并为每个会话保存独立的聊天记录和任务清单。
- 使用 ZTools 统一管理的 AI 供应商和模型，支持 Function Calling、流式回复和思考内容。
- 展示工具参数、运行中输出、执行状态和最终结果，前台 Bash 可真正取消。
- 提供 Pi 风格的 `read`、`write`、`edit` 文件工具，以及 `grep`、`find`、`ls` 搜索工具。
- `grep` 和 `find` 分别使用固定版本的 ripgrep 和 fd；缺失时会从国内镜像下载，校验 SHA-256 后安装到插件数据目录的 `bin/` 子目录。
- 内置 Python Executor、File Operations、Search、Shell Executor、Task Manager、Time Service、Web Toolkit 和动态 Skill。

文件、搜索、Python 和 Shell 工具默认以当前工作区为执行目录；未绑定工作区时使用插件数据目录的 `workspace/` 子目录。工具是否需要确认由当前会话的“自动执行工具”开关决定，用户仍应检查命令和文件变更内容。

搜索二进制默认通过 `https://gh-proxy.com/https://github.com` 下载，镜像不可用时回退到 GitHub 官方地址。可通过 `ZVC_TOOL_MIRROR_URL` 覆盖镜像前缀。

## 开发

```bash
npm install
npm run dev
```

开发入口为 `http://127.0.0.1:15240/`，ZTools 应导入 `src-ztools/plugin.json`。

## 检查

```bash
npm test            # preload 语法检查、类型检查和单元测试
npm run test:e2e    # 在隔离数据目录中启动真实 ZTools，需要已安装 ZTools
```

类型检查采用 JSDoc 加 `vue-tsc`，文件通过开头的 `// @ts-check` 按需启用。新增的 `src/engine`、`src/stores`、`src/features` 和 `src/bridge` 文件都应启用。

## 构建

```bash
npm run build
python3 src-ztools/skills/develop-ztools-plugin/scripts/validate_plugin.py src-ztools
```

可安装的插件目录是 `src-ztools/`。`src-ztools/dist/` 和 `src-ztools/preload/node_modules/` 由构建生成，不提交到仓库。插件版本以 `src-ztools/plugin.json` 为准，`package.json` 必须保持一致，否则构建会失败。

## 结构

```text
src/
  App.vue          页面布局、版本检查与弹层挂载
  bridge/          window.zvcBridge 的取用入口和类型
  engine/          会话引擎：Turn 循环、工具执行、上下文压缩、持久化队列（不依赖 Vue 和 DOM，可在 Node 中测试）
  stores/          全局状态：把引擎、模型、能力、工作区、设置和聊天视口组装起来
  features/        按功能划分的界面：sidebar、chat、composer、capabilities、settings、workspace
  components/      可复用的展示组件
  services/        纯函数业务规则
  styles/          按功能拆分的样式，由 index.css 按固定顺序导入
src-ztools/        插件根目录
  plugin.json      插件清单
  preload/         可读的 CommonJS preload，services.js 是入口
    bridge.js      window.zvcBridge 的全部方法
    settings.js    设置的默认值、可选项和校验，全插件唯一来源
    storage/       会话、工作区和附件的存储
    runtime/tools/ catalog.js 定义工具，registry.js 分发执行，shell-policy.js 是唯一的 Shell 安全策略
  skills/          随插件分发的内置 Skill
```

新增一个工具时，在 `runtime/tools/catalog.js` 增加定义，在 `registry.js` 的 `createToolHandlers` 登记执行函数；能力面板、模型工具列表和并发策略都从工具目录读取。
