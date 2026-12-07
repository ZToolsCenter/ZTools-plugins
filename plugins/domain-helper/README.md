## 域名助手 - ZTools 插件

<div align="center">
    <img src="logo.png" alt="Domain Helper Logo" width="200"/>
</div>

### 简介 📝

域名助手 是一款功能强大的域名、SSL证书管理工具，集成在 ZTools 中。它能帮助开发者和域名管理员更高效地管理他们的域名资产。
![1.png](https://xinu-note-images.oss-cn-beijing.aliyuncs.com/bagua/2025-02/1.png)

![2.png](https://xinu-note-images.oss-cn-beijing.aliyuncs.com/bagua/2025-02/2.png)

![3.png](https://xinu-note-images.oss-cn-beijing.aliyuncs.com/bagua/2025-02/3.png)

![4.png](https://xinu-note-images.oss-cn-beijing.aliyuncs.com/bagua/2025-02/4.png)

![5.png](https://xinu-note-images.oss-cn-beijing.aliyuncs.com/bagua/2025-02/5.png)

![6.png](https://xinu-note-images.oss-cn-beijing.aliyuncs.com/bagua/2025-02/6.png)

![7.png](https://xinu-note-images.oss-cn-beijing.aliyuncs.com/bagua/2025-02/7.png)

![8.png](https://xinu-note-images.oss-cn-beijing.aliyuncs.com/bagua/2025-02/8.png)

#### 原版插件地址

[域名助手 - uTools插件](https://www.u-tools.cn/plugins/detail/%E5%9F%9F%E5%90%8D%E5%8A%A9%E6%89%8B/)

### 主要功能 ✨

- 📝 域名记录管理
    - 支持A、CNAME等记录类型
    - 批量导入导出

- 🔐 SSL证书管理
    - 证书申请与更新
    - 证书状态监控
    - 到期提醒

- 🏢 多平台支持
    - 阿里云
    - 腾讯云
    - 华为云
    - 西部数据
    - 火山引擎
    - Cloudflare
    - AWS
    - SpaceShip
    - 更多平台持续添加中...

### TODO List 📋

- 🛡️ 证书申请功能
    - 支持根域名与泛域名证书在同一本证书上
    - 更多平台持续开发中...
  
- 🔄 证书推送平台扩展
    - 支持阿里云推送
    - 更多平台持续开发中...

- 🔍 SSL监控增强
    - 支持非标准端口SSL监控
    - 外部证书导入与管理
    - 支持泛域名与根域名在同一证书
    - 增加监控分组功能
    - 增加飞书webhook推送

- 🏷️ 域名管理优化
    - 账户域名标签分组
    - 分组筛选功能
    - MX记录和优先级配置
    - 支持更多域名服务商平台

👥 欢迎一起共建，提升产品功能！

### 安装和使用

在 ZTools 插件市场搜索「域名助手」，或使用设置中的插件开发工具导入构建后的 `src-ztools/plugin.json`。搜索「域名助手」「域名管理」或「域名英雄」打开插件。

### 开发

页面使用 Vue 3、Ant Design Vue 和 Vite。页面源码位于 `src/`，插件清单、图标和 CommonJS preload 位于 `src-ztools/`。

```bash
npm ci
npm run build
```

`npm run build` 会安装 preload 运行依赖，并将页面构建到 `src-ztools/dist/`。安装、测试和发布时使用整个 `src-ztools/` 目录。

开发时运行 `npm run dev`，再在 ZTools 插件开发工具中打开开发入口。开发地址为 `http://127.0.0.1:5173/`。

### 验证

```bash
npm test
python3 ../vibe-coding/src-ztools/skills/develop-ztools-plugin/scripts/validate_plugin.py src-ztools
npm run test:e2e
```

在 Vibe Coding 中运行 Electron 测试会继承当前 ZTools 的可执行路径。其他终端可通过 `ZTOOLS_E2E_EXECUTABLE_PATH` 显式指定当前 ZTools 可执行文件。设置 `DOMAIN_HELPER_ORIGINAL_ROOT` 为解压后的 3.3.12 插件目录时，测试也会截取原版相同页面供对照。

迁移保留了原有的插件名称和 ZTools 存储键。云账号、证书和通知配置仍保存在当前 ZTools 的插件数据中。

### 贡献指南 🤝

欢迎提交 Issue 和 Pull Request！

1. Fork 本仓库
2. 创建你的特性分支 (git checkout -b feature/AmazingFeature)
3. 提交你的更改 (git commit -m 'Add some AmazingFeature')
4. 推送到分支 (git push origin feature/AmazingFeature)
5. 开启一个 Pull Request
6. 接受代码优化类的合并，前端还在学习中，功能匆忙，代码质量不高，欢迎指正
7. ☣️☣️☣️缩进请务必使用4个空格 ❌❌❌

### 开源协议 📄

本项目采用 MIT 协议。详情请见 [LICENSE](LICENSE) 文件。

### 联系方式 📮

- 项目作者：逆流而上
- 邮箱：tcp-ip@outlook.com
- 微信：qazink [注明来意]
- GitHub：https://github.com/imxiny

### 致谢 🙏

感谢所有为这个项目做出贡献的开发者们！

---

如果这个项目对你有帮助，欢迎给一个 ⭐️ Star！