# ZTools 插件 API 文档

## 核心入口：ztools.onPluginEnter

```js
window.ztools.onPluginEnter((param) => {
  // param: { payload: string, type: 'text'|'regex'|'over', code: string }
  console.log('插件被激活:', param.payload);
  
  // 1. 更新 UI
  document.getElementById('input').value = param.payload;
  
  // 2. 设置子输入框（可选）
  window.ztools.setSubInput((text) => {
    // 用户在主输入框继续输入时回调
  }, '占位符文本...');
});
```

## 关键 API 分类

### 1. 生命周期事件

| API | 用途 |
|-----|------|
| `onPluginEnter(cb)` | 插件进入/被激活 |
| `onPluginOut(cb)` | 插件退出/隐藏 |
| `onPluginDetach(cb)` | 用户将插件拆分为独立窗口 |
| `onPluginReady(cb)` | 兼容旧 API，同 onPluginEnter |

### 2. 搜索框/子输入框

| API | 用途 |
|-----|------|
| `setSubInput(onChange, placeholder, isFocus?)` | 设置主窗口搜索框行为 |
| `setSubInputValue(text)` | 设置子输入框值 |
| `subInputFocus()` | 聚焦子输入框 |
| `subInputBlur()` | 子输入框失焦 |
| `subInputSelect()` | 聚焦并全选 |
| `removeSubInput()` | 隐藏子输入框 |

### 3. 主搜索推送（无需进入插件即可显示结果）

```js
window.ztools.onMainPush(
  (query) => [{ title: '结果1', description: '...', value: 'data1' }],
  (selected) => { /* 回车选中时回调，返回 true 则进入插件 */ }
);
```

### 4. 剪贴板

| API | 用途 |
|-----|------|
| `copyText(text)` | 复制文本 |
| `copyImage(base64OrPath)` | 复制图片 |
| `copyFile(filePath)` | 复制文件 |
| `clipboard.getHistory(page, pageSize, filter)` | 获取历史记录 |
| `clipboard.search(keyword)` | 搜索历史 |
| `clipboard.writeContent(data, shouldPaste)` | 写入内容 |

### 5. 窗口/界面

| API | 用途 |
|-----|------|
| `setExpendHeight(height)` | 设置插件视图高度 |
| `showNotification(body)` | 系统通知 |
| `outPlugin(isKill?)` | 退出插件（isKill=true 杀进程） |
| `redirect(label, payload)` | 跳转到另一插件 |

### 6. 数据库（每插件隔离）

| API | 用途 |
|-----|------|
| `db.put(doc)` | 保存（需 _id） |
| `db.get(id)` | 获取 |
| `db.remove(docOrId)` | 删除 |
| `db.bulkDocs(docs)` | 批量 |
| `db.allDocs(key?)` | 全部/前缀查询 |
| `dbStorage.setItem(key, value)` | 类 localStorage |

### 7. 文件/系统

| API | 用途 |
|-----|------|
| `getPath(name)` | 获取系统路径（home/desktop/documents...） |
| `showSaveDialog(options)` | 保存对话框 |
| `showOpenDialog(options)` | 打开对话框 |
| `shellOpenExternal(url)` | 默认程序打开 URL |
| `shellOpenPath(path)` | 默认程序打开文件/文件夹 |

### 8. AI 调用

```js
// 非流式
const result = await ztools.ai({ prompt: '你好' });

// 流式
const req = ztools.ai({ prompt: '你好' }, (chunk) => console.log(chunk));
await req;
req.abort(); // 中断
```

## 完整流程示例：主输入框粘贴即用

```js
// index.js
window.ZSC_BUILT = false;

if (window.ztools?.onPluginEnter) {
  window.ztools.onPluginEnter((param) => {
    const text = param?.payload || '';
    
    if (!window.ZSC_BUILT) {
      window.ZSC_BUILT = true;
      initUI(text);
    } else {
      updateInput(text);
    }
    
    // 关键：设置子输入框，让用户继续编辑
    window.ztools.setSubInput(
      (t) => updateInput(t),
      '输入或粘贴文本...'
    );
  });
}

function initUI(initialText) { /* 渲染界面 */ }
function updateInput(text) { /* 更新输入框并重新计算 */ }
```