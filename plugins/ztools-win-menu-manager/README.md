# ztools-win-menu-manager

<p align="center">
  <img src="src-ztools/logo.svg" width="128" height="128" alt="Win右键菜单管理 Logo" />
</p>

> ZTools 插件：Windows 11 右键菜单管理（新式上下文菜单 + 经典上下文菜单）

基于 **React 19 + Vite + TypeScript** 的 ZTools 插件，配合一个独立的 C# 提权助手 `WinMenuHelper.exe`，把「界面」和「需要管理员权限的注册表操作」彻底解耦。

## 📸 界面截图

![Win右键菜单管理 应用截图](docs/image.png)

---

## ✨ 功能

- **新式上下文菜单（Windows 11 默认右键菜单）**
  - `shell\<verb>` 下带 `ExplorerCommandHandler` 的新式命令（如百度网盘、WinRAR / 7-Zip 新菜单项等）
  - `shellex\ContextMenuHandlers` 中实现了 `IExplorerCommand` 的右键扩展（如「共享」、OneDrive 等）
  - 应用包（PackagedCom）中以 `ExplorerCommand` 形式注册的命令（如「画图」「记事本」）
  - Windows 11 内置的新菜单命令（压缩为…、打开方式、发送到、添加到收藏夹、固定到快速访问，按系统版本可能略有差异）
- **经典上下文菜单（点击「显示更多选项」/ Shift+F10 后的菜单）**
  - 经典 `shell\<verb>` 动词（如「在此处打开 Powershell 窗口」「通过 IDEA 打开」「使用 Visual Studio 打开」等）
  - 经典 `ContextMenuHandlers` 右键扩展（Bandizip、OneDrive、Defender 等）
- **左右双栏交互**
  - 左侧「待分配」：按当前分类与预览位置列出可管理的菜单项，开关控制是否分配到菜单；每项显示**所属模块**（DLL / 可执行文件 / 应用包路径；系统内置项标注「Windows 系统组件」）；可按名称 / CLSID / 命令搜索，展开查看注册表详情
  - 右侧「虚拟菜单」：按 Windows 实际样式实时渲染菜单预览（新式菜单 / 经典菜单），并即时反映尚未应用的更改；可切换预览位置（文件、文件夹、文件夹空白处、驱动器、桌面…），点击预览中的菜单项可将其移出
  - 左上角只保留「新式上下文菜单」「经典上下文菜单」两个分类 Tab；右上角集中放置「刷新」「重启资源管理器」「撤销」「保存」等操作
  - **系统内置项置底**；关闭系统内置项前弹出确认提醒（屏蔽效果因系统版本可能不同，关闭后对应系统右键功能不再显示）
  - 所有更改暂存后点击「保存」一次性写入（同一次提权会话内批量完成）；保存成功后轻提醒「配置已保存，重启资源管理器后生效」，并提供「立即重启」入口
- **外观**
  - 背景完全透明，直接透出 ZTools 宿主的窗口材质；通过不同不透明度的半透明层（面板 / 行 / 悬停与徽章 / 弹窗）体现层次
  - 主题色跟随 ZTools 宿主注入的 `--plugin-primary-color`（按钮、开关、焦点、选中与提醒等）
- **切换机制（全部可逆、按当前用户）**
  - 按 CLSID 管理的扩展 / 新式命令：写入或删除
    `HKCU\Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Blocked`
  - 经典动词：在动词键上设置或删除 `LegacyDisable`（优先当前用户键，不存在时回退到 HKLM Classes）

---

## 🔐 为什么需要提权助手 / 解耦设计

ZTools 宿主进程没有管理员权限，也不应该为了插件重启整个 ZTools。因此本插件**不在宿主进程里操作注册表**，而是：

```
┌─────────────────────────────┐        命令执行（PowerShell Start-Process -Verb RunAs）
│  ZTools 插件（React UI）     │ ───────────────────────────────────────────────┐
│  非提权                      │                                                ▼
│  preload/services.js        │        ┌──────────────────────────────────────────────┐
│  · 共享会话 / 心跳 / 写请求   │        │  WinMenuHelper.exe（独立提权进程，winexe）      │
│  · 轮询响应文件              │ ◄────► │  · serve 模式常驻，一次 UAC 覆盖整个会话         │
└─────────────────────────────┘  文件IPC │  · 扫描注册表 → 汇总菜单目录                    │
                                 会话目录 │  · 批量应用 ops → 重新扫描返回最新快照           │
                                        └──────────────────────────────────────────────┘
```

