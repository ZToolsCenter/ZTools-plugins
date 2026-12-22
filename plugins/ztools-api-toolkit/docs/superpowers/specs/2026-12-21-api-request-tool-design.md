# ztools-api-toolkit 设计文档

日期：2026-12-21

## 意图与原因

在 ZTools 里做一个"输入内容、发起请求"的纯工具：打开即用，界面简单明了，常用功能放在外面，不常用的按需展开或收起。核心亮点是从 `curl` / `wget` 等命令文本直接解析出请求，省去逐项手填。不做接口管理，只保留历史记录。

## 目标

- 手动填写或粘贴 URL 发起 HTTP 请求，并实时查看响应（JSON / 文本 / 二进制简要信息）。
- 支持 SSE 等流式响应，边接收边展示。
- 粘贴 `curl` / `wget` 命令，解析为方法、URL、Headers、查询参数、Body、认证等并回填表单。
- 历史记录：最近发送过的请求，点击回填；有数量上限，可清空。
- 以 ZTools 插件形式运行，通过顶部指令进入。

## 非目标（及失败判定）

- 不做接口集合、文件夹、环境变量、团队协作、Mock、测试脚本、导出集合等管理功能。
- 不做代码生成（curl 导出等）。
- 不做复杂主题系统，只跟随系统深浅色。
- 失败判定：如果打开后需要点多次才能发一个请求、或解析常见 curl 命令失败、或响应流卡住不显示，即视为没达到目标。

## 约束

- 现有脚手架：React 19 + Vite 6 + TypeScript，ZTools 插件结构（`src-ztools/plugin.json`、`src-ztools/preload/services.js`）。
- 界面运行在 ZTools 渲染进程，Node 能力通过 preload `window.services` 注入。
- 解析器不依赖外部库，纯 TypeScript 实现。
- 请求由 preload 中的 Node `http/https` 发出，不受跨域限制；SSE 以流式事件回传渲染进程。

## 已选方案

**发送通道：preload Node `http/https`（方案 B）**
替代方案是浏览器 `fetch`（受 CORS 限制、SSE 受限）。选 B 以支持任意请求头、忽略证书、自建接口和流式响应。

**命令解析：自写轻量解析器（方案 A）**
替代方案是 `curlconverter` 库（体积大、依赖多、输出代码而非请求对象）。选 A 以保持零依赖、体积小，覆盖常用参数即可。

## 设计

### 入口与页面结构

- `plugin.json` 新增一个功能：`code: "request"`，指令如 `请求`、`api`、`http`，并增加 `over`（选中文本）匹配，选中一段 curl/wget 命令后直接带着命令进入。
- 进入后若 `action.payload` 是文本且像 curl/wget 命令，自动解析并填充。
- 单页布局，从上到下：
  1. **命令栏**：一行输入框，提示"粘贴 curl / wget 命令或输入 URL，回车解析/发送"。右侧"解析"按钮（或回车触发）。解析失败时显示简短原因，不清空已有表单。
  2. **请求行**：方法下拉（GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS）+ URL 输入框 + **发送/取消**按钮。
  3. **可折叠区块**（默认只展开必要部分）：
     - **Headers**：默认收起（有解析出的 header 时显示数量角标）；可从解析结果自动填充。表格行：启用勾选、Key、Value、删除。
     - **Params**：查询参数表格；与 URL 双向同步（改参数拼到 URL，粘贴含 query 的 URL 自动拆出参数）。默认收起。
     - **Body**：默认展开但内容为空；类型切换：无 / JSON / 文本 / Form（urlencoded）/ FormData（multipart）/ 二进制（base64 或文件路径）。JSON 模式下解析 curl 的 `-d` 自动格式化。默认 `Content-Type` 根据 Body 类型联动（用户手动改过则不覆盖）。
     - **Options**：默认收起；包含：跟随重定向（默认开）、忽略 TLS 证书校验、超时（毫秒，默认 30000，0 为不限）、HTTP 版本（1.1 / 2，默认 1.1）、代理（可选）。
  4. **响应区**：发送后显示状态码（带颜色）、耗时、响应大小、响应头（可折叠）。Body 视图切换：JSON 格式化（高亮、可折叠）/ 原始文本 / 响应头。SSE 流式时实时追加；中途可取消，已收到的内容保留。可一键复制响应体。
  5. **历史记录抽屉**：右上角"历史"按钮打开，或固定在侧边；每条显示方法、URL、状态码、时间；点击回填整个表单；支持删除单条和清空。持久化在 `localStorage`，上限 100 条。

### 命令解析器（`src/request/parseCommand.ts`）

输入任意文本，输出：

```ts
interface ParsedRequest {
  method?: string
  url: string
  headers: Record<string, string>
  body?: { kind: 'text' | 'form' | 'multipart'; contentType?: string; raw?: string; fields?: ... }
  auth?: { kind: 'basic'; username: string; password: string }
  cookies?: string
  options?: { insecure?: boolean; followRedirect?: boolean; timeoutMs?: number; compressed?: boolean; proxy?: string }
}
```

