<div align="center">

<img src="public/logo.png" alt="ZTools 提供商 Logo" width="120">

# ZTools 提供商

**OCR、翻译的一整套解决方案，为 ZTools 增加更多更方便的能力**

_本机 OCR · AI 识别 · 表格校对 · LaTeX 公式 · 五种翻译服务 · 代码命名_

[![版本 1.4.0](https://img.shields.io/badge/v-1.4.0-blue)](CHANGELOG.md) [![Windows、macOS 和 Linux](https://img.shields.io/badge/OS-Win%2FmacOS%2FLinux-blue)](#平台与安装) [![ZTools 插件](https://img.shields.io/badge/ZTools-%E6%8F%92%E4%BB%B6-orange)](https://github.com/ZToolsCenter/ZTools)

</div>

## 界面与演示

<div align="center">
  <video src="https://github.com/user-attachments/assets/f727d228-0f42-43e0-bdbb-89e608e66923" style="border-radius: 8px" controls muted playsinline preload="metadata" width="100%"></video>
  <p><i>逐行校对 → 全文翻译 → 编辑表格 → 搜索历史 → 调整窗口高度</i></p>
  <a href=".github/assets/f-provider-demo.mp4"><img style="border-radius: 8px" src=".github/assets/preview-ocr.png" alt="在 ZTools 中逐行校对英文通知，原图同步高亮周五的开会时间" width="100%"></a>
  <p><i>逐行校对 · 鼠标移到识别结果上，原图会高亮对应的那一行。点击即可复制。</i></p>
  <img style="border-radius: 8px" src=".github/assets/preview-translate.png" alt="会议通知的英文原文在上方，微软翻译返回的中文译文在下方" width="100%">
  <p><i>全文翻译 · 从识别页带入原文，核对译文后可以直接返回原图。</i></p>
  <img style="border-radius: 8px" src=".github/assets/preview-table.png" alt="会议室清单恢复为五行四列的表格，白鹭厅的楼层已改成办公楼 2F" width="100%">
  <p><i>表格校对 · 把「办公楼二层」改成「办公楼 2F」，切到 Markdown 就能看到修改后的源码。</i></p>
</div>

## 它解决什么问题

收到一张英文会议通知，想确认开会时间，可以在 ZTools 里选「识别图片并翻译」。如果只需要其中一句，先用「识别图片文字」，再选中那句话翻译。遇到截图里的会议室清单，切到「表格」校对几格，就能整表粘贴到 Excel 或 WPS。

其他插件也能通过 ZTools 调用这里的 OCR 和翻译服务。配置一次，就能在多个入口复用。

## 常用入口

在 ZTools 主搜索框输入 `ZTools 提供商` 打开工作区。图片和选中文本对应的命令会在传入内容后出现。

| 手头的内容 | 在 ZTools 中选择 | 接下来可以做什么 |
| --- | --- | --- |
| 屏幕上的一块区域 | `截图识别文字` / `截图识别并翻译` | 框选后校对文字，或直接看译文 |
| 一张图片 | `识别图片文字` / `识别图片并翻译` | 识别全文，也可以切换到「表格」 |
| 数学公式 | `公式识别` / `识别图片公式` / `截图识别公式` | 对照排版预览，编辑 LaTeX 源码 |
| 一段文字 | `翻译` | 自动带入原文，切换服务或语言 |
| 变量名或一段中文 | `代码翻译` | 选择命名风格，按回车粘贴到原来的光标位置 |

第一次从普通入口打开工作区时，会自动播放 8 步新手指南，带你看一遍识别、翻译、历史与设置入口；按 `Esc` 或点「跳过引导」可随时退出。之后可以从顶部「新手指南」重看引导或查看准备清单。

## 核心能力

### 文字、公式与表格

- **文字**　可拖入、粘贴或选择图片。「段落」适合合并换行、修改文字，「逐行校对」保留原始分行。本机识别可选微信 OCR 或 RapidOCR，都支持对照原图定位。
- **公式**　上方看原图，下方看公式预览和可编辑源码。复制时可以选 LaTeX、行内公式 `$…$` 或独立公式 `$$…$$`。
- **表格**　直接编辑单元格，或选中单元格后删除整行、整列。复制为「表格」可按行列粘贴到电子表格，也可以复制 Markdown 或 HTML。
- **切换与对照**　拖动中间的分隔条调整原图高度，或收起原图扩大编辑区。同一张图片在不同模式和引擎下分别保留结果与编辑稿。

### 翻译与代码命名

打开自动翻译后，停止输入 1 秒就会翻译。可以让插件自动选择目标语言，也可以指定两种语言后互换。由识别页进入时，点「返回原图」能继续校对。

选中 `user profile settings` 后调用「代码翻译」，可以得到 `userProfileSettings`、`UserProfileSettings`、`user_profile_settings` 和 `USER_PROFILE_SETTINGS` 等候选。纯 ASCII 输入直接转换，中文会先尝试翻成英文。支持 9 种命名风格，常用的可以移到最前面。

### 历史与工作区

「历史」可以按文字、公式、表格或翻译筛选，也能搜索识别内容、原文和译文。演示里输入 `review`，可以同时找到英文通知和对应的中文翻译。历史里的表格只读，请在识别页完成修改并复制。

在「设置 → 使用偏好」中可以记住上次使用的工作页、调整默认段落显示方式、插件高度和框内字体大小。默认内容高度为 660 px、框内字号为 16 px，拖动滑杆时实时预览，松开后保存；在翻译原文/译文框或结果输入框内按住 Ctrl 滚动滚轮也可以即时调节字号。

### 新手指南

首次从普通入口打开工作区时，会自动播放 8 步引导：放入图片、选择识别内容与方式、校对与复制、翻译、历史和设置。完成或跳过后不再自动弹出；带图片、文本或截图任务的直达入口不会被打断。

顶部「新手指南」页可以重新播放引导，也能查看带实时状态的准备清单（识别方式是否就绪、是否完成首次识别和翻译）、操作步骤和快捷键，并直接跳到对应工作页或服务配置。

## 平台与安装

需要 [ZTools](https://github.com/ZToolsCenter/ZTools) 宿主。可在插件市场搜索「ZTools 提供商」，也可以按下方[开发说明](#开发)从源码构建。

| 功能 | 平台与条件 |
| --- | --- |
| 本机文字、表格和公式识别 | Windows x64、macOS Apple Silicon，首次使用需下载相应引擎（文字和表格可选微信 OCR 或 RapidOCR） |
| 截图命令 | Windows、macOS |
| 翻译、代码命名、历史 | Windows、macOS、Linux。在线翻译需要网络 |
| AI 识别 | 需在 ZTools 配置支持图片输入的视觉模型 |

首次使用，打开插件的 **设置 → 服务管理**，按需要配置即可。

| 要用的服务 | 准备工作 |
| --- | --- |
| 本机文字与表格（微信 OCR） | 下载微信 OCR 引擎，约 80 MB。无需安装微信 |
| 本机文字与表格（RapidOCR） | 下载 RapidOCR 引擎，约 32 MB，含 PP-OCRv6 模型与 ONNX Runtime |
| 本机公式识别 | 单独下载 LaTeX 引擎和模型，约 180 MB |
| 微软、谷歌翻译 | 无需填写密钥，需能访问对应服务 |
| 百度、有道翻译 | 百度填写 AppID 和 AppKey，有道填写 AppKey 和 AppSecret |
| AI 翻译、AI 识别 | 复用 ZTools 的模型。AI 翻译可用宿主默认模型，三种 AI 识别模式共用所选视觉模型 |

遇到拖图被拦截、服务不可选或引擎未安装，可从插件右上角打开「常见问题」。

## 快捷键

`Mod` 在 macOS 上为 `⌘`，在 Windows 和 Linux 上为 `Ctrl`。

| 场景 | 按键 | 操作 |
| --- | --- | --- |
| 识别页 | `Mod+V` | 粘贴图片 |
| 表格单元格 | `Enter` / `Esc` | 确认 / 取消本次编辑 |
| 翻译原文框 | `Mod+Enter` | 立即翻译 |
| 代码翻译 | `↑` / `↓` 或 `Shift+Tab` / `Tab` | 切换候选 |
| 代码翻译 | `Shift+↑` / `Shift+↓` | 调整并记住候选顺序 |
| 代码翻译 | `Enter` / `Mod+C` / `Esc` | 粘贴 / 复制当前候选 / 退出 |

## 数据与隐私

- **本机识别**　在引擎安装完成后，文字、表格和公式可离线识别（微信 OCR 或 RapidOCR）。敏感图片建议使用本机识别，并留意本地历史记录。
- **在线翻译**　原文会发给所选服务。「识别并翻译」也会发送识别出的文字。只需翻译一部分时，可在段落里选中后点「翻译选中」。
- **AI 识别**　图片会发给所选视觉模型。默认先上传到 `img.scdn.io`，持有链接的人可能查看图片。可在「服务管理 → 图片传输」关闭图床，改为直传模型。备用图床 Litterbox 默认关闭，开启后仅在主图床上传失败时尝试，图片保留 1 小时。
- **历史与配置**　插件通过 `ztools.dbStorage` 保存设置、服务凭据和历史记录。识别历史可能包含原图。默认保留最近 100 条，最多 5000 条。「永久保留」只取消时间限制，超过条数上限仍会移除最早的记录。

## 供其他插件调用

在 ZTools 的提供商设置中选择默认 OCR 和翻译服务后，其他插件可以直接调用宿主接口。

```js
const { text, blocks } = await ztools.ocr('/path/to/notice.png')
const result = await ztools.translate(text, { from: 'auto', to: 'zh-CN' })
```

[插件清单](public/plugin.json)和[注册实现](public/preload/services.js)中有 8 个提供商。OCR 包括 `ocr`（微信 OCR）、`rapidocr`（RapidOCR）和 `ai-ocr`，翻译包括 `microsoft`、`google`、`baidu`、`youdao`、`ai-translation`。公式与表格是插件内的识别模式。微信 OCR 和 RapidOCR 都可返回带行坐标的 `blocks`，消费方应兼容仅返回 `text` 的服务。

## 开发

```bash
npm ci                          # 安装锁定版本的依赖
npm run dev                     # 本地开发入口 http://localhost:5179
node scripts/test-ocr-table.mjs  # 表格识别、编辑与复制回归测试
node --test scripts/test-tour.mjs # 新手指南步骤与 data-tour 锚点校验
npm run build                   # 类型检查并构建到 dist/
```

在 ZTools 的插件开发功能中加载 `dist/plugin.json`，开发入口由清单的 `development.main` 指向本地服务。要验证正式构建，可将 `dist/` 作为插件目录导入。宿主命令、原生引擎和提供商调用需在 ZTools 中验证。

仅开发界面时可直接使用已发布的识别引擎。自行构建原生模块和公式模型的步骤见[发布工作流](.github/workflows/release.yml)。版本变化见[更新日志](CHANGELOG.md)。

## 致谢

感谢 [ZTools](https://github.com/ZToolsCenter/ZTools) 提供插件与服务接口，[STranslate](https://github.com/ZGGSONG/STranslate) 提供翻译实现参考，以及 [RapidOCR](https://github.com/RapidAI/RapidOCR)、[PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR)、[RapidLaTeXOCR](https://github.com/RapidAI/RapidLaTeXOCR)、[LaTeX-OCR](https://github.com/lukas-blecher/LaTeX-OCR) 和 [KaTeX](https://katex.org/) 提供文字识别、公式识别与排版支持。