### 一次提权，全程复用

1. 进入插件 → `preload` 通过 PowerShell `Start-Process -Verb RunAs` 启动 `WinMenuHelper.exe serve`（**只弹这一 UAC**）；
2. 助手把 `ready.json` 写进共享会话目录（`%TEMP%\ztmm-session\`），随后轮询 `req-<clientId>-<seq>.json`；多个插件页面 / 刷新 / 多窗口共用同一个提权助手，并用锁文件避免并发拉起多个进程；
3. 插件写入 `{"type":"scan"}` → 助手扫描并写 `res-*.json`，UI 渲染菜单列表；
4. 用户切换若干个开关，点击「应用更改」→ 插件把所有变更打包成一个 `{"type":"apply","ops":[...]}` 请求，助手**在同一次提权会话内批量完成**并顺带返回最新快照；
5. 插件页面存活时每 10 秒写入 `heartbeat` 心跳保活；切出插件（`onPluginOut`）、关闭独立窗口或刷新页面时停止心跳，所有页面都不再使用后助手空闲 45 秒自动退出；45 秒内再次进入则复用助手、**无需再次 UAC**；
   - 加载时会清理旧版本遗留的按页面会话目录（写入 `stop.flag` 并删除），避免历史助手进程堆积；
6. 如果用户取消了 UAC：自动降级为**非提权只读扫描**预览；点击「重新提权」或「应用更改」时会再次请求提权。

### 安全约束

- 助手只接受固定白名单操作：`setBlocked`（按 CLSID 屏蔽/恢复）和 `setVerbDisabled`（对白名单菜单范围内的动词设置/删除 `LegacyDisable`），不接受任意注册表路径或命令行；
- CLSID / 动词名 / 菜单范围均做严格校验，所有写入都限定在 `HKCU`（仅在动词只存在于 HKLM 时才修改对应已存在的动词键）；
- 共享会话目录带随机令牌，请求必须携带匹配的 token；请求 ID 包含每个页面的随机 clientId，避免多页面共享会话时文件冲突；
- 助手是独立进程，**不会把第三方 shell 扩展 DLL 加载进提权进程**：新菜单/经典菜单判定使用 Explorer 的 `Shell Extensions\Cached` 接口缓存 + 对 DLL 字节中 `IExplorerCommand` IID 的只读扫描（启发式）；
- 助手编译为 `winexe`，无控制台窗口。

### 自动独立窗口（解决 UAC 弹窗导致主窗口隐藏）

ZTools 默认在主窗口打开插件，而主窗口「失焦即隐藏」：UAC 弹窗一出现，主窗口就被隐藏，用户必须重新打开插件。插件进入时会自动解决这个问题：

1. 调用 `window.ztools.requestInternalApiPermissionsAndWait(['internal:db-get', 'internal:db-put'], reason)` 申请宿主高级 API 权限（宿主会弹出授权弹窗；弹窗期间主窗口的失焦隐藏已被宿主抑制）；
2. 通过 `window.ztools.internal.dbGet('auto-detach-plugin')` 读取当前插件是否已配置「自动分离为独立窗口」（宿主数据库中的插件名数组）；
3. **未配置**：把当前插件名写入 `auto-detach-plugin`（`internal.dbPut`），随后调用 `window.ztools.redirect('右键菜单')` 重新进入本插件——此时宿主会按自动分离配置直接在独立窗口中创建插件视图，独立窗口不会因 UAC 失焦而隐藏；
4. **已配置**：不做任何修改，直接在当前（独立）窗口中继续提权加载；
5. 若用户拒绝授权 / 旧版 ZTools 缺少该 API：跳过自动分离设置，继续原有流程并在界面给出提示（不影响插件基本功能）。

> 权限被拒绝后，下次打开仍会重新弹出授权申请；在授权弹窗中允许 `internal:db-get` 与 `internal:db-put` 即可。也可以随时在插件列表/独立窗口标题栏菜单里手动勾选/取消「自动分离为独立窗口」。

---

## 📁 项目结构

```
.
├── docs/
│   └── image.png                 # 应用截图（README 展示）
├── helper/
│   └── WinMenuHelper.cs          # C# 提权助手（兼容 C# 5，.NET Framework 4.x csc 直接编译）
├── scripts/
│   ├── build-helper.mjs          # 调用系统自带 csc.exe 生成 src-ztools/resources/WinMenuHelper.exe
│   └── pack-zip.mjs              # 打包 src-ztools 为 release/<name>-v<version>.zip（纯 Node ZIP 实现）
├── src/
│   ├── App.tsx                   # 路由：winmenu -> MenuManager
│   ├── main.tsx                  # 入口（浏览器预览时启用 devMock）
│   ├── env.d.ts                  # window.services.menu 类型声明
│   ├── devMock.ts                # 仅 `npm run dev` 在浏览器里无 ZTools 时的模拟数据
│   ├── main.css
│   └── MenuManager/
│       ├── index.tsx             # 插件主界面
│       └── index.css
├── src-ztools/
│   ├── logo.svg                  # 插件 Logo 矢量源文件
│   ├── logo.png                  # 插件 Logo（800×800，由 logo.svg 导出）
│   ├── plugin.json               # 插件配置（指令：右键菜单 / 右键菜单管理 / winmenu / contextmenu）
│   ├── preload/
│   │   ├── package.json
│   │   └── services.js           # 提权会话管理 + 文件 IPC + 重启资源管理器
│   ├── resources/
│   │   └── WinMenuHelper.exe     # 构建产物（提权助手）
│   └── dist/                     # 构建产物（前端）
├── index.html
├── vite.config.js
├── tsconfig.json
├── package.json
└── README.md
```

---

## 🚀 快速开始

```bash
# 安装依赖
pnpm install

