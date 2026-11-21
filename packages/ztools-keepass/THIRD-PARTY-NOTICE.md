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

- `keeweb-bundle.js` 与 `keeweb.css` 提取自 KeeWeb 官方 web 单文件发行版，未做逻辑修改（仅修正发行版提取时的文件封装问题，并禁用与 NAS WebDAV 兼容性相关的 Last-Modified 校验开关）。
- KeeWeb 发行版内含 kdbxweb（MIT）等依赖，其许可随 KeeWeb 发行版一并适用。
- 本插件的包装层代码（`index.js`、`preload.js`）按 ZTools 插件中心仓库声明的开源协议发布。
