# 对外会话端点开发指南

使用对外会话端点，让你在任何地方、任何应用中访问你的 SakuBot，与你的 Agent 对话。

开发应用时，先让用户输入 **SakuBot 地址**、**访问密钥**和**用户名**（可选）。应用通过 `GET /api/conversation-sources` 验证地址和密钥，并确认实例已开启会话端点。验证通过后，就可以用以下两种方式与实例沟通。

| 用户想做什么 | 推荐方式 | 接口 |
| --- | --- | --- |
| 在快捷指令、搜索框或编辑器里问一个问题，收完回复就退出 | 单次询问 · HTTP + SSE | `POST /api/conversation/ask` |
| 在桌面助手、聊天窗口里连续对话，接收 Agent 主动发来的消息 | 持续连接 · WebSocket | `/api/conversation/ws` |

两种方式共用同一个主 Agent 和主会话历史，网页也会保留对话。单次询问有独立的回复通道，**不会创建独立上下文**。如果多人使用同一实例，请在接入前告知用户这一点。

## 第一步　让用户连接自己的 SakuBot

在首次使用时提供三个输入框和一个「验证连接」按钮。用户无需知道接口路径，也无需手动填写 WebSocket 地址。

| 输入框 | 示例或提示 | 应用如何处理 |
| --- | --- | --- |
| SakuBot 地址 | `https://bot.example.com`，本机开发可用 `http://127.0.0.1:6190` | 接受 HTTP 或 HTTPS 基础地址。去掉末尾斜杠，保留反向代理的路径前缀 |
| 访问密钥 | 填写 SakuBot 控制台的管理令牌 | 使用密码输入框。用户只填令牌，应用添加 `Bearer ` 前缀 |
| 用户名（可选） | 希望 Agent 如何称呼你？例如「小林」 | 每次提问时通过 `username` 发送，留空时省略。验证连接时无需发送 |

**这个密钥拥有完整管理权限。** 只在可信应用中使用。远程连接使用 HTTPS 和 WSS。将密钥保存在系统钥匙串或凭据库中，按实例地址分别保存。用户更换地址时，先确认新地址和密钥，避免把旧密钥发送到另一台服务器。不要把密钥写进 URL、日志、崩溃报告或发布包。

### 验证连接

以下示例假定 `BASE` 是用户填写的基础地址，`TOKEN` 是原始管理令牌。验证只读取会话源列表，不会发消息、唤醒 Agent 或接管已有连接。

```sh
curl -i "$BASE/api/conversation-sources" \
  -H "Authorization: Bearer $TOKEN"
```

成功时返回 HTTP 200。下面只展示客户端需要关注的字段。

```json
{
  "current": "messaging.web",
  "items": [
    {
      "id": "messaging.endpoint",
      "name": "会话端点",
      "connection_state": "disconnected",
      "available": false
    }
  ]
}
```

先检查响应是否为 JSON 且 `items` 是数组，再按 `id` 查找 `messaging.endpoint`。不要根据名称、数组位置或 `current` 判断。启动页可以按下表提示用户。

| 验证结果 | 建议提示与操作 |
| --- | --- |
| 200，找到端点，状态为 `disconnected` | **验证成功**。可直接询问，也可建立持续连接 |
| 200，找到端点，状态为 `connected` | **已有客户端连接**。单次询问可照常使用，持续连接前提示用户可能接管另一台设备 |
| 200，列表中没有端点 | **实例已连接，请启用会话端点**。前往「运行设置 → 唤醒与主对话 → 主对话 → 会话端点」开启并保存，再次验证。若没有该开关，请检查实例版本 |
| 401 | **访问密钥无效**。提示重新输入管理令牌 |
| 404、返回网页或响应结构不符 | **请检查 SakuBot 地址**。核对端口、路径前缀和反向代理配置 |
| 超时、连接失败或证书错误 | **暂时无法连接实例**。保留输入并提供重试，证书错误时不要绕过校验 |

`available: false` 在这里表示尚无持续客户端。**不要据此禁用「单次询问」按钮。** 验证成功也不代表 Agent 已经空闲。真正开始执行时，应用会收到 `run.started`。

## 第二步　选择对话方式

### 单次询问

适合「选中一段文字，请 Agent 帮我总结」这样的操作。每次点击发送一个 POST 请求，保持响应流打开，按到达顺序显示消息。

```sh
curl -N "$BASE/api/conversation/ask" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: text/event-stream' \
  -d '{"text":"今天有什么安排？","request_id":"q1"}'
```

一次请求可以收到多条完整消息。下面是一段简化的 SSE 响应，空行分隔事件。

