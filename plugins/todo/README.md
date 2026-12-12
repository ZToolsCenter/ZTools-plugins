# 待办事项

ZTools 待办清单插件 v2：只分「待处理」和「已完成」两个分组，勾选完成后自动移入已完成，
取消勾选自动回到待处理。v2 在保留 v1 全部数据的前提下补齐了拖动排序、多行输入、
完成日期分组与性能优化。

## 功能

- **双分组侧边栏**：待处理 / 已完成，实时计数，点击切换；窄屏自动收成图标栏。
- **新建与编辑**：底部自适应多行输入框，`Enter` 提交，`Ctrl+Enter`（或 `Cmd+Enter`、
  `Shift+Enter`）在输入框内插入换行（由插件显式插入，不依赖浏览器默认行为）；
  双击任务或按 `Enter` / `i` 进入编辑，编辑框行为一致。
- **多行展示**：任务卡片按原样换行（`white-space: pre-wrap`），单条上限 4000 字符。
- **拖动排序**：待处理列表可拖拽排序（HTML5 DnD），顺序即时持久化；
  键盘兜底 `Alt+↑` / `Alt+↓` 上移 / 下移。
- **完成日期**：勾选完成时记录 `completedAt`，已完成列表按「近三天 / 更早」分区，
  卡片显示「完成于 今天 14:08 / 昨天 09:12 / 12月3日 18:40」；v1 旧数据无完成时间，
  统一归入「更早」并标注「完成时间未知」。
- **分批渲染**：近三天首批 40 条、更早首批 20 条，超出部分点「加载更多」。
- **搜索过滤**：`/` 聚焦搜索框，输入防抖 120ms，按关键字过滤当前分组。
- **删除**：悬浮删除按钮，或 `dd` / `Delete`。
- **设置面板**（`?` 打开、`Esc` 关闭）：渲染 Markdown、显示创建时间、显示完成时间、
  已完成按时间分区四个开关；快捷键表与插件真实绑定逐条一致；
  两段式确认清空已完成。
- **持久化**：数据与设置通过 `ztools.dbStorage` 保存（键 `todo-plugin-state-v1`），
  写入防抖 250ms，退出/卸载时冲刷；宿主不可用时开发预览回退 `localStorage`。

## 快捷键

| 操作 | 按键 |
| --- | --- |
| 上一个 / 下一个任务 | `k` `↑` / `j` `↓` |
| 上一个 / 下一个分组 | `h` `←` / `l` `→` |
| 完成 / 取消完成 | `Space` |
| 编辑任务 | `Enter` / `i`（或双击） |
| 新建任务 | `Tab` / `Ctrl + N` |
| 搜索待办 | `/` |
| 删除任务 | `dd` / `Delete` |
| 上移 / 下移待处理任务 | `Alt + ↑` / `Alt + ↓` |
| 新建框提交 / 编辑框保存 | `Enter` |
| 新建 / 编辑框内换行 | `Ctrl + Enter`（或 `Cmd + Enter`、`Shift + Enter`），在光标处插入换行 |
| 跳到顶部 / 底部 | `gg` / `G` |
| 打开设置 / 关闭设置 / 取消编辑 | `?` / `Esc` |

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
- **基础回归**：安装启动、页面绘制、勾选自动分组、取消勾选回移、两段式清空已完成、
  页面重载后的数据与设置持久化，并保存插件视图截图。

## 数据兼容

存储键保持 v1 的 `todo-plugin-state-v1` 不变，插件 `name` 仍为 `todo`。
v1 → v2 迁移只补 `completedAt` 字段（旧数据为 `null`），不改 `id` / `text` /
`createdAt` / `done`，不丢条目、不改顺序；`version` 升级为 `2`。

## 结构

```text
todo/
├── .gitignore                    白名单式忽略（只放行发布所需文件）
├── README.md                     使用说明与快捷键
├── CHANGELOG.md                  发布用版本节（ztools publish 严格校验）
├── docs/
│   ├── PLAN.md                   需求、DOM 契约、验收标准与实测数据
│   └── DEVELOPMENT-NOTES.md      开发经验与发布链路记录
├── screenshots/                  界面截图（与上游 plugins/<name>/screenshots 一致）
├── src/
│   ├── App.vue                   主界面、拖动排序与快捷键编排
│   ├── components/               侧边栏、设置面板、任务卡片
│   ├── todo/                     类型、存储与迁移、日期、列表逻辑、Markdown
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
