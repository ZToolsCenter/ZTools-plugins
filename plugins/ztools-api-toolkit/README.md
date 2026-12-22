<p align="center">
  <img src="src-ztools/logo.svg" width="96" height="96" alt="ApiToolkit Logo" />
</p>

<h1 align="center">ApiToolkit</h1>

<p align="center">极简快速的 API 调试工具：输入内容，发起 HTTP / SSE 请求，支持从 curl / wget 命令直接解析，适合 AI 时代。</p>

## 📸 界面预览

<p align="center">
  <img src="docs/img.png" width="860" alt="ApiToolkit 界面截图" />
</p>

## ✨ 功能特性

- **HTTP / SSE 请求** - 触发指令：`请求` / `api` / `http`
  - 从 `curl`、`wget` 命令或 URL 直接解析并回填请求（方法、URL、查询参数、Headers、Body、认证、代理、超时等）
  - 常驻的简洁表单：方法 + URL + 发送；Headers、Query Params、Body 按需展开，Options 收在设置弹窗中
  - Body 使用 CodeMirror 6 编辑：JSON 高亮、格式化（`Shift+Alt+F`），文本 / 表单 / FormData / 文件按需切换
  - Headers 与表单 Body 支持表格编辑与批量文本编辑（每行 `名称: 值`）
  - 结果区：`响应` / `请求` 两个 tab，可在结构化视图与原始报文之间切换，请求头、请求体、响应头、响应体均可一键复制
  - SSE 流式响应实时展示，可随时取消；状态码、耗时、大小与响应头一目了然
  - 历史记录：最近发送的请求一键回填（本机 `localStorage`，可清空）
  - 发送通过 preload 中的 Node `http/https/http2` 完成，不受跨域限制，支持忽略证书、代理、gzip 解压与 HTTP/2 自动协商
  - 选中一段 curl / wget 命令后通过匹配指令「发起请求」直接带入解析

## 📁 项目结构

```
.
├── docs/
│   ├── img.png               # 界面截图
│   └── superpowers/specs/    # 设计文档
├── src-ztools/
│   ├── logo.png / logo.svg   # 插件图标
│   ├── plugin.json           # 插件配置文件
│   ├── dist/                 # 构建产物
│   └── preload/
│       ├── package.json      # Preload 依赖配置
│       └── services.js       # Node.js 请求执行能力（http/https/http2/代理/流式）
├── src/
│   ├── main.tsx              # 入口文件
│   ├── main.css              # 全局样式
│   ├── App.tsx               # 根组件（路由）
│   ├── env.d.ts              # 类型声明
│   └── RequestTool/
│       ├── index.tsx         # 主界面
│       ├── index.css         # 样式
│       ├── parseCommand.ts   # curl / wget 命令解析
│       ├── CodeEditor.tsx    # CodeMirror 6 编辑器封装
│       ├── useRequest.ts     # 请求发送 / 流式状态
│       ├── formUtils.ts      # 表单与请求载荷转换
│       ├── HistoryDrawer.tsx # 历史记录抽屉
│       ├── JsonView.tsx      # JSON 高亮视图
│       ├── history.ts        # 历史记录存取
│       ├── icons.tsx         # SVG 图标
│       └── types.ts          # 类型定义
├── index.html                # HTML 模板
├── vite.config.js            # Vite 配置
├── tsconfig.json             # TypeScript 配置
├── package.json              # 项目依赖
└── README.md                 # 项目文档
```

## 🚀 快速开始

### 安装依赖

```bash
npm install
```

### 开发模式

```bash
npm run dev
```

开发服务器将在 `http://localhost:5173` 启动。ZTools 会自动加载开发版本。

### 构建生产版本

```bash
npm run build
```

构建产物将输出到 `src-ztools/dist/` 目录，`src-ztools/` 是完整的 ZTools 插件目录。

## 📖 开发指南

### 1. 修改插件配置

编辑 `src-ztools/plugin.json` 文件：

```json
{
  "name": "你的插件名称",
  "description": "插件描述",
  "author": "作者名称",
  "version": "1.0.0",
  "features": [
    // 添加你的功能配置
  ]
}
```

### 2. 创建新功能

#### 步骤 1: 创建 React 组件

在 `src/` 目录下创建新的功能组件：

```tsx
// src/MyFeature/index.tsx
import React, { useState } from 'react'
import './index.css'

export default function MyFeature() {
  const [title, setTitle] = useState('我的新功能')

  return (
    <div className="my-feature">
      <h1>{title}</h1>
      {/* 你的组件内容 */}
    </div>
  )
}
```

```css
/* src/MyFeature/index.css */
.my-feature {
  padding: 20px;
}
```

#### 步骤 2: 注册路由

在 `src/App.tsx` 中添加路由：

