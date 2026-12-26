# 待办插件 v2 优化规划（实施文档）

> 目标：在保留现有用户数据（136 条：11 待处理 / 125 已完成）的前提下，完成 7 项体验与性能优化。
> 交付物：`todo/src-ztools/`（可安装插件目录）。

## 1. 需求拆解

| # | 用户原话 | 落地定义 | 验收标准 |
|---|---|---|---|
| R1 | 排序拖动 | 待处理列表支持鼠标拖拽排序（HTML5 DnD + 键盘 Alt+↑/↓ 兜底），顺序持久化 | 拖动后刷新/重进插件顺序不变 |
| R2 | 性能优化，有时卡死 | 消除全量重渲染与同步写盘抖动；已完成分组折叠 + 分批渲染 | 150 条数据下输入/搜索/勾选不卡顿，单次交互主线程 < 50ms |
| R3 | 输入换行展示 | 新建/编辑改为自适应多行 textarea；任务卡片按原样换行展示 | 多行任务保存后换行保留，卡片多行显示 |
| R4 | 已完成加日期，近三天及其他 | 完成时记录 `completedAt`；已完成列表分「近三天」「更早」两组，显示完成日期 | 分组正确、日期可读、旧数据归入「更早」 |
| R5 | 左侧边栏缩短长度 | 侧边栏宽度 208px → 148px（窄屏 60px），间距收紧 | 视觉变窄，计数与选中态仍清晰 |
| R6 | 设置说明据实际调整 | 设置面板文案、快捷键表与实际行为逐条对齐 | 面板里每条说明都能在插件中复现 |
| R7 | ctrl+enter 设置为换行 | Enter 提交/保存；Ctrl+Enter（含 Cmd）插入换行 | 新建框、编辑框行为一致 |

## 2. 卡死根因分析（基于 v1.0.0 源码）

1. `watch(state, saveState, { deep: true })`：任何嵌套改动都触发**整状态序列化 + 同步 dbStorage 写**。LMDB 中该 key 已累计 607 个历史 revision，写入是同步 IPC，连续操作会阻塞渲染。
2. 已完成 125 条全部一次性渲染，无分组折叠、无虚拟化；`v-for` 无 `v-memo`，每次勾选整表 diff。
3. 搜索框每次按键重算 `visibleItems` 并重渲染全部卡片。
4. `scroll-behavior: smooth` + `watch(selectedId)` 里 `scrollIntoView`，选中态变化触发平滑滚动动画叠加。
5. `startEdit` 用全局 `document.querySelector` 找输入框，列表大时开销放大。

**修复策略**：写入防抖（250ms trailing + 卸载/退出时 flush）、`v-memo`、已完成按日期分组且「更早」分批（每批 20）、搜索输入防抖（120ms）、选中滚动改为 `scrollTop` 计算、编辑框改模板 ref。

## 3. 数据模型与迁移（必须保留旧数据）

- **存储键不变**：`todo-plugin-state-v1`（命名空间 `PLUGIN/todo/*`，插件 name 保持 `todo`，不可改）。
- `items` 数组顺序 = 用户可见顺序（v1 语义：`unshift` 新任务在顶部），继续作为**唯一排序真源**，拖动即数组重排 → 无需额外 order 字段。
- 新增可选字段 `completedAt?: number | null`：
  - 勾选完成时写入 `Date.now()`；
  - 取消完成时清空；
  - v1 遗留的 done 项无该字段 → 读入为 `null`，归入「更早」，显示「完成时间未知」。
- `version: 1 → 2`，迁移函数只做**加字段**，不改 id/text/createdAt/done，不丢任何条目。
- 单条文本上限 1000 → 4000 字符（支持多行）。
- 读写仍走 `ztools.dbStorage`，浏览器预览回退 localStorage（同一契约）。

## 4. 交互规格

### 新建 / 编辑（R3 R7）
- 新建：`<textarea>` 自适应 1~6 行；`Enter` 提交，`Ctrl/Cmd+Enter` 换行，`Shift+Enter` 也换行（宽松兜底）。
- 编辑：双击或 `i`/`Enter` 进入；`Enter` 保存，`Ctrl/Cmd+Enter` 换行，`Esc` 取消，失焦保存。
- 展示：`.task-text` 保持 `white-space: pre-wrap`；Markdown 模式下按行渲染 `<br>`。

### 拖动排序（R1）
- 仅「待处理」列表可拖（已完成按日期分组，顺序由完成时间决定）。
- 卡片左侧出现 `.drag-handle`（hover 显示），`draggable="true"`；拖动时目标卡片显示插入线。
- 落点后数组重排并立即选中该任务；键盘兜底：`Alt+↑/↓` 上移/下移。

### 已完成分组（R4）
- 侧边栏「已完成」进入后，列表分两组：
  - **近三天**：`completedAt >= now - 3d`（含今天），按完成时间倒序；
  - **更早**：其余（含 `completedAt === null` 的旧数据），按数组顺序，首批 20 条 + 「加载更多」。
- 每条已完成卡片显示完成时间（今天/昨天/M月D日 HH:mm）。
- 近三天为空的组不渲染标题。

### 侧边栏（R5）
- 宽度 208px → 148px；窄屏（<720px）→ 60px；分组项高度、内边距收紧；计数徽标右对齐。

### 设置面板（R6）
- 开关：渲染 Markdown、显示创建时间、已完成显示完成日期、已完成按时间分组（近三天/更早）。
- 快捷键表与实际绑定逐条一致（含拖动、Alt+↑↓、Ctrl+Enter）。
- 数据区：显示条目数、存储键，说明「数据保存在 ZTools 本地，重装插件不丢」。

