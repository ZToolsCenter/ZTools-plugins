<p align="center">
  <img src="src-ztools/logo.png" alt="LiteLLM Gateway Logo" width="96" height="96" />
</p>

<h1 align="center">LiteLLM Gateway</h1>

<p align="center">
  <strong>轻量级的大模型路由网关 · ZTools 插件</strong><br/>
  统一接入 OpenAI 兼容、Anthropic Messages、Google Gemini 协议，按虚拟模型编排上游目标，自动故障转移并沉淀请求日志与 Token 统计。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=0b1020" alt="React 19" />
  <img src="https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white" alt="Vite 6" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5" />
  <img src="https://img.shields.io/badge/ZTools-Plugin-34d399" alt="ZTools Plugin" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="License MIT" />
</p>

本插件参考 [TiyGate](https://github.com/tiylabs/tiygate) 的设计思路，将网关运行时内置在 ZTools 插件的 preload 进程（Node.js）中：启动插件即启动本地 HTTP 网关门面，无需额外部署二进制或容器，同时提供一个 React 管理控制台。

## 应用截图

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/image.png" alt="概览页面" width="100%" />
      <br/><sub><b>概览</b> · 网关状态、核心运行指标与客户端接入</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/image2.png" alt="服务商管理" width="100%" />
      <br/><sub><b>服务商</b> · 上游配置、认证状态与模型管理</sub>
    </td>
  </tr>
</table>

## 功能特性

- **统一多协议入口**
  - `POST /v1/chat/completions` — OpenAI 兼容 Chat Completions（非流式 / SSE 流式）
  - `POST /v1/messages` — Anthropic Messages（非流式 / SSE 流式）
  - `POST /v1beta/models/{model}:generateContent` 与 `:streamGenerateContent` — Google Gemini（支持 `alt=sse` 与 JSON 数组流）
  - `POST /v1/embeddings` — OpenAI 兼容 Embeddings
  - `GET /v1/models`、`GET /v1beta/models` — 返回启用的虚拟模型
  - `GET /health`、`GET /healthz`、`GET /readyz` — 健康探针
- **上游协议自适应与互转**
  - 支持 OpenAI 兼容（OpenAI、DeepSeek、OpenRouter、硅基流动、DashScope、智谱、Moonshot、Groq、xAI、Together、Ollama 等）、Anthropic Messages、Google Gemini
  - 同协议请求透传，保留服务商扩展字段；跨协议经内部 canonical 结构互转，支持工具调用、图片输入（base64 Data URL / URL）、系统提示词、停止序列、temperature / top_p / max_tokens 等
  - 流式响应跨协议实时转码；上游忽略 `stream: true` 返回 JSON 时自动合成为客户端期望的流格式
- **虚拟模型路由与故障转移**
  - 客户端只看到虚拟模型名（如 `gpt-4o-smart`），可编排多个「服务商 + 上游模型」目标
  - 路由策略：优先级（权重降序）、加权随机、冷却优先、延迟优先（EWMA），支持按路由覆盖或继承全局默认
  - 429 冷却并遵循 `Retry-After`；401/403 冷却；连续失败达到阈值触发熔断，按「恢复窗口阶梯」逐级延长；冷却 / 熔断目标自动排后；全部目标异常时退化尝试（fail-open）
  - 400 / 404 等客户端错误立即返回，不触发转移；网络错误、超时、5xx、429、401/403 自动切换下一个目标
  - 流式请求在首字节写出前均支持故障转移；写出后中断会返回协议原生错误事件并记录日志
  - 整体请求截止时间预算 + 单次上游超时 + 流式空闲超时
- **Session ID 请求头透传**
  - 从入站请求头启发式识别会话标识（优先 `x-claude-code-session-id`、`CommandCode-Session-Id`、`x-session-id`、`session_id` 等常见 Agent 请求头，其次匹配任意含 `session-id` 的请求头，最后回退到会话 / 线程 ID）
  - 在服务商表单中按行配置 Session ID 请求头名称（如 `CommandCode-Session-Id`、`x-claude-code-session-id`），命中后写入上游请求并覆盖同名自定义请求头；未识别到 Session ID 时保留原有静态请求头
  - 识别到的 Session ID 同时记录在请求日志详情中
- **API Key 与配额**
  - 客户端认证可选：在设置中开启「要求客户端 API Key 认证」，支持 `Authorization: Bearer <key>`、`x-api-key`、Gemini `?key=` / `x-goog-api-key`
  - 支持按 Key 限制可访问的虚拟模型（白名单）
  - 配额：每分钟 / 每天请求数，每分钟 / 每天 Token 数
  - 密钥只在创建时显示一次，配置文件仅保存 SHA-256 哈希与脱敏前缀
- **日志与统计**
  - 请求日志：虚拟模型、入口/出口协议、命中的上游服务商与模型、HTTP 状态、错误类型与错误来源、总耗时 / 上游耗时 / TTFB / 吞吐、Token 明细（输入、输出、推理、缓存读/写）、尝试链路（每次故障转移的目标、状态与耗时）、脱敏且截断的请求 / 响应预览
  - 统计：按模型、服务商、API Key、上游目标聚合请求数、成功/失败/取消、故障转移次数、Token、平均延迟、平均吞吐；按本地日期保留每日明细
  - 支持筛选、分页、自动刷新、清空日志与重置统计
- **安全存储**
  - 服务商 API Key 使用本地随机主密钥（`master.key`）以 AES-256-GCM 加密后保存到 `config.json`
  - 日志预览自动脱敏 `authorization`、`api_key`、`secret`、`password`、`token` 等字段并截断
- **配置管理**
  - 设置界面可调整监听地址/端口、默认策略、超时、熔断参数、日志与统计保留策略
  - 支持配置导出 / 导入（替换或合并模式）；可选择性导出服务商 API Key 明文用于受信任环境备份（客户端 API Key 仅存哈希，无法导出，需要重新创建）
- **管理界面**
  - 概览（网关状态、运行指标、14 天趋势、目标健康、最近请求、接入代码片段）
  - 服务商（添加/编辑/启用/测试连通性与获取模型列表/删除并展示路由影响）
  - 虚拟模型（可视化目标链顺序编辑、权重、启用状态、策略选择、真实测试请求）
  - API Key（配额进度、模型访问范围、创建后一次性展示密钥）
  - 请求日志、统计、设置

## 协议能力矩阵

| 入口 \ 上游 | OpenAI 兼容 | Anthropic Messages | Google Gemini |
|---|---|---|---|
| `POST /v1/chat/completions` | 透传（注入 `stream_options.include_usage` 以便统计流式 Token，可在设置中关闭） | 转换（system / 工具 / 图片 / 流式 / 工具调用流） | 转换（systemInstruction / 工具 / 图片 / 流式） |
| `POST /v1/messages` | 转换（system / 工具 / 图片 / 流式） | 透传 | 转换（system / 工具 / 图片 / 流式） |
| Gemini `:generateContent` / `:streamGenerateContent` | 转换（工具 / 图片 / 流式） | 转换（工具 / 图片 / 流式） | 透传（流式强制 `alt=sse`，无 `alt=sse` 时转 JSON 数组） |
| `POST /v1/embeddings` | 透传 | 不支持（自动跳过该目标） | 不支持（自动跳过该目标） |

降级说明（跨协议时的有损字段）：

- 推理 / thinking 内容：OpenAI 兼容入口映射为 `reasoning_content`；Anthropic 入口映射为 `thinking` 块；Gemini 入口映射为 `text + thought: true` 分片；不保证保留厂商的签名 / 加密推理字段。
- Responses API（`/v1/responses`）暂未实现，返回 `501 not_implemented`。
- 跨协议仅映射核心生成参数（`max_tokens`、`temperature`、`top_p`、`stop`、`tools`、`tool_choice` 等），服务商私有参数在透传模式下保留，跨协议时忽略。
- Anthropic 上游没有 `temperature > 1` 的概念，跨协议时会被限制到 0–1；Gemini 温度限制到 0–2。

## 快速开始（ZTools）

### 1. 安装依赖与开发

```bash
npm install
npm run dev
```

Vite 开发服务器默认运行在 `http://localhost:5173`，ZTools 会根据 `src-ztools/plugin.json` 的 `development.main` 自动加载开发版本。

> 开发模式（页面来自 `localhost` / `127.0.0.1` 或 `NODE_ENV=development`）下，网关默认使用端口 **8788**，正式构建默认使用 **8787**，避免开发实例与已运行的正式插件冲突；开发窗口内保存设置时不会把 8788 覆盖写回配置中的正式默认端口 8787。可通过 `LITE_LLM_GATEWAY_DEV_PORT` 自定义开发默认端口，或通过 `LITE_LLM_GATEWAY_DEV=1` 强制标记开发模式。

### 2. 构建插件

```bash
npm run build
```

构建产物输出到 `src-ztools/dist/`，同时脚本会自动把 `src-ztools/` 打包为 `out/ztools-lite-llm-gateway-<version>.zip`（`plugin.json` 位于压缩包根目录，可直接导入或分发）。

`src-ztools/` 本身就是完整的 ZTools 插件目录（`plugin.json`、`logo.png`、`preload/`、`dist/`）；仅需重新打包 zip 时可执行 `npm run zip` / `pnpm zip`。

### 3. 在 ZTools 中加载

将 `src-ztools/` 目录复制或链接到 ZTools 的插件目录，在 ZTools 搜索 **「LLM 网关」/「网关」/「LiteLLM Gateway」** 打开管理界面。

> 网关 HTTP 服务运行在插件 preload 进程内：只要插件进程保持存活（自动启动在设置中默认开启），服务就会持续转发请求；插件进程退出后服务随之停止。设置中的「插件加载时自动启动网关」控制加载 preload 时是否自动启动。

### 4. 配置网关

1. 在 **服务商** 页面添加上游（填写协议、API Base 与 API Key，点击「测试/获取模型」验证连通性并缓存模型列表）。
2. 在 **虚拟模型** 页面创建路由，例如 `gpt-4o-smart`，把多个「服务商 + 上游模型」加入目标链并设置权重、顺序与策略。
3. （可选）在 **API Key** 创建客户端密钥并设置模型访问范围与配额，然后在 **设置** 中开启「要求客户端 API Key 认证」。
4. 把客户端的 Base URL 改为管理界面顶部显示的地址（默认 `http://127.0.0.1:8787/v1`），使用虚拟模型名称发起请求。

## 客户端调用示例

### OpenAI 兼容

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sk-lgw-..." \
  -d '{
    "model": "gpt-4o-smart",
    "messages": [{"role": "user", "content": "你好"}],
    "stream": true,
    "stream_options": {"include_usage": true}
  }'
