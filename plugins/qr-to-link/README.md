# 二维码转链接（ZTools 插件）

基于 Vue 3 + TypeScript + Vite 开发的 ZTools 插件，支持桌面截屏识别、剪贴板粘贴、本地图片拖入/选择，以及单图多二维码（3~5 个及以上）识别与逐条选择复制。

## 功能特性

- **桌面截屏转链接**：输入 `截屏扫码` / `扫一扫` / `qrscan` 或点击面板「截屏识别」按钮，调用 `ztools.screenCapture` 框选桌面任意区域即刻解码。
- **单图多码识别**：采用迭代遮罩扫描，单张图片可识别多个清晰二维码，并在预览图上叠加 `#1`、`#2`、`#3` 编号框与右侧结果卡片双向联动高亮。
- **快捷结果操作**：单条复制、一键复制全部、浏览器打开安全链接（仅放行 `http`/`https`）、一键粘贴回原活动窗口（`hideMainWindowPasteText`）。
- **多入口触发**：支持 ZTools 搜索框直接粘贴图片（`type: "img"`）、粘贴图片文件（`type: "files"`）、面板内 `Ctrl+V` 粘贴与拖拽上传。
- **历史记录与主题适配**：自动保存最近 20 条识别记录，跟随 ZTools 深浅色主题自动切换。

## 开发与构建

```bash
# 安装依赖
npm install

# 运行单元测试（含单图 5 码识别验证）
npm test

# 本地开发预览
npm run dev

# 构建插件产物（输出至 dist/）
npm run build
```

## 在 ZTools 中加载

1. 运行 `npm run build` 生成完整的 `dist/` 目录（内含 `plugin.json`、`preload.js`、`logo.png`、`index.html` 与前端静态资源）。
2. 在 ZTools 开发者模式中选择 `dist/plugin.json` 加载测试（或开发期加载根目录 `plugin.json` 并同时运行 `npm run dev` 热更新）。
3. 准备发布到 ZTools 插件中心时，初始化 Git 并提交后执行 `ztools publish`。
