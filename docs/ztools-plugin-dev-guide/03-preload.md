# preload.js 规范

## 核心作用

Electron preload 脚本，在渲染进程中暴露 Node.js/Electron API。通过 window.customName = { ... } 给前端页面使用。

## 必须遵守的规范

1. **CommonJS 规范** — 使用 require，不能用 ESM
2. **不打包/压缩/混淆** — 代码必须清晰可读，提交时源码原样打包
3. **第三方依赖** — 必须放在同级目录 node_modules，package.json 需 "type": "commonjs"

## 标准模板

```js
// preload.js
const { clipboard, nativeImage } = require("electron");

// 暴露给前端的 API
window.ztoolsPlugin = {
  // 复制文本到系统剪贴板
  copyText: (text) => {
    clipboard.writeText(text);
    return true;
  },

  // 读取系统剪贴板文本
  readText: () => {
    return clipboard.readText();
  },

  // 复制图片
  copyImage: (base64OrPath) => {
    clipboard.writeImage(nativeImage.createFromPath(base64OrPath));
  },

  // 如需 Node.js fs 等
  // readFile: (path) => require("fs").readFileSync(path, "utf8"),
};
```

## 前端调用方式

```js
// 在 index.js / 页面脚本中
function copyText(text) {
  if (window.ztools && window.ztools.copyText) {
    window.ztools.copyText(text);  // ZTools 内置 API（优先）
  } else if (window.ztoolsPlugin && window.ztoolsPlugin.copyText) {
    window.ztoolsPlugin.copyText(text);  // 自己 preload 暴露的
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(text);  // 兜底
  }
}
```

## 常用 Electron/Node 模块

| 需求 | 模块 | 示例 |
|------|------|------|
| 剪贴板 | electron.clipboard | clipboard.writeText(text) |
| 图片 | electron.nativeImage | nativeImage.createFromPath(path) |
| 文件系统 | node:fs | fs.readFileSync(path) |
| 路径处理 | node:path | path.join(...) |
| 系统信息 | node:os | os.platform() |
| 子进程 | node:child_process | execSync(cmd) |
| 第三方 | require("pkg") | 需在同级 node_modules |

## 引入第三方模块步骤

1. 插件目录下 npm init -y 生成 package.json
2. 修改 package.json 添加 "type": "commonjs"
3. npm install <pkg>
4. preload.js 里 require("<pkg>")
5. 打包时 node_modules 一起打入 .zpx

```json
// package.json (仅供 preload 用)
{
  "type": "commonjs",
  "dependencies": { "colord": "^2.9.3" }
}
```
