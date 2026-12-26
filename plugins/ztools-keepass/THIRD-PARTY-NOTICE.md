# 第三方组件声明 / Third-party notices

本插件（ztools-keepass）内嵌了 KeeWeb 官方单文件发行版作为密码管理核心：

## KeeWeb

- 项目主页: https://keeweb.info
- 源码仓库: https://github.com/keeweb/keeweb
- 许可协议: MIT License
- 版权: Copyright (c) antelle 及 KeeWeb 贡献者

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## 说明

- 本仓库**不含**任何编译产物：`keeweb-bundle.js` 与 `keeweb.css` 由 `build-plugin.sh` 在构建时从 KeeWeb 官方 release 下载（pinned `v1.18.7`，资产 `KeeWeb-1.18.7.html.zip`），再由 `scripts/extract-keeweb.cjs` 按字节精确提取并应用 WebDAV 兼容补丁后输出到 `dist/`，整个过程可复现。
- WebDAV 兼容补丁：将 KeeWeb 设置开关 `webdavStatReload` 钉为 true（极空间等 NAS 的 WebDAV 服务不返回 `Last-Modified` 头），共 4 处替换，补丁逻辑源码化于 `scripts/extract-keeweb.cjs`。
- 简体中文语言包：`locales/zh-CN.json` 取自 [keeweb/keeweb-plugins](https://github.com/keeweb/keeweb-plugins) 仓库 `docs/translations/zh-CN/zh-CN.json`（commit `d94e1fb10e`，2021-07-18，与 KeeWeb 1.18.7 发布同日；MIT License，版权归 KeeWeb 贡献者）。`scripts/inject-zh-locale.cjs` 在构建时将其注入 `keeweb-bundle.js`（webpack 模块 6847 + 语言上下文映射 + 设置页语言列表 + 默认语言 zh-CN）。
- KeeWeb 发行版内含 kdbxweb（MIT）等依赖，其许可随 KeeWeb 发行版一并适用。
- 本插件的包装层代码（`index.js`、`preload.js`、`scripts/`、`build-plugin.sh`）按 ZTools 插件中心仓库声明的开源协议发布。
