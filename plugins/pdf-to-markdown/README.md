# ZTools PDF 转 Markdown 插件 (`pdf-to-markdown`)

一款面向科研论文、技术报告与知识库（Obsidian / RAG）的 **ZTools** 本地离线开源插件。  
基于 [MinerU](https://github.com/opendatalab/MinerU) 与 [PyMuPDF4LLM](https://github.com/pymupdf/RAG)，把 PDF 转换为**保留 LaTeX 公式**、**图片自动落盘并按图注规范命名**的干净 Markdown，彻底告别 `data:image/jpeg;base64,...` 污染、公式丢失与双栏串行。

## 核心特性

- **零外部 Node 依赖**：纯原生 HTML / CSS / JS + CommonJS `preload.js`，开箱即用、轻量易二开
- **自动环境探测**：自动扫描本机 Conda / venv / `PATH` 中已安装 `mineru-kit` 或 `pymupdf4llm` 的 Python 环境，也支持手动指定路径
- **三档转换模式可视化切换**：

| 档位 | 底层引擎 | LaTeX 公式 | 双栏排版 | 纯 CPU 参考耗时 | 适用场景 |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **Standard** | MinerU `standard` | ✅ 最准 | ✅ | ~20–60 s/页 | 学术论文精读、公式密集文档 |
| **Basic** | MinerU `basic` | ⚠️ 偶有错字 | ✅ | ~8 s/页 | 快速批处理、带公式文档 |
| **Fast** | PyMuPDF4LLM | ❌ 不产公式 | ✅ | ~1 s/页 | 仅需纯文本与配图、秒出结果 |

- **图片自动落盘与智能命名**：
  - 将内嵌的 `data:image/...;base64,...` 全部解包保存到 `images/` 目录
  - 根据图注（`Fig. 1` / `Figure 2`）和子图标签 `(a)(b)(c)` 自动命名为 `fig1.jpg`、`fig2a.jpg`、`fig2b.jpg`；当面板被合并（图数 ≠ 子图标签数）时自动降级为 `fig3_1.jpg`、`fig3_2.jpg`，避免和原图标号错位
- **队列管理与自动质检**：
  - 支持从 ZTools 搜索框、超级面板或拖拽一次性传入多个 PDF，顺序执行不抢爆 CPU
  - 实时流式日志、阶段指示（`[1/3] 解析 -> [2/3] 提图 -> [3/3] 校验`）、支持强制终止进程树
  - 完成后自动统计行间/行内公式数、图片数量、缺失图片检查与 `data:image` 残留数，支持一键打开目录、打开 MD、复制全文与预览
- **暗 / 亮主题自适应**：自动跟随 ZTools 外观主题

## 输出目录结构

默认在原 PDF 同级目录下生成 `<文件名>_md/`（也可在界面中指定统一输出目录）：

```text
paper_md/
├── paper.md            # 正文，公式为 $$...$$ / $...$
└── images/
    ├── fig1.jpg        # Fig. 1
    ├── fig2a.jpg       # Fig. 2 的 (a) 面板
    ├── fig2b.jpg       # Fig. 2 的 (b) 面板
    └── fig3_1.jpg      # 图数 ≠ 子图标签数时的降级命名
```

## 快速开始

### 1. 准备本地 Python 后端

推荐新建一个独立的 Python / Conda 环境，并**使用 `uv` 安装 `mineru`**（避免 `pip` 在 `uvicorn` 依赖回溯上卡死）：

```bash
# 1) 安装 uv
pip install uv

# 2) 安装 MinerU 与 PyMuPDF4LLM（可将 python 替换为目标虚拟环境的 python 路径）
uv pip install --python python mineru pymupdf4llm

# 3) 下载 MinerU standard 模型（首次使用需下载）
mineru-kit models download --tier standard
```

> 如果国内网络较慢，可在 `pip` / `uv pip` 后加上 `-i https://pypi.tuna.tsinghua.edu.cn/simple`。

### 2. 在 ZTools 中加载本插件

1. 克隆或下载本仓库到本地目录：
   ```bash
   git clone <你的仓库地址>
   ```
2. 按 `Alt + Z`（macOS 为 `Option + Z`）唤出 **ZTools**，进入 **设置** 开启 **开发者模式**（或安装「ZTools 开发者工具」插件）。
3. 选择 **加载本地插件 / 添加开发中插件**，指向本仓库根目录下的 `plugin.json`。
4. 打开插件后，右上角会自动显示环境检测状态（如未自动探测到目标环境，可点击右上角 **⚙ 设置 → 自动探测 / 浏览** 指定 Python 解释器）。

### 3. 使用方式

- **关键词唤出**：在 ZTools 搜索框输入 `pdf2md`、`pdf转md`、`pdf转markdown` 或 `mineru`，拖入或选择 PDF 文件开始转换。
- **文件直达**：在文件管理器中选中一个或多个 `.pdf` 文件，呼出 ZTools / 超级面板选择 **PDF 转 Markdown**。
- **长任务建议**：使用 `Standard` 档处理多页论文时，建议将本插件窗口**分离为独立窗口**运行，避免 ZTools 窗口隐藏回收机制中断耗时较长的任务。

## 命令行独立使用

插件内置的转换脚本也可脱离 ZTools 直接在终端调用：

```bash
python scripts/pdf2md.py paper.pdf                 # 默认 MinerU standard
python scripts/pdf2md.py paper.pdf --tier basic    # MinerU basic（快 ~7 倍）
python scripts/pdf2md.py paper.pdf --fast          # PyMuPDF4LLM（秒出，无公式）
python scripts/pdf2md.py paper.pdf -o ./output     # 指定输出目录
python scripts/pdf2md.py paper.pdf --raw           # 保留原始脚注标签
```

## 目录结构

```text
.
├── plugin.json          # ZTools 插件元数据与命令匹配配置
├── package.json         # CommonJS 模块声明与项目元信息
├── preload.js           # Node.js 桥接：环境探测、子进程队列、结果质检
├── index.html           # 插件主界面
├── styles.css           # 亮/暗双主题样式
├── app.js               # 前端队列调度与交互逻辑
├── logo.png             # 插件图标
├── scripts/
│   └── pdf2md.py        # PDF -> Markdown 转换与图片解包脚本
├── LICENSE              # MIT 协议
└── README.md
```

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
