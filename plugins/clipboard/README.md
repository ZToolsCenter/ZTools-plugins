# 剪贴板历史管理

剪贴板插件支持搜索、收藏及复制和粘贴历史记录。[功能与截图](src-ztools/README.md)

## 开发与构建

```bash
npm install
npm run dev
npm run build
npm test
```

开发时在 ZTools 导入 `src-ztools/plugin.json`，然后搜索「剪贴板」。构建后的页面在 `src-ztools/dist/`，安装或打包时使用整个 `src-ztools/`。

运行 `npm run test:e2e` 前，设置 `ZTOOLS_E2E_EXECUTABLE_PATH` 为当前 ZTools 的可执行文件绝对路径。使用源码宿主时再提供 `ZTOOLS_E2E_APP_ROOT` 和已启动的 `ZTOOLS_SETTING_DEV_SERVER_URL`。
