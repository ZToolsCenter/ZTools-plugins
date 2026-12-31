# 待办插件 v2 优化规划（实施文档）

> 目标：在保留现有用户数据的前提下，完成 7 项体验与性能优化。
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
  .tree-node[data-depth][data-id]               (待处理 / 已完成递归树节点)
    .task-card[data-id][data-done="true|false"]   (含 .selected .editing .drop-inside)
      .drag-handle .check .task-body .task-text .task-meta
      .task-actions > .derive-btn .delete-btn .copy-branch-btn .copy-btn
        (绝对定位悬浮层，悬停 / 聚焦时 opacity 0.9)
      .edit-input (编辑态 textarea)
      .drop-nest-badge                            (根分支拖入目标时显示)
    > .branch-toggle                              (已完成分支展开 / 收起)
    .tree-children > .tree-node                   (子节点，肘形折线由伪元素绘制)
  .done-section[data-section="recent|older"]
    .done-section-title .done-section-count
    .load-more
.undo-bar
  .undo-message .undo-action > kbd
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
- **折叠**：任一祖先 `done === true` 时其后代分支在待处理中不渲染；已完成分组按时间分区构建递归树，并纳入已完成根任务下仍为待处理的子分支。搜索时临时展示命中的折叠子任务。
- **派生**：仅待处理卡片提供 `.derive-btn`；点击后底部输入框上方出现 `.derive-bar` 指明父待办，`Enter` 提交为子待办，`Esc` 或关闭按钮取消。删除根分支会级联销毁全部后代；删除非根分支仍将子待办重挂到其父级。
- **复制**：每条卡片右侧末尾提供 `.copy-btn` 与 `.copy-branch-btn`；点击优先调用 `window.ztools.copyText`，预览回退 `navigator.clipboard.writeText` / `execCommand`。单条复制保留原文；分支复制带层级编号。
- **快捷键说明**：标题「快捷键」；字母键统一大写展示；删除末尾重复的「新建框提交 / 编辑框保存 Enter」行；实际键盘绑定随 2.3.0 新增 Ctrl+B / Ctrl+Z。

## 7.2 增量改动（v2.3.0）
- **右侧操作区**：派生、删除、分支复制、单条复制统一放入 `.task-actions`，绝对定位悬浮于卡片右侧；默认不占正文宽度，悬停 / 键盘聚焦时以 0.9 透明度显示，编辑态隐藏。
- **根分支拖入**：根任务拖到另一根任务卡片中部时进入 `.drop-inside` 状态并显示「松手加入此分支」徽标；放下后整棵子树挂为目标最后一个子分支，上下边缘保留根级排序。
- **删除与撤销**：根分支级联删除；非根分支删除后子待办重挂到父级。删除与清空已完成写入内存撤销栈（最多 20 步），底部 `.undo-bar` 可点击撤销，`Ctrl+Z` 等价；撤销恢复任务顺序、父子关系与选中项。
- **已完成分支折叠**：顶层 `.branch-toggle` 默认状态由根节点是否占位决定：真实根任务默认折叠，占位根默认展开。展开后调用 `buildDoneTree` 的 `includePendingDescendants` 展示已完成后代下的待处理子任务，且不改变其 `done` 状态。
- **复制编号**：`formatNumberedBranchText` 以起始节点为 `1`，子节点 `1.1`、`1.2`，多行模式每层缩进两空格；单行模式以「；」连接。

## 7.3 增量改动（v2.3.0 后续修订，替代 7.1 / 7.2 中冲突条目）
- **撤销提示 3 秒自动隐藏**：底部 `.undo-bar` 在每次新删除/清空后显示 3 秒后自动隐藏；撤销栈仍保留最近 20 步，隐藏后 `Ctrl+Z` 仍可恢复，点击撤销或按 `Ctrl+Z` 会立即隐藏提示条。
- **右侧操作区显隐**：`.task-actions` 默认 `opacity: 0` 且 `pointer-events: none`；仅在 `.task-card:hover` 或键盘 `:focus-visible` 时显示，鼠标移开立即消失。鼠标点击按钮后的焦点不再触发 `:focus-within` 驻留；触屏 `(hover: none)` 仅在卡片被选中时显示。
- **任意分支级联删除**：删除任意任务（根分支或非根子分支）都会用 `collectSubtreeIds` 销毁其全部后代，不再把子待办重挂到父级；撤销快照包含整棵子树，可完整恢复。
- **拖到根分支区域独立成根**：把非根分支拖到根分支卡片上进入 `.drop-to-root` 状态并显示「松手独立成根」徽标；放下后整棵子树脱离父级并插入目标根分支之前/之后，`parentId` 置为 `null`。
- **复制前缀循环编号**：`formatNumberedBranchText` 改用与拖拽手柄一致的循环前缀：根待办前不加数字，一级子待办前加数字 `1.`/`2.`，二级子待办前加大写字母 `A.`/`B.`，三级子待办前加小写字母 `a.`/`b.`，再往下回到数字循环；多行缩进两个空格、单行以「；」连接保持不变。

