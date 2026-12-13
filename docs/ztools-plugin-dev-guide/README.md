# ZTools 插件开发指南

> 来源：[ZTools 官方文档](https://ztoolscenter.github.io/ZTools-doc/getting-started.html)
> 整理日期：2025-01
> 用途：本仓库所有 ZTools 插件开发的共享参考

## 目录

1. [插件应用目录结构](./01-directory-structure.md)
2. [plugin.json 配置](./02-plugin-json.md)
3. [preload.js 规范](./03-preload.md)
4. [插件 API 文档](./04-api.md)
5. [常见坑与经验](./05-gotchas.md)
6. [插件开发与发布实战手册](./06-publish-playbook.md) —— 上架市场、CI 构建形态、网络阻断处置

## 快速参考

### 最小可用的 plugin.json

```json
{
  "name": "my-plugin",
  "title": "我的插件",
  "description": "描述",
  "version": "1.0.0",
  "main": "index.html",
  "logo": "logo.png",
  "preload": "preload.js",
  "features": [
    {
      "code": "main",
      "explain": "功能说明",
      "cmds": ["触发词"]
    }
  ]
}
```

### 必填字段速查

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| name | string | ✅ | 唯一 ID |
| title | string | ✅ | 显示名称 |
| main | string | ✅ | 入口 HTML |
| logo | string | ✅ | PNG/JPG logo |
| preload | string | ✅ | CommonJS 预加载脚本 |
| features | Array | ❌ | 功能列表 |
