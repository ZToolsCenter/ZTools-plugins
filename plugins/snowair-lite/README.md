# 轻雪截图 SnowAir

在 Windows 的 ZTools 中输入「轻雪截图」或「SnowAir」并回车，拖动鼠标框选区域。然后用轻雪工具栏标注、复制或保存，按 Esc 取消。可在 ZTools 的全局快捷键设置中把「轻雪截图」绑定到自己常用的按键。

| 搜索词 | 框选后的操作 |
| --- | --- |
| 轻雪截图 | 标注、复制或保存 |
| 轻雪长截图 | 滚动截取长图 |
| 轻雪贴图 | 在桌面置顶选区 |
| 轻雪文字识别 | 识别选区文字，首次使用可能需要下载模型 |
| 轻雪录屏 | 打开录屏工具栏，确认后开始录制 |

这是社区适配插件，与 SnowAir 官方无隶属关系。它调用 [CM-idea 发布的 SnowAir Lite v0.1.33](https://github.com/CM-idea/SnowAir/releases/tag/v0.1.33-lite)，通过单次截图模式与现有托盘程序共存。无需另装轻雪。启动轻雪后，插件会请求 ZTools 立即释放当前渲染进程。下次使用时重新加载，已打开的轻雪窗口不受影响。

## 程序与数据

插件仅用本机 SnowAir 的 local.json 中的 state.autoStartExe 定位已登记程序。文件大小和 SHA-256 与指定版本一致时优先复用，否则启动随包附带的原版程序。内置副本使用关闭自启的便携配置。轻雪本身仍会使用其本机数据目录，截图历史、剪贴板、OCR 和录屏行为由轻雪管理。插件不上传截图，不注册快捷键，不传递搜索内容给可执行文件。

## 构建

使用 Node.js 20 或更高版本。在本目录运行 npm run build，从上游发布页下载并核验原版程序，生成 dist。离线构建可通过环境变量 SNOWAIR_LITE_EXE 指定同版本文件。运行 npm test 验证命令、参数和安装包内容。ZTools 市场构建脚本会打包 dist。该目录可直接用于 ZTools 开发调试。

SnowAir 程序和图标版权归 CM-idea 所有。图标从上游 Native/Src/Res/icons/snowair-tray.svg 转换为 PNG。程序未经修改，原始声明和许可见 NOTICE 和 LICENSE。本目录新增的 ZTools 适配代码可按市场仓库的 MIT 许可或 Apache-2.0 许可使用。上游程序、图标和第三方组件保留原许可。
