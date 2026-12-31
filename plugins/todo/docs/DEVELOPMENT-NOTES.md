# 开发经验沉淀（todo 插件 v1 → v2）

> 本文件记录一次完整的 ZTools 插件迭代里真正踩到的坑与可复用的做法。
> 面向下一次开发：先读这里，再读 [PLAN.md](PLAN.md)（需求与验收）与 [../README.md](../README.md)（使用说明）。

## 1. 目录与交付物

- **交付物永远是 `src-ztools/`**：`plugin.json`、`logo.png`（源文件 `logo.svg`）、`preload/` 常驻，页面构建产物进 `src-ztools/dist/`。
- **`src-ztools/dist/` 不提交**。上游 `ZTools-plugins` 仓库里 v1 的插件目录只有清单、Logo、preload，构建产物由仓库 CI（`scripts/build-plugins.js`）执行 `npm ci` + `npm run build` 生成后再打包，本地提交 dist 只会制造噪音 diff。
- **截图放在项目根的 `screenshots/`**，与上游插件目录约定一致（`plugins/<name>/screenshots/`）；不要放 `docs/screenshots/` 这种上游不存在的位置，否则 README 链接与 PR 截图约定会对不上。
- **`.gitignore` 用白名单**：`*` 全忽略 + `!src/`、`!src-ztools/`、`!screenshots/` 逐项放行。理由见第 4 节。
- 规划文档放 `docs/PLAN.md`，不放仓库根，避免和上游插件目录约定冲突。

最终结构：

```text
todo/
├── .gitignore            白名单式忽略
├── README.md             使用说明与快捷键
├── CHANGELOG.md          发布用版本节（CLI 严格校验）
├── docs/
│   ├── PLAN.md           需求、验收、实测数据
│   └── DEVELOPMENT-NOTES.md  本文件
├── screenshots/          界面截图（上游插件目录同名约定）
├── src/                  Vue 源码
├── src-ztools/           可安装插件目录（交付物）
│   ├── plugin.json
│   ├── logo.png / logo.svg
│   ├── preload/{package.json,services.js}
│   └── dist/             构建产物（不提交）
├── tests/e2e/plugin.spec.js
├── playwright.e2e.config.js
├── package.json / package-lock.json
├── index.html / vite.config.js / tsconfig.json
└── node_modules/         依赖（不提交）
```

## 2. 性能：卡死的真正原因

v1 在 150 条数据下会卡死，根因不是「渲染慢」，而是三件事叠在一起：

1. `watch(state, save, { deep: true })` 让任意一次勾选都触发**整状态序列化 + 同步 `dbStorage.setItem`**，而该 key 在 LMDB 里已累计数百个 revision，同步 IPC 直接阻塞渲染线程。
2. 已完成 125 条一次性渲染，没有分组、没有分批。
3. 搜索每次按键都重算并重渲染全表。

v2 的做法：写入防抖 250ms（`onPluginOut`/卸载时 flush）、已完成按「近三天/更早」分区并分批（40/20 条 + 加载更多）、搜索防抖 120ms、`v-memo`、选中滚动改 `scrollTop` 计算、编辑框用模板 ref 而不是 `document.querySelector`。

实测（真实宿主、150 条数据）：打开到可交互 255ms、连续 20 次搜索 338ms、连续勾选 10 次只写盘 2 次。

## 3. 数据兼容：先定「真源」，再谈迁移

- 存储键 `todo-plugin-state-v1` 与插件 `name: "todo"` **都不能改**：改了就是新的命名空间，用户数据全部"消失"。
- 数组顺序就是用户可见顺序（拖动 = 数组重排），不额外引入 `order` 字段，避免两套真源。
- v1 → v2 迁移只**加** `completedAt`（旧数据为 `null`，归入「更早」并显示「完成时间未知」），`id/text/createdAt/done` 与顺序一律不动。
- 迁移前先备份真实用户数据（现有快照：`archive/todo/development-snapshots/2026-12-12/todo-state-latest.json`），迁移后用条数 + 首尾 id 对比验证零丢失。

## 4. 目录卫生：一次真实的发布阻断

v2 开发期间，项目根被塞进了备份数据、解包目录和构建产物；如果直接 `ztools publish`，这些文件会被**原样复制进发布 PR**——CLI 的忽略表只有 `.git`、`node_modules`、`dist`、`build` 等少数目录名，不认识 `scratch/`、`docs/screenshots/` 等。

因此：

- `.gitignore` 改成白名单，任何新增文件默认不发布；
- 备份、解包、一次性脚本统一放工作区级 `scratch/<项目标识>/`（不属于插件项目，用完即删）；历史备份与数据快照归 `archive/<归属>/`，不留在活动项目里；
- 发布前用 `git status --porcelain` 确认待提交清单里只有预期文件。

## 5. 发布链路（ztools CLI 1.3.2）的真实约束

- `ztools publish` 必须在**插件项目根目录**执行（含 `src-ztools/plugin.json`），且该目录必须是 git 仓库。
- 硬性校验：`name` 小写字母/数字/中划线、`version` 必须 `x.y.z`、`CHANGELOG.md` 必须有 `## <version> - YYYY-MM-DD` 且正文非空、Logo 不能等于模板图标、**工作区必须干净**。
- 认证是 GitHub Device Flow：CLI 会打印 8 位验证码并自动拉起浏览器，**必须由用户本人在浏览器里输入验证码授权**，Agent 无法代点。Token 存在 `~/.config/ztools/cli-config.json`，需要 `repo`、`user`、`workflow` 三个 scope。
- 发布时 CLI 会把 fork 克隆（`~/.config/ztools/ZTools-plugins`）的 `main` 同步到 upstream，基于最新 `upstream/main` 重建 `plugin/todo` 分支，再复制工作目录、提交、推送、创建/更新 PR。**已在合并或已关闭的旧 PR 不会被复用**，会开新 PR。
- 复制规则决定了「仓库里有什么 = 用户看到什么」：`dist` 目录被 CLI 跳过，所以 `src-ztools/dist` 既不用提交也不会被发布；上游 CI 负责构建。

## 6. 测试与验收

- 真实 Electron E2E（`ZTOOLS_E2E_EXECUTABLE_PATH` 指向安装版 ZTools，隔离 `ZTOOLS_DATA_ROOT`）是唯一能验证 `ztools.dbStorage`、`onPluginEnter/onPluginOut` 的手段，浏览器预览只能验证渲染。
- **宿主行为**：插件页面按 `Escape` 后宿主隐藏视图，`webContents.capturePage()` 会永久挂起（`executeJavaScript` 仍可用）。所以 E2E 的"就绪"判定读 DOM 文本，截图一律带超时竞速。
- DOM 契约（`.task-card[data-id]`、`.done-section[data-section]`、`.sidebar`、`.switch[data-setting]`）写进 PLAN 后，组件与用例才能并行开发；改名前先改契约。

## 7. 下次开工清单

1. 读 `AGENTS.md` + Skill `develop-ztools-plugin`，确认目录约定没变。
2. 检查上游 `plugins/<name>/` 当前内容，确定这次是 Add 还是 Update，以及有没有需要先 `sync-upstream` 的官方改动。
3. 改代码前先备份真实用户数据，改完后做条数/顺序对比。
4. `npm run build` → `validate_plugin.py` → `node --check preload/services.js` → E2E。
5. `git status --porcelain` 逐条确认，再 `ztools publish`；Device Flow 授权交回用户。
