# IP子网计算器

IPv4 / IPv6 子网计算工具插件。纯前端计算，不上传任何数据。

- **IPv4** 参考 [sojson 子网掩码换算](https://www.sojson.com/convert/subnetmask.html)
- **IPv6** 参考 [拓扑兔 IPv6 计算器](https://tools.top/ipv6-calculator.html)

## 功能

### IPv4

- **网络和 IP 地址计算器**：输入 IP + 掩码位（或点分掩码），输出网络地址、子网掩码、反掩码（通配符）、第一/最后可用 IP、广播地址、可用 IP 数、A/B/C/D/E 类别、私有/公网范围、二进制 / 十六进制表示
- **子网掩码换算器**：点分十进制掩码 ↔ 掩码位、十六进制、二进制、逆掩码双向换算
- **通过主机数量计算掩码**：按需要的可用主机数推荐掩码位与点分掩码
- **子网划分**：按子网数量划分网络，列出各子网的掩码、起始、结束与广播地址（最多展示 1024 个）
- **TCP/IP 进制转换**：点分十进制 / 二进制 / 十六进制 / 十进制整数互转

### IPv6（128 位 BigInt 运算）

- **前缀计算**：网络前缀（压缩 / 完整）、起始与结束地址、地址总数（2 的次方与精确值）、前缀掩码
- **按子网数量划分**：反推新前缀长度，列出各子网前缀与首尾地址（最多展示 256 个）
- **地址压缩 / 展开**：RFC 5952 压缩形式与完整 8 组形式互转
- **进制 / 格式转换**：128 位二进制、十进制大整数、十六进制、反向 DNS（ip6.arpa）
- **地址类型识别**：全局单播、链路本地、唯一本地（ULA）、组播、回环、未指定、IPv4 映射、文档专用（2001:db8::/32）等，并标注是否可路由

每个结果项均支持一键复制（优先使用宿主 `ztools.copyText`）。

## 截图

| IPv4 | IPv6 |
| --- | --- |
| ![IPv4 功能页](docs/screenshot-ipv4.png) | ![IPv6 功能页](docs/screenshot-ipv6.png) |

## 开发

```bash
npm install
npm run dev
```

开发页面默认运行在 `http://localhost:5173`，ZTools 从
`src-ztools/plugin.json` 的 `development.main` 加载该页面。

## 构建

```bash
npm run build
```

构建脚本会完成类型检查和 Vite 页面构建。插件目录是 `src-ztools/`，打包或
压缩插件时应选择该目录，其中包含：

- `plugin.json`
- `logo.png`（源图标为 `design/logo.svg`，通过 `scripts/render-logo.cjs` 渲染）
- `dist/` 中的 `index.html` 和前端资源

`src-ztools/plugin.json` 保持 `main: dist/index.html`，因此 `dist/` 只负责承载
页面构建结果，不重复存放清单或 Logo。

## 单元测试

```bash
npm run test:unit
```

覆盖 IPv4 与 IPv6 核心计算逻辑的边界值（/31、/32、非 2 的幂子网数、:: 压缩、
IPv4 映射地址、非法输入等）。

## 真实 ZTools 测试

```bash
npm run test:e2e
```

测试会使用安装版 ZTools 和隔离数据目录加载 `src-ztools/`，验证插件可安装、
页面已真实绘制，并对 IPv4 / IPv6 计算与 Tab 切换做业务断言，同时保存
WebContentsView 截图。

## 触发方式

在 ZTools 搜索框输入：`子网计算`、`IP计算`、`子网掩码` 或 `subnet`。

## 结构

```text
src/                       Vue 页面源码
src/lib/ipv4.ts            IPv4 计算核心逻辑
src/lib/ipv6.ts            IPv6 计算核心逻辑（BigInt）
src/views/                 IPv4 / IPv6 功能视图
src-ztools/plugin.json     插件清单
src-ztools/dist/           Vite 页面构建结果
design/logo.svg            独立 SVG 源图标
tests/unit/                核心逻辑单元测试
tests/e2e/                 真实宿主端到端测试
```
