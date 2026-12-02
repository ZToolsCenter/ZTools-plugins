# 聚合翻译

搜索「翻译」打开独立窗口，也可以在 ZTools 中用「翻译」处理选中文本。默认开启腾讯、有道和搜狗。可在右上角设置启用百度翻译等服务，拖动标签可保存排序。切换标签时会把原文填入目标网页，按 Esc 隐藏窗口。

## 截图

### 浅色模式

![聚合翻译浅色模式，腾讯翻译显示原文和译文](assets/screenshots/translation-light.png)

### 深色模式

![聚合翻译深色模式，顶部标签栏使用系统窗口材质](assets/screenshots/translation-dark.png)

## 构建和测试

```sh
npm ci
npm run build
ZTOOLS_E2E_DISPLAY_NAME='虚拟 16:9' npm run test:e2e
```

`src-ztools` 是可安装的插件目录。后台测试使用 `ZTOOLS_E2E_EXECUTABLE_PATH` 指定的 ZTools 宿主，在独立数据目录中以非激活方式显示。自动回归使用本地网页响应样例，实际翻译由各家网页提供。

运行 E2E 时加上 `ZTOOLS_E2E_LIVE_BAIDU=1`，可额外验证百度官网的译文建议。