```text
event: accepted
data: {"type":"accepted","seq":1,"request_id":"q1"}

event: run.started
data: {"type":"run.started","seq":2,"run_id":"r1","request_id":"q1","request_ids":["q1"],"persona_id":"default","persona_name":"默认人格","persona_avatar":"/api/personas/default/avatar/0123456789abcdef01234567"}

event: message
data: {"type":"message","seq":3,"run_id":"r1","request_id":"q1","request_ids":["q1"],"persona_id":"default","persona_name":"默认人格","persona_avatar":"/api/personas/default/avatar/0123456789abcdef01234567","response_id":"m1","part_index":0,"content":{"type":"text","text":"上午有一次组会。"}}

event: message
data: {"type":"message","seq":4,"run_id":"r1","request_id":"q1","request_ids":["q1"],"persona_id":"default","persona_name":"默认人格","persona_avatar":"/api/personas/default/avatar/0123456789abcdef01234567","response_id":"m2","part_index":0,"content":{"type":"text","text":"下午没有已登记的安排。"}}

event: run.finished
data: {"type":"run.finished","seq":5,"run_id":"r1","request_id":"q1","request_ids":["q1"],"status":"done"}
```

- 用支持 POST 和自定义请求头的流式 HTTP 客户端。浏览器可用 `fetch` 读取响应流。按 UTF-8 增量解码并解析 SSE，网络分块可能截断一个事件，也可能包含多个事件。
- 收到 `accepted` 后显示「已受理，等待执行」。Agent 忙时请求会排队，不打断当前工作。等待期间约每 10 秒无事件时会收到 `: keepalive` 注释行，忽略即可。
- 收到第一条 `message` 后继续读取，直到 `run.finished` 或 `disconnected`。连接提前中断时提示「结果未确认」。关闭响应流只停止接收，已提交的任务仍可能执行。
- 每次询问都是临时唤醒，不占用持续连接或接管等待名额。回复和工具事件进入本次响应流。结束后恢复此前的会话源，保留 Agent 主动做出的来源切换。期间若有新的持续连接接入，临时回复仍归本次请求，恢复目标更新为会话端点。

### 持续连接

适合常驻聊天窗口。将基础地址的 `https` 换为 `wss`，或将 `http` 换为 `ws`，保留主机、端口和路径前缀，再追加 `/api/conversation/ws`。握手时携带相同的 Authorization 请求头。

**等到收到 `connected` 再开放输入框。** WebSocket 握手成功后，客户端可能仍在等待另一台设备完成工作。正式接入会自动选择会话端点作为当前回复来源，因此只在用户选择持续连接时建立它。

以下 Python 示例使用支持 `additional_headers` 的 `websockets` 客户端。接入后发送一次提问，并继续接收后续消息。

```python
import asyncio
import json
import os
import uuid

import websockets

async def main():
    base = os.environ["BASE"].rstrip("/")
    url = base.replace("https://", "wss://", 1).replace("http://", "ws://", 1)
    headers = {"Authorization": "Bearer " + os.environ["TOKEN"]}
    async with websockets.connect(url + "/api/conversation/ws", additional_headers=headers) as ws:
        async for frame in ws:
            event = json.loads(frame)
            kind = event["type"]
            if kind == "connected":
                await ws.send(json.dumps({
                    "type": "ask", "text": "你好", "request_id": uuid.uuid4().hex
                }))
            elif kind == "message":
                content = event["content"]
                print(content.get("text") or content.get("name") or content["type"])
            elif kind == "disconnected":
                print("连接结束", event["reason"])
                break
            else:
                print(kind, event.get("status", event.get("code", "")))

asyncio.run(main())
```

浏览器原生 WebSocket 不能设置自定义握手请求头。纯网页应用可优先选择单次询问。需要持续连接时，使用能设置请求头的受信任客户端或自管后端，不要将令牌拼进 URL。

#### 两台设备如何交接

假设电脑正在处理一条长任务，用户又在手机上打开持续连接。手机收到 `waiting`，电脑收到 `draining`。电脑仍能看到已受理任务的结果，但暂停发送新问题。等当前工作和已排队任务全部完成，电脑收到 `replaced` 断开通知，手机收到 `connected`。如果电脑原本空闲，手机直接接管。

| 事件 | 应用应如何响应 |
| --- | --- |
| `connected` | 显示「已连接」，允许发送多条 `ask` |
| `waiting` | 显示「正在等待另一台设备」，禁用输入并提供「取消等待」。发送 `{"type":"cancel_wait"}` 或关闭连接均可取消 |
| `draining` | 显示「完成当前任务后将在另一台设备继续」，暂停输入，继续展示结果 |
| `resumed` | 等待者已离开，原设备恢复输入，无需重新连接 |
| `disconnected` | 读取 `reason`。收到 `reconnect: false` 时停止自动重连，保留手动连接入口 |
| `error` | 根据 `code` 提示当前无法发送（`busy`）、在途请求 ID 重复（`duplicate_request`）或请求格式错误（`invalid_request`） |

同一时间只有一个正式客户端和一个等待者。关闭码可在未收到最后一帧时辅助判断原因。

| 关闭码 | reason | 建议提示 |
| --- | --- | --- |
| 4000 | `cancelled` | 已取消等待 |
| 4001 | `replaced` | 已在另一台设备连接 |
| 4002 | `busy` | 已有设备等待接入，请稍后手动重试 |
| 4003 | `disabled` | 实例已关闭会话端点 |

