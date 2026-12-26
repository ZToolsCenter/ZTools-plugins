# 网址快开

本机服务跑在 42461 端口，想打开它的文档页？在 ZTools 搜索栏输入 `:42461/docs`，点「访问链接」就能打开 `http://localhost:42461/docs`。点一次「网址收藏」，以后只输 `42461` 就能找到这页。

**不必开启「搜索栏推送」。** 输入或粘贴地址后，直接选择「访问链接」或「网址收藏」。想整理收藏，输入 `网址快开` 或 `wzk`。

![ZTools 搜索栏中的操作入口](docs/search.png)

![网址快开的地址预览、收藏和快捷词](docs/preview.png)

## 搜索栏能识别哪些地址

| 类型 | 可以直接输入或粘贴 |
| --- | --- |
| 带协议的网址，可含路径、参数和锚点 | `https://example.com/docs?q=1#top`、`http://nas:808`、`ftp://ftp.example.com/pub` |
| 省略协议的常见域名 | `github.com/ZToolsCenter/ZTools`、`//docs.python.org/3/` |
| 中文域名和中文路径 | `中文.cn/页面`、`例子.中国/文档` |
| 本机服务和端口简写 | `localhost:42461/docs`、`:42461/docs`、`127.0.0.1:42461`、`[::1]:42461` |
| 路由器、局域网 IP 和主机名 | `192.168.1.1`、`10.0.0.8:8443/admin`、`nas.local:42461`、`myserver:42461/docs` |
| 中文输入法下的冒号和句号 | `localhost：42461`、`192。168。1。1`、`https：//example.com` |
| Windows 本地路径和网络共享 | `C:\Sites\demo-site\dist\index.html`、`"C:\Web Pages\index.html"`、`\\nas\share\report.pdf` |
| macOS、Linux 路径和文件网址 | `/home/alice/site/index.html`、`~/docs/report.pdf`、`file:///C:/Sites/logo.svg` |
| 浏览器内页和网页源码 | `chrome://settings`、`edge://downloads`、`about:blank`、`view-source:https://example.com` |

本地文件支持 `.html`、`.htm`、`.xhtml`、`.shtml`、`.mhtml`、`.mht`、`.svg`、`.pdf` 和 `.xml`。可粘贴完整路径，也可直接粘贴文件。Windows 下即使 HTML 关联了代码编辑器，插件也会优先用默认浏览器打开。

省略协议时，插件按常见域名后缀识别。不常见的后缀请写上 `https://`。端口简写要带英文冒号，服务需已启动。浏览器内页、FTP 和共享文件能否打开，取决于浏览器支持和访问权限。

## 收藏一次，下次少输几个字

| 收藏内容 | 下次输入 | 会找到什么 |
| --- | --- | --- |
| `github.com/ZToolsCenter/ZTools` | `git` 或 `github` | ZTools 项目页 |
| `localhost:42461/docs` | `42461` | 这个端口下的文档页 |
| `C:\Sites\demo-site\dist\index.html` | `demo-site` | 该站点的首页 |
| 给路由器添加关键词「后台」 | `后台` | 路由器管理页 |

收藏会生成快捷指令，通常几秒后生效。输入 `http`、`www`、`com`、`dist`、`index` 这类通用词时，插件会过滤无关收藏。面板可以按网页、本地服务、本地文件筛选，也能修改名称和快捷词。

## 用选中的文字或剪贴板搜索

复制文字后输入 `gg`、`bing` 或 `bd`，分别选择 Google、Bing 或百度搜索。也可以粘贴文字，或在超级面板选中文字后选择搜索引擎。只有执行搜索时才会把查询词交给所选引擎。

| 快捷键 | 在面板中的操作 |
| --- | --- |
| `Enter` | 打开当前地址 |
| `Ctrl + D` 或 `Ctrl + S` | 收藏当前地址，已收藏时打开编辑窗口 |
| `Ctrl + F` | 搜索收藏 |
| `Esc` | 关闭编辑窗口或退出面板 |

## 数据使用

收藏和自定义词保存在 ZTools 插件存储中。打开链接会调用默认浏览器。Windows 下打开本地网页时会读取默认浏览器的注册表配置。选择搜索指令后，插件会把选中的文字或剪贴板文本放入所选搜索引擎的网址并打开浏览器。请勿搜索密码等敏感信息。

## 测试与打包

运行 `node --test` 验证域名及端口、中文网址、本地路径、危险协议拦截、收藏及动态指令、默认浏览器选择、剪贴板读取和三种搜索引擎的编码及触发。商店构建使用 `bash build-plugin.sh`，输出目录为 `dist/`。Windows 本地安装可运行 `node pack.js`，用 ZTools 打开生成的 `quick-url.zpx`。