```

OpenAI Python SDK：

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="sk-lgw-...")
resp = client.chat.completions.create(
    model="gpt-4o-smart",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)
```

### Anthropic Messages

```bash
curl http://127.0.0.1:8787/v1/messages \
  -H "Content-Type: application/json" \
  -H "x-api-key: sk-lgw-..." \
  -H "anthropic-version: 2023-06-01" \
  -d '{
    "model": "claude-sonnet",
    "max_tokens": 512,
    "messages": [{"role": "user", "content": "你好"}]
  }'
```

Anthropic Python SDK：把 `base_url` 指向 `http://127.0.0.1:8787`，`api_key` 使用网关 API Key（或关闭认证时填任意非空字符串）。

### Google Gemini

```bash
curl "http://127.0.0.1:8787/v1beta/models/gemini-virtual:generateContent?key=sk-lgw-..." \
  -H "Content-Type: application/json" \
  -d '{
    "contents": [{"role": "user", "parts": [{"text": "你好"}]}]
  }'

curl "http://127.0.0.1:8787/v1beta/models/gemini-virtual:streamGenerateContent?alt=sse&key=sk-lgw-..." \
  -H "Content-Type: application/json" \
  -d '{"contents": [{"role": "user", "parts": [{"text": "你好"}]}]}'
```