```tsx
import MyFeature from './MyFeature'

function App() {
  const routes: Record<string, React.ComponentType> = {
    hello: Hello,
    read: Read,
    write: Write,
    myfeature: MyFeature // 添加新路由
  }

  // ...
}
```

#### 步骤 3: 配置功能

在 `plugin.json` 中添加功能配置：

```json
{
  "code": "myfeature",
  "explain": "我的新功能",
  "icon": "logo.png",
  "cmds": ["触发指令"]
}
```

### 3. 使用 Node.js 能力

#### 扩展 Preload 服务

编辑 `src-ztools/preload/services.js`：

```javascript
const fs = require('fs')
const path = require('path')

module.exports = {
  // 示例：读取文件
  readFile: (filePath) => {
    return fs.readFileSync(filePath, 'utf-8')
  },

  // 添加你的服务
  myService: (params) => {
    // 实现你的逻辑
    return result
  }
}
```

#### 在 React 组件中调用

```tsx
import React, { useState } from 'react'

export default function MyComponent() {
  const [content, setContent] = useState('')

  const handleRead = async () => {
    try {
      const result = await window.services.readFile('/path/to/file')
      setContent(result)
    } catch (error) {
      console.error('读取失败:', error)
    }
  }

  return (
    <div>
      <button onClick={handleRead}>读取文件</button>
      <pre>{content}</pre>
    </div>
  )
}
```

### 4. 使用 ZTools API

```tsx
import React from 'react'

export default function MyComponent() {
  const handleAction = async () => {
    // 获取剪贴板内容
    const text = await window.ztools.getClipboardContent()

    // 隐藏主窗口
    window.ztools.hideMainWindow()

    // 显示提示
    window.ztools.showTip('操作成功')
  }

  return <button onClick={handleAction}>执行操作</button>
}
```

### 5. 使用 Hooks

```tsx
import React, { useState, useEffect } from 'react'

export default function MyComponent() {
  const [data, setData] = useState(null)

  // 组件挂载时获取数据
  useEffect(() => {
    const fetchData = async () => {
      const result = await window.services.getData()
      setData(result)
    }

    fetchData()
  }, [])

  return <div>{data ? JSON.stringify(data) : 'Loading...'}</div>
}
```

## 🎨 样式开发

### 使用 CSS 变量

ZTools 提供了一套 CSS 变量用于主题适配：

```css
.my-component {
  background: var(--bg-color);
  color: var(--text-color);
  border: 1px solid var(--border-color);
}
```

### 使用 CSS Modules

```tsx
import styles from './MyComponent.module.css'

export default function MyComponent() {
  return <div className={styles.container}>内容</div>
}
```

### 暗色模式支持

```css
@media (prefers-color-scheme: dark) {
  .my-component {
    /* 暗色模式样式 */
  }
}
```

## 📦 构建与发布

### 1. 构建插件

```bash
npm run build
```

### 2. 测试构建产物

将 `src-ztools/` 目录作为完整插件目录复制到 ZTools 插件目录进行测试。

### 3. 发布到插件市场

1. 确保 `plugin.json` 中的信息完整准确
2. 准备好插件截图和详细说明
3. 访问 ZTools 插件市场提交插件

## 🔧 常用配置

### ESLint 配置

如需添加 ESLint，安装依赖：

```bash
npm install -D eslint @typescript-eslint/parser @typescript-eslint/eslint-plugin
npm install -D eslint-plugin-react eslint-plugin-react-hooks
```

### Prettier 配置

创建 `.prettierrc`：

```json
{
  "semi": false,
  "singleQuote": true,
  "trailingComma": "es5"
}
```

## 📚 相关资源

- [ZTools 官方文档](https://github.com/ztool-center/ztools)
- [ZTools API 文档](https://github.com/ztool-center/ztools-api-types)
- [React 文档](https://react.dev/)
- [Vite 文档](https://vitejs.dev/)

## ❓ 常见问题

### Q: 如何调试插件？

A: 使用 `npm run dev` 启动开发服务器，在插件界面中点击插件头像图标，在弹出的菜单中选择"打开开发者工具"进行调试。

### Q: 如何访问 Node.js 能力？

A: 通过 `src-ztools/preload/services.js` 文件扩展服务，然后在组件中使用 `window.services` 调用。

### Q: 插件图标不显示？

A: 确保 `src-ztools/logo.png` 文件存在，且在 `plugin.json` 中正确配置了 `logo` 字段。

### Q: 如何使用第三方 UI 库？

A: 可以安装任何 React UI 库，如 Ant Design、Material-UI 等：

```bash
npm install antd
```

然后在组件中导入使用即可。

### Q: TypeScript 类型错误如何处理？

A: 在 `src/env.d.ts` 中添加类型声明，或者安装对应的 `@types` 包。

## 📄 开源协议

MIT License

---

**祝你开发愉快！** 🎉
