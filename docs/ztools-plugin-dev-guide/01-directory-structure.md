# 插件应用目录结构

## 标准结构

```
/{plugin}
|-- plugin.json          # 必填：插件配置文件
|-- preload.js           # 必填：预加载脚本
|-- index.html           # 必填：主入口
|-- index.js             # 可选：前端逻辑（可内联在 HTML 或单独文件）
|-- index.css            # 可选：样式
|-- logo.png             # 必填：PNG/JPG 格式，用于插件列表/搜索结果显示
|-- node_modules/        # 可选：preload 用到的 Node.js 依赖（需 CommonJS）
```

## 关键规则

1. **仅识别 html + css + javascript** — 使用 vite/webpack 等构建工具时，必须先编译输出到 dist/，**打包的是 dist 目录，不是项目根目录**
2. **前端依赖** — 正常编译进 bundle
3. **Node.js 依赖** — 必须放在 preload.js 同级目录，**保持源码清晰可读，不打包/压缩/混淆**
4. **package.json** — 仅用于 node_modules 依赖管理，打包时可不包含

## 打包成 .zpx

.zpx 本质是 .zip，改名即可。Windows 下：

```bat
Compress-Archive -Path 'plugin.json','preload.js','index.html','index.js','logo.png' -DestinationPath 'plugin.zpx' -Force
```