处理步骤：
1. 识别命令前缀：`curl`（也接受 `curl.exe`）、`wget`、`http`/`https`（可选，若识别成本低可加）。支持跨行 `\` 续行、行尾 `^` 续行（Windows）、命令首尾包裹（如带 `$ ` 提示符、反引号）。
2. 词法分析：单引号、双引号（含 `\"` `\\` 等转义）、`$'...'` ANSI-C 引号、未引号参数，保留引号边界语义（curl 风格字符串拼接）。
3. 参数映射：
   - curl：`-X/--request`、`-H/--header`、`-d/--data/--data-raw/--data-binary/--data-urlencode`、`--data-ascii`、`-F/--form`、`-G/--get`、`-u/--user`、`-b/--cookie`、`-A/--user-agent`、`-e/--referer`、`-k/--insecure`、`-L/--location`（默认跟随，`--max-redirs` 可忽略）、`-m/--max-time`、`--connect-timeout`（取其一）、`--compressed`、`-x/--proxy`、`-I/--head`、`--url`、`-T/--upload-file`（读文件作为请求体，需 preload 读文件；如成本高可先报不支持提示）。
   - wget：`--header`、`--post-data`、`--post-file`、`--method`、`--body-data`、`--body-file`、`--user`/`--password`、`--no-check-certificate`、`--timeout`、`--user-agent`、`--load-cookies`（可选，忽略并在解析提示里告知）。
4. 多 `-d` 默认用 `&` 拼接；`-F` 走 multipart；`-G` 把 data 变成查询参数。
5. 解析失败时给出可读错误（如"Unterminated quote"），不崩溃。

### 请求执行（preload `services.js`）

新增 `services.sendRequest(request, requestId)` 与 `services.cancelRequest(requestId)`、`services.readBinaryFile(path)`（若支持 `-T`/文件上传）。

- 用 `http` / `https` 模块发请求；支持 `rejectUnauthorized: false`、重定向跟随（最多 10 次）、超时、代理（通过 CONNECT 或简单 HTTP 代理）。
- 流式回调：通过 ZTools 提供的事件机制或 `webContents` 通道向渲染进程发送 `chunk` / `headers` / `end` / `error`。实现时优先使用 ZTools API 类型的 `onPluginOut` 同类事件或 preload `ipcRenderer`；若 ZTools 无现成双向事件，则退化为分块轮询/回调注册表方案并在实现中说明。
- 请求/响应体用 Buffer 处理；响应按文本（UTF-8）chunk 以流式发回，二进制仅回报大小并允许下载或复制 base64 摘要（实现时保持简单）。
- 取消：销毁 request 对象，向渲染进程发取消事件。

### 状态与数据

- 单一表单状态：`method, url, params, headers, body, options`。
- 解析结果应用到表单：覆盖对应字段；保留未涉及的字段还是整体替换由"解析控制当前请求"决定——解析命令即把当前表单替换为新请求（与 Postman 粘贴行为一致）。
- 历史记录存 `localStorage`（键 `ztools-api-toolkit:history`），保存完整请求快照 + 状态码 + 时间；不含响应体。

### 文件结构

```
src/
  App.tsx                 # 路由：request 入口
  RequestTool/
    index.tsx             # 主页面
    index.css
    parseCommand.ts       # curl/wget 解析器
    types.ts
    useRequest.ts         # 发送/取消/流式状态
    HistoryDrawer.tsx
  env.d.ts                # 补充 services 类型
src-ztools/preload/services.js   # 新增请求执行能力
src-ztools/plugin.json           # 新增 request 功能入口
```

### 实施顺序

1. 解析器 + 单元级验证（用真实 curl/wget 样例走一遍）。
2. preload 请求执行与流式回传。
3. 主界面表单、响应区、SSE 展示。
4. 历史记录与入口指令、选中文本带入。
5. 构建 `npm run build` 验证。

### 实施中的明确决定（已与用户确认或实现者自定）

- **代理默认（用户定）**：Options 中代理留空即**直连**，不读取系统代理或环境变量；需要代理时手动填写。
- **历史凭据（用户定）**：历史记录**完整保存**请求快照，包括 `Authorization`、`Cookie`、`-u` 账号密码等；点击历史完整回填。数据只在本机 `localStorage`，提供清空历史。这是明确接受的本地明文风险。
- **超时语义（自定）**：超时作用于"建连 + 等待首字节"阶段；进入流式响应后改为**空闲超时**——每个 chunk 重置计时，数据持续到达就不会被杀。超时为 0 表示全程不限。
- **curl 的 `-d` 语义（自定）**：忠实保留 curl 行为。未显式 `Content-Type` 时用 `application/x-www-form-urlencoded`；仅当 Content-Type 是 JSON（`application/json` 等）或用户在 Body 类型里手动选 JSON 时才启用 JSON 编辑器/格式化。若 body 是合法 JSON 但类型为表单，界面给出一键"切换为 JSON"提示，不自动改。
- **HTTP/1.1 或 HTTP/2（自定）**：默认 1.1；选 2 时通过 TLS ALPN 协商，服务器不支持则回退 1.1（不强制 h2c、不另写 `http2` 模块路径）。与版本选择相关的限制在实现中说明。
- **命令栏回车（自定）**：栏内是 curl/wget 命令 → 回车解析并回填表单（不自动发送，便于检查）；栏内是裸 URL → 回车填入 URL 并立即发送。Ctrl/Cmd+Enter 在任意输入位置发送。
- **`-T/--upload-file` 与二进制响应下载**：能做则做；成本高则显式提示不支持，不阻塞主线。

### 留给实现者的决定

- ZTools 渲染进程与 preload 之间流式事件的具体通道方式（取决于 ZTools 可用 API）。
- 请求体/响应体在渲染层如何持有大文本（保持简单，不做虚拟列表）。
- 快捷键细节中除上述回车规则外的部分可自行定，遵循"高效"原则。
