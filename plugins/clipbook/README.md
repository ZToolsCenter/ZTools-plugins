# 剪贴簿（clipbook）

剪贴簿是一个 ZTools 剪贴板历史管理插件（版本 1.0.0，开发者 sunjl7），支持文本、图像、文件历史记录的搜索、分类、收藏与清理，提供「紧凑列表」与「分栏预览」两种布局。面向使用者的功能说明见 [插件说明](src-ztools/README.md)，实现细节见[架构文档](docs/architecture.md)。

用浏览器打开[界面与源码导览](docs/guide/index.html)，可离线查看当前构建的五个操作示例、对应源码与新旧截图对照。想试用早期 A、B、C 三种布局，可打开[交互原型](docs/ui/index.html)。卡片浏览仅供设计比较。

## 功能概述

- **历史浏览**：文本、图像、文件三类记录，每页 20 条自动分页；支持置顶、单条删除与批量删除，删除前确认并汇总失败条数。
- **搜索与分类**：搜索框（`Ctrl / ⌘ + F` 聚焦）按关键词查询；标签为「全部 · 文本 · 代码 · 链接 · 图像 · 文件 · 收藏」。代码与链接在本地按语法特征识别，不联网、不自动打开链接。
- **预览与核对**：紧凑列表按 `空格` 打开预览弹窗，分栏预览在右侧常驻；代码高亮、JSON 原文/格式化/折叠、长代码分段阅读、图片缩放与文件明细、来源应用与时间。
- **收藏与模板**：备注、分组、标签、拖动排序与「快捷模板」；保存前校验重复（相同文本、相同有序文件路径、相同图片字节）；收藏页支持按分组、标签、模板和关键词筛选。
- **置顶与清理**：右键或 `Ctrl / ⌘ + P` 置顶；按时间清理（8 种范围）与后台自动规则（过期天数、最大保留数量），均跳过置顶和收藏。
- **界面适配**：深浅主题、7 种主题色与自选色、标签拖动排序、四档界面动画、紧凑/分栏布局与 30%～65% 分栏比例。
- **MCP 工具**：声明并实现 `search_clipbook_history`，供宿主与 AI 工具检索历史（见「使用示例」）。

**与 `clipboard` 插件的关系**：本插件派生自本仓库 `plugins/clipboard`（1.3.5）分支代码，名称、指令、标签、文档与存储键均已改为「剪贴簿」/`clipbook`；偏好、置顶与收藏使用独立的 `clipbook` 前缀键（见「配置项与数据存储」），可与 `clipboard` 插件并存。

## 目录结构

```text
plugins/clipbook/
├── README.md                     开发与使用总览（本文件）
├── AGENTS.md                     面向协作者的实现约束
├── CHANGELOG.md                  版本变更记录
├── LICENSE                       许可证（派生关系与 MIT 全文）
├── package.json                  ESM 页面工程与脚本
├── vite.config.js                只构建页面，产物写入 src-ztools/dist
├── index.html                    页面模板
├── jsconfig.json                 路径别名 @ → src
├── playwright.e2e.config.js      Electron E2E 配置
├── src/                          Vue 3 页面源码
│   ├── App.vue                   生命周期、全局快捷键、弹窗与设置编排
│   ├── components/               标签栏、列表、预览、侧栏、设置/收藏/清理/确认弹窗
│   ├── composables/              查询、选区、收藏、变更、偏好、清理等状态逻辑
│   ├── utils/                    分类、预览、写回、清理、时间格式等纯函数
│   ├── constants/index.js        标签定义、收藏键与分页常量
│   └── styles/                   主题变量与全局样式
├── src-ztools/                   交付与打包目录（宿主直接加载）
│   ├── plugin.json               清单：名称、入口、指令与 MCP 工具
│   ├── logo.png                  插件 Logo
│   ├── screenshot.png            浅色主题 · 紧凑列表截图
│   ├── screenshot-dark.png       深色主题 · 分栏预览截图
│   ├── README.md                 插件功能与使用说明
│   ├── LICENSE                   许可证全文（随包分发）
│   ├── THIRD-PARTY-NOTICES.txt   第三方组件许可声明（highlight.js）
│   ├── preload/                  CommonJS 预加载脚本
│   │   ├── preload.js            MCP 工具、偏好接口与图片读取接口
│   │   ├── package.json          声明 {"type": "commonjs"}
│   │   ├── action-preferences.js 双击与回车动作偏好
│   │   ├── view-preferences.js   布局、悬停预览、主题色与标签顺序
│   │   ├── history-preferences.js 置顶、清理规则与动画档位
│   │   └── compare-images.js     图片按块比较
│   └── dist/                     页面构建产物（.gitignore 忽略，由构建生成）
├── docs/                         架构、方案与性能记录
│   ├── architecture.md           模块分工与查询/回写/收藏/清理流程
│   ├── guide/index.html          当前构建的操作截图、源码导览与原型对照
│   ├── architecture.png、flow.png 派生基线的结构图与流程图
│   ├── layout-and-categories.md  布局切换、代码与链接分类方案
│   ├── optimization.md           界面选型与性能测量
│   ├── ui/index.html             早期交互原型（不含代码与链接分类）
│   ├── screenshots/              方案与基准截图
│   └── *.cjs                     基准与性能分析脚本
└── tests/                        单测、Chrome 冒烟测试与 Electron E2E
```