Gemini SDK 使用 `x-goog-api-key` 请求头或 `?key=` 均可被识别。

### Embeddings 与模型列表

```bash
curl http://127.0.0.1:8787/v1/embeddings \
  -H "Content-Type: application/json" \
  -d '{"model": "emb-virtual", "input": "hello world"}'

curl http://127.0.0.1:8787/v1/models
```

## 路由与故障转移规则

### 路由策略

| 策略 | 行为 |
|---|---|
| `priority` 优先级 | 按权重从高到低排序后依次尝试（默认策略） |
| `weighted` 加权随机 | 按权重做不放回加权随机排序，权重越大越常排在第一位 |
| `cooldown` 冷却优先 | 健康目标排在冷却 / 熔断目标之前，其余保持配置顺序 |
| `latency` 延迟优先 | 健康目标优先，按 EWMA 延迟升序；尚无延迟采样的目标先探测优先 |

路由可以覆盖策略；为 `null` 时继承设置中的默认策略。目标自身可启用/禁用，服务商也可整体禁用。

### 失败分类与动作

| 上游结果 | 错误类型 | 动作 | 健康影响 |
|---|---|---|---|
| 400 / 422 | `bad_request` | 立即返回客户端，不转移 | 记录失败（无冷却） |
| 404 | `model_not_found` | 立即返回 | 记录失败（无冷却） |
| 429 | `rate_limited` | 切换到下一个目标 | 按 `Retry-After` 或「429 限流冷却」冷却 |
| 401 / 403 | `upstream_auth` | 切换到下一个目标 | 按「认证失败冷却」冷却 |
| 503 / 529 | `overloaded` | 切换到下一个目标 | 记录失败 |
| 504 / 超时 | `deadline_exceeded` | 切换到下一个目标 | 记录失败 |
| 其他 5xx / 网络错误 | `transient` | 切换到下一个目标 | 记录失败 |
| Embeddings 目标协议非 OpenAI | `capability_mismatch` | 跳过该目标 | 不计入失败 |

