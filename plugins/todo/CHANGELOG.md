# Changelog

## 2.0.0 - 2026-12-12

### Added

- **R1 拖动排序**：待处理列表支持 HTML5 拖拽排序，拖动落点显示插入线，顺序立即写回
  `items` 数组并持久化；键盘兜底 `Alt+↑` / `Alt+↓` 上移 / 下移。
- **R2 性能优化**：写入改为 250ms 防抖（卸载 / 退出时冲刷），搜索输入防抖 120ms，
  已完成按「近三天 / 更早」分批渲染（首批 40 / 20 条 + 加载更多），选中滚动改用
  `scrollTop` 计算，编辑框改用模板 ref 定位。150 条数据下打开、搜索、勾选不再卡死。
- **R3 多行输入**：新建与编辑改用自适应多行 `textarea`（1~8 行），任务卡片以
  `white-space: pre-wrap` 原样换行展示；单条文本上限从 1000 提升到 4000 字符。
- **R4 完成日期**：勾选完成时记录 `completedAt`，已完成列表分「近三天 / 更早」两组，
  卡片显示「完成于 今天 14:08 / 昨天 09:12 / 12月3日 18:40」。
- **R5 侧边栏收窄**：宽度 208px → 148px，窄屏（<720px）收为 60px 图标栏，
  分组项与内边距收紧，计数徽标右对齐。
- **R6 设置说明对齐**：设置面板重写为四个开关（渲染 Markdown、显示创建时间、
  显示完成时间、已完成按时间分区），快捷键表与实际绑定逐条一致（含拖动、
  `Alt+↑↓`、`Ctrl+Enter`），新增数据区显示条目数与存储键。
- **R7 Ctrl+Enter 换行**：新建框与编辑框统一为 `Enter` 提交 / 保存，
  `Ctrl+Enter`（含 `Cmd+Enter`、`Shift+Enter`）插入换行。
- 新增 `src/todo/date.ts`（完成日期格式化与近三天判定）与
  `src/todo/useTodoList.ts`（列表状态、分组、分页、排序）。
- 新增 `src/components/TaskCard.vue`，任务卡片从 `App.vue` 拆出，配合 `v-memo` 降低重渲染成本。
- E2E 用例重写：覆盖 R1~R7 与性能冒烟，使用隔离数据目录，不触碰真实用户数据。

### Changed

- **存储键不变**：仍为 `todo-plugin-state-v1`，插件 `name` 仍为 `todo`，
  命名空间与既有用户数据完全兼容。
- **旧数据自动迁移**：`version: 1 → 2`，迁移只补 `completedAt` 字段
  （旧已完成任务为 `null`，归入「更早」并显示「完成时间未知」），
  不改 `id` / `text` / `createdAt` / `done`，不丢条目、不改顺序。
- 设置项新增 `showCompletedAt` 与 `groupDoneByDate`，读取旧设置时自动补默认值。
- 快捷键表中「新建任务」由 `Tab` / `Ctrl+N` 承担，新建框 `Enter` 改为提交。
- **仓库目录规范化**：截图移至 `screenshots/`（对齐上游 `plugins/<name>/screenshots`），
  规划文档归入 `docs/`，`src-ztools/dist/` 不再入库（由上游 CI 构建），
  `.gitignore` 改为白名单式；新增 `docs/DEVELOPMENT-NOTES.md` 记录开发与发布经验。

### Fixed

- 修复连续勾选时同步写盘阻塞渲染导致的卡死。
- 修复已完成任务全部一次性渲染导致的滚动与选中卡顿。
- 修复 `scrollIntoView` 平滑滚动与选中态叠加造成的跳动。
- 修复已完成任务缺少完成时间、无法按时间分组的问题。

## 1.0.0 - 2026-11-06

### Added

- 双分组待办清单：仅「待处理」与「已完成」，任务勾选后自动移入已完成，取消勾选自动移回待处理
- 底部输入框新建任务，支持编辑（Enter / i）、删除（dd / Delete）、搜索过滤与实时分组计数
- 设置面板（? 打开、Esc 关闭）：渲染 Markdown、显示创建时间、两段确认清空已完成任务
- Vim 风格快捷键：j/k、h/l、Space、Tab / Ctrl+N、/、dd、gg / G、?、Esc
- 数据与设置通过 ztools.dbStorage 持久化，重进插件后自动恢复；宿主不可用时开发预览回退 localStorage
- 独立设计的插件 Logo（源文件 logo.svg），界面适配宿主主题色、暗色模式与窄窗口
