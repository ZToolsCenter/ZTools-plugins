# ZTools 插件开发与发布 · 实战手册

> 来源：ztools-keepass 插件从「打不开」到「上架 PR #800」全过程（2026-09 ~ 2026-12）。
> 用途：以后再做 ZTools 插件，或处理类似的「嵌第三方 Web 应用 + 国内网络发布」场景，照此执行。

---

## 一、市场发布模型（先搞清楚规则）

- 中心仓库：`ZToolsCenter/ZTools-plugins`，**fork + PR** 模式，每插件一个目录 `plugins/<插件ID>/`
- 官方 CLI：`npm i -g @ztools-center/plugin-cli`，命令 `ztools publish`
- CLI 自动链路：OAuth 设备流认证 → fork 仓库 → 同步 main → 判 Add/Update → 建分支 `plugin/<id>` → 复制文件 → commit → push → 开 **draft** PR
- CI：`.github/workflows/build-pr-plugin.yml` 在 PR 上构建；合并后官方发布，**零抽成**
- CLI 做不了、必须人工：**传截图、勾自检清单、切 Ready for review**

---

## 二、发版前检查清单（每条都踩过坑）

| # | 检查项 | 踩坑记录 |
|---|--------|----------|
| 1 | 工作区干净 | CLI 遇未提交改动直接拒绝，连新加的调试脚本也算 |
| 2 | 插件目录只留运行时与构建文件 | 历史快照目录、`.zpx`、第三方参考解包会被**整目录复制进 PR** |
| 3 | `plugin.json` 字段齐全 | `author` 最常漏，PR 自检清单第一项就查它 |
| 4 | CHANGELOG 标题格式 | 必须 `## 1.2.1 - 2026-11-20`，**不能带方括号**，否则 CLI 报「缺少标准版本标题」 |
| 5 | 第三方许可声明 | 嵌入第三方代码必须附 `THIRD-PARTY-NOTICE.md`，否则审核可驳回 |
| 6 | git 身份已配 | 全局 `user.name/user.email` 为空时 fork 里 commit 失败 |

另外：用 PowerShell 5.1 的 `Get-Content` 看含中文的 JSON 会显示乱码（按 GBK 解码），**文件本身没坏**，要用 `read` 工具或 node 验证编码。

---

## 三、核心规矩：仓库不收编译产物

审核者原话：「插件需要上传完整源码，通过 action 进行构建发布包，开源仓库不支持编译后的构建」。

### 3.1 CI 构建约定（读 `scripts/build-plugins.js` 得出）

- 插件目录有 `build-plugin.sh` → CI 直接执行（**优先级最高**）
- 否则有 `package.json` 且含 `scripts.build` → CI 执行依赖安装 + build
- 打包源优先级：`src-ztools/dist` → `plugin.json.main` 所在目录 → `dist/` → 插件根目录

### 3.2 嵌入第三方 Web 应用的正确姿势

以 KeeWeb 为例：

```
plugins/ztools-keepass/
├── plugin.json / index.html / index.js / preload.js / logo.png
├── icons/                     # 运行时图标
├── CHANGELOG.md
├── THIRD-PARTY-NOTICE.md      # 写清构建期下载来源 + MIT 全文
├── build-plugin.sh            # CI 构建入口
└── scripts/extract-keeweb.js  # 从官方发行版提取 + 打补丁
```

`build-plugin.sh` 骨架：

```bash
set -euo pipefail
cd "$(dirname "$0")"

KEEWEB_VERSION=1.18.7          # 必须 pinned，禁止 latest
curl -fsSL --retry 3 -o .keeweb-dist.zip \
  "https://github.com/keeweb/keeweb/releases/download/v${KEEWEB_VERSION}/KeeWeb-${KEEWEB_VERSION}.html.zip"

if command -v unzip >/dev/null 2>&1; then
  unzip -q -o .keeweb-dist.zip -d .keeweb-dist
else
  python3 -m zipfile -e .keeweb-dist.zip .keeweb-dist
fi

HTML="$(find .keeweb-dist -name 'index.html' -type f | head -n 1)"
rm -rf dist
node scripts/extract-keeweb.js "$HTML" dist
rm -rf .keeweb-dist .keeweb-dist.zip
```

`scripts/extract-keeweb.js` 三处关键：

1. **主脚本边界**：起点是标记串 `<script>(()=>{var __webpack_modules__` 之后，终点是**文件里最后一个** `</script>`。切错边界会混入 BOM 或多余字符，浏览器直接 `SyntaxError`，整个应用都不执行
2. **样式**：官方单文件的 JS **不含任何 CSS**，必须正则 `/<style[^>]*>([\s\S]*?)<\/style>/g` 全量收集后合并，否则页面无样式白屏
3. **补丁要数量断言**：如 `webdavStatReload` 恰好 4 处，数量不符立刻抛错——上游升级后静默打歪比直接报错可怕得多

`dist/` 写进 `.gitignore`，它是**唯一打包源**。