- 连续失败达到「熔断阈值」后，目标进入熔断；恢复窗口按「恢复窗口阶梯」逐级递增（例如 60s → 180s → 600s → 1800s），半开探测成功后清零。
- 冷却或熔断中的目标在存在健康目标时会被跳过；如果**所有**目标都处于冷却/熔断，网关会退化尝试（fail-open），避免单服务商场景被熔断器完全拒绝服务。
- 每次请求受「最大尝试次数」与「请求总截止时间」约束。
- 流式请求只有在上游 2xx 且首个响应数据写出前可以切换到下一个目标；一旦向客户端写出数据，后续中断只会记录为失败并向客户端发送协议原生错误帧。
- 失败的错误类型、状态码、消息与每次尝试都会写入请求日志与统计。

## 项目结构

```
.
├── src-ztools/
│   ├── logo.png                 # 插件图标（由 scripts/generate-logo.mjs 生成）
│   ├── plugin.json              # ZTools 插件配置（feature code: gateway）
│   ├── dist/                    # 构建产物（npm run build 生成）
│   └── preload/
│       ├── package.json         # commonjs 声明
│       ├── services.js          # 入口：缓存 GatewayManager，注入 window.services.gateway
│       └── gateway/
│           ├── index.js         # GatewayManager：生命周期、服务商/路由/Key CRUD、日志统计 API
│           ├── store.js         # JSON 持久化、配置校验、导入导出
│           ├── crypto.js        # AES-256-GCM 加密、SHA-256 哈希、主密钥管理
│           ├── routing.js       # 策略排序、健康/熔断注册表、错误分类
│           ├── forwarder.js     # 上游 HTTP 请求、流式透传/转码、故障转移循环、模型发现
│           ├── server.js        # 本地 HTTP 网关：路由分发、鉴权、配额、CORS、日志记录
│           ├── quota.js         # API Key 分钟级窗口与配额检查
│           ├── stats.js         # 请求日志、统计聚合、每日明细、保留清理
│           └── protocols/
│               ├── index.js     # 协议注册、URL 构造、错误格式、Gemini 路径解析
│               ├── canonical.js # 内部 canonical 结构、Usage / FinishReason 归一化
│               ├── sse.js       # 增量 SSE 解析与格式化
│               ├── openai.js    # OpenAI 兼容 Chat/Embeddings 编解码与流式观察
│               ├── anthropic.js # Anthropic Messages 编解码与流式转码
│               └── gemini.js    # Gemini generateContent 编解码与流式转码
├── src/
│   ├── main.tsx / App.tsx       # React 入口，监听 ZTools onPluginEnter / onPluginOut
│   ├── components/              # Icon、UI 基础组件、GatewayApp 壳层
│   ├── pages/                   # Overview / Providers / Routes / ApiKeys / Logs / Stats / Settings
│   ├── lib/                     # 类型、API 封装、格式化、预设、浏览器预览 mock
│   └── styles/gateway.css       # 全局样式（浅色 + 深色主题）
├── tests/
│   ├── helpers.cjs              # Mock 上游与测试网关辅助
│   ├── unit.test.cjs            # 路由策略、加密持久化、SSE、协议互转单元测试
│   └── integration.test.cjs     # 端到端 HTTP 转发、流式、故障转移、鉴权、统计测试
├── scripts/generate-logo.mjs    # 生成 256×256 插件图标
├── scripts/build-zip.mjs        # 将 src-ztools/ 打包为 out/*.zip（零依赖）
├── index.html
├── vite.config.js               # 构建输出到 src-ztools/dist
├── tsconfig.json
└── package.json
```

## 数据存储与安全