普通断线后保留当前会话源，后续普通投递遵循框架降级规则。旧连接尚未完成的工作不会把剩余结果转发给新客户端。连接存续期间，其他来源的唤醒或 Agent 主动选择也可能改变回复去向。

## 第三步　让 Agent 知道消息来自哪里

最简单的请求只需要 `text`。如果应用知道用户希望展示的名称、设备或频道，可以在每次提问时附上这些信息。下例可直接用作 HTTP 请求体。通过 WebSocket 发送时再加上 `"type":"ask"`。

```json
{
  "text": "帮我整理一下今天的讨论。",
  "request_id": "q2",
  "username": "小林",
  "source": "桌面助手",
  "source_fields": {
    "设备": "笔记本",
    "频道": "开发组"
  }
}
```

首次收到时，Agent 会在消息正文后看到以下来源信息。

```xml
<source>
- 用户名：小林
- 来源：桌面助手
- 设备：笔记本
- 频道：开发组
</source>
```

| 字段 | 约定 |
| --- | --- |
| `text` | 必填，非空白文本，最多 200000 个字符 |
| `request_id` | 可选，1 至 128 个字符。省略时由服务端生成。建议每次提问生成一个新 ID |
| `username`、`source` | 可选的单行文本，分别显示为「用户名」「来源」 |
| `source_fields` | 可选对象，键为单行字段名，值为单行文本或 null。字段名去掉首尾空白后须非空且唯一，保留名为 `用户名`、`来源`、`username`、`source` |

应用每次都应发送本次需要的完整来源信息，由框架按相邻业务消息逐字段去重。例如只有频道从「开发组」变为「设计组」时，只显示变化的频道。省略、null 或空白字段会从比较基准移除，下次重新提供时再次显示。没有需要显示的字段时，整个 `<source>` 块省略。来源字段仅供 Agent 理解对话，不授予权限，也不改变回复路由。

## 客户端开发规范

### 让用户看清每条消息的状态

两种方式使用同一套 JSON 事件。建议把「连接状态」和「本次提问进度」分开显示。一次运行结束后，持续连接仍可继续使用。

| 事件 | 界面行为 |
| --- | --- |
| `accepted` | 将本地待发送气泡标为已受理，按 `request_id` 关联，避免重复插入 |
| `run.started` | 显示正在处理，记录 `run_id` |
| `tool.started` | 用 `call_id` 标识一次工具调用。优先展示 `display.label`，缺失时使用 `name` |
| `tool.completed`、`tool.failed` | 更新对应工具的状态，可展示 `duration_ms`。单次工具失败不代表整轮失败 |
| `message` | 按到达顺序追加每次主动发送和最终回复。每条都是完整内容块，无需拼接模型草稿 |
| `run.finished` | 按 `status` 显示已完成（`done`）、失败（`failed`）或已中断（`interrupted`），保留已收到的内容 |

- `run.started` 和每条 `message` 的顶层均包含 `persona_id`（人格 ID）、`persona_name`（显示名称）和 `persona_avatar`（头像相对路径）。无对应人格或头像时，相关字段为空字符串。事件不包含人格提示词。
- 使用同一服务地址和管理令牌请求 `GET /api/personas/{identifier}/avatar/{version}`，携带 `Authorization: Bearer <token>`。按返回的完整路径缓存图片，头像变化时路径会更新。路径为空或资源已失效时显示默认图标。
- `seq` 只在当前通道内递增，不跨连接比较。多条提问可能合并到一次运行，使用 `request_ids` 更新相关提问。主动推送可能没有 `request_id`，也应正常显示。
- 同一次发送的多个内容块共用 `response_id`，按从零开始的 `part_index` 排列。用这两个字段识别重复内容块，避免用正文去重。
- 工具事件不提供原始参数和工具输出。不要根据工具名称猜测执行结果。遇到未知事件类型时跳过该事件，继续读取后续消息。

### 处理断线和重试

- 用户主动断开、取消等待或收到上述业务关闭码时，停止自动重连，避免两台设备互相抢占。意外网络中断可采用逐步延长的重试间隔，并提供「停止重连」操作。
- 请求已经发出但结果未知时，提示用户先查看网页历史。不要自动重发原问题，尤其是可能发送消息、操作设备或修改文件的任务。`request_id` 用于关联，不能保证重试只执行一次。
- HTTP 401 时请用户更新密钥。单次询问返回 404 或 WebSocket 握手被拒绝时，重新执行第一步验证。不要把所有握手失败都解释成密钥错误。

### 安全展示附件

`content.type` 为 `text` 时读取 `text`。图片、音频、视频和文件分别使用 `image`、`audio`、`video`、`file`，读取 `url`，可选用 `name` 和 `mime` 展示。

只对实例返回的 `/api/conversation/files/` 相对路径，在可信实例基础地址下携带管理令牌下载。引用有效期为一小时，重启或停用后失效。外部 HTTP(S) 媒体地址直接访问，不携带管理令牌，也不要在跨站重定向时转发令牌。