## 环境与命令

开发工具链为 Node `^20.19.0 || >=22.12.0`（见 `package.json` 的 `engines`，与仓库根或宿主运行环境无关）。

| 命令 | 作用 |
| --- | --- |
| `npm install` | 安装依赖，复用 `package-lock.json`（npm） |
| `npm run dev` | 启动 Vite 开发服务器，固定 `127.0.0.1:5179`（`strictPort`） |
| `npm run build` | 构建页面到 `src-ztools/dist/`，构建前清空该目录 |
| `npm run preview` | 预览构建产物 |
| `npm test` | 运行 `tests/*.test.js`（Node 内置测试运行器） |
| `npm run test:e2e` | 先构建，再用 Playwright 运行 `tests/e2e/plugin.spec.js` |

E2E 需要本机已安装 ZTools：

- `ZTOOLS_E2E_EXECUTABLE_PATH`：当前 ZTools 可执行文件的绝对路径（必填）。
- `ZTOOLS_E2E_APP_ROOT`、`ZTOOLS_SETTING_DEV_SERVER_URL`：使用源码宿主时提供，后者需先启动开发服务器。

## 本地调试与打包

1. 执行 `npm install` 与 `npm run build`。
2. 在 ZTools 中导入 `src-ztools/plugin.json`，搜索「剪贴簿」或 `clipbook` 触发插件。
3. `plugin.json` 的 `development.main` 指向 `http://127.0.0.1:5179/`，与 `npm run dev` 的端口一致；生产 `main` 为 `dist/index.html`。
4. 安装、复制或打包时使用**整个 `src-ztools/` 目录**；`src-ztools/dist/` 不入库，由构建生成（仓库 CI 同样先安装依赖并执行 `npm run build`，再以 `src-ztools/` 为打包源）。

清单要点（`src-ztools/plugin.json`）：`name` 为 `clipbook`，`features[0].code` 为 `clipbook`，指令为「剪贴簿」与 `clipbook`；`tools` 仅声明 `search_clipbook_history`；未声明 `platform`，默认全平台。

## 配置项与数据存储

| 存储位置 | 键 / 文档 | 默认值 | 用途 |
| --- | --- | --- | --- |
| `ztools.db`（文档存储） | `clipbook_favorites` | 空数组 | 收藏列表，按 `_id` / `_rev` 读写，元素为记录快照加 `remark`、`group`、`tags`、`template`、`favoriteTime`（快速收藏另带 `favoriteId`） |
| `ztools.dbStorage` | `clipbook-action-preferences` | `{ doubleClick: 'paste', enter: 'paste' }` | 双击与回车动作，取值 `copy` / `paste` |
| `ztools.dbStorage` | `clipbook-view-preferences` | `{ layout: 'compact', hoverPreview: false, splitPercent: 40 }` | 布局、悬停预览与分栏比例（30～65） |
| `ztools.dbStorage` | `clipbook-theme-color` | `#006956`（松石） | 主题色，自定义色会按深浅背景校正明暗 |
| `ztools.dbStorage` | `clipbook-tab-order` | `[]`（默认顺序） | 标签顺序，失效的标签键读取时忽略 |
| `ztools.dbStorage` | `clipbook-pinned-ids` | `[]` | 置顶记录 ID，最近置顶在前；只存 ID，不存内容 |
| `ztools.dbStorage` | `clipbook-retention` | `{ days: 0, limit: 0 }` | 自动清理规则，0 表示关闭该项 |
| `ztools.dbStorage` | `clipbook-motion` | `system` | 界面动画：`system` / `off` / `subtle` / `standard` |

说明：上述键名均使用 `clipbook` 前缀，与 `clipboard` 插件相互独立；本版本不从 `clipboard` 插件自动迁移偏好、置顶或收藏。

## 使用示例

**多选合并复制**：在「文本」中先勾选「集合时间」，再勾选「装备清单」，底栏显示「已选 2 项」与合并分隔符下拉框（换行 / 空格 / 逗号 / 自定义）；保持「换行」并按 `Ctrl / ⌘ + C`，插件调用 `clipboard.writeContent({ type: 'text', content: '集合时间\n装备清单' }, false)`；回车动作为默认的粘贴时按 `Enter` 传入 `true`。单条历史记录走 `clipboard.write(id, shouldPaste)`。

