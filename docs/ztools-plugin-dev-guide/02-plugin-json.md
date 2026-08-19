# plugin.json 配置

## 基础字段

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| name | string | ✅ | 插件唯一标识 |
| title | string | ✅ | 显示名称 |
| description | string | ❌ | 插件描述 |
| version | string | ❌ | 版本号 |
| main | string | ✅ | 入口 HTML（相对路径或在线地址） |
| logo | string | ✅ | PNG/JPG logo 路径 |
| preload | string | ✅ | 预加载 JS 文件（CommonJS） |
| features | Array | ❌ | 功能列表 |

## features 结构

每个 feature 对象：

```json
{
  "code": "unique-code",
  "explain": "搜索结果显示的说明",
  "cmds": ["触发词1", "触发词2", { "type": "over", "label": "任意文本", "minLength": 2 }],
  "platform": ["win32", "darwin", "linux"]
}
```

### cmds 指令类型

1. **字符串** — 完全匹配触发
2. **RegexCmd** — 正则匹配
   ```json
   { "type": "regex", "label": "颜色预览", "match": "/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/i", "minLength": 4 }
   ```
3. **OverCmd** — 全局匹配（任意文本）
   ```json
   { "type": "over", "label": "翻译", "minLength": 1, "maxLength": 1000 }
   ```
   - **配合 `ztools.onPluginEnter` 实现主输入框粘贴即用**
4. **ImgCmd** — 图片粘贴触发
5. **FilesCmd** — 文件/文件夹拖拽触发

## 完整示例

```json
{
  "name": "my-translator",
  "title": "翻译插件",
  "version": "1.0.0",
  "main": "index.html",
  "logo": "logo.png",
  "preload": "preload.js",
  "features": [
    {
      "code": "translate",
      "explain": "文本翻译",
      "cmds": [
        "翻译",
        { "type": "over", "label": "翻译任意文本", "minLength": 2 }
      ]
    }
  ]
}
```