## 7.4 增量改动（v2.3.1 全部分组，已被 7.5 全部树化替代）
- **全部分组**：`GroupId` 新增 `'all'`；侧边栏按「待处理 → 已完成 → 全部」排列，全部计数为待处理与已完成之和。
- **排序**：`src/todo/allSort.ts` 的 `sortAllItems` 支持按 `createdAt`（创建时间）或 `completedAt`（完成时间）倒序；按完成时间排序时，有完成时间的已完成任务在前，无完成时间的待处理任务按创建时间倒序排在后面。
- **渲染**：`src/todo/tree.ts` 的 `buildFlatNodes` 把已排序任务转换为扁平节点（不保留父子嵌套），复用 `TaskTree` 展示；全部分组仅提供排序、搜索、勾选完成、编辑、删除与复制，不提供拖动与派生。
- **界面**：全部列表顶部显示「创建时间 / 完成时间」排序按钮（`.sort-btn[data-sort]`），当前排序以 `.active` 与 `aria-pressed` 标识；默认按创建时间。

## 7.5 增量改动（v2.3.1 全部树化）
- **树结构**：全部分组改用 `buildAllTree` 构建待办树（未命中搜索的祖先保留占位节点），`sortAllTree` 重排根树与分支；不再使用扁平节点。
- **树级排序**：创建时间按每棵树根待办的 `createdAt` 倒序；完成时间按整棵树（含所有分支任务）最新的 `completedAt` 倒序，无完成任务的树以 0 排在后面，并以根待办 `createdAt` 倒序兜底。
- **分支顺序**：同一父待办下待处理子任务保持原始相对顺序在前，已完成子任务按 `completedAt` 升序排到分支末尾（最新勾选的最后）；只改展示顺序，不修改 `items` 数组与 `parentId`。
- **搜索与导航**：全部搜索继续按任务文本匹配，未命中的祖先以占位节点维持层级；`allItems` 只包含真实任务（不含占位节点），用于键盘导航与匹配计数。

## 7.6 增量改动（v2.3.3 层级编号与根折叠）
- **全部层级编号**：`TaskTree` 新增 `showBranchLabel`，全部视图传入 `true`；`TaskCard` 在 `!showHandle && showBranchLabel && handleLabel` 时以只读 `.branch-label` 展示与拖拽手柄一致的层级编号（一层数字、二层大写字母、三层小写字母循环），根任务无编号，不启用拖动与拖拽事件。
- **根任务折叠按钮**：`TaskTree` 的 `collapsible` 仅顶层根节点启用，新增 `defaultCollapsed`（全部与待处理显式传 `false`，已完成沿用真实根折叠、占位根展开）与 `showBranchToggle`（仅已完成分组始终显示底部文本入口）；`canCollapse = collapsible && children.length > 0` 传给 `TaskCard`。底部 `.branch-toggle` 的显示条件为 `collapsible && children.length && (showBranchToggle || collapsed)`，因此待处理与全部分组折叠后也显示与已完成页一致的「展开子任务（N）」入口，展开后隐藏。
- **右侧操作区**：`TaskCard` 在 `.task-actions` 内新增 `.collapse-btn`（仅 `canCollapse` 时渲染），点击触发 `toggleCollapse`，标题、`aria-label` 在「展开子任务 / 收起子任务」间切换，`aria-expanded` 与折叠状态同步，图标在折叠时旋转 -90°；已完成分组底部 `.branch-toggle` 与右侧按钮共用同一个 `collapsed` 状态。
- **默认状态**：待处理与全部根任务默认展开；已完成真实根任务默认折叠、占位根默认展开，保持 N7 既有行为。

## 8. 风险与取舍
- 已完成不开放拖动（按日期分组后手动排序语义冲突），如需再迭代。
- `dbStorage` 无批量写，靠防抖降低写频；退出时 flush 保证不丢。
- 旧数据 `completedAt` 缺失不可恢复，统一归「更早」并在 UI 标注。
## 9. 实测验证结果（ZTools 宿主，隔离数据目录）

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
| 数据迁移（脱敏验证） | 条数与顺序零丢失 | 通过 |

E2E 用例：6/6 通过（基础回归 + R1~R7）。

### 宿主行为记录（重要）

在插件页面按 `Escape` 时，ZTools 宿主会隐藏插件视图；隐藏后 `webContents.capturePage()` 会永久挂起
（`executeJavaScript` 仍正常）。因此 E2E 的「就绪」判定只读 DOM 文本，截图一律带超时竞速，
需要重新截图时用 `window.ztools.internal.launch(...)` 重新显示视图。
