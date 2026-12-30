# SkillStack · 技能工作台

![SkillStack：在 ZTools 中发现、导入和分发 AI 工具的 Skill](./docs/images/skillstack-banner.svg)

在 **ZTools** 里集中管理 Codex、Claude Code 等 AI 工具的 Skill。不用逐个找技能目录：先预览来源，再选择要安装的 Skill 和目标工具。

**当前版本：2.5.3 · 平台：Windows · 作者：ZJHAO(Joel)**

[下载 v2.5.3](https://github.com/ZJHAO233/skillstack/releases/tag/v2.5.3) · [更新记录](./CHANGELOG.md) · [反馈问题](https://github.com/ZJHAO233/skillstack/issues)

**2.5.3 更新重点**：Release ZIP 先列出可用 Skill，再按选择解压；修复中文目录卡住和整仓源码 ZIP 的 HTTP 415。遇到 GitHub API 限流时，可改用作者附件直链下载，或下载后从本地 ZIP 导入并在限流解除后关联来源。

## 能做什么

| 你想做的事 | SkillStack 提供的功能 |
| --- | --- |
| 找到本机已有的 Skill | 按 AI 工具查看技能；可添加自定义只读扫描目录、打开技能目录、查看说明或设置本地昵称。 |
| 安装新的 Skill | 支持 GitHub 仓库、本地文件夹和 ZIP。可先浏览 GitHub Skill 目录，查看所选文件数量和预计大小，再确认实际安装位置及同名备份。整仓下载会另行确认。 |
| 更新已有的 Skill | 单项检查优先列出作者在 GitHub Release 上传的 ZIP，由你选包并预览，再确认是否替换原目录。批量更新跳过需要选包的 Release 来源，并注明原因。通过「来源与版本」可取消关联或恢复上一版。 |
| 整理多个工具的技能 | 将已有 Skill 分发到其他工具，也可卸载可写目录中的技能，包括扫描发现但未登记的 Skill。同名安装或更新会保留旧目录的备份。 |
| 迁移安装配置 | 用 JSON 导入、导出技能名称、来源和目标信息。导出的是配置，**不包含 Skill 文件本身**。 |

## 界面预览

| 从 GitHub 导入 | 添加只读扫描目录 |
| :---: | :---: |
| <img src="./docs/images/github-import.png" width="410" alt="在 SkillStack 中输入 GitHub 仓库地址，进入导入预览" /> | <img src="./docs/images/scan-directories.png" width="410" alt="在 SkillStack 中选择 AI 客户端并指定只读扫描目录" /> |

## 安装与使用

本插件面向 [ZToolsCenter 客户端](https://github.com/ZToolsCenter/ZTools)，当前仅声明支持 Windows。

**普通用户**：下载 [skillstack-2.5.3-win32.zpx](https://github.com/ZJHAO233/skillstack/releases/download/v2.5.3/skillstack-2.5.3-win32.zpx)，双击安装，或用 ZTools 的本地插件安装入口打开。GitHub Release 是独立下载渠道；[ZTools 插件市场审核进度](https://github.com/ZToolsCenter/ZTools-plugins/pull/902)以官方 PR 为准。

**开发模式**：

1. 克隆仓库，或在 GitHub 页面选择 **Code → Download ZIP**，下载后解压。
2. 在 ZTools 中打开 **开发者工具 → 应用开发**，添加本地项目，选择 [插件清单](./plugin.json)。
3. 点击 **安装（开发模式）**，然后在 ZTools 主搜索框输入 `skillstack` 或 `技能工作台`。
4. 第一次使用，建议找一个含 `SKILL.md` 的示例文件夹或 ZIP，预览后安装到自建的测试目录。

在 ZTools 搜索框粘贴 GitHub 仓库链接，也可以触发快捷安装入口。选择通过 Git 获取仓库源码时，需要本机已安装 Git；导入本地文件夹或 ZIP 不需要访问 GitHub。

**大仓库**：没有合适的 Release ZIP 时，选「浏览 Skill 目录」，勾选需要的项目再安装。此方式不需要 Git，仅支持可通过 GitHub 公共 API 读取的子目录；不会自动下载整个仓库。仓库根目录的 Skill 可以改选作者附件，或确认下载完整源码。如果 Skill 依赖其目录之外的文件，优先使用作者提供的安装包，或按仓库说明安装依赖。

**更新已安装的 Skill**：点「检查更新」或「来源与版本」，先查看近期正式 Release 的版本、附件名和大小。只下载所选 ZIP；如果包含多个 Skill，还要选择包内对应目录。确认弹窗会显示入口和实际安装目录。内容相同时可只保存来源，不替换文件、不生成备份；确认替换时保留旧版。没有可用 ZIP 或列表读取失败时，才提供手动 Git 目录选项，ZIP 下载失败不会自动改用 Git。

## 数据与权限

- 扫描会读取配置的技能目录；安装、更新、分发和卸载会修改对应的本地目录。卸载优先使用系统回收站；批量卸载不会永久删除。若宿主不支持回收站，单项卸载必须再次明确确认才会永久删除。恢复上一版会另存操作前的 Skill 文件。
- GitHub 导入与更新会访问 GitHub 及其相关下载域名。预览不代表内容已经过安全审核，请仅从可信来源安装 Skill。
- 上游未变时保留本地文件；上游和本地都改过，或无法判断本地是否改过时，单项检查更新默认「保留本地」，也可选择「备份并替换」。批量更新跳过这些 Skill 并注明原因，不会尝试合并。
- 安装、分发或更新覆盖旧目录时，先备份，等新文件和注册记录都保存成功后，再按实际安装目录保留最近 2 份可验证的普通备份。更早的普通备份仅移入系统回收站；回收站不可用时保留。含本地修改、无法验证、未标记的旧备份及恢复前另存的副本不自动清理，卸载也不会顺带清理备份。
- 之前的自定义版本和本版仍共用 `~/.ai-skills-manager`，不要同时使用两个版本修改这份记录。新版迁移不会覆盖已有注册表或删除旧注册表；界面昵称等数据不保证迁移。

## 开发与验证

仓库包含可读的本地逻辑和已编译的 Vue 前端，可直接通过 ZTools 加载试用。目前未包含原始 Vue 工程与构建配置，无法从本仓库重新编译前端。

在项目根目录运行：

```powershell
node --test --test-isolation=none tests/*.test.cjs
```

自动测试覆盖插件入口、旧记录迁移、GitHub 目录与 Release 选包、更新冲突保护、备份轮换、恢复和卸载，不替代 ZTools 客户端实测。

## 许可与反馈

本仓库尚未声明项目级开源许可证。第三方依赖保留原许可，见 [JSZip 许可](./vendor/JSZip-LICENSE.txt)。

反馈问题时，请附上 Windows 和 ZTools 版本、复现步骤及相关报错。请勿附带私有仓库地址、令牌或未公开的 Skill 内容。
