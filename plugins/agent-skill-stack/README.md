# SkillStack 3.0 · 技能工作台

在 ZTools 里集中管理 Codex、Claude Code、DeepSeek Harness、OpenCode 等工具的 Skill。导入前先预览，更新前核对来源和安装目录，需要时可以恢复上一版。

**版本：3.0.0 · 平台：Windows · 作者：ZJHAO(Joel)**

[实机截图与使用指南](https://github.com/ZJHAO233/SkillStack/tree/refactor/3.0#界面预览) · [更新记录](./CHANGELOG.md) · [反馈问题](https://github.com/ZJHAO233/SkillStack/issues)

## 开始使用

1. 安装插件后，在 ZTools 搜索 `skillstack` 或「技能工作台」。粘贴 GitHub 仓库链接也可以进入快捷导入。
2. 在「导入」中选择 GitHub、本地文件夹或 ZIP，预览包内的 Skill，再确认实际安装目录和同名备份。建议先用一个包含 `SKILL.md` 的示例目录试用。
3. 在工作台中按工具筛选、搜索或多选操作；在详情里阅读 `SKILL.md` 和 README，或到「更多 → 来源与备份」管理关联并恢复上一版。

本目录包含已构建的运行文件。开发模式可直接选择 [插件清单](./plugin.json)，不用安装依赖或另行构建；可编辑源码及构建说明见 [SkillStack 源码仓库](https://github.com/ZJHAO233/SkillStack)。GitHub 正式版是独立下载渠道，市场状态以 [ZTools PR #902](https://github.com/ZToolsCenter/ZTools-plugins/pull/902)为准。

## 导入与更新

- **作者提供 ZIP 时**，选择所需 Release 附件，先预览再确认替换。下载失败不会自动改用 Git。
- **没有可用 ZIP 时**，更新可检查已关联的 Git 目录；导入可先浏览公共仓库下的 Skill 目录。整仓下载需要单独确认。遇到 GitHub API 限流，可使用作者附件直链，或手动导入本地 ZIP 后关联来源。
- **本地内容有改动时**，单项更新默认保留本地，批量跳过并说明原因。内容未变不会重新安装或生成备份。

## 本地文件与备份

- 3.0 的自定义扫描目录可直接管理，不再是只读。请只添加愿意让插件管理的目录；移除扫描配置不会删除技能文件。
- 新备份集中在技能根目录的 `.skillstack-backups`，旧备份不自动搬动，仍可恢复。卸载优先使用系统回收站；回收失败不会自动改为永久删除。
- 配置导出只包含 JSON，不包含 Skill 文件；旧版和 3.0 共用 `~/.ai-skills-manager`，升级前建议另存重要技能和配置，不要同时用两版操作同一份记录。
- 请只从可信来源安装 Skill。文档预览不执行原始 HTML，也不加载本地或远程图片。

第三方组件许可：[JSZip](./vendor/JSZip-LICENSE.txt) · [Marked](./vendor/Marked-LICENSE.txt)。
