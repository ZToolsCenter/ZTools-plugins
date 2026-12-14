# z剪切板

z剪切板（开发者 max.xu，版本 1.0.0）支持搜索、收藏及复制和粘贴历史记录，并提供常用信息、常用网站管理。[功能与截图](src-ztools/README.md)

## 开发与构建

```bash
npm install
npm run dev
npm run build
npm test
```

开发时在 ZTools 导入 `src-ztools/plugin.json`，然后搜索「z剪切板」或「剪贴板」。构建后的页面在 `src-ztools/dist/`，安装或打包时使用整个 `src-ztools/`。

## 许可证

派生自 ZToolsCenter/ZTools-plugins 的 clipboard 插件（MIT License，Copyright © 2025 ZToolsCenter）。二次开发部分同样遵循 MIT License，原版权与许可声明见 `LICENSE`。

运行 `npm run test:e2e` 前，设置 `ZTOOLS_E2E_EXECUTABLE_PATH` 为当前 ZTools 的可执行文件绝对路径。使用源码宿主时再提供 `ZTOOLS_E2E_APP_ROOT` 和已启动的 `ZTOOLS_SETTING_DEV_SERVER_URL`。
