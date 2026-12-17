<div align="center">

<img src="public/logo.png" alt="速贴备忘 Logo" width="120">

# 速贴备忘 snap-memo

**ZTools 备忘插件：毫秒级检索保存的文字与片段，回车直接粘贴到当前应用**

_拼音搜索 · 图文混排 · OCR 检索 · 序号快贴 · 占位符 · 富文本编辑_

[![版本 1.1.0](https://img.shields.io/badge/v-1.1.0-blue)](CHANGELOG.md) [![Windows、macOS 和 Linux](https://img.shields.io/badge/OS-Win%2FmacOS%2FLinux-blue)](#平台与安装) [![ZTools 插件](https://img.shields.io/badge/ZTools-%E6%8F%92%E4%BB%B6-orange)](https://github.com/ZToolsCenter/ZTools)

</div>

## 📸 界面

<div align="center">
  <video src="https://github.com/user-attachments/assets/270f605d-ba69-4dc6-8786-43f9498ae490" autoplay muted loop playsinline controls width="100%"></video>
  <p><i>完整演示 · 呼出速贴备忘 → 拼音检索 → 回车即贴 → 序号快贴 → 填写占位符</i></p>
  <img src=".github/assets/preview-list.png" alt="ZTools 中的速贴备忘主界面，显示分组、置顶模板和常用命令" width="100%">
  <p><i>备忘列表 · 按分组浏览，置顶常用模板，点击命令片段即可复制。</i></p>
  <img src=".github/assets/preview-search.png" alt="在 ZTools 搜索栏输入 zj 后的备忘列表" width="100%">
  <p><i>拼音检索 · 在 ZTools 搜索栏输入 <code>zj</code>，找到「今日工作总结模板」，按回车粘贴。</i></p>
  <img src=".github/assets/preview-quick.png" alt="按住 Alt 后，可粘贴的片段上方显示序号，git push 对应数字 6" width="100%">
  <p><i>序号快贴 · 按住 <code>Alt</code> 查看序号。图中按 <code>Alt + 6</code> 就能单独粘贴 <code>git push</code>。</i></p>
</div>

## 它解决什么问题

常用的文本片段——地址、账号、命令行、回复话术、代码模板——每次都要翻聊天记录或笔记找一遍。速贴备忘把它们放在 ZTools 主搜索栏触手可及的地方：**呼出 → 输入关键词 → 回车**，内容直接粘贴到你正在打字的应用里，中间不需要复制这一步。

## 核心能力

### 检索

- **多路匹配**：标题、正文、标签、分组名、触发词，以及图片里的文字（OCR）；支持排除词（`会议 -延期`）与引号精确短语（`"west lake"`）
- **拼音搜索**：全拼与首字母均可（`huiyi` / `hyyq` 命中「会议」），大小写、全半角自动归一
- **智能排序**：置顶优先，其余按使用频率 × 最近活跃（frecency）排列，新建未用的条目不会沉底
- **大数据量**：条目超过 300 条自动启用虚拟滚动，1000 条数据下连续输入检索不掉帧

### 粘贴

- **回车即贴**：粘贴到前台应用，宿主不支持时自动降级为复制；`Shift+Enter` 仅复制
- **序号快贴**：按住修饰键（默认 `Alt`，可换）显示每个片段的序号键帽，`Alt+数字/字母` 直接粘贴某个片段，不必先选中整条
- **快捷复制**：`` `反引号` `` 标记的代码渲染为 chip，单击即复制；没写反引号的内容也会自动识别链接、邮箱、手机号、IP、日期时间、文件路径、命令行、验证码、地址等，加虚线下划线提示，点击即复制（识别只发生在本地，可对单条忽略或整体关闭）
- **占位符**：粘贴时动态求值——`{date}` `{clipboard}` `{uuid}` `{random:1-100}` `{input:姓名=张三}`（弹框填写）、偏移日期 `{date+1m}` 等，详见[占位符语法](#占位符语法)

### 编辑与组织

- **富文本正文**：标题、列表、引用、加粗、行内代码、文字颜色、链接、代码块（语法着色）、表格；从网页复制的带格式内容自动白名单清洗后保留格式
- **图文混排**：图片直接贴进正文，与文字原地排版；截图粘贴或拖入即存，同图去重
- **敏感标记**：选中任意文字标记为敏感，列表中以遮罩展示，点眼睛临时查看、点片段复制明文
- **分组 / 标签 / 置顶 / 触发词**：分组带颜色，标签带联想；给备忘设置触发词后，在主搜索栏输入即可免开界面直接粘贴
- **批量操作**：`Mod+A` 多选，批量移动、加标签、删除（可撤销）；导入导出支持 JSON / Markdown / CSV 往返，以及从 Espanso、Alfred、备忘快贴等迁移

### 图片与 OCR

- 图片按内容哈希存为本地文件，数据库只留元数据；缩略图走独立管线，滚动不解码原图
- 悬浮缩略图弹出快览：复制、全屏（滚轮缩放、翻页）、用系统看图软件打开
- 开启 OCR 后，保存图片时自动调用 ZTools OCR 提供商逐张识别，识别文字参与检索——**识别过的截图用文字就能搜到**

### 外观

明暗主题跟随宿主，另有五套界面风格（石墨 / 侘寂 / 复古 / 野兽派 / 铅笔手绘）自由组合。首次安装自动播放新手引导，`F1` 随时查看快捷键帮助、可重看引导。

## 平台与安装

需要 [ZTools](https://github.com/ZToolsCenter/ZTools) 宿主（Windows / macOS / Linux）。地址识别模型按平台-架构分发（六份产物自动选择），没有适配产物的平台会明确提示并停用该类型，其余功能不受影响。

安装方式任选其一：

- **从插件市场**：在 ZTools 插件市场搜索「速贴备忘」（如已上架）
- **离线安装**：克隆本仓库后执行 `npm run build`，将 `release/snap-memo/` 打包为 `.zpx` 或以目录方式导入 ZTools

## 占位符语法

| 占位符 | 结果示例 |
|---|---|
| `{date}` `{time}` `{datetime}` `{weekday}` | 2026-10-25 / 14:30:08 / 2026-10-25 14:30:08 / 星期日 |
| `{date:YYYY/MM/DD}` `{time:HH点mm分}` | 2026/10/25 / 14点30分 |
| `{date+1}` `{date-1w}` `{date+1m}` `{date+1y}` | 明天 / 一周前 / 下个月 / 明年 |
| `{timestamp}` | 1792353008123（毫秒） |
| `{random:1-100}` `{random:6}` | 闭区间随机整数 / n 位随机数字串 |
| `{choice:甲\|乙\|丙}` | 随机取一项 |
| `{clipboard}` | 粘贴时的剪贴板文本 |
| `{uuid}` | 随机 UUID v4 |
| `{input:姓名}` `{input:工号=0001}` | 粘贴前弹填写框，支持默认值 |
| `[ADD]` | 格式串内方括号包裹字面量，不参与替换 |
| `\{date}` | 字面量 `{date}`（反斜杠转义） |

未知花括号（如代码里的 `${x}`）原样保留，不会破坏代码片段。

## 快捷键

`Mod` 在 macOS 为 `⌘`，其余平台为 `Ctrl`。面板内按 `F1` 查看完整帮助。

| 操作 | 快捷键 |
|---|---|
| 移动选中 / 跳到首末条 / 翻页 | ↑ / ↓ · Home / End / PageUp / PageDown |
| 粘贴 / 仅复制 | Enter / Shift+Enter |
| 粘贴第 N 个片段 | 快贴修饰键 + 1~9（其后 a~z，共 35 个） |
| 切换分组 | Tab / Shift+Tab |
| 新建 / 编辑 / 创建副本 | Mod+N / Mod+E / Mod+Shift+D |
| 编辑器内保存 | Mod+Enter（Mod+Shift+Enter 保存并新建） |
| 加粗 / 斜体 / 行内代码 / 链接 | Mod+B / Mod+I / Mod+E / Mod+K |
| 多选 | Mod+A（Space 切换选中） |
| 置顶 / 删除（可撤销） | Mod+Shift+P / Delete |
| 撤销 | Mod+Z |
| 聚焦搜索 | / 或 Mod+F |
| 逐层返回 / 退出 | Esc（弹窗 → 多选 → 清搜索 → 退出） |

## 数据与隐私

- 文字数据仅存于 ZTools 本地数据库；图片像素按 SHA-256 内容哈希存成本机文件，同一张图只存一份，不随同步扩散
- 富文本入库前经白名单归一：`script` / `style` / 事件属性一律丢弃，链接只放行 `http(s)` / `mailto` / `tel`，不联网抓图
- 敏感标记是显示层遮罩，不是加密；如需加密请配合宿主或系统级方案
- 插件自身不含遥测；网络请求仅限首次字体下载（npmmirror）、地址模型下载（GitHub Release，可在设置中不启用）与 OCR（开关开启时经宿主转发到你配置的提供商）
- 导入导出走受控文件接口：白名单扩展名 + 16MB 上限 + 原子写入

## 开发

要求 Node.js ≥ 18。

```bash
npm install
npm run dev        # 浏览器 mock 开发（http://localhost:5183，localStorage 充当存储）
npm run test       # Vitest 单元测试
npm run typecheck  # vue-tsc 类型检查
npm run lint       # ESLint
npm run build      # 类型检查 + 构建 + 生成 release/snap-memo
```

在 ZTools 中调试：`public/plugin.json` 的 `development.main` 已指向 `http://localhost:5183`，用「插件开发」载入本目录即可热更新。架构说明见 [docs/PLAN.md](docs/PLAN.md)。

## 许可

[MIT](LICENSE)
