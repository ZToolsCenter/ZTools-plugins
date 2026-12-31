# Changelog

## 0.5.3 - 2026-12-31

- `pnpm build` 在构建完成后自动打包可安装的插件 zip（`release/ztools-win-menu-manager-v<version>.zip`，`plugin.json` 位于 zip 根目录，ZTools 可直接导入）
- 新增 `scripts/pack-zip.mjs`（纯 Node 实现 ZIP，不依赖外部压缩工具；自动选用最新的 WinMenuHelper 可执行文件并排除临时产物）

## 0.5.2 - 2026-12-31

- 修复 WinMenuHelper.exe 进程堆积：所有插件页面/刷新/多窗口改为共享同一个提权助手（固定会话目录 `%TEMP%\ztmm-session`，锁文件防止并发拉起，请求 ID 带 clientId 支持多客户端）
- 助手生命周期改为「心跳保活 + 快速回收」：页面存活时每 10 秒写心跳；插件切出 / 独立窗口关闭 / 页面刷新停止心跳，空闲 45 秒后助手自动退出（原来 10 分钟且每页面一个助手）
- 加载时清理旧版本遗留的按页面会话目录（写 `stop.flag` 并删除），立即结束历史遗留助手进程

## 0.5.1 - 2026-12-31

- plugin.json 声明仅支持 Windows：顶层 `platform: ["win32"]`（插件市场/开发工具元数据），feature 级 `platform: ["win32"]`（宿主 catalog 过滤非 Windows 下的指令入口）

## 0.5.0 - 2026-12-31

- 界面背景完全透明，透出 ZTools 宿主窗口材质；用不同不透明度的半透明层体现层次（面板 / 行 / 悬停与徽章 / 弹窗）
- 主题色改为使用 ZTools 宿主的 `--plugin-primary-color`（主按钮、开关、焦点、选中、提醒等）
- 移除 `backdrop-filter` 与面板大阴影，滚动容器加 `overscroll-behavior: contain`，修复滚动掉帧

## 0.4.1 - 2026-12-31

- 进一步精简面板标题：左侧「待分配的菜单项」改为「待分配」，右侧「虚拟右键菜单」改为「虚拟菜单」，去掉面板副标题与多余说明文字

## 0.4.0 - 2026-12-31

- 界面精简：去掉顶部标题与底部操作栏；「刷新」「重启资源管理器」「撤销」「保存」统一移到右上角
- 左侧列表展示「所属模块」（DLL / 可执行文件 / 应用包路径，系统内置项标注「Windows 系统组件」）；助手补齐经典动词的可执行模块提取与 `ExplorerCommandHandler` 的 InprocServer32 模块
- 系统内置菜单项置底排序；关闭系统内置项前弹出确认提醒
- 保存成功后顶部轻提醒「配置已保存（N 项），重启资源管理器后生效」，提供「立即重启 / 知道了」
- 重启资源管理器改为弹窗确认
- 构建脚本：提权助手被运行中的会话占用时自动以 `WinMenuHelper.new*.exe` 输出新版本，preload 自动选用最新版本

## 0.3.0 - 2026-12-31

- 重构界面为左右双栏：左侧「待分配的菜单项」用开关分配 / 移出菜单项，右侧「虚拟右键菜单」按 Windows 实际样式实时渲染菜单预览（随未应用的更改即时更新，可切换预览位置，点击预览项可移出）
- 左上角分类 Tab 移除「全部」，只保留两个分类；名称与 Windows 保持一致：「新式上下文菜单」（右键直接弹出的默认菜单）与「经典上下文菜单」（点击「显示更多选项」/ Shift+F10 后的菜单）
- 构建脚本：提权助手 exe 被运行中的会话占用且已是最新构建时自动跳过重新编译

## 0.2.0 - 2026-12-31

- 新增启动时自动独立窗口：通过 `requestInternalApiPermissionsAndWait` 申请 `internal:db-get` / `internal:db-put` 权限，检测并自动写入宿主 DB 的 `auto-detach-plugin` 配置，再通过 `redirect('右键菜单')` 在独立窗口重新打开插件，解决 UAC 弹窗导致主窗口失焦隐藏、用户需重新打开插件的问题；已配置时不做任何修改
- 授权被拒绝 / 旧版宿主缺少 API 时优雅降级并给出界面提示

## 0.1.0 - 2026-12-31

- 实现 Win11 右键菜单管理：Win11 短菜单（ExplorerCommandHandler / IExplorerCommand 扩展 / 应用包 / 系统内置命令）+ 更多选项经典菜单（经典动词 / 经典右键扩展）
- 新增独立提权助手 `WinMenuHelper.exe`（C#，.NET Framework 4.x）：常驻会话模式，一次 UAC 完成加载、批量应用与重新扫描
- 新增 preload 会话服务：PowerShell `Start-Process -Verb RunAs` 提权、会话目录文件 IPC、失败自动降级只读扫描、重启资源管理器
- 新增 `MenuManager` 界面：分组、搜索、位置筛选、待应用暂存、批量应用、详情展开、亮/暗色主题
- 更新 `plugin.json`、README 与构建脚本
