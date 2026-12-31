# Changelog

## 0.1.0 - 2026-12-29

- 初次发布：ZTools 轻量级 LLM 路由网关插件（LiteLLM Gateway）
  - preload 内置本地 HTTP 网关，支持 OpenAI 兼容（`/v1/chat/completions`、`/v1/embeddings`、`/v1/models`）、Anthropic Messages（`/v1/messages`）与 Google Gemini（`generateContent` / `streamGenerateContent`）入口
  - 上游协议支持 OpenAI 兼容、Anthropic Messages、Google Gemini，内置协议互转（含 SSE 流式、工具调用、图片输入、推理字段降级）
  - 虚拟模型路由，支持优先级 / 加权随机 / 冷却优先 / 延迟优先四种策略
  - 自动故障转移与熔断：429 冷却（遵循 `Retry-After`）、401/403 冷却、连续失败熔断与恢复窗口阶梯、整体超时预算、首字节前流式故障转移
  - 客户端 API Key 认证（可选强制），支持模型访问白名单与每分钟 / 每天请求、Token 配额
  - 请求日志（尝试链路、耗时、TTFB、Token、脱敏请求/响应预览）与按模型 / 服务商 / API Key / 目标的统计聚合、每日明细
  - 管理界面：概览、服务商、虚拟模型、API Key、请求日志、统计、设置（含配置导入导出）
  - 服务商 API Key 使用本地 AES-256-GCM 主密钥加密保存；客户端 API Key 仅保存 SHA-256 哈希
