# SkillStack · 技能工作台

![SkillStack：在 ZTools 中发现、导入和分发 AI 工具的 Skill](./docs/images/skillstack-banner.svg)

在 **ZTools** 里集中管理 Codex、Claude Code 等 AI 工具的 Skill。不用逐个找技能目录：先预览来源，再选择要安装的 Skill 和目标工具。

**开发版本：2.5.1 · 当前下载安装包：2.5.0 · 平台：Windows · 作者：ZJHAO(Joel)**

[下载安装包](https://github.com/ZJHAO233/skillstack/releases/tag/v2.5.0) · [更新记录](./CHANGELOG.md) · [反馈问题](https://github.com/ZJHAO233/skillstack/issues)

## 能做什么

| 你想做的事 | SkillStack 提供的功能 |
| --- | --- |
| 找到本机已有的 Skill | 按 AI 工具查看技能；可添加自定义只读扫描目录、打开技能目录、查看说明或设置本地昵称。 |
| 安装新的 Skill | 支持 GitHub 仓库、本地文件夹和 ZIP。可先浏览 GitHub Skill 目录，查看所选文件数量和预计大小，再确认实际安装位置及同名备份。整仓下载会另行确认。 |
| 更新已有的 Skill | 手动检查单项或批量更新；只读目录跳过，能用文件清单或附件校验值确认未变化时不下载、不重装。单项进度在弹窗内显示，批量操作会列出未完成的项目及原因。通过「来源与版本」可取消 GitHub 关联（保留文件）或从备份恢复上一版。 |
| 整理多个工具的技能 | 将已有 Skill 分发到其他工具，也可卸载可写目录中的技能，包括扫描发现但未登记的 Skill。同名安装或更新会保留旧目录的备份。 |
| 迁移安装配置 | 用 JSON 导入、导出技能名称、来源和目标信息。导出的是配置，**不包含 Skill 文件本身**。 |

## 界面预览

| 从 GitHub 导入 | 添加只读扫描目录 |
| :---: | :---: |
| <img src="./docs/images/github-import.png" width="410" alt="在 SkillStack 中输入 GitHub 仓库地址，进入导入预览" /> | <img src="./docs/images/scan-directories.png" width="410" alt="在 SkillStack 中选择 AI 客户端并指定只读扫描目录" /> |

## 安装与使用

本插件面向 [ZToolsCenter 客户端](https://github.com/ZToolsCenter/ZTools)，当前仅声明支持 Windows。

**普通用户**：到 [GitHub Releases](https://github.com/ZJHAO233/skillstack/releases) 下载 `skillstack-2.5.0-win32.zpx`，双击安装，或用 ZTools 的本地插件安装入口打开。GitHub Release 是独立下载渠道，不代表已在 ZTools 插件市场上架。

**开发模式**：

1. 克隆仓库，或在 GitHub 页面选择 **Code → Download ZIP**，下载后解压。
2. 在 ZTools 中打开 **开发者工具 → 应用开发**，添加本地项目，选择 [插件清单](./plugin.json)。
3. 点击 **安装（开发模式）**，然后在 ZTools 主搜索框输入 `skillstack` 或 `技能工作台`。
4. 第一次使用，建议找一个含 `SKILL.md` 的示例文件夹或 ZIP，预览后安装到自建的测试目录。

在 ZTools 搜索框粘贴 GitHub 仓库链接，也可以触发快捷安装入口。选择通过 Git 获取仓库源码时，需要本机已安装 Git；导入本地文件夹或 ZIP 不需要访问 GitHub。

**大仓库**：没有合适的 Release ZIP 时，选「浏览 Skill 目录」，勾选需要的项目再安装。此方式不需要 Git，仅支持可通过 GitHub 公共 API 读取的子目录；不会自动下载整个仓库。仓库根目录的 Skill 可以改选作者附件，或确认下载完整源码。如果 Skill 依赖其目录之外的文件，优先使用作者提供的安装包，或按仓库说明安装依赖。

## 数据与权限

- 扫描会读取配置的技能目录；安装、更新、分发和卸载会修改对应的本地目录。卸载优先使用系统回收站；批量卸载不会永久删除。若宿主不支持回收站，单项卸载必须再次明确确认才会永久删除。恢复上一版会另存操作前的 Skill 文件。
- GitHub 导入与更新会访问 GitHub 及其相关下载域名。预览不代表内容已经过安全审核，请仅从可信来源安装 Skill。
- 上游未变时保留本地文件；上游和本地都改过，或无法判断本地是否改过时，单项检查更新默认「保留本地」，也可选择「备份并替换」。批量更新跳过这些 Skill 并注明原因，不会尝试合并。
- 之前的自定义版本和本版仍共用 `~/.ai-skills-manager`，不要同时使用两个版本修改这份记录。新版迁移不会覆盖已有注册表或删除旧注册表；界面昵称等数据不保证迁移。

## 开发与验证

仓库包含可读的本地逻辑和已编译的 Vue 前端，可直接通过 ZTools 加载试用。目前未包含原始 Vue 工程与构建配置，无法从本仓库重新编译前端。

在项目根目录运行：

```powershell
node --test tests/*.test.cjs
```

自动检查覆盖插件入口、旧记录迁移与手动更新规则，不替代 ZTools 客户端实测。

## 许可与反馈

本仓库尚未声明项目级开源许可证。第三方依赖保留原许可，见 [JSZip 许可](./vendor/JSZip-LICENSE.txt)。

反馈问题时，请附上 Windows 和 ZTools 版本、复现步骤及相关报错。请勿附带私有仓库地址、令牌或未公开的 Skill 内容。
