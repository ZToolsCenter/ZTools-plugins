# 二维码工具（qr-tool）

ZTools 插件：输入文本或网址实时生成二维码，选择 / 拖入 / 粘贴图片解析二维码内容，并保留本地的生成与解析记录。

## 功能

- **生成二维码**：输入文本、网址或任意内容，右侧实时预览；可调尺寸、容错级别、前景色 / 背景色；支持保存 PNG、复制图片、复制文本、打开链接。
- **解析二维码**：点击选择、拖入图片或 `Ctrl / ⌘ + V` 粘贴截图；自动识别一张图里的多个二维码；结果可复制、打开链接、一键转去重新生成。
- **记录**：生成记录与解析记录分开保存，只存文本与元信息（不存图片），相同内容只保留最新一条，最多 50 条；支持复用、删除、清空。记录仅存于本机。
- **入口**：搜索「二维码」「生成二维码」「识别二维码」「二维码记录」，或在搜索框直接输入网址；粘贴图片时会出现「识别图片中的二维码」。

## 开发

```bash
cd plugins/qr-tool
npm install
npm run logo     # 生成 logo.png（首次或需要更换时执行）
npm run dev      # http://127.0.0.1:15241/
```

在 ZTools 中开发调试时，把插件目录指向本目录即可，`plugin.json` 的 `development.main` 已指向上面的开发地址。

## 构建

```bash
npm run build
npm test
```

构建产物在 `dist/`，包含：

```
dist/
├── index.html
├── assets/
├── preload.js        # 由 public/ 原样拷贝，CommonJS，不压缩
├── package.json      # {"type":"commonjs"}，保证 preload 以 CommonJS 加载
├── plugin.json       # 构建时从项目根目录拷贝
└── logo.png
```

`plugin.json` 与 `package.json` 版本号必须一致，构建时会校验，不一致直接报错。

## 目录结构

```
qr-tool/
├── plugin.json          # 插件清单（唯一来源，构建时拷入 dist）
├── logo.png
├── index.html
├── vite.config.js
├── public/
│   ├── preload.js       # 本地文件读写能力
│   └── package.json     # {"type":"commonjs"}
├── src/
│   ├── main.js
│   ├── App.vue          # 两 Tab 容器、入口参数分发、底部记录区布局
│   ├── bridge/ztools.js # ztools API 封装 + 浏览器降级
│   ├── core/
│   │   ├── contentType.js  # 内容类型识别
│   │   ├── format.js       # 时间 / 文本格式化
│   │   ├── history.js      # 记录存储（可注入 storage，便于单测）
│   │   ├── qrEncode.js     # 二维码生成
│   │   └── qrDecode.js     # 二维码解析
│   ├── components/
│   │   ├── TabBar.vue
│   │   ├── GeneratePanel.vue
│   │   ├── DecodePanel.vue
│   │   └── HistoryPanel.vue
│   └── styles/index.css
├── scripts/make-logo.mjs
└── tests/unit/
```

## 实现说明

- **本地能力只放在 preload**：`preload.js` 仅暴露 `savePngFile` 与 `readImageAsDataUrl`，使用 `node:fs` 做 PNG 落盘和图片读取；UI 逻辑全部在渲染进程，preload 保持 CommonJS 可读源码。
- **记录存储**：优先使用 `ztools.dbStorage`，在普通浏览器中降级到 `localStorage`，两者都不可用时退化为内存存储。`HistoryStore` 通过注入 storage 适配器实现，单测无需 Electron 环境。
- **主题**：读取 `ztools.getThemeInfo()` 与系统 `prefers-color-scheme`，统一写到 `<html data-theme>`，样式只依赖 CSS 变量。
- **纯 JS 依赖**：`qrcode` 负责生成、`jsqr` 负责解析，无原生模块，三端一致。
- **识别策略**：先整图扫描，再放大 1.6 / 2.2 倍重试，最后按九宫格分块扫描，兼顾小图和一张图多个二维码。

## 隐私

二维码生成、识别与记录全部在本机完成，不发起任何网络请求，也不上传图片或文本。
