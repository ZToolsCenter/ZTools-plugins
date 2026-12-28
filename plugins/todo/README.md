# 待办事项

ZTools 待办清单插件：只分「待处理」和「已完成」两个分组，勾选完成后自动移入已完成，
取消勾选自动回到待处理。在保留 v1 全部数据的前提下支持拖动排序、多行输入、
完成日期分区、待办树与复制待办文字。

## 功能

- **双分组侧边栏**：待处理 / 已完成，实时计数，点击切换；窄屏自动收成图标栏。
- **新建与编辑**：底部自适应多行输入框，`Enter` 提交，`Ctrl+Enter`（或 `Cmd+Enter`、
  `Shift+Enter`）在输入框内插入换行（由插件显式插入，不依赖浏览器默认行为）；
  双击任务或按 `Enter` / `i` 进入编辑，编辑框行为一致。待处理卡片悬停时点击分支图标
  进入派生模式（输入框上方显示父任务提示条），提交后作为该待办的子待办；`Esc`
  或点击提示条上的关闭按钮取消派生。
- **多行展示**：任务卡片按原样换行（`white-space: pre-wrap`），单条上限 4000 字符。
- **拖动排序**：待处理列表可拖拽排序（HTML5 DnD），顺序即时持久化；
  键盘兜底 `Alt+↑` / `Alt+↓` 上移 / 下移（待办树中仅在同级任务之间排序）。
- **待办树**：待处理任务可派生子待办（支持多层）；父节点下方以先向下再向右的肘形折线
  连接子节点，按层级缩进对齐。父节点或任一前置祖先完成后，其下分支折叠收起；
  取消完成后分支恢复；搜索时会临时展示命中的折叠子任务。删除父待办后子待办保留并提升为根任务。
- **复制待办文字**：每条待办（含已完成与子待办）右侧末尾提供复制按钮，默认隐藏，
  鼠标悬停该条时显示；点击复制该条待办原始文字（保留换行），不触发选中或编辑。
- **完成日期**：勾选完成时记录 `completedAt`，已完成列表按「近三天 / 更早」分区，
  卡片显示「完成于 今天 14:08 / 昨天 09:12 / 12月3日 18:40」；v1 旧数据无完成时间，
  统一归入「更早」并标注「完成时间未知」。
- **分批渲染**：近三天首批 40 条、更早首批 20 条，超出部分点「加载更多」。
- **搜索过滤**：`/` 聚焦搜索框，输入防抖 120ms，按关键字过滤当前分组。
- **删除**：悬浮删除按钮，或 `dd` / `Delete`。
- **设置面板**（`?` 打开、`Esc` 关闭）：渲染 Markdown、显示创建时间、显示完成时间、
  已完成按时间分区四个开关；「快捷键」表与插件真实绑定逐条一致（字母按键统一大写展示，
  末尾不再重复「新建框提交 / 编辑框保存」）；两段式确认清空已完成。
- **持久化**：数据与设置通过 `ztools.dbStorage` 保存（键 `todo-plugin-state-v1`），
  写入防抖 250ms，退出/卸载时冲刷；宿主不可用时开发预览回退 `localStorage`。

## 快捷键

| 操作 | 按键 |
| --- | --- |
| 下一个任务 | `J` / `↓` |
| 上一个任务 | `K` / `↑` |
| 上一个分组 | `H` / `←` |
| 下一个分组 | `L` / `→` |
| 完成 / 取消完成 | `Space` |
| 编辑任务 | `Enter` 或 `I` |
| 进入编辑 | 双击 |
| 新建任务 | `Tab` 或 `Ctrl + N` |
| 搜索 | `/` |
| 取消编辑 / 关闭设置 / 失焦 | `Esc` |
| 删除任务 | `DD` 或 `Delete` |
| 跳到顶部 | `GG` |
| 跳到底部 | `G` |
| 打开设置 | `?` |
| 上移 / 下移待处理任务 | `Alt + ↑` / `Alt + ↓` |
| 新建 / 编辑框内换行 | `Ctrl + Enter`（或 `Cmd + Enter`），在光标处插入换行 |

> 表中字母按设置面板统一用大写展示；除「跳到底部」的 `G` 为 `Shift + G` 外，其余字母键均按对应字母键触发（不要求 Shift），`DD` / `GG` 表示连续按两次对应字母键。新建框与编辑框同样支持 `Shift + Enter` 插入换行。

## 界面截图

| 主界面（亮色） | 主界面（暗色） |
| --- | --- |
| ![主界面 亮色](screenshots/main-light.png) | ![主界面 暗色](screenshots/main-dark.png) |

| 已完成分区（亮色） | 设置面板（亮色） |
| --- | --- |
| ![已完成 亮色](screenshots/done-light.png) | ![设置面板](screenshots/settings-light.png) |

## 开发

```bash
npm install
npm run dev
```

开发页面运行在 `http://127.0.0.1:5173`（与 `src-ztools/plugin.json` 的
`development.main` 一致），ZTools 从该地址加载；宿主不可用时页面回退到 localStorage 预览。