**快捷模板**：在收藏页点击「＋ 新建模板」填写正文、备注、分组与标签并确定；之后在收藏页点击「快捷模板」筛选，选中模板按 `Enter` 即按模板正文粘贴。已有文本收藏可在收藏弹窗勾选「设为快捷模板」；行内 `☆` 或 `Ctrl / ⌘ + D` 可快速收藏，4 秒内可撤销。

**自动清理**：打开底栏齿轮 →「剪贴簿设置」→「历史记录」，填写「自动过期」7 天与「最大保留数量」500 条，点击「应用规则」，在确认弹窗核对预计删除条数后点击「启用规则」。两项同时启用时先清理过期记录，再保留最新 500 条；置顶与收藏不计入且不被清理。

**MCP 工具调用**（`search_clipbook_history`）：

```json
{
  "query": "合同",
  "type": "files",
  "limit": 2
}
```

返回结构（`text` 超过 5000 个 UTF-16 码元会截断并置 `truncated: true`；`files` 每条最多 20 项；`total` 为匹配总数）：

```json
{
  "items": [
    {
      "id": "1735689600000-3",
      "type": "files",
      "files": [
        { "name": "合同.docx", "path": "D:\\工作\\合同.docx", "type": "file", "exist": true }
      ],
      "timestamp": 1735689600000,
      "truncated": false,
      "size": 1
    }
  ],
  "total": 17
}
```

## 测试与验证

- `npm test`：单测覆盖分类识别与分页、过期响应、写回与删除结果、偏好存储、收藏回滚与重排、清理范围与规则、时间格式、预览截取、JSON 格式化等。
- `node --test tests/layout.smoke.js`：需本机 Chrome，通过模拟宿主验证搜索、乱序响应、输入法确认、布局切换、滚动、选区、分页、偏好存储与浅深主题渲染。
- `npm run test:e2e`：Electron 端到端测试，使用临时数据目录与 IPC 拦截，不读写真实剪贴板历史；运行前提见「环境与命令」。
- 基准与性能测量脚本位于 `docs/`（`benchmark.cjs`、`benchmark-scroll.cjs`、`profile-keyboard.cjs`、`profile-scroll.cjs`），复测方式见 `docs/optimization.md`。

## 发布流程

1. 核对 `src-ztools/plugin.json`：`name` 为 `clipbook`，`title` 为「剪贴簿」，`version` 按语义化版本升级（首次发布为 `1.0.0`），`author` 与描述准确，指令列表含「剪贴簿」与 `clipbook`。
2. 在 `CHANGELOG.md` 顶部写入当前版本条目，格式为 `## x.y.z - YYYY-MM-DD` 且正文非空。
3. 运行 `npm test` 与 `npm run build`，确认 `src-ztools/dist/index.html` 及其引用资源已生成；需要真实宿主验证时再配置环境变量运行 `npm run test:e2e`。
4. 确认 `src-ztools/` 包含 `plugin.json`、`logo.png`、`preload/preload.js`、`README.md`、`LICENSE`、`THIRD-PARTY-NOTICES.txt` 与两张界面截图；`src-ztools/dist/` 不入库，由仓库 CI 安装依赖并构建。
5. 提交全部源码改动，确保工作区干净且 Git 仓库至少已有一次提交；不要提交 `node_modules/`、构建缓存或临时文件。
6. 在 `plugins/clipbook/` 执行 `ztools publish`，完成 GitHub 授权后，CLI 会 Fork 插件中心仓库、创建 `plugin/clipbook` 分支并自动提交 Draft PR。
7. 在 PR 中补充界面截图或演示，勾选仓库自检清单并将 PR 切换为 Ready for review；根据审核意见修改后重新提交并再次执行 `ztools publish`。
8. 合并后由仓库 CI 自动构建各平台安装包并更新插件中心索引。

## 注意事项与已知问题

- **宿主上限**：Windows 版 ZTools 3.3.0 默认保留 180 天、合计最多 1,000 条，单张图片超过 10 MiB 只留摘要，图片总量超过 500 MiB 时写入新图前回收旧文件至 ≤ 400 MiB。插件清理只能删除宿主仍保留的记录，无法突破这些上限；实测见 `docs/architecture.md`。
- **多选版本门槛**：多选写入需要 ZTools 3.0.2 及以上（含 `3.0.2-beta` / `rc`），版本不足时会提示升级并阻止写入。
- **仅摘要记录**：宿主只返回摘要（无 `content`）的文本记录只能单条按 ID 写回，不能分类、收藏或参与合并。
- **存储键独立**：偏好、置顶与收藏使用 `clipbook` 前缀键名（见「配置项与数据存储」），与 `clipboard` 插件相互独立，可同时安装；如需从 `clipboard` 迁移旧数据，需自行按新键名导入。
- **术语约定**：插件名与指令为「剪贴簿」/`clipbook`；「剪贴板」仅指系统剪贴板、剪贴板历史或内容，插件设置对话框统一称「剪贴簿设置」。快捷键跳转会通过 `redirectHotKeySetting('clipbook/剪贴簿')` 预选本插件。

