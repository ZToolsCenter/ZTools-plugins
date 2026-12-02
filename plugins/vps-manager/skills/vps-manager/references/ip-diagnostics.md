# IP 纯净度、Claude 解锁与泄露诊断指南

## 四种检测模式 (`ip_check`)

1. `proxy`（本机代理，默认）：通过本地 HTTP 代理端口（如 `http://127.0.0.1:7890`）实测海外出口，并对比国内直连出口以检验**真实分流是否生效**。
2. `direct`（本机直连）：检查当前直连出口的 IP 归属与站点可达性。
3. `vps`（VPS 出口实测）：通过 SSH 在远端 VPS 本机并发执行多线 `curl` 探测，无需先开启本地客户端。
4. `custom-ip`（查指定 IP）：仅查询指定 IPv4/IPv6 的 ASN、数据中心/住宅特征及评分。

## 结果解读要点

- **Claude / ChatGPT 状态 `warn`（需验证）**：代表命中了 Cloudflare Bot Challenge（`cf-mitigated: challenge`），并非一定是 IP/地区封禁，可提示用户在浏览器复测；若返回地区受限页面才会标记 `blocked`。
- **OpenAI / Anthropic API 返回 `可达`**：即使根路径 HTTP 为 `404`/`401`，只要链路可达且未被拦截即视为 API 节点连通。
- **双出口分流结果 (`domestic.splitStatus`)**：
  - `direct-ok`：国内网站走本地宽带、海外走代理节点，分流规则生效。
  - `proxied`：国内IP查询也落在了代理出口，说明客户端可能处于 Global 全局模式或缺失 CN 直连规则。
- **DNS 泄露检测**：macOS / Clash TUN 模式下优先通过系统解析判断是否落入 `198.18.x.x`（Fake-IP）。
