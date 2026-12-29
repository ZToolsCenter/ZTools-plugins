# SkillStack · 技能工作台

在 ZTools 里集中管理多个 AI 工具的 Skill：从 GitHub 或本地导入，预览后按需安装到 Codex、Claude Code 等工具的技能目录。

当前版本：**2.5.0（测试候选）** · 插件 ID：`agent-skill-stack` · 插件作者：**Joel**

## 能做什么

- **查看本机技能**：按工具查看已发现的 Skill，并打开目录或查看说明。
- **预览并导入**：支持 GitHub 仓库、本地文件夹和 ZIP，先选择要导入的 Skill，再选择安装目标。
- **维护与分发**：将技能分发到其他工具；对支持的来源进行更新，或卸载不再使用的技能。
- **导入与导出配置**：保存安装来源和目标等信息；导出的 JSON 不含 Skill 源文件。

## 安装与试用

本项目面向 **[ZToolsCenter 客户端](https://github.com/ZToolsCenter/ZTools)**。建议先在 Windows 上试用；macOS 和 Linux 的客户端兼容性尚未确认。

1. 克隆本仓库，或通过 GitHub 下载 ZIP 后解压。
2. 打开 ZTools 的「开发者工具 → 应用开发」，添加本地项目，选择 [plugin.json](./plugin.json)。
3. 点击 **安装（开发模式）**。回到 ZTools 主搜索框，输入 `skillstack` 或 `技能工作台` 打开插件。
4. 首次试用建议导入一个包含 `SKILL.md` 的示例文件夹，选择自建的测试目录，检查安装与卸载是否符合预期。

通过 Git 克隆仓库源码时，需要本机已安装 Git 并能访问 GitHub。本地文件夹和 ZIP 导入无需访问 GitHub。

## 开发与验证

本仓库基于 SkillHub 2.4.0 的安装包整理，包含可读的本地逻辑和已编译的 Vue 前端。未找到原始 Vue 组件和构建配置，因此可以直接加载试用，但**目前无法从仓库重新构建前端**。

在项目根目录使用 Node.js 运行自动检查：

```powershell
node --test tests/release.test.cjs
```

自动检查覆盖插件入口、显示名称、保存对话框调用及旧记录迁移，不替代客户端实测。见 [更新记录](./CHANGELOG.md) 和 [发布检查清单](./RELEASE-CHECKLIST.md)。

## 数据与网络

- 安装、分发、更新和卸载会修改涉及的本地目录。仅从可信来源安装 Skill；预览不代表内容经过安全验证。
- GitHub 导入会访问 GitHub 及相关下载域名。
- 新旧版插件 ID 不同，但仍使用 `~/.ai-skills-manager` 保存历史数据，不要同时用两个版本修改。新版迁移会保留旧注册表；旧版界面昵称等数据不保证迁移。

## 许可与反馈

本仓库尚未声明项目级开源许可证；第三方依赖保留原许可，见 [JSZip 许可](./vendor/JSZip-LICENSE.txt)。

欢迎在 [GitHub Issues](https://github.com/ZJHAO233/skillstack/issues) 反馈问题。请附上系统、ZTools 版本和复现步骤，避免贴出私有目录、令牌或未公开的 Skill 内容。