---

## 四、GitHub 网络阻断处置（国内环境）

### 4.1 症状分级

| 症状 | 判据 | 含义 |
|------|------|------|
| SNI 阻断 | 所有已知 IP 的 443 超时或证书错误 | 直连彻底不可用 |
| 假窗口 | TCP 能连但 TLS 证书不对 | **探测必须做完整 TLS+HTTP，只测 TCP 会误判** |
| 证书验证失败 | `unable to verify the first certificate` | Node 不认本地反代的自签证书 |

### 4.2 Watt Toolkit（Steam++）组合拳 —— 实测有效

- 启动后改写 hosts，`github.com` / `api.github.com` 等指向 `127.0.0.1`
- 浏览器免设置直接可用，**git 原生可用**
- **Node CLI 必须加** `NODE_OPTIONS=--use-system-ca`（Watt 根证书在 Windows 信任库，Node 自带 CA 库不认）

验证 API 真伪（防劫持）：

```bash
node -e "https.get('https://api.github.com/zen',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log(r.statusCode,d))})"
# 真 GitHub：200 + 一句随机箴言
```

备用通道（Watt 不可用时）：`ssh.github.com:443`（SSH over HTTPS 端口）在某些网络下仍可达。

---

## 五、ztools publish 常见失败速查

| 报错 | 原因 | 对策 |
|------|------|------|
| `未找到plugin.json` | 工作目录不对 | 在插件根目录执行；spawn 时显式传 `cwd` |
| `CHANGELOG.md 缺少版本...标题` | 标题带方括号 | 改 `## x.y.z - YYYY-MM-DD` |
| `工作区存在未提交的改动` | 有未提交文件 | 先 commit |
| `ECONNRESET` / `ETIMEDOUT` | 网络抖动，CLI 无重试 | 打重试补丁；或开 Watt Toolkit |
| `unable to verify the first certificate` | 本地反代证书 | `NODE_OPTIONS=--use-system-ca` |
| `couldn't find remote ref 'plugin/<id>'` | CLI 在 Windows 下 refspec 带字面引号的 bug | 见下方手工兜底 |

### CLI 网络重试补丁（`dist/auth.js`）

```js
function isTransientNetError(error) {
  const code = (error && error.code) || '';
  return code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'ECONNREFUSED' ||
    code === 'EAI_AGAIN' || /socket hang up/i.test((error && error.message) || '');
}
```

- `request()`：`req.on('error')` 里若抖动且重试 < 6，`setTimeout(attempt(n+1), 3000)`
- `getUserInfo()`：同理
- 轮询 `catch`：抖动且 `pollFailures <= 20` 时继续轮询（设备码 15 分钟有效期足够吸收）

⚠️ **npm 重装 CLI 会还原补丁**，需重打。

### 手工兜底（绕开 CLI bug）

```powershell
$cache = "$env:USERPROFILE\.config\ztools\ZTools-plugins"
git -C $cache fetch origin plugin/ztools-keepass
git -C $cache checkout plugin/ztools-keepass
# 把插件目录镜像到 $cache/plugins/ztools-keepass/（排除 dist）
git -C $cache add -A
git -C $cache commit -m "..."
git -C $cache push origin plugin/ztools-keepass   # PR 自动更新
```

---

## 六、Windows 打包 .zpx 的坑

`Compress-Archive`（PS 5.1）会**拍平子目录**且条目名用**反斜杠**，部分解压器不认。改用 .NET ZipArchive 手工写条目，并强制正斜杠：

```powershell
$zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
Get-ChildItem $stage -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($stage.Length + 1).Replace('\', '/')
    $entry = $zip.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
    $s = $entry.Open(); $b = [System.IO.File]::ReadAllBytes($_.FullName); $s.Write($b, 0, $b.Length); $s.Close()
}
```

打包后务必回读校验条目列表。

---

## 七、验收判据

- [ ] `git status --short` 为空
- [ ] PR 文件清单**只有源码**：无 `.zpx`、无压缩产物、无历史快照目录、无第三方参考解包
- [ ] PR 的 diff **仅涉及** `plugins/<id>/`
- [ ] CI Check 由红转绿
- [ ] 本地能从零复现构建产物（比对 SHA256 证明重构零功能变化）

---

## 八、调试方法论（踩坑总结）

1. **二进制资产先验文件头字节**：BOM（`0xEF 0xBB 0xBF`）、多余字符，比研究 CSP/wasm 时机省太多时间
2. **TCP 探活不算数**：必须完整 TLS 握手 + HTTP 响应才算通道可用，否则会被劫持者骗
3. **独立最小复现 + 回归套件对照**：能快速定位「单跑过、套跑挂」这类状态污染问题
4. **DOM 钩子的判重要用元素引用**，不要用布尔标志：视图重建会换新元素，布尔标志不复位就会跳过整个新周期
5. **重构必须做逐字节校验**：证明改形态不改行为，审核者和自己都放心
