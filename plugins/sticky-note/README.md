# 悬浮便签

在 ZTools 中管理普通 Markdown 便签和待办便签。每张便签都可以在桌面上独立浮动，记住配色、透明度、置顶状态和窗口位置。

## 截图

### 主界面（浅色）

![悬浮便签浅色主界面](assets/screenshots/home.png)

### 主界面（深色）

![悬浮便签深色主界面](assets/screenshots/home-dark.png)

### 悬浮窗

![独立的 Markdown 便签悬浮窗，展示快速入门和贴边收起按钮](assets/screenshots/floating-note.png)

## 使用

- 搜索「便签」打开列表，点击右上角加号选择便签类型。
- 搜索「新便签」进入普通便签编辑，使用 `Ctrl/Cmd + S` 保存。双击普通便签可再次编辑。
- 双击待办标题或任务开始编辑，用 Enter 新增任务或切换到任务列表。
- 点击浮窗右上角的收起图标，可将便签收起到最近一侧的屏幕边缘。点击露出的边条恢复。
- 搜索「批量打开便签」，打开最近创建的最多五张便签。

## 构建

```sh
npm ci
npm run build
npm test
```

导入 `src-ztools/plugin.json` 即可在 ZTools 中加载生产构建。使用 `npm run dev` 可运行开发入口。两种入口都从本地加载 Vditor 资源。

真实宿主测试运行 `npm run test:e2e`。通过 `ZTOOLS_E2E_EXECUTABLE_PATH` 指定当前 ZTools 宿主，开发宿主另设 `ZTOOLS_E2E_APP_ROOT`。提供 `ZTOOLS_STICKY_LEGACY_DIR` 可额外验证从 1.0.13 升级后读写原版便签。

便签沿用 `sticky-note` 插件标识和 `note-doc-` 文档前缀，旧版保存的便签无需重新导入。