# 仅编译提权助手
pnpm build:helper

# 完整构建（tsc + vite + 提权助手 + 打包 zip）
pnpm build
# 产物：
#   src-ztools/                             可直接作为 ZTools 插件目录加载
#   release/ztools-win-menu-manager-v<版本>.zip   可直接导入 ZTools 的插件包（plugin.json 位于 zip 根目录）

# 仅重新打包 zip（不重新构建）
pnpm pack:zip

# 开发模式（浏览器直接打开时会加载 devMock 预览界面）
pnpm dev
```

将构建后的 `src-ztools/` 目录作为插件目录复制到 ZTools，或直接把 `release/*.zip` 导入 ZTools 即可使用。

> 运行环境：Windows 10/11 x64；提权助手依赖系统自带的 .NET Framework 4.x（Win10/11 默认包含），无需额外安装运行时。

---

## 🧭 使用说明

1. 触发指令 `右键菜单`（或 `右键菜单管理` / `winmenu` / `contextmenu`）打开插件；
2. 首次打开会弹出一次 UAC，确认后加载菜单列表；取消则进入只读预览；
3. 左上角切换「新式上下文菜单」与「经典上下文菜单」（分别对应右键直接弹出的菜单和点击「显示更多选项」后的菜单）；
4. 右侧选择预览位置（默认「文件」），实时查看该位置下的虚拟右键菜单；左侧列出该分类与位置下可管理的菜单项及其所属模块，系统内置项排在最下方；
5. 拨动左侧开关（或点击右侧预览中的菜单项）来分配 / 移出菜单项，变更先暂存为「待加入 / 待移除」；关闭系统内置项时会先弹出确认提醒；
6. 点击右上角「保存 (N)」→ 在已提权的会话里一次性批量写入并刷新快照；保存成功后顶部会轻提醒「配置已保存，重启资源管理器后生效」；
7. 点击右上角「重启资源管理器」（或提醒条里的「立即重启」）让配置立即生效。

---

## ❓ 已知限制

- 目前覆盖的菜单位置：文件（`*`）、所有文件系统对象、文件夹、文件夹空白处、驱动器、文件夹（通用）、桌面、库；暂未覆盖 `SystemFileAssociations` 下按扩展名注册的菜单；
- 新式 / 经典菜单的归类依赖 Explorer 的接口缓存与 DLL IID 字节扫描（例如 `shell32.dll` 中混合了新旧扩展时可能归类到新式上下文菜单），但**屏蔽/恢复机制对两类 COM 扩展相同**（`Blocked` 按 CLSID），不影响开关生效；
- 系统内置命令的屏蔽在部分 Windows 版本/补丁上可能不生效或表现不同；
- 右键菜单由资源管理器缓存，更改后通常需要重新打开资源管理器窗口或「重启资源管理器」才可见；
- 提权助手不做开机自启/常驻，仅随插件会话按需启动。

---

## 📄 开源协议

MIT License