## 常见问题（开发与发布）

**为什么 `plugin.json` 不在插件根目录？** 本仓库使用 `src-ztools/` 标准布局，`scripts/build-plugins.js` 在检测到 `src-ztools/plugin.json` 与 `src-ztools/dist/` 后以 `src-ztools/` 作为打包源，清单与 preload 由宿主从该目录加载。

**为什么 `src-ztools/dist/` 不入库？** `.gitignore` 排除了该目录；仓库 CI 会先安装依赖并执行 `npm run build`，再打包。本地提交 PR 时无需附带构建产物。

**开发服务器为什么固定 5179？** `vite.config.js` 设置 `strictPort: true`、`port: 5179`，与 `plugin.json` 的 `development.main` 一致；端口被占用时 `npm run dev` 直接报错而不会自动换端口。

**修改 preload 要注意什么？** `src-ztools/preload/` 必须保持 CommonJS（目录内 `package.json` 已声明 `{"type": "commonjs"}`），不要改成 ESM；只暴露窄接口，不要挂载完整 `fs` 或 `child_process`。修改 `plugin.json` 的 `tools` 结构时，同步检查 `preload.js` 中 `registerTool('search_clipbook_history', …)` 的参数校验与返回映射。

**改了插件名称或指令要同步哪里？** `src-ztools/plugin.json`（`title`、`description`、`features[].code`、`features[].cmds`）、`src/App.vue` 的快捷键跳转参数与提示、本文件、`src-ztools/README.md`、`CHANGELOG.md` 与 `docs/architecture.md`。

**截图或文档需要重新生成吗？** 修改界面或交互后，更新 `src-ztools/screenshot.png`、`src-ztools/screenshot-dark.png` 及 `docs/screenshots/` 下的方案截图，保持文档描述与实际界面一致。

## 隐私与安全

- **本地存储**：剪贴板历史由 ZTools 主程序保存在本机；收藏保存在 `ztools.db` 的 `clipbook_favorites` 文档；偏好、置顶、清理规则与动画档位保存在 `dbStorage`（键名见上表）。插件不建立独立数据库，不写入云端。
- **不发起网络请求**：插件代码不包含网络请求、遥测或统计上报，不上传剪贴板内容。仅在用户点击预览中的「打开链接」时调用 `ztools.shellOpenExternal`，且只接受已识别为链接的 `http` / `https` 地址。
- **权限范围**：只使用宿主开放的剪贴板、文档存储、键值存储、搜索框与提示接口；预加载脚本通过 Node 只读访问本地图片文件，并只暴露两个最小接口：`clipbookImageSize`（按图片扩展名读取文件字节数）与 `clipbookCompareImages`（按 64 KiB 分块比较两张图片是否相同），不把文件内容读入页面、不写文件。
- **日志隐私**：预加载脚本过滤宿主写入的三类含参数日志（「插件进入参数:」「子输入框变化:」「插件设置子输入框值:」），仅保留事件名；页面与提示不输出剪贴板正文、路径、关键词或宿主错误详情。
- **数据清除**：收藏逐条或批量删除；历史可用「按时间清理历史 → 全部时间」或选中后按 `Delete` 删除（插件清理会跳过置顶与收藏）；偏好与规则在设置中改回默认即可。
- **云同步**：插件本身不提供同步；若在 ZTools 中开启账号云同步，相关数据可能按宿主同步策略处理，由 ZTools 控制。
- **敏感内容提醒**：剪贴板可能包含密码、验证码等敏感信息，请注意本机数据安全，共享设备上及时清理历史。

## 许可证

本插件派生自 [ZToolsCenter/ZTools-plugins](https://github.com/ZToolsCenter/ZTools-plugins) 中的 `clipboard` 插件（MIT License，Copyright © 2025 ZToolsCenter）。二次开发部分（更名、界面改版与新增功能）同样遵循 MIT License；原版权与许可声明、许可全文见 `LICENSE`，并随分发目录附带于 `src-ztools/LICENSE`。语法高亮使用 highlight.js 与 lowlight，第三方声明见 `src-ztools/THIRD-PARTY-NOTICES.txt`。

## 文档索引

- [插件说明（面向使用者）](src-ztools/README.md)
- [架构文档](docs/architecture.md)
- [布局切换、代码与链接分类方案](docs/layout-and-categories.md)
- [优化方案与界面选型](docs/optimization.md)
- [变更日志](CHANGELOG.md)
- [协作者实现约束](AGENTS.md)
