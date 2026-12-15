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

## 隐私与安全

插件的剪贴板历史由 ZTools 主程序保存在本机，收藏、常用信息、常用网站与操作偏好通过 ZTools 本地存储接口保存。插件不发起网络请求、不上传数据、不读取账号令牌，只使用宿主开放的剪贴板与本地存储 API。详细说明（含数据清除方式与云同步说明）见 [功能文档](src-ztools/README.md#隐私与安全)。

## 许可证

派生自 ZToolsCenter/ZTools-plugins 的 clipboard 插件（MIT License，Copyright © 2025 ZToolsCenter）。二次开发部分同样遵循 MIT License，原版权与许可声明见 `LICENSE`。

运行 `npm run test:e2e` 前，设置 `ZTOOLS_E2E_EXECUTABLE_PATH` 为当前 ZTools 的可执行文件绝对路径。使用源码宿主时再提供 `ZTOOLS_E2E_APP_ROOT` 和已启动的 `ZTOOLS_SETTING_DEV_SERVER_URL`。