数据目录位于 ZTools 用户数据目录下的 `ztools-lite-llm-gateway/`（可在设置页查看路径，也支持通过环境变量 `LITE_LLM_GATEWAY_DATA_DIR` 覆盖）：

| 文件 | 内容 |
|---|---|
| `config.json` | 设置、服务商（API Key 为 AES-256-GCM 密文）、路由、客户端 API Key（仅哈希与脱敏前缀） |
| `master.key` | 本地随机 32 字节主密钥（hex），首次启动生成 |
| `logs.json` | 请求日志（按保留天数与最大条数清理，默认 14 天 / 1000 条） |
| `stats.json` | 按本地日期聚合的统计数据（默认保留 90 天） |

说明：

- 服务商 API Key 在界面与接口中只返回脱敏提示（如 `••••••••3456`），不会返回密文或明文；`config.json` 中保存的是 `v1:` 前缀的 AES-256-GCM 密文。
- 导出配置默认**不包含**服务商 API Key；勾选「包含服务商 API Key」时将导出明文，仅用于受信任环境备份。
- 客户端 API Key 仅保存 SHA-256 哈希，无法导出或找回；导入配置时不会导入 API Key，需在界面重新创建。
- 请求/响应预览在写入日志前会脱敏常见密钥字段并按设置截断；如不需要可在设置中关闭「记录请求/响应预览」。
- 分钟级配额窗口（每分钟请求/Token）为内存计数，重启插件后清零；每天配额从统计日聚合中读取，重启后保留。

## 设置项说明

- **监听地址 / 端口**：默认 `127.0.0.1:8787`；修改并保存时，若网关正在运行会自动重启监听。
- **默认路由策略**：`priority` / `weighted` / `cooldown` / `latency`。
- **插件加载时自动启动网关**：默认开启。
- **要求客户端 API Key 认证**：默认关闭（本机零配置可用）；开启后 `/v1/*` 必须携带有效 Key。
- **单次上游超时 / 请求总截止时间 / 流式空闲超时 / 最大尝试次数 / 最大请求体**：请求与超时控制。
- **注入 `stream_options.include_usage`**：OpenAI 兼容流式请求默认注入以获取 Token 统计；遇到不接受该字段的非标准兼容服务可关闭。
- **连续失败熔断阈值 / 恢复窗口阶梯 / 429 冷却 / 认证失败冷却 / EWMA 系数**：故障转移与熔断调优。
- **日志保留天数 / 最大日志条数 / 预览开关 / 预览最大字符数 / 统计保留天数**：日志与统计保留策略。
- 危险操作：清空请求日志、重置统计数据、重置熔断状态、清空全部运行数据（保留配置）。

## 开发与测试

```bash
npm run typecheck   # TypeScript 类型检查
npm test            # Node 内置测试运行器执行后端单元/集成测试（18 项）
npm run build       # tsc + vite 构建管理界面到 src-ztools/dist
node scripts/generate-logo.mjs   # 重新生成插件图标
```

测试覆盖：路由策略排序与健康熔断、加密持久化与导入导出、SSE 增量解析、OpenAI / Anthropic / Gemini 请求响应与流式互转（含工具调用）、流式故障转移、OpenAI / Anthropic / Gemini 透传与跨协议端到端转发、Embeddings、API Key 认证、模型访问与配额、日志筛选与统计聚合、`testRoute` 与模型发现。

浏览器预览：在 ZTools 之外直接打开 `npm run dev` 页面时，前端会自动启用内置模拟数据（`src/lib/devMock.ts`），便于单独调试管理界面；在 ZTools 中运行时会连接真实的 preload 网关服务。

## 已知限制

- 网关与插件共同运行在 ZTools 插件 preload 进程内，插件进程退出后 HTTP 服务停止；如需 7×24 独立部署，可使用 TiyGate 桌面端 / Docker 版本。
- `/v1/responses` 暂未实现。
- Embeddings 仅支持 OpenAI 兼容上游；其他协议目标会被自动跳过。
- 流式响应写出首个数据后无法再切换目标（与 TiyGate 行为一致）。
- 每分钟级配额窗口与熔断 / 健康状态保存在内存中，插件重启后重置。
- 跨协议转换存在上文列出的有损字段。

## 参考与致谢

- [TiyGate](https://github.com/tiylabs/tiygate) — 设计思路、路由策略、故障分类与数据模型参考
- [ZTools](https://github.com/ztool-center/ztools) 与 [ztools-api-types](https://github.com/ztool-center/ztools-api-types)

## License

MIT
