# 闪电启动

在 ZTools 中集中管理常用应用、文件、文件夹、网址和插件指令。可以按分类浏览，也可以在 ZTools 主搜索框输入关键字直接启动。

## 截图

### 闪电盒子

![闪电盒子按分类展示常用应用、资料和网站](assets/screenshots/boxes.png)

### 设置

![闪电启动设置页，展示应用分类、关键字和行内操作](assets/screenshots/settings.png)

### 背景图和分类透明度

![背景图设置以及分类背景透明度滑块](assets/screenshots/appearance.png)

## 使用

| 在 ZTools 搜索 | 功能 |
| --- | --- |
| `ssetting` | 打开闪电启动设置 |
| `magnet` 或 `闪电盒子` | 按分类平铺，拖动分类标题栏可调整顺序 |
| `sTabView` | 在标签页中切换分类 |
| `sListView` 或 `闪电列表` | 搜索分类并进入分类列表 |
| `sListHistory` | 查看启动记录，可在「其他配置」开启记录 |

- 在「软件列表」读取 ZTools 收录的本机应用，勾选后添加到分类。首次读取时按 ZTools 的提示授权。
- 在「手动添加」输入网址、选择文件或文件夹，也可以添加已安装的 ZTools 插件。新增网址会在后台获取网站图标并保存。
- 编辑应用时开启「ZTools 搜索」并填写关键字。多个关键字用 `|` 分隔。
- 在「批量启动」为一组应用填写关键字并开启「批量搜索」，即可从主搜索框启动整组应用。在「分类管理」可将分类显示为独立的桌面盒子。
- 在「其他配置 → 背景图」为盒子、列表和 Tab 设置背景图，并调整盒子的分类底色透明度。数值越高，背景图透出越多。
- 在「其他配置 → 数据迁移」导出 JSON 备份，也可导入备份恢复配置。

## 界面主题

界面使用 Vue 3 和 Element Plus，采用 Arco 风格的组件样式与玻璃主题。浅色和深色跟随 ZTools，主界面透出宿主的窗口材质。 [element-plus-theme-arco](https://github.com/xiaou66/element-plus-theme-arco)

## 构建

在本目录运行以下命令，然后在 ZTools 开发者工具中导入 `src-ztools/plugin.json`。`src-ztools/` 是可安装的插件目录。

```sh
npm ci
npm run build
```

插件标识为 `quick-start`。从旧标识切换时，可通过「数据迁移」导出原配置，再导入到新版。
