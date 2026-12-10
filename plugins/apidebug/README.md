# POST（apidebug）

一个类似 Apipost / Postman 的 ZTools 插件，用于发送 HTTP 请求并查看响应。

## 功能

- 支持 GET / POST / PUT / PATCH / DELETE / HEAD / OPTIONS 请求
- 请求参数（Params）、请求头（Headers）可视化编辑
- Body 支持 none / JSON / Text / XML / x-www-form-urlencoded / form-data
- 自动跟随重定向、可关闭 SSL 证书校验
- 响应状态、耗时、大小展示，JSON 自动格式化
- 请求历史记录与草稿自动保存
- 一键复制 cURL 命令

## 目录结构

```
apidebug/
├── plugin.json   # 插件配置
├── preload.js    # Node.js 请求能力
├── index.html    # 界面
├── index.css     # 样式
├── index.js      # 交互逻辑
└── logo.png      # 插件 Logo
```

## 本地运行

本项目使用纯 HTML / CSS / JavaScript，无需构建。将整个目录作为插件加载到 ZTools 中即可调试。

## 发布

安装 CLI 后执行：

```bash
npm install -g @ztools-center/plugin-cli
ztools publish
```

发布前请修改 `plugin.json` 中的 `name`、`title`、`author` 等信息。