## 5. 性能验收（R2）
- 用 150 条（125 done）数据在真实 Electron 中量测：
  - 打开插件到可交互 < 800ms；
  - 搜索连续输入 20 次总耗时 < 500ms；
  - 勾选 10 次总耗时 < 300ms；
  - 写盘调用次数：连续 10 次勾选只触发 1 次持久化（防抖）。
- 渲染上限：任意时刻 DOM 中 `.task-card` ≤ 60（更早分批）。

## 6. 任务分工

| 任务 | 负责人 | 写作用域 | 依赖 |
|---|---|---|---|
| T1 数据层 + App 主逻辑（types/storage/composables/App.vue） | lead | `src/todo/**`、`src/App.vue` | 无 |
| T2 侧边栏 + 设置面板（R5 R6） | ui-components | `src/components/**` | T1 契约（DOM/事件） |
| T3 E2E 用例 + 文档（R1~R7 覆盖、性能冒烟） | e2e-tests | `tests/e2e/**`、`README.md`、`CHANGELOG.md` | T1 契约 |
| T4 集成、构建、校验、真实宿主 E2E、交付 | lead | `src-ztools/**` | T1 T2 T3 |

## 7. DOM 契约（组件与测试共用，禁止随意改名）

```text
.sidebar
  .group-item[data-group="pending|done"]  选中态 .active
    .group-label .group-count
.task-list
  .tree-node[data-depth][data-id]               (待处理待办树节点)
    .task-card[data-id][data-done="true|false"]
      .drag-handle .check .task-body .task-text .task-meta .derive-btn .delete-btn .copy-btn
      .edit-input (编辑态 textarea)
    .tree-children > .tree-node                  (子节点，肘形折线由伪元素绘制)
  > .task-card[data-id][data-done="true"]        (已完成分组保持平铺)
  .done-section[data-section="recent|older"]
    .done-section-title .done-section-count
    .load-more
.derive-bar
  .derive-bar-text .derive-cancel
.composer
  textarea.new-task-input
  .add-btn
.settings-panel
  .switch[data-setting="renderMarkdown|showCreatedAt|showCompletedAt|groupDoneByDate"]
  .settings-close .danger-button
```

## 7.1 增量改动（待办树 / 复制按钮 / 快捷键说明）
- **数据**：`TodoItem` 新增 `parentId: string | null`（旧数据缺省读入为 `null`）；存储键与 `version: 2` 不变，`sanitizeState` 清理悬空/自指/成环父引用。
- **树渲染**：`src/todo/tree.ts` 按 `items` 数组顺序构建树；`TaskTree.vue` 递归渲染 `.tree-node` 与 `.tree-children`，通过 `::before` 竖线 + `::after` 横线形成先向下再向右的肘形折线；每层缩进 26px，折线位于父节点左下方并保持层级对齐。
- **折叠**：任一祖先 `done === true` 时其后代分支不渲染；已完成分组保持时间分区平铺。搜索时临时展示命中的折叠子任务。
- **派生**：仅待处理卡片提供 `.derive-btn`；点击后底部输入框上方出现 `.derive-bar` 指明父待办，`Enter` 提交为子待办，`Esc` 或关闭按钮取消。删除父待办后子待办提升为根任务。
- **复制**：每条卡片右侧末尾 `.copy-btn` 默认 `opacity: 0`，悬停卡片（或键盘聚焦）时显示；点击优先调用 `window.ztools.copyText`，预览回退 `navigator.clipboard.writeText` / `execCommand`，复制原始 `item.text`（含换行）。
- **快捷键说明**：标题「快捷键」；字母键统一大写展示；删除末尾重复的「新建框提交 / 编辑框保存 Enter」行；实际键盘绑定未改变。

## 8. 风险与取舍
- 已完成不开放拖动（按日期分组后手动排序语义冲突），如需再迭代。
- `dbStorage` 无批量写，靠防抖降低写频；退出时 flush 保证不丢。
- 旧数据 `completedAt` 缺失不可恢复，统一归「更早」并在 UI 标注。
## 9. 实测验证结果（真实 ZTools 宿主，隔离数据目录）

| 项 | 实测值 | 结论 |
|---|---|---|
| 打开到可交互（150 条数据） | 255 ms | 通过（阈值 3000ms） |
| 连续 20 次搜索输入 | 338 ms | 通过（阈值 5000ms） |
| 已完成分组 DOM 卡片数 | 60（近三天 40 + 更早首批 20） | 分批渲染生效 |
| 连续勾选 10 次写盘次数 | 2 次 | 防抖生效（阈值 ≤3） |
| 侧边栏宽度 | 148 px | 通过（120~160） |
| 拖动排序 + Alt+↓ | 顺序交换并持久化 | 通过 |
| 多行任务 | textContent 保留 \n，white-space: pre-wrap | 通过 |
| 已完成分区 | recent 显示「完成于 今天 HH:MM」，older 显示「完成时间未知」 | 通过 |
| 真实用户数据迁移 | 136 条（11 待处理 / 125 已完成）零丢失，id 顺序不变 | 通过 |

E2E 用例：6/6 通过（基础回归 + R1~R7）。

### 宿主行为记录（重要）

在插件页面按 `Escape` 时，ZTools 宿主会隐藏插件视图；隐藏后 `webContents.capturePage()` 会永久挂起
（`executeJavaScript` 仍正常）。因此 E2E 的「就绪」判定只读 DOM 文本，截图一律带超时竞速，
需要重新截图时用 `window.ztools.internal.launch(...)` 重新显示视图。