## 构建与校验

```bash
npm run build
python <skill-dir>/scripts/validate_plugin.py src-ztools
```

`npm run build` 先执行 `vue-tsc --noEmit` 做类型检查，再由 Vite 输出到
`src-ztools/dist/`。插件目录是 `src-ztools/`，包含 `plugin.json`、`logo.png`
（源图标 `logo.svg`）、`preload/` 以及 `dist/` 中的页面构建结果。

## 真实 ZTools 测试

```bash
ZTOOLS_E2E_EXECUTABLE_PATH="<ZTools 可执行文件>" npm run test:e2e
```

`test:e2e` 会先 `npm run build`，再用 Playwright 启动真实的 ZTools 宿主。
测试强制使用隔离的 `ZTOOLS_DATA_ROOT` / `ZTOOLS_LEGACY_USER_DATA_PATH` 临时目录，
不会读写真实用户数据。覆盖范围：

- **R1 拖动排序**：DataTransfer 触发 dragstart/dragover/drop 后顺序交换并持久化；
  `Alt+↓` 键盘移动同样生效且持久化。
- **R2 性能冒烟**：预置 150 条（25 待处理 + 125 已完成）后打开到可交互 < 3000ms、
  连续 20 次搜索输入不超时、已完成分组 DOM 中 `.task-card` ≤ 60（分批渲染生效）、
  连续勾选 10 次写盘次数 ≤ 3（防抖生效）。
- **R3 换行**：多行文本新建后 `.task-text` 的 `textContent` 保留 `\n`，重载后仍保留。
- **R4 完成日期**：存在 `.done-section[data-section=recent]` 且显示「今天」；
  无 `completedAt` 的旧数据落入 `data-section=older` 并显示「完成时间未知」。
- **R5 侧边栏宽度**：`.sidebar` 的 `offsetWidth` 在 120~160 之间。
- **R6 设置面板**：四个 `button.switch[data-setting]` 存在，快捷键表包含
  `Alt+↑` 与 `Ctrl+Enter`，切换后 `aria-checked` 变化并持久化。
- **R7 Ctrl+Enter**：新建框 `Enter` 提交；`Ctrl+Enter` 不提交，且在输入框光标处
  插入换行（插件显式实现，跨平台一致）。
- **R8/R9 待办树与复制**：派生父子待办后 `.tree-node` 层级、缩进与肘形折线对齐；
  复制按钮默认隐藏并复制原文；完成父待办后分支折叠、取消完成后恢复。
- **基础回归**：安装启动、页面绘制、勾选自动分组、取消勾选回移、两段式清空已完成、
  页面重载后的数据与设置持久化，并保存插件视图截图。

## 数据兼容

存储键保持 v1 的 `todo-plugin-state-v1` 不变，插件 `name` 仍为 `todo`。
v1 → v2 迁移只补 `completedAt` 字段（旧数据为 `null`），不改 `id` / `text` /
`createdAt` / `done`，不丢条目、不改顺序；`version` 升级为 `2`。待办树新增可选
`parentId`（父待办 id）：旧数据缺失该字段时读入为 `null`，按普通根任务显示且不画连接线；
读取时自动清理指向不存在父节点、指向自身或成环的引用，不丢任务、不改变数组顺序。

## 结构

```text
todo/
├── .gitignore                    白名单式忽略（只放行发布所需文件）
├── AGENTS.md                     项目级长期约定
├── .ai/                          任务进度、技术决策与交接单
├── README.md                     使用说明与快捷键
├── CHANGELOG.md                  发布用版本节（ztools publish 严格校验）
├── docs/
│   ├── PLAN.md                   需求、DOM 契约、验收标准与实测数据
│   └── DEVELOPMENT-NOTES.md      开发经验与发布链路记录
├── screenshots/                  界面截图（与上游 plugins/<name>/screenshots 一致）
├── src/
│   ├── App.vue                   主界面、拖动排序与快捷键编排
│   ├── components/               侧边栏、设置面板、任务卡片、递归待办树
│   ├── todo/                     类型、存储与迁移、日期、列表逻辑、Markdown、树与剪贴板
│   └── main.css                  宿主语义 CSS 变量、暗色与减少动画适配
├── src-ztools/                   可安装插件目录（交付物）
│   ├── plugin.json               插件清单
│   ├── logo.png / logo.svg       图标与源文件
│   ├── preload/                  最小 CommonJS 桥接
│   └── dist/                     Vite 构建结果（不提交，由上游 CI 构建）
├── tests/e2e/plugin.spec.js      真实 Electron 端到端测试（R1~R7 + 性能冒烟）
├── playwright.e2e.config.js
└── package.json / index.html / vite.config.js / tsconfig.json
```

> `src-ztools/dist/` 不进入仓库：上游 `ZTools-plugins` 仓库在打包前执行
> `npm ci && npm run build`，本地提交构建产物只会产生噪音 diff。
