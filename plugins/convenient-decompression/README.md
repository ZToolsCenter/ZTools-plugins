# 便捷解压缩（convenient-decompression）

ZTools 插件：一个窗口内完成**解压**和**压缩**，引擎随插件打包，**不依赖本机安装的 7-Zip / Bandizip / WinRAR 等任何外部程序**，离线可用。

四层引擎（按能力与可用性自动选择，见下文「引擎与调度」）：

| 引擎 | 位置 | 作用 |
| --- | --- | --- |
| 原生 7-Zip 25.01（`7z.exe` + `7z.dll`） | `preload/vendor/native-7z/{x64,x86}` | 默认引擎：>4 GB、分卷、RAR5、可暂停，速度最快 |
| ZIP 流式通道（[@zip.js/zip.js](https://www.npmjs.com/package/@zip.js/zip.js)） | `preload/vendor/zipjs` | 超大 / ZIP64 / 加密 ZIP：内存占用恒定、进度按字节、可暂停 |
| 7-Zip WASM（[7z-wasm](https://www.npmjs.com/package/7z-wasm)，7-Zip 24.09） | `preload/vendor/7z-wasm` | 全格式兜底（无原生二进制的平台、或原生被安全软件隔离时） |
| ZIP 极速（[fflate](https://www.npmjs.com/package/fflate)） | `preload/vendor/fflate` | 小体积普通 ZIP 的快速通道 |

## 功能

### 解压
- **三种进入方式**：把压缩包拖进 ZTools 主输入框、直接拖进插件窗口，或用任务条/首屏的「新建解压」入口随时选择
- **可连续添加任务**：已有任务在跑时仍可继续选包、点「开始解压」入队；并发满时显示「排队中」，
  开始按钮只按「当前页选择是否有效」禁用，不受其它任务状态影响
- **包内容预览**：格式、文件数、解压后体积、包内文件列表（最多展示 500 项）
- **解压方式**：智能 / 解压到当前目录 / 解压到「包名」文件夹（设置里可改默认值）
  - 智能：压缩包只有一个顶层目录时直接解到目标目录、不再多套一层；有多个顶层条目时自动建「包名」文件夹
- **目标目录**：按上面的方式计算默认值（`xxx.zip` → `xxx/`），可修改或浏览选择
- **选择性解压**：文件列表可勾选（全选 / 反选 / 文件夹级联），只解压勾选条目；一个都没勾选时开始按钮禁用并提示
- **密码**：支持加密压缩包（含"表头加密"的 7z）；密码错误直接提示
- **覆盖策略**：覆盖 / 跳过 / 重命名
- **进度与暂停**：实时百分比 + 当前文件；原生引擎挂起进程、流式通道关闸门，进度与已解压内容保留
- **取消即清理**：取消时删除**本次任务已产生的文件与新建目录**，目标目录里原本存在的文件一律不动；
  取消确认框可勾选「保留已解压文件」（默认不勾选 = 清理）

### 压缩
- 支持**多选**文件、文件夹混合压缩
- **压缩包可以再压缩**：zip / rar / 7z 等压缩包也能作为普通文件参与压缩（用于转格式或重新打包），
  选择、拖拽、右键都不做过滤；列表里会出现提示「这是压缩包，将作为普通文件重新压缩」
- 格式：**ZIP / 7Z / TAR / TAR.GZ / GZ**（GZ 仅支持单文件）
- 压缩级别：仅存储 / 最快 / 标准 / 较高 / 极限（`-mx=0/1/5/7/9`）
- 密码：ZIP（AES-256）、7Z（AES-256 + 表头加密）；TAR 系不支持密码，界面会自动禁用
- 输出：目录 + 文件名，默认 `源所在目录/源名.<格式>`；**目录不存在会自动创建**，无法创建/无权限时直接提示具体路径与原因
- **不覆盖源文件**：输出与源文件同名时（例如 `a.zip` 再压成 zip）自动改成 `a (1).zip`、`a (2).zip`…
  界面会把改名后的文件名回填到「文件名」输入框，右键菜单/自动压缩同样生效
- **分卷压缩**：ZIP / 7Z 支持 10 MB、100 MB、1 GB 或自定义（如 `500M`），生成 `name.zip.001`、`.002`…；
  TAR / TAR.GZ / GZ 会自动禁用并说明原因
- 文件夹体积以递归统计展示（大目录超时会显示 `≈`，避免卡住界面）
- 同样有进度、暂停、取消与防重复提交
- 任务条/首屏的「新建压缩」可随时选择文件或文件夹，提交成功后会清空当前选择，方便连续添加下一个任务
- 右键菜单可对选中的文件/文件夹直接「压缩为 ZIP / 7Z」，也可「每个单独压缩」或「压缩后删除源文件」
  （均按菜单项在设置里的勾选决定是否显示，触发后自动执行）

### 便捷选项（持久化）
- 默认解压方式（智能 / 当前目录 / 包名文件夹）
- 解压完成后删除源压缩包（默认关闭，执行前二次确认）
- 压缩完成后删除源文件（默认关闭，执行前二次确认）
- 完成后打开目标文件夹（默认开启）
- 成功后自动记住本次密码（默认关闭，见「密码保险箱」）
- 压缩格式 / 级别 / 分卷会记住上次的选择
- 历史保留条数：20 / 50 / 100（默认 20，最近解压记录与已完成任务共用，超出自动淘汰）
- 右键菜单显示哪些操作（勾选后立即写回设置；已安装时立即重写注册表菜单）
- 删除统一走系统**回收站**（`shellTrashItem`），不做不可恢复的物理删除

### 本地配置（config.json）
设置项不再放 ZTools 的 `dbStorage`，统一存到：

```
%LOCALAPPDATA%\convenient-decompression\config.json
```

- **原子写入**：先写同目录 `config.json.<pid>.<时间戳>.tmp`，再 `rename` 覆盖，断电/崩溃不会留下半个 JSON
- **损坏回退**：JSON 解析失败时把文件改名为 `config.json.corrupt-<时间戳>` 留证，本次使用默认值，不静默丢数据
- **旧设置迁移**：首次运行（还没有 config.json）时读取 dbStorage 里的 `convenient-decompression.settings`，
  合并默认值后写入 config.json，然后删除旧键，避免清空配置后又被旧值复活
- 结构：`{ version, settings: {...}, passwords: [{ id, label, data(DPAPI 密文), createdAt, updatedAt }] }`
- 新增设置项：`extractMode`（`smart` / `here` / `folder`，默认 `smart`）、
  `contextMenuItems`（右键子菜单要显示的项，默认 `smart / here / folder / smart-delete / compress-zip / compress-7z`）、
  `concurrency`（`1`–`8` 或 `smart`，默认 `2`）、`historyLimit`（`20 / 50 / 100`，默认 `20`）
- 卸载右键菜单**只清理启动器/队列/图标**，不会删除 config.json 里的设置与密码

### 密码保险箱（DPAPI）
- 解压/压缩成功后，勾选「成功后记住密码」即自动保存本次密码；同名显示名视为同一条记录（更新密文而不是堆积）
- **密码框（Bandizip 风格）**：默认明文输入，旁边有「显示密码」勾选（默认勾选）；取消勾选才切回浏览器原生密码框。
  明文输入可以正常使用中文输入法（原生密码框在 Windows Chromium 下会禁用输入法组合输入）
- **手动保存**：密码框输入后点「存为记录」，弹层里「显示名称」可留空；也可在设置 → 密码管理点「添加」，
  弹窗只有「密码」+「显示名称（可选）」两个输入
- **已保存密码下拉**：只显示显示名（如 `[LW]`、`孙笑川258`），不显示密码；点选后自动填入真实密码并提示「已应用密码：显示名」
- **显示名规则**：留空时自动用包名（「存为记录」场景），包名也拿不到时用「密码 N」（N 不会与已有记录重名）
- 设置 → 密码管理：两列列表「密码 / 显示名称」，密码列默认打码，可单条「显示/隐藏」；
  支持添加、编辑（密码与显示名称都能改）、删除、清空；最多保存 50 条
- 密码输入框不限制字符类型：数字、字母、符号、中文、空格都按原样保存和填充（不做任何过滤/截断）
- **不存明文**：使用 Windows DPAPI（`CurrentUser` 作用域）加密，调用 `ProtectedData.Protect/Unprotect`；
  明文只经 stdin 传给一次性 powershell 子进程、结果以 base64 回传，明文不写日志、不进最近记录、不进右键队列
  （列表里的明文只在用户点「显示」时临时展示，不落盘）
- **DPAPI 不可用时不保存**，并明确提示原因，绝不降级为明文存储
- 密文与当前 Windows 用户绑定：换电脑/换账号后无法解密，需要走「导入导出」迁移

### 导入 / 导出（AES-256-GCM）
设置 → 导入导出：

- 导出：设置项 + 全部密码打包成 `.zcd` 文件，**AES-256-GCM** 加密，密钥由导出密码经 **scrypt**（N=16384, r=8, p=1）派生
- 导入：需要同一个导出密码；密码错误时 GCM 校验失败，直接提示「密码错误，或备份文件已损坏」，不会写入任何数据
- 两步确认：先「校验并预览」（只解密摘要：将导入多少设置项、多少条密码、备注名有哪些），再选**合并**（同名备注覆盖）或**覆盖密码**（先清空本地密码），最后「确认导入」
- 导出文件里是加密载荷内的明文密码，所以可以换机器导入，导入时用本机 DPAPI 重新加密落盘

### 引擎与调度
设置 → 通用 → 压缩引擎：

| 引擎 | 支持 | 说明 |
| --- | --- | --- |
| 原生 7-Zip | 全部格式；密码、分卷；**>4 GB**；**可暂停** | 默认。随插件打包的官方 `7z.exe`+`7z.dll`（25.01），不调用本机安装的任何压缩软件 |
| ZIP 流式通道 | ZIP / ZIP64 / 加密 ZIP；**可暂停** | 逐块读写、内存恒定，进度按字节；超过 256 MB 的 ZIP 会优先走它 |
| 7-Zip（WASM） | 全部格式；密码、分卷 | 兜底。受 32 位 WASM 地址空间限制（约 4 GB），同步执行、不可暂停 |
| ZIP 极速（fflate） | 普通 ZIP（未加密、非 ZIP64） | 纯 JS，整包进内存，限制 512 MB；同步执行、不可暂停 |

调度规则（`preload/engines/index.js`）：

- 默认顺序：**原生 → ZIP 流式（仅 ZIP）→ WASM → fflate（仅小 ZIP）**；原生不可用时自动跳过并在结果里说明原因
- 任何引擎在开工前判定做不了（格式/体积/加密/分卷/ZIP64/非 UTF-8 文件名）都会抛 `ENGINE_UNSUPPORTED`，
  调度器按顺序换下一个并把原因回传界面（`engineFallback.reason`）
- **WASM 上限预检**：解压体积超过 3.2 GB 且只能走 WASM 时，开工前直接报 `ENGINE_LIMIT`（提示改用原生引擎或分卷），
  不再出现「卡在 0% 不动」
- **密码含中文等非 ASCII 字符**时按「格式」分流，而不是一刀切：
  - **7z / RAR（含表头加密）**：原生 `7z.exe` 通过 UTF-16 命令行接收密码，中文、emoji、空格、符号全部正常，
    继续优先用原生引擎（速度快、可暂停、>4 GB）；旧的「有非 ASCII 就跳过原生」是误判，已移除
  - **ZIP**：7-Zip 的 ZIP 加密只支持 ASCII 密码——原生创建会直接失败（`System ERROR: 参数错误`），
    也无法解密按 UTF-8 密码加密的 ZIP；这种组合自动改走 **ZIP 流式通道**（zip.js，密码按 UTF-8 处理，双向兼容），
    解压时 7-Zip WASM 可作为兜底（它能读 UTF-8 密码的 ZIP）
  - **ZIP + 分卷 + 非 ASCII 密码**：没有引擎能同时满足（流式通道不支持分卷，7-Zip 的 ZIP 加密只认 ASCII），
    开工前直接报 `PASSWORD_ENCODING` 并提示改用 7Z 格式
- 只用插件自带的二进制；原生 `7z.exe` 缺失或被隔离时退回 WASM，并在设置里显示不可用原因

#### 中文 / Unicode 密码支持矩阵（实测）

测试环境：Windows + 原生 7-Zip **25.01**、内置 7z-wasm **24.09**、`@zip.js/zip.js`；密码覆盖
纯中文、中文+emoji（4 字节 UTF-8）、空格、`·#@` 等符号，包内文件名同样含中文与子目录。

| 场景 | 原生 7-Zip | ZIP 流式通道（zip.js） | 7-Zip（WASM） | 实际行为 |
| --- | --- | --- | --- | --- |
| 7z 压缩（AES + 表头加密） | ✅ | —（不支持 7z） | ✅ | 两个引擎生成的包可互相解压 |
| 7z 解压（含表头加密） | ✅ | — | ✅ | 默认走原生 |
| RAR / RAR5 解压（`-hp` 表头加密） | ✅ | — | ✅ | 只解不压，两种引擎都正常 |
| ZIP 压缩（AES-256 / ZipCrypto） | ❌ 创建失败 | ✅ UTF-8 密码 | ❌ 创建失败 | 调度器自动改用流式通道 |
| ZIP 解压（UTF-8 密码） | ❌ 报密码错误 | ✅ | ✅ | 流式优先，WASM 兜底 |
| ZIP + 分卷 + 非 ASCII 密码 | ❌ | ❌ 不支持分卷 | ❌ | 开工前报错并建议改 7Z |
| 密码保险箱 / 加密导入导出 | ✅（DPAPI 与本机绑定，UTF-8 存取） | | | 中文别名、中文导出密码均已验证 |

### 任务队列 / 并发 / 暂停继续
- 解压与压缩进入**同一个调度队列**，并发上限同时约束两者；上限可在设置里选 **1–8**，默认 2。
  首页顶部常驻**任务条**显示每个任务进度、状态（排队中/进行中/已暂停/取消中/完成/失败）与操作按钮
- **智能并发**：设置 → 通用 → 并发任务选「智能」，按 CPU 核心数、内存容量与系统盘类型计算，并在界面展示依据
  （例如「8 核 / 16 GB / SSD → 3」）。磁盘类型在后台探测，机械硬盘最多给到 2；切换设置后立即生效，
  放宽上限会立刻启动排队中的任务
- **随时新建任务**：任务条与首屏都有常驻的「新建解压 / 新建压缩」入口，已有任务在跑也能继续选文件/文件夹；
  从该入口提交成功后会清空当前选择，但不会动任务队列
- **历史管理**：最近解压记录支持单条删除与清空；已完成/失败/取消的任务支持单条删除与「清空历史」，
  清空只删记录，**不影响正在运行、排队或暂停中的任务**；保留条数可设 20/50/100，超出自动淘汰
- **暂停/继续**：原生引擎用「挂起/恢复进程」（ntdll `NtSuspendProcess`/`NtResumeProcess`）实现，
  恢复后从断点继续；ZIP 流式通道在读写回调前关闸门（背压），暂停期间不读盘、不堆内存；
  WASM / fflate 是同步调用，如实标注「不可暂停」并给出原因
- **暂停不占名额**：暂停后释放并发名额，排队中的任务会立刻开始；点「继续」时若名额已满，
  该任务会重新排队（状态显示「排队中」），并插到队首优先恢复，已解压内容不丢
- **取消互不影响**：取消某个任务只结束它自己的进程树（Windows 用 `taskkill /T /F` 连带 `7z.exe`）
  - 解压：按任务记录（`%LOCALAPPDATA%\convenient-decompression\jobs\<jobId>.json`）只删除**本次产生**的文件与空目录，
    目标目录原有文件保留；确认框可勾选「保留已解压文件」
  - 压缩：删除半成品包；分卷压缩会连带删除 `name.zip.001/.002…`
- **目标盘空间预检**：解压前用 `fs.statfsSync` 对比「预计解压体积 + 预留（2% 且至少 512 MB）」，不够直接拦下并给出剩余/需求
- 窗口关闭时若有运行中任务会提示，卸载时统一回收所有子进程

### 引擎更新（原生 7-Zip）
设置 → 引擎更新：

- 显示**当前版本**（原生 / WASM）、来源（插件自带 / 更新目录）、上次检查时间
- 「检查更新」：对比 7-Zip 官网下载页的最新版本；`preload/engines/manifest.json` **只用于登记哈希**，
  不再作为能否更新的前提（未登记的版本同样可以更新）。也可把「更新源」配置成本地/内网清单（测试与离线部署用）
- **一键更新**分两步：
  1. 点「一键更新」→ 下载安装包 → 校验 → 弹出确认框，逐项展示**下载来源、SHA-256 与来源（清单/官方 Release 摘要）、
     数字签名状态与签名主体**；
  2. 点「确认安装」→ 内置 7z-wasm 解出 `7z.exe`/`7z.dll` → 自检 → 原子替换到
     `%LOCALAPPDATA%\convenient-decompression\engines\native-7z`（旧版本备份为 `native-7z.bak-*`，
     首次更新时会把插件自带引擎也复制成备份，保证始终可回滚）

**校验策略与风险边界**（`prepare` 阶段校验一次，安装前子进程再复核一次，防 TOCTOU）：

| 检查项 | 规则 |
| --- | --- |
| 下载来源 | 官方源必须是 `https://www.7-zip.org`（官方现在会 302 到 GitHub 官方仓库发布资源，跳转域名走白名单）；自定义镜像地址原样允许，但必须过下面两项 |
| SHA-256 | 清单登记了就比对清单值；未登记时取 **7-Zip 官方 GitHub Release 资产摘要**（`api.github.com/repos/ip7z/7zip`）。两者都拿不到时不允许继续 |
| 数字签名 | `Get-AuthenticodeSignature`：签名存在 → 必须 `Valid` 且主体为 7-Zip 官方（Igor Pavlov / 7-Zip）；签名存在但无效、主体不符、来源异常一律中止 |
| 镜像包 | 有有效 7-Zip 签名 → 放行；没有签名 → 必须有清单 SHA-256，否则拒绝 |
| 自检 | 新 `7z.exe` 必须能报出版本号（且等于目标版本），并实际跑通「压缩 → 列表 → 解压 → 内容比对」才替换 |
| 替换后 | 主进程再确认引擎可用且版本一致，异常自动回滚 |

> **最终策略（已确认，不做「官方未签名就拒绝更新」的严格拦截）**：
> 7-Zip 官方安装包**没有 Authenticode 数字签名**（实测 26.06：PE 证书表长度为 0，`Get-AuthenticodeSignature` 返回 `NotSigned`），
> 官方只公布 SHA-256。因此信任链为「官方域名 HTTPS + 官方 Release 摘要 SHA-256」，**有签名时必须验签**（无效/主体不符一律中止），
> 未签名时以 SHA-256 为准并继续，确认框会明确标注「安装包未数字签名（7-Zip 官方现状），已用官方 Release 摘要校验」；
> 没有可用 SHA-256 时仍然拒绝。该策略取代了原先「清单未登记哈希就不能更新」的做法。

- 任何一步失败（哈希不符、签名不符、自检失败、写入被拒）都**保持现有引擎可用**，并回传具体原因
- 支持「回滚到上一版本」；更新目录优先于插件自带目录，**重启插件后生效**
- 设置里可关闭「更新检测」（默认开启）：关闭后**不发起任何版本请求**，也不影响解压/压缩；
  频率可选每次启动 / 每周 / 仅手动；自动检查失败静默处理
- 不做静默替换、不在后台偷偷下载可执行文件；插件自身的更新交给 ZTools 市场
- **首次运行自动准备（新装即最新）**：如果 `%LOCALAPPDATA%\convenient-decompression\engines\native-7z`
  还不存在（纯新装/清空过），插件启动后会在后台自动检查并下载官方最新稳定版，
  按上面的策略校验（官方域名 + 官方 Release SHA-256，有签名必须验签）→ 自检 → 安装，**不需要点确认**；
  - 下载安装期间继续用随包引擎，解压/压缩不阻塞；界面顶部显示「正在准备解压引擎（x%）」；
  - 成功后提示一次「引擎已更新到 x.y」并写 `version.json`；
  - 只尝试一次（`firstRunEngineAttemptAt` / 结果记在设置里），失败**静默**保留随包引擎，
    原因只显示在「设置 → 引擎更新」，不会每次启动反复重试，可手动点「检查更新」重试；
  - 关闭「更新检测」时不发起首次自动下载，只保留手动更新；
  - 首次准备完成后，**以后的新版本仍然走「发现 → 手动确认 → 更新」**，不会自动升级
- **构建期不拉取**：`npm run build` 不联网，`vendor/native-7z` 是**离线兜底**版本；
  需要刷新随包兜底版本时手动执行 `npm run prepare:engine`（支持 `--force` 重新下载、`--use-cached` 离线使用上次校验通过的缓存，
  绝不使用未校验文件）
- preload 接口握手：`window.services.apiVersion` + `capabilities`；旧 preload 只有 `apply` 没有 `prepare` 时，
  确认框标注「旧校验流程」并仍可更新；连 `apply` 都没有时按钮禁用并提示覆盖 preload（不会抛 TypeError）

### 资源管理器右键菜单
在主页面「快捷入口」或「设置 → 右键菜单」里可以看到**安装状态**与「安装 / 卸载右键菜单」按钮：

- 安装后在**文件**右键出现「便捷解压缩：智能解压」等**一级菜单项**（默认平铺模式）；
  切到「子菜单」模式则为「便捷解压缩」级联子菜单（部分系统不展开）；**文件夹**右键只显示压缩相关项
- **菜单项可配置**（设置 → 右键菜单，勾选后立即写入设置；已安装时立即重写注册表菜单）：

| 菜单项 | 类型 | 触发后的行为 |
| --- | --- | --- |
| 智能解压 | 解压 | 按「智能」方式计算目标目录并自动解压 |
| 解压到此处 | 解压 | 解到压缩包所在目录，不套壳 |
| 解压到「包名」文件夹 | 解压 | 始终新建同名文件夹 |
| 智能解压并删除源包 | 解压 | 智能方式解压，成功后把源包移入回收站 |
| 压缩为 ZIP / 7Z | 压缩 | 把选中的文件/文件夹打成一个包 |
| 每个单独压缩为 ZIP / 7Z | 压缩 | 每个源文件/文件夹各生成一个包 |
| 压缩为 ZIP / 7Z 并删除源文件 | 压缩 | 压缩成功后把源文件移入回收站 |

  默认勾选：智能解压、解压到此处、解压到「包名」文件夹、智能解压并删除源包、压缩为 ZIP、压缩为 7Z
- **两种菜单结构（互斥，默认一级平铺）**，设置 → 右键菜单 → 菜单样式切换，切换后立即按新模式重写注册表：
  - **一级平铺（`contextMenuStyle: 'flat'`，默认，「推荐，兼容模式」）**：每个操作注册成一个一级菜单项
    （文案「便捷解压缩：智能解压」等），键名 `HKCU\Software\Classes\*\shell\ConvenientDecompress_<itemId>`
    （文件夹为 `Directory\shell\…`），不依赖任何级联机制，任何系统都能显示；
  - **子菜单（`contextMenuStyle: 'submenu'`，「部分系统不支持」）**：
    父键 `HKCU\Software\Classes\*\shell\ConvenientDecompress`（文件夹入口为 `Directory`）只写
    `(默认值)/MUIVerb + Icon + ExtendedSubCommandsKey`，**不写 command**（写了会变成可点击项）；
    `ExtendedSubCommandsKey` 的值是**相对 `HKEY_CLASSES_ROOT` 的路径**
    （`*\shell\ConvenientDecompress\Sub` / `Directory\shell\ConvenientDecompress\Sub`），
    子项写在 `<父键>\Sub\shell\<itemId>`：`(默认值)/MUIVerb + Icon + command`。
    这套写法与本机系统自带级联菜单一致（`HKLM\Software\Classes\*\shell\UpdateEncryptionSettingsWork`
    的值就是 `*\shell\UpdateEncryptionSettingsWork`，子项在其 `Shell` 子键下）。
- **兼容性结论（实测）**：

  | 方案 | 本机（Win11）表现 |
  | --- | --- |
  | 单键 `command`（最初版本） | 正常，点击即唤起插件 |
  | `SubCommands=""` + 父键 `shell\<id>` 子项 | 父项可见，**悬停不展开** |
  | `SubCommands` = CommandStore 命令 id 列表（`ZD_*`，命令真实注册） | 父项可见，**悬停仍不展开** |
  | `ExtendedSubCommandsKey` 指向 `Sub\shell\<itemId>` | 键树写入、回读校验全部通过（结构与本机系统自带级联菜单一致），但**能否展开只能由资源管理器渲染决定，无法用程序自证** |
  | 一级平铺 `ConvenientDecompress_<itemId>` | **完全可用**：点击 → 写队列 → 唤起 → 自动执行（`SELFTEST ok` / `RUN rc=0` / `CONSUMED n=1`） |

  因此把**默认值改为平铺**（`src/shared.ts`、`preload/config.js` 两处默认都是 `'flat'`），级联保留为可选项并在界面
  标注「部分系统不支持」；`CommandStore` 方案已弃用，安装时只做 `ZD_*` 残留清理。
  若仍在使用级联且**从未成功用过**（`lastMenuConsumedAt` 为 0，即插件从未从右键队列里消费到任务），
  设置页会提示切到「一级平铺（推荐）」。
- 状态检测：级联模式要求 `MUIVerb + ExtendedSubCommandsKey 非空 + 引用的 Sub\shell 下有子项 + 与勾选一致`；
  平铺模式要求一级键齐全；任一不满足显示「需更新」，发现历史残留键显示「检测到旧菜单项残留」
- 安装/重新应用完成后提示「注册表已更新，重启资源管理器后生效」，并提供「重启资源管理器」按钮
  （二次确认后执行 `taskkill /f /im explorer.exe` + 重新拉起，不会自动执行）
- 诊断：设置 → 右键菜单 → 「导出菜单结构」可把配置键、两棵根键（含 `Sub` 子树）与平铺键的完整键树导出为文本
- 只会写 HKCU，**不需要管理员权限**，也**只在用户点击时**写入，插件启动不会偷偷安装
- 卸载会删除两个根键（含 `Sub` 子树）、所有平铺键、CommandStore 里本插件（`ZD_` 前缀）残留命令及历史残留，
  再清理启动器/队列/图标（设置与密码保留）；卸载/安装都是幂等的，连续点两次结果一致
- **重复项清理**：安装/重新应用会先扫描两个 shell 根，清掉历史版本或测试版本留下的同名/近名键
  （如 `ZToolsDz`、`ZToolsConvenientDecompress`、`ConvenientDecompression` 等）与 CommandStore 残留

### 右键菜单回归记录（为什么之前能用、后来点了没反应）

| 版本 | 结构 | 结果 |
| --- | --- | --- |
| 最初 | 单一菜单键 `ConvenientDecompress`，同一键上既有 `command=wscript …launch.vbs "%1"`，也有 `ZToolsExe`/`QueueDir` | 正常：点击即唤起插件 |
| 改为子菜单/CommandStore/平铺后 | `ZToolsExe`/`QueueDir` 只写在父键；平铺模式会把父键整棵删掉 | **回归**：launch.vbs 读不到配置 → `WScript.Quit 1` 静默退出，点击无任何反应 |
| 改用 CommandStore 级联 | 父键 `SubCommands=ZD_*`，命令在 CommandStore 真实注册 | 父项可见但**悬停不展开**（本机 Explorer 不渲染级联） |
| 改用 `ExtendedSubCommandsKey` + 平铺 | 子项挂在 `Sub\shell\<itemId>`；平铺为一键一项 | 平铺实测完全可用；级联结构与系统自带级联菜单一致但渲染仍取决于系统，故**默认平铺** |

修复：
1. 新增独立配置键 `HKCU\Software\ConvenientDecompress`（`ZToolsExe`/`QueueDir`），与菜单结构解耦，
   VBS/PS 启动器**优先读它**，再回退旧菜单键；
2. 队列文件恢复为 **UTF-16LE**（与最初可用版本一致），ANSI 会把中文路径写成 `?`；
3. 启动器脚本里的注释改为英文：WSH 按 ANSI 解析，**任何非 ASCII 注释都会让安装中止**（800A0408）；
4. 安装时校验 command：`fs.existsSync(启动器)` → 写注册表 → `reg query` 回读，要求单行、路径存在，
   否则安装失败并返回具体路径（避免再出现指向临时目录/含换行的坏 command）；
5. 启动器写 `%LOCALAPPDATA%\convenient-decompression\launch.log`（时间 + START/MODE/EXE/QUEUE/QUEUED/RUN），
   插件消费队列后追加 `CONSUMED n=…`，设置页「测试启动器」可直接查看日志与队列；
6. 「重启资源管理器」改为 detached 异步执行（不阻塞界面，5 秒超时保护）；
7. 消费触发增加 `focus` / `visibilitychange` / 2 秒轮询（仅窗口可见时）；
8. 消费成功时记录 `lastMenuConsumedAt`：仍在用级联但从未成功消费过时，设置页提示切「一级平铺（推荐）」。
- 状态检测覆盖子菜单：子项与当前勾选不一致时显示「需更新」，缺文件/文件夹入口时显示「不完整」
- 开发模式（`electron.exe` 跑源码）下拿不到 ZTools 主程序路径，安装会明确拒绝并说明原因

链路：

```
右键子菜单项 → wscript.exe //nologo "<base>\launch.vbs" "<mode>" "%1"
     → VBS 无控制台窗口运行，把「路径 + 模式」以 UTF-16LE 写入 <base>\queue\*.json
     → 唤起 ZTools（已运行则走 second-instance → showWindow）
     → 插件在进入/聚焦/每 2s 轮询时取走队列 → 按模式自动执行（不再手动点开始）
```

工程细节（都是踩过的坑）：

- VBS 内容**必须是纯 ASCII**：WSH 按 ANSI 解析脚本，混入中文会报「无效字符 800A0408」。模式、中文与空格路径通过
  **命令行参数**（Unicode）、**注册表值**（Unicode）和**队列内容**（UTF-16LE + BOM）传递，Node 侧按 BOM 解码
- 模式使用固定白名单（`smart` / `here` / `folder` / `smart-delete` / `compress-zip` / `compress-7z` …），
  只作为注册表 `command` 的固定参数，**不做任何命令行拼接**；队列读取时再按白名单校验一次
- 用 `wscript.exe` 而不是 `cmd`/`powershell`，全程**不闪黑窗**
- 队列取出即删除；同一路径 + 模式去重、超过 10 分钟的残留文件直接丢弃、不存在的路径忽略
- 唤起用**无参数启动**而不是 `--toggle`：ZTools 的 `toggleWindowVisibility()` 在窗口可见时会**隐藏**窗口，
  而 `second-instance` 无参数分支走的是 `showWindow()`，语义正好是「显示」，不会出现「右键一下窗口反被关掉」
- **不能自动打开插件**：ZTools 主进程没有任何「从外部按 code 激活插件」的入口（`second-instance` 只认 `.zpx` /
  `--super-panel` / `--toggle`，也没有注册 `ztools://` 协议），所以右键后只能**把队列写好并唤起 ZTools**，
  用户需要再点一下「便捷解压缩」——插件一被打开就会自动读队列并**按模式直接执行**。
  模拟按键去抢焦点属于脆弱方案（受输入法/焦点影响），本插件**不采用**
- **降级表现**：
  - ZTools 未运行 → 冷启动 ZTools 主窗口，队列文件保留，下次打开本插件时自动加载并执行
  - ZTools 已运行但当前停在别的插件 → 只把主窗口显示出来，队列同样保留，切到本插件即生效
  - 加密压缩包 → 自动执行会停在密码输入（不会带密码跑），输入密码点「重试」后继续按原模式执行
  - 移动了 ZTools 安装位置 → 启动器里的旧 `ZToolsExe` 会失效，重新点一次「安装右键菜单」即可（卸载后重装同理）

### 界面
- 顶部品牌栏 + `解压 / 压缩` 工作区切换；主色为「拉链蓝 → 青绿」渐变
- 解压列表带**勾选列**（表头全选、全选/反选按钮、文件夹半选态），底部实时显示「已勾选 N/M 个文件 · 约 X MB」
- **返回首页**：品牌栏左侧返回按钮始终可见，任何状态页（含完成/失败页）一键回到首屏；按 `Esc` 同效；
  返回只清空当前选择，**不会打断**正在运行或暂停中的任务（进度在任务条里继续显示）
- **首屏快捷区**：不用先选文件就能操作——新建解压/新建压缩、设置与引擎、密码管理、导入/导出、右键菜单状态与安装按钮
- 空态提供拖拽区、支持格式标签与**最近解压记录**（点击直接打开，支持单条删除与清空）
- 设置弹层覆盖在主界面上，内部滚动，小窗口下不挤压工作区
- 全部图形为内联 SVG，不依赖外部图片，不会出现占位破图
- 深浅色主题自适应（`prefers-color-scheme`），颜色全部走 CSS 变量
- 小窗口适配：`max-height: 560px` 收紧间距，`440px` 隐藏次要信息，窄屏隐藏时间列并把右键菜单勾选列表改为单列，全程不出横向滚动
- 耗时操作均有 Loading / 进度条，进行中禁用主要按钮，防止重复点击
## 支持的格式

| 格式 | 解压 | 压缩 | 说明 |
| --- | --- | --- | --- |
| zip / zipx | ✅ | ✅ | 解压兼容 Windows 反斜杠路径的 zip；压缩支持 AES-256 |
| rar / rar5 | ✅ | — | 引擎内置 Rar1/2/3、Rar5 解码 |
| 7z | ✅ | ✅ | 支持 AES 加密、表头加密 |
| tar | ✅ | ✅ | |
| gz / tgz / tar.gz | ✅ | ✅ | 解压自动两段式；压缩 tar 内层 + gzip 外层 |
| bz2 / tbz2 / xz / txz / zst | ✅ | — | |
| cab / iso / jar / apk | ✅ | — | 由 7-Zip 引擎按格式识别 |

> 「ZIP 极速」引擎只覆盖上表的 **zip**（且须未加密、非 ZIP64、体积 ≤ 512 MB），其余格式与场景由原生 / 流式 / WASM 引擎处理。

## 实现链路

```
渲染进程(React)                  preload(services.js)               子进程(decompress/worker.js)        引擎(内置)
拖入/选择压缩包
 └ listArchive ────────────────▶ 临时 fork 子进程（不进队列） ─────────▶ engines.runJob 选择引擎
                                  ◀──── ipc progress/done/error ◀──── 原生 7z l -slt / 7z-wasm / zip.js / fflate
 ◀── 列表/格式/加密标记 + 实际引擎
开始解压
 └ startExtract ───────────────▶ 建目标目录 + 磁盘空间预检 + 入队（并发 1–8 / 智能） + jobId
                                  fork worker ───────────────────────▶ 原生 7z x -o<dir> @列表 -spd -scsUTF-8 / zip.js 流式过滤 / 7zz
                                  worker 先写清理记录 jobs/<jobId>.json（本次新文件与新目录）
     任务条进度 + 当前文件 ◀────── progress（120ms 节流，带 jobId/engine/pausable）
 └ tasks.pause/resume ─────────▶ 转发 pause/resume → 挂起/恢复 7z.exe 或关闭读流闸门；暂停后释放并发名额
 └ tasks.cancel(jobId, opts) ──▶ taskkill /T /F 结束进程树 → 按清理记录删本次文件/目录（可保留）或删半成品包+分卷
开始压缩
 └ startCompress ──────────────▶ 入队 → fork worker ──────────────────▶ 7z a <包> <相对路径...> -t<fmt> -mx=<n>
                                                                        (tgz 先打 tar 再 gzip；流式通道逐条 add)
完成后（可选）                  trashPaths / openWhenDone / 记住密码（DPAPI）
```

关键设计：

- **引擎抽象**：`preload/engines/index.js` 统一 `list/extract/compress` 接口与 `control`（暂停/继续），
  按设置、格式能力与可用性生成候选顺序；`ENGINE_UNSUPPORTED`/`ENGINE_UNAVAILABLE` 自动换下一个引擎并回传原因
- **选择性解压**：界面把勾选路径传给引擎；原生 / WASM 写 UTF-8 列表文件配合 `-spd -scsUTF-8`，
  流式与 fflate 按条目集合过滤，四种引擎行为一致
- **取消清理**：worker 在开工前把「解压前不存在」的文件与目录写进 `jobs/<jobId>.json`，
  取消/失败时 services 按记录清理（成功则删除记录）；用户可在取消确认里勾选保留
- **流式通道会主动让出事件循环**：zip.js 的读写链路几乎全是微任务，每读写 1 MB 让出一次宏任务，
  否则 worker 收不到 pause/cancel 的 IPC 消息（表现为点暂停一直停在「正在暂停」）
- **不阻塞界面**：原生 7z.exe 是独立进程；7zz / fflate 同步 API 放在 `child_process.fork` 出的子进程里，
  一个任务一个进程，结束立即回收；渲染进程只收进度事件
- **大文件不进 JS 内存**：原生引擎由 7z.exe 直接读写磁盘；ZIP 流式通道按 1 MB 块读写；7-Zip WASM 通过 NODEFS 挂在磁盘上；
  只有 fflate 会整包进内存，因此限制 512 MB
- **进度来源**：原生与 WASM 都读 `-bb1 -bsp1` 的百分比行；流式通道按「已写字节 / 总字节」计算，单文件也能持续变化
- **兼容性补丁**（`preload/decompress/engine.js`，原生引擎复用同一套解析/报错工具）：
  - Windows 工具生成的 zip 用 `\` 分隔路径 → WASM 文件系统入口统一归一化为 `/`（原生 7z 自己处理）
  - 这类 zip 常不写目录条目 → `ENOENT` 时自动补建父目录
  - 7-Zip 解 tar 会把权限写成 `000` → 忽略 0 权限，否则子目录写不进去

## 目录结构

```
.
├── src/                          # 渲染进程（React）
│   ├── App.tsx                   # 外壳：品牌栏、返回首页、设置入口、常驻任务条、拖拽
│   ├── Extract/index.tsx         # 解压工作区（解压方式/选择性勾选/暂停/取消确认）
│   ├── Compress/index.tsx        # 压缩工作区（含暂停/继续、右键菜单自动压缩）
│   ├── Tasks.tsx                 # 常驻任务条：队列进度、暂停/继续/取消（解压取消可保留文件）
│   ├── SettingsPanel.tsx         # 设置弹层：通用/引擎更新、密码管理、导入导出、右键菜单
│   ├── PasswordField.tsx         # 密码输入 + 已保存密码快捷套用
│   ├── QuickActions.tsx          # 首屏快捷区（不用先选文件）
│   ├── shared.ts                 # 类型、常量、格式化、hooks（设置/任务/进度/拖拽）
│   ├── ContextMenu.tsx           # 右键菜单安装/卸载 + 子菜单项勾选（含单行紧凑版）
│   ├── icons.tsx                 # 内联 SVG 图标
│   ├── ui.css                    # 视觉系统（深浅色变量 + 小窗口适配 + 弹层 + 任务条）
│   ├── main.css / main.tsx
│   └── env.d.ts                  # window.services 类型声明
├── src-ztools/                   # 插件目录（配置 + 构建产物 + preload）
│   ├── plugin.json               # 解压/压缩两个功能与指令、文件匹配
│   ├── logo.png                  # 插件图标（256×256）
│   ├── dist/                     # Vite 构建产物
│   └── preload/
│       ├── package.json          # 声明为 CommonJS
│       ├── services.js           # 注入 window.services：任务队列/解压/压缩/设置/密码/备份/引擎更新
│       ├── config.js             # config.json 原子读写、默认值、旧 dbStorage 迁移
│       ├── secrets.js            # DPAPI（CurrentUser）加解密，只在 preload 内使用
│       ├── backup.js             # 设置+密码的 AES-256-GCM 导入导出
│       ├── update.js             # 引擎更新：检查/下载校验/原子替换/回滚
│       ├── context-menu.js       # 右键子菜单安装/卸载（HKCU 级联菜单）+ 队列读取（带模式）
│       ├── engines/
│       │   ├── index.js          # 引擎调度：候选顺序/回退/WASM 上限预检/暂停能力
│       │   ├── control.js        # 暂停/继续控制（进程挂起 或 流式闸门）
│       │   ├── native.js         # 原生 7z.exe 适配器（列表/解压/压缩/挂起恢复/列表文件过滤）
│       │   ├── zip-stream.js     # ZIP 流式通道（zip.js：字节进度、背压暂停、ZIP64/AES、选择性解压）
│       │   ├── zip.js            # fflate ZIP 极速引擎（仅普通 zip）
│       │   ├── manifest.json     # 官方版本清单（含安装包 SHA-256）
│       │   └── update-worker.js  # 更新子进程：下载→校验→解包→自检→原子替换
│       ├── decompress/
│       │   ├── engine.js         # 7z-wasm 封装：列表、解压、压缩、进度、错误分类（原生复用其解析工具）
│       │   ├── journal.js        # 解压清理记录：取消/失败时只删本次产生的文件与空目录
│       │   └── worker.js         # 子进程入口（IPC → engines.runJob，含 pause/resume、jobId 透传）
│       └── vendor/               # 随插件打包的引擎（构建时复制）
│           ├── native-7z/{x64,x86}  # 官方 7z.exe + 7z.dll + 许可文本
│           ├── 7z-wasm/
│           ├── zipjs/
│           └── fflate/
├── scripts/
│   ├── copy-engine.mjs           # 复制 7z-wasm / fflate / zip.js 到插件目录（构建时执行）
│   └── fetch-native-7z.mjs       # 一次性下载官方 7-Zip，解出 exe/dll 到 vendor（不随 build 联网）
└── package.json
```

## 开发与构建

```bash
npm install
npm run dev      # 复制引擎 + Vite（固定 5173）
npm run build    # 复制引擎 + tsc 类型检查 + vite 构建到 src-ztools/dist
node scripts/fetch-native-7z.mjs   # 仅首次/升级原生引擎时执行：联网下载官方 7-Zip 到 vendor/native-7z
```

> 原生引擎体积较大（x64 + x86 合计约 4 MB），由 `fetch-native-7z.mjs` 落盘并随仓库提交，属于**离线兜底**版本；
> `npm run build` 不会联网，只检查文件是否存在（缺失时构建仍通过，运行时会退回 WASM）。
> 新装用户在运行期会自动把引擎准备到最新版（见「引擎更新」），必要时可用 `npm run prepare:engine` 刷新随包兜底版本。

### 两种入口别搞混（否则会「打不开 / 一闪就关」）

| 入口 | 什么时候生效 | 指向 |
| --- | --- | --- |
| `development.main` | 插件以**开发项目**方式接入 ZTools（列表里带「开发中」） | `http://localhost:5173` |
| `main` | 插件作为**普通插件**安装 | `dist/index.html` |

- ZTools 对**开发项目**永远优先加载 `development.main`，**不会**回落到 `dist/index.html`；
  所以开发模式下**必须先 `npm run dev`**，否则窗口加载 `http://localhost:5173` 失败，表现就是「点开一闪就没了」
- dev 端口必须与 `plugin.json` 里的 `development.main` 一致，`npm run dev` 已固定 `--port 5173 --strictPort`，端口被占用会直接报错而不是悄悄换端口
- 验证构建产物时，要把它当普通插件安装（或临时把 `development.main` 指向 `dist/index.html`），不能挂在开发项目上验证
- Vite 默认只监听 `localhost`（IPv6 `::1`），用 `127.0.0.1` 访问可能连不上，URL 请用 `http://localhost:5173`

## plugin.json 要点

- `decompress`：文本指令 `解压 / 解压缩 / decompress` + 文件匹配
  `{ "type": "files", "fileType": "file", "minLength": 1, "maxLength": 1, "extensions": [...] }`
- `compress`：文本指令 `压缩 / 压缩文件 / compress` + 两个文件匹配指令
  （`fileType: "file"` 与 `fileType: "directory"`，`maxLength: 20` 支持多选，不限扩展名）
- 两个功能共用同一插件窗口，通过 `onPluginEnter` 的 `action.code` 决定落在哪个工作区

> ZTools 的文件匹配字段为 `type / fileType / minLength / maxLength / extensions / match`，
> 其中 `extensions` 会与 `file.name` 的最后一段扩展名（小写）比对；`match` 为正则字符串。
> 窗口内直接拖拽不经过上述匹配，由插件自己用 `dragover/drop` + `webUtils.getPathForFile` 解析绝对路径。

## 渲染进程可用的 API

```ts
// 解压（start* 返回句柄：{ jobId, label, done }，已进任务队列）
window.services.decompress.describeArchive(path)
window.services.decompress.listArchive(path, password?, engine?)   // engine: 'native' | 'zip-stream' | '7z' | 'zip'
// selected：勾选的条目相对路径数组（文件夹会自动展开为其下条目）；[] / 不传 = 全部
window.services.decompress.startExtract({ archivePath, targetDir, password, overwrite, deleteSource, engine, expectedBytes, selected })
window.services.decompress.cancel(jobId, { keepExtracted })        // keepExtracted=true：只停止，保留已解压文件

// 压缩
window.services.compress.describeTarget(sources, format)
window.services.compress.startCompress({ sources, archivePath, format, level, password, volumeSize, deleteSources, engine, expectedBytes })
window.services.compress.cancel(jobId)

// 任务队列（解压/压缩共用；并发 1–8 或智能；暂停不占名额，继续时满额会重新排队）
window.services.tasks.list()            // [{ jobId, kind, label, status, percent, engine, pausable, suspended, ... }]
window.services.tasks.pause(jobId)      // { ok, pending?, message? }
window.services.tasks.resume(jobId)
window.services.tasks.cancel(jobId, { keepExtracted })
window.services.tasks.remove(jobId)     // 删除一条已完成/失败/取消的记录
window.services.tasks.clearFinished()   // 清空历史记录，保留运行中/排队中/暂停中的任务
window.services.tasks.cancelAll()       // 退出/关窗时回收所有子进程
window.services.tasks.concurrency() / running()

// 并发配置与智能依据
window.services.app.getConcurrencyInfo()  // { mode, value, cores, memoryGB, disk, rationale }

// 引擎更新（关闭检测后 check() 不发任何请求）
window.services.update.status()
window.services.update.check()
window.services.update.prepare(version) // 下载 + SHA-256/签名校验，返回确认弹窗所需信息
window.services.update.apply(version)   // 需先 prepare，且由用户确认后调用
window.services.update.rollback()

// 密码保险箱（DPAPI，密文存 config.json）
window.services.vault.available()
window.services.vault.list()                      // [{ id, label, createdAt, updatedAt }]，不含密文
window.services.vault.save({ password, label })   // DPAPI 不可用时返回 ok:false 并说明原因
window.services.vault.reveal(id)                  // 按需解密，点选填充时使用
window.services.vault.update(id, { label, password })  // 编辑：password 为空/不传 = 只改别名，密码保持
window.services.vault.rename(id, label) / remove(id) / clear()

// 导入导出（AES-256-GCM + scrypt）
window.services.backup.export({ filePath, password })
window.services.backup.inspect({ filePath, password })                  // 只返回摘要，不落数据
window.services.backup.apply({ filePath, password, mode })              // mode: 'merge' | 'replace'

// 资源管理器右键菜单
window.services.app.getContextMenuStatus()      // { supported, installed, stale, style, structureOk, fileItems, folderItems, launcher, ... }
window.services.app.installContextMenu(dryRun)  // dryRun=true 只返回将要写入的根键/子项/命令
window.services.app.uninstallContextMenu()
window.services.app.popQueuedPaths()            // [{ path, mode }]（取出即删除，mode 已按白名单校验）
window.services.app.testLauncher({ wake })      // 启动器自检：默认只写日志不唤起，返回 kind/code/args/log/queueFiles
window.services.app.exportContextMenuStructure() // 导出注册表键树文本（定位「父项可见但不展开」）
window.services.app.restartExplorer()           // 重启资源管理器（异步 detached，不阻塞界面）

// 通用
window.services.app.getDroppedFilePath(file)   // 窗口内拖拽取绝对路径
window.services.app.describePath(path)         // { path, name, size, isDir }
window.services.app.joinPath(dir, name)
window.services.app.getFreeSpace(path)         // { free } 目标盘剩余空间
window.services.app.getEngineInfo()            // { active, concurrency, engines: [{ id, label, available, pausable, ... }] }
window.services.app.trash(paths)               // 移入回收站
window.services.app.getSettings() / saveSettings(patch)   // 读写 config.json
window.services.onEngineEvent(cb)              // job-queued/job-start/job-ready/progress/job-paused/job-resumed/job-done/job-error/job-cancelled
```

## 已知限制

- **符号链接**：压缩包内的符号链接在 Windows 无法创建（WASM 文件系统限制），提示「部分条目解压失败」，其余正常
- **分卷压缩包**：需要全部分卷在同一目录，打开 **`.001`**（默认解压目录会按内层包名生成，如 `vol.7z.001` → `vol/`）
- **分卷只支持 ZIP / 7Z 压缩**：TAR / TAR.GZ / GZ 的「分卷」按钮会自动禁用并提示
- **WASM 引擎 4 GB 上限**：只有「原生引擎不可用 + 非 ZIP（如超大 7z/rar）」时才会碰到；此时会**开工前**提示改用原生引擎或分卷，
  不会卡在 0%。ZIP 超大包会自动走流式通道（不受 4 GB 限制）
- **暂停能力**：原生 7-Zip 与 ZIP 流式通道支持暂停/继续；7-Zip WASM、fflate 是同步调用，界面会显示「不可暂停」并说明原因
- **暂停与并发**：暂停后不占并发名额，排队任务会立即开始；继续时若名额已满会重新排队（排队中），
  排到后从断点继续。原生引擎的挂起进程仍持有目标文件的句柄，此时用别的程序改同一文件可能失败
- **并发与磁盘 IO**：解压与压缩共用并发上限（最多 8）。智能模式取「CPU 核心、内存、磁盘类型」的较小值，
  机械硬盘最多 2，避免多个大文件随机读写互相拖慢；磁盘类型取不到时按 CPU/内存计算并显示「磁盘未知」
- **历史记录只在内存里**：任务历史（完成/失败/取消）不落盘，重启插件后清空；最近解压记录持久化在 config.json
- **取消清理边界**：只删除「本次任务记录里产生」的文件与空目录，目标目录原有文件不动；但若覆盖策略选「重命名」，
  7-Zip 生成的 `name_1.ext` / 流式通道生成的 `name (1).ext` 属于本次新文件，记录里没有原始名称，
  取消后可能残留个别重命名副本，需要手动删除
- **选择性解压与列表截断**：界面最多展示 500 项；可见项全部勾选且列表被截断时按「全部解压」处理，
  未展示的条目不会漏掉；只想解压少量条目时请逐个勾选可见项
- **智能解压的判定**：只根据压缩包顶层条目数量判断（只有一个顶层条目 → 不套壳）；列表被截断时无法准确判断，
  会保守地新建「包名」文件夹
- **ZIP 极速引擎**：不支持加密、ZIP64、bzip2/lzma 方法、非 UTF-8 文件名、分卷，单包/待压缩内容上限 512 MB；
  都会自动回退并提示原因；空目录会写入条目，但部分解压工具对「仅空目录」的包表现不同
- **非 ASCII 密码**：7z / RAR 走原生引擎完全支持；ZIP 因 7-Zip 的 ZIP 加密只认 ASCII，
  会自动改用 ZIP 流式通道（UTF-8 密码），此时不支持分卷，详见「中文 / Unicode 密码支持矩阵」
- **密码迁移**：DPAPI 密文与本机 Windows 用户绑定，换电脑要用「导出/导入」；导出密码丢失无法恢复
- **非 UTF-8 文件名的 zip**：7-Zip 引擎可能显示乱码（tar/7z/rar 正常）；这类包在极速引擎下会直接回退
- **加密 rar**：依赖引擎内置 RAR 解码器，个别厂商扩展算法可能不支持
- **GZ**：只能压缩单个文件；**TAR/TAR.GZ/GZ** 不支持密码
- **多源跨盘符压缩**：源文件分属不同盘符时，包内路径会带上较深的目录层级（以公共父目录为基准）
- **文件夹体积**：超大目录采用 160ms 抽样统计（显示 `≈`），不会为了显示体积卡住界面
- **引擎更新**：只能更新原生 7-Zip；不依赖清单登记（未登记时用官方 GitHub Release 摘要 + 数字签名校验，
  都拿不到就拒绝），自检失败/替换失败不会动现有引擎

## 部署与升级（务必同时覆盖 dist 与 preload）

插件运行时分两部分，**升级时必须整目录一起覆盖**：

| 目录 | 内容 | 只覆盖其一的后果 |
| --- | --- | --- |
| `src-ztools/dist/` | 渲染层（React 构建产物：index.html + assets） | 界面还是旧的 |
| `src-ztools/preload/` | 注入 `window.services` 的主进程逻辑（含 `engines/`、`vendor/`） | 界面调用新接口会报 `xxx is not a function`（例如 `update.prepare`） |

- preload 是 CommonJS，**随包发布、不参与 `npm run build`**，改完必须手动拷贝整个 `preload` 目录（不要只挑单个 js）；
- preload 暴露 `apiVersion` 与 `capabilities`，界面启动时比对：缺失能力会在顶部提示
  「当前 preload 版本过旧…」；引擎更新的「一键更新」按钮会禁用或退化为「旧校验流程」；
- 覆盖后需要**重启 ZTools**（preload 只在窗口创建时注入），重启后设置页的版本信息会重新读取。

## 故障排查

| 现象 | 原因与处理 |
| --- | --- |
| 「输出目录不存在且无法创建：…」 | 该路径所在盘符不存在或没有权限。换一个已存在的目录，或先创建对应盘符/目录 |
| 「没有写入权限：…」 | 目标目录只读或用其它账号创建；换目录，或用管理员身份运行 ZTools |
| 「无法写入 …zip：目录不可写或文件被占用」 | 同名包被占用，**或**目标目录带 Windows `ReadOnly` 属性（被重定向的 Downloads、带 desktop.ini 的文件夹很常见）。旧版本会把这种目录当成只读导致跨盘失败，已在虚拟文件系统层修正；仍报错时换目录或去掉目录的只读属性 |
| 设置改完重启后没生效 / 回到默认 | 检查 `%LOCALAPPDATA%\convenient-decompression\config.json` 是否可写；目录里若有 `config.json.corrupt-<时间戳>`，说明文件曾损坏，已自动回退默认值 |
| 保存密码提示「系统加密组件（DPAPI）不可用」 | 当前账户/系统环境无法调用 `ProtectedData`（少见）；插件会拒绝保存而不是明文落盘，可改用系统账户或检查 PowerShell 是否被策略禁用 |
| 导入提示「密码错误，或备份文件已损坏」 | 导出密码输错，或文件被改动（GCM 校验失败），重新输入正确密码即可，本地数据不会被修改 |
| 选择「ZIP 极速」后提示已改用 7-Zip | 该场景极速引擎不支持（非 ZIP、加密、分卷、ZIP64、超大、特殊文件名），属预期回退，结果不受影响 |
| 右键后 ZTools 起来了但没进插件 | ZTools 不支持外部激活插件，点一下「便捷解压缩」即可，队列里的文件会自动载入并按菜单模式执行 |
| 右键菜单项缺失 / 与设置不一致 | 设置 → 右键菜单里勾选会立即重写菜单；状态显示「需更新」时点「重新应用菜单」。若把压缩项全部取消，文件夹右键子菜单会消失（这是预期） |
| 点开插件一闪就关 | 该插件是「开发项目」，需要先 `npm run dev`（端口 5173），见「开发与构建」 |
| 解压提示「需要密码」但密码正确 | 确认是**表头加密**的 7z/rar，密码大小写与输入法状态；可先点「显示」核对 |
| 右键菜单点了没反应 | 1) 确认 ZTools 正在运行；2) 重新「卸载 → 安装」右键菜单刷新启动器里的 ZTools 路径；3) 见上文降级表现 |

## 背景：为什么走「队列文件 + 唤起」

ZTools 当前版本**不支持从外部带文件路径唤起指定插件**（`second-instance` 只认 `.zpx`、`--super-panel`、`--toggle`，
也没有注册 `ztools://` 这类 URL scheme），所以资源管理器无法直接把文件「交给」插件。
本插件采用 HKCU 右键菜单 + 队列文件 + 无窗口 VBS 启动器绕开这个限制，纯用户级、可一键卸载。

## 许可

- 插件代码：MIT
- 解压引擎：7-Zip（GNU LGPL + unRAR 限制条款），许可证见
  `src-ztools/preload/vendor/7z-wasm/License.txt`、`unRarLicense.txt`
