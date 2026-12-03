# Changelog

## 1.0.2 - 2026-12-03

### 修复

- 修复升级到 ZTools 3.3.0 后插件页报 `TypeError: Cannot read properties of undefined (reading 'notice')`：新版宿主把 Electron 固定到 35.0.0-alpha.2，该版本没有内置 `node:sqlite`，preload 顶层 `require('node:sqlite')` 抛 `No such built-in module` 后 `window.services` 从未赋值。通知库改由新增的纯 JS 只读读取器 `preload/sqlite-lite.js` 解析（支持 WAL 快照、溢出页、64 位整型）
- 兼容未升级的旧版 ZTools：宿主带 `node:sqlite`（Electron 36.7.3+，如 3.2.x 的 Electron 41）时仍优先走原生实现，缺失或打开失败才启用纯 JS 兜底，且只降级一次不会每轮抛错；三种引擎（原生 / 兜底 / 原生失败降级）对同一份真实通知库的解析结果已逐条比对一致
- 本地存储由 SQLite 改为 JSON / JSONL：`history.jsonl` 追加写、`config.json` / `state.json` 分文件避免采集写入覆盖用户设置、`apps.json` 按 mtime 缓存；旧 `history.db` 自动并入新存储（只补缺失项，不覆盖），迁移不再依赖宿主是否有 sqlite
- 采集、旧库迁移、横幅接管恢复等启动副作用移入 `init()`，排在 `window.services` 赋值之后并逐段 try/catch：任一步失败只降级对应功能，不再让整个插件页拿到 undefined
- `getStatus()` 增加 `dbEngine` 字段（`native` / `lite`），排障时可直接看出当前用的是哪个读取引擎

## 1.0.1 - 2026-11-12

### 修复

- 修复开启卡片通知后，卡片窗口的透明区域会挡住鼠标点击的问题：卡片窗默认整窗穿透，只有指针位于卡片上时才接收点击，卡片之间的间隙、内边距与圆角外的区域不再挡下方操作
- 修复卡片全部消失后仍残留一条透明窗（宽 380 高 8）常驻在角落挡点击的问题：无卡片时销毁卡片窗，来新通知时按需重建

## 1.0.0 - 2026-10-29

### 新增

- 首次发布：采集 Windows 系统通知（wpndatabase.db 增量轮询），重展示为顶部/中部/底部弹幕与角落卡片两种形态
- 弹幕可配速度、方向（左→右 / 右→左）、位置、跨所有显示器连续飘屏、轨道数、字号、底色/透明度、边框、emoji 挂件
- 卡片可配显示器、四角位置、停留时长、宽度、同时上限（超出排队等位）、底色/透明度；悬停暂停、点击展开完整正文、手动关闭
- 通知内容可配：显示应用名、显示时间、字体颜色（留空按底色自动反色）
- 按应用配置：显示名、颜色、形态（弹幕+卡片/仅弹幕/仅卡片）、静音、接管原生横幅（ShowBanner=0，可恢复）
- 应用名解析：内置表 + 注册表 AppUserModelId DisplayName（覆盖 IDEA 等生成 AUMID）+ 推导兜底
- 历史页：固定条数展示、搜索、按应用过滤、导出 CSV/JSON
- 防刷屏合并：同应用 N 秒内超过 M 条合并为「+N 条」，M=0 关闭
- 测试通知使用独立身份 cafe.notice.test，不占用宿主或真实应用名字
- 常驻采集：backgroundRunning + 多实例 leader 选主（心跳锁），浮层僵尸窗自检自清理
- 仅 Windows：feature 声明 platform=win32；非 Windows 侧载时静默待命不采集
- 性能：外部进程（reg/powershell）全异步不阻塞界面；按应用/历史分页渲染；卡片窗空闲销毁、按需重建（省一个常驻渲染进程）
