# 易翻翻译

ZTools 版易翻翻译，AI复现项目，感谢原作者，插件无任何收费之处，感谢原作者提供中转google支持，点赞

界面以 2.26.5 构建为基准。使用 Vue 3、Vite 和 Arco Design。原作者为 Lainbo & Milo。

| ZTools 入口 | 用途 |
| --- | --- |
| `ef` | 打开翻译窗口 |
| `翻译`、`fjyi` | 翻译输入或选中的文本 |
| `图片翻译`、`截图并翻译` | 用百度图片翻译处理图片或截图 |
| `mmsz` | 配置 12 种命名格式及其关键字 |

齿轮按钮打开设置。易翻翻译使用原有存储键读取配置。设置页的导入和导出兼容旧版备份，导出内容可能包含翻译服务密钥。

## 开发和验证

```sh
npm ci
npm run build
npm test
npm run test:e2e
```

`src/` 包含 Vue 3 页面、渲染组件及原版样式。`src-ztools/` 是构建后的插件根目录，preload 提供翻译与图片操作。端到端测试从 `ZTOOLS_E2E_EXECUTABLE_PATH` 获取运行中的 ZTools 宿主，在独立数据目录中执行，网络请求使用测试服务和响应样例。
