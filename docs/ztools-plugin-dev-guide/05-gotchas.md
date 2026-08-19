# 常见坑与经验

## 1. plugin.json 必填字段缺失导致插件打不开
- **必须提供**: `main` (HTML)、`logo` (PNG/JPG)、`preload` (JS)
- `logo` 不能是 SVG，必须转 PNG
- `preload` 即使空文件也要存在

## 2. features.cmds 结构错误
- **没有 `type: "window"` / `type: "text"` 这种字段**
- 想要「主输入框粘贴即用」必须用 `type: "over"` 指令
- 想要点图标打开窗口，只需普通字符串指令即可

## 3. preload.js 必须是 CommonJS
- 不能用 `import`/`export`，必须用 `require`/`module.exports`
- **不允许打包/压缩/混淆**，ZTools 会检查源码可读性
- 第三方依赖需放在同级 `node_modules`，package.json 加 `"type": "commonjs"`

## 4. 打包 .zpx 的正确姿势
- `.zpx` = `.zip` 改名
- **只打包运行时需要的文件**：plugin.json, preload.js, index.html, index.js, logo.png 等
- **不要把源码目录、package.json、node_modules(前端用的)、.git 等打进去**
- Windows: `Compress-Archive -Path 'plugin.json','preload.js','index.html','index.js','logo.png' -DestinationPath 'plugin.zpx'`

## 5. 主输入框模式的关键流程
```js
if (window.ztools?.onPluginEnter) {
  window.ztools.onPluginEnter((param) => {
    const text = param?.payload || '';
    if (!window.BUILT) { window.BUILT = true; initUI(text); }
    else { updateInput(text); }
    
    // 必须调用这个，否则用户无法在主输入框继续编辑
    window.ztools.setSubInput(
      (t) => updateInput(t),
      '占位符...'
    );
  });
}
```

## 6. 剪贴板写入优先级
1. `window.ztools.copyText(text)` — ZTools 内置（最稳）
2. `window.ztoolsPlugin.copyText(text)` — 自己 preload 暴露的
3. `navigator.clipboard.writeText(text)` — Web 标准兜底

## 7. 调试技巧
- ZTools 里 `F12` 打开 DevTools，Console 看报错
- 插件加载日志在 `[PluginRuntime][Enter] enter-received-buffered`
- `preload.js` 报错不会在页面 Console 显示，需看主进程日志或用 `console.log` 配合 `ztools.showNotification`

## 8. 版本升级
- `plugin.json` 里 `version` 字段改大
- 重新打包 .zpx 覆盖导入
- ZTools 会自动识别同 name 不同 version 并更新

## 9. 开发模式
- `plugin.json` 可加 `development.main` 指向本地 dev server (如 `http://localhost:5173`)
- 但 `preload` 和 `logo` 仍需本地文件

## 10. 命名规范建议
- `name`: kebab-case, 唯一, 如 `ztools-string-converter`
- `code` (feature): kebab-case, 如 `string-converter`
- 文件: 小写 + 连字符, `index.html`, `preload.js`, `logo.png`