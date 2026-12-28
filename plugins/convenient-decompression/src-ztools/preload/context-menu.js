'use strict'
/**
 * Windows 资源管理器右键菜单（仅 HKCU，无需管理员权限）
 *
 * 结构（两种模式，互斥）：
 *   ① submenu 级联（可选，部分系统不展开）
 *   HKCU\Software\Classes\*\shell\ConvenientDecompress               ← 文件右键父项
 *     (默认值/MUIVerb)=便捷解压缩, Icon=<logo.ico>
 *     ExtendedSubCommandsKey="*\shell\ConvenientDecompress\Sub"      ← HKCR 相对路径
 *     \Sub\shell\<itemId>                                             ← 菜单项（可配置）
 *        (默认值/MUIVerb)=智能解压, \command=(默认值)=wscript.exe ... "<itemId>" "%1"
 *   HKCU\Software\Classes\Directory\shell\ConvenientDecompress      ← 文件夹右键（只放压缩项）
 *   ② flat 平铺（默认）
 *   HKCU\Software\Classes\*\shell\ConvenientDecompress_<itemId>      ← 每个操作一个一级菜单项
 *   HKCU\Software\Classes\Directory\shell\ConvenientDecompress_<itemId>
 *
 *   配置键（与菜单结构解耦）：HKCU\Software\ConvenientDecompress（ZToolsExe / QueueDir）
 *
 * 链路：
 *   右键菜单项 → wscript.exe 启动 launch.vbs（无窗口）
 *     → 把「路径 + 模式」以 UTF-16LE JSON 写入 <base>\queue
 *     → 唤起 ZTools（已运行时走 second-instance → showWindow）
 *     → 插件窗口获得焦点后读取队列，按队列里的模式直接执行，不再让用户选一次
 *
 * 设计要点：
 *   - VBS 内容保持纯 ASCII，中文/空格路径与模式都通过参数（Unicode）和队列内容传递；
 *   - 模式只使用固定的 ASCII 标识（smart/here/folder/compress-zip…），不做命令行拼接；
 *   - 所有写操作只在用户点击时触发，插件启动不会自动安装；
 *   - 卸载时整棵删除两个根键（含子菜单），不会残留菜单项。
 */

const fs = require('node:fs')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
/** 数据目录、默认菜单项与 config.json 共用 */
const { baseDir, MENU_ITEMS, DEFAULT_MENU_ITEMS, getSettings, updateSettings } = require('./config')

const MENU_KEY = 'HKCU\\Software\\Classes\\*\\shell\\ConvenientDecompress'
/** 文件夹右键：文件与文件夹分属不同的 Class，必须分别注册 */
const MENU_KEY_FOLDER = 'HKCU\\Software\\Classes\\Directory\\shell\\ConvenientDecompress'
const MENU_LABEL = '便捷解压缩'

/**
 * 历史版本/测试版本可能留下的菜单键名。
 * 同名或近似同名的父项同时存在时，一次右键会出现多个「便捷解压缩」，所以安装/卸载都要清理。
 */
const LEGACY_KEY_NAMES = [
  'ConvenientDecompression',
  'ConvenientDecompressMenu',
  'ZToolsDz',
  'ZToolsDzMenu',
  'ZToolsConvenientDecompress',
  'ZTools便捷解压缩',
  '便捷解压缩'
]

/** 右键菜单的两个根位置（文件 / 文件夹） */
const SHELL_ROOTS = ['HKCU\\Software\\Classes\\*\\shell', 'HKCU\\Software\\Classes\\Directory\\shell']
/** 命令存储（本插件不使用；只清理明确属于我们的残留，避免动到其它软件的命令） */
const COMMAND_STORE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\CommandStore\\shell'
/**
 * 启动器配置键（与菜单结构解耦）。
 * 回归教训：早期版本把 ZToolsExe/QueueDir 直接放在唯一菜单键上，改成子菜单/CommandStore 后
 * 菜单键不再固定存在，launch.vbs 读不到配置就 WScript.Quit 1，表现为「点击菜单无任何反应」。
 */
const CONFIG_KEY = 'HKCU\\Software\\ConvenientDecompress'

/** 平铺模式的一级菜单键名前缀（<shell 根>\ConvenientDecompress_<itemId>） */
const FLAT_PREFIX = 'ConvenientDecompress_'

/** 当前菜单模式：submenu=父键级联（ExtendedSubCommandsKey），flat=一级平铺 */
function menuStyle() {
  try {
    // 默认平铺：部分系统上 Explorer 不渲染级联子菜单，平铺最稳；级联保留为可选项
    return getSettings().contextMenuStyle === 'submenu' ? 'submenu' : 'flat'
  } catch {
    return 'flat'
  }
}

/** 平铺模式下的键路径 */
function flatKey(shellRoot, itemId) {
  return `${shellRoot}\\${FLAT_PREFIX}${itemId}`
}

/**
 * 级联模式的子菜单子树：<父键>\Sub\shell\<itemId>。
 *
 * 父键用 ExtendedSubCommandsKey 引用这棵子树，值必须是「相对 HKEY_CLASSES_ROOT 的路径」。
 * 本机系统自带级联菜单可作参照（HKLM\Software\Classes\*\shell\UpdateEncryptionSettingsWork
 * 的值是 "*\shell\UpdateEncryptionSettingsWork"，子项就在该键下的 Shell 子键），
 * 所以 HKCU\Software\Classes 下的键只写去掉 "Software\Classes\" 后剩下的部分。
 */
const subKeyOf = (rootKey) => `${rootKey}\\Sub`
const extendedPathOf = (rootKey) => `${rootKey.replace(/^HKCU\\Software\\Classes\\/i, '')}\\Sub`

/** 列出某个 shell 根下的子键名 */
function shellChildren(root) {
  const res = reg(['query', root])
  if (res.code !== 0) return []
  return res.out
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('HKEY_'))
    .map((line) => line.slice(line.lastIndexOf('\\') + 1))
    .filter(Boolean)
}

/** 判断某个 shell 子键是否属于本插件（历史键名，或内容里引用了我们的启动器/数据目录） */
function isPluginKey(name, key) {
  if (LEGACY_KEY_NAMES.includes(name)) return true
  if (/convenient|便捷|^ZToolsDz|^ZToolsConvenient/i.test(name)) return true
  const markers = [launcherPath(), baseDir(), 'convenient-decompression', 'launch.vbs']
    .filter(Boolean)
    .map((item) => item.toLowerCase())
  const texts = []
  const def = reg(['query', key, '/ve'])
  if (def.code === 0) texts.push(def.out)
  const cmd = reg(['query', `${key}\\command`, '/ve'])
  if (cmd.code === 0) texts.push(cmd.out)
  return texts.some((text) => {
    const lower = text.toLowerCase()
    return markers.some((marker) => lower.includes(marker))
  })
}

/** 扫描两个根下所有与本插件相关的键（含当前键名与历史残留） */
function pluginKeys() {
  const found = []
  for (const root of SHELL_ROOTS) {
    for (const name of shellChildren(root)) {
      const key = `${root}\\${name}`
      if (isPluginKey(name, key)) found.push({ root, name, key })
    }
  }
  return found
}

/**
 * 清理历史残留键（保留当前要写入的键）。
 * 返回被删除的键，便于界面提示「已清理 N 个旧菜单项」。
 */
function cleanupLegacyKeys(keepKeys) {
  const keep = new Set((keepKeys || []).map((item) => item.toLowerCase()))
  const removed = []
  for (const item of pluginKeys()) {
    if (keep.has(item.key.toLowerCase())) continue
    const res = reg(['delete', item.key, '/f'])
    if (res.code === 0) removed.push(item.key)
  }
  // 早期实验版可能在 CommandStore 里留过命令，只删内容明确指向本插件的
  for (const name of shellChildren(COMMAND_STORE)) {
    const key = `${COMMAND_STORE}\\${name}`
    if (!isPluginKey(name, key)) continue
    if (reg(['delete', key, '/f']).code === 0) removed.push(key)
  }
  return removed
}
/** 队列文件超过该时长视为残留，直接丢弃 */
const QUEUE_STALE_MS = 10 * 60 * 1000

/**
 * 可配置的菜单项。
 * kind=extract 的项只出现在「文件」右键（对文件夹没意义），kind=compress 的项两边都出现。
 * mode 会原样进入队列，界面据此自动执行对应的解压/压缩方式。
 */
const ITEMS = {
  smart: { label: '智能解压', kind: 'extract' },
  here: { label: '解压到此处', kind: 'extract' },
  folder: { label: '解压到「包名」文件夹', kind: 'extract' },
  'smart-delete': { label: '智能解压并删除源包', kind: 'extract' },
  'compress-zip': { label: '压缩为 ZIP', kind: 'compress' },
  'compress-7z': { label: '压缩为 7Z', kind: 'compress' },
  'compress-zip-each': { label: '每个单独压缩为 ZIP', kind: 'compress' },
  'compress-7z-each': { label: '每个单独压缩为 7Z', kind: 'compress' },
  'compress-zip-delete': { label: '压缩为 ZIP 并删除源文件', kind: 'compress' },
  'compress-7z-delete': { label: '压缩为 7Z 并删除源文件', kind: 'compress' }
}

/** 插件目录（preload 的上一级） */
const PLUGIN_DIR = path.join(__dirname, '..')

const launcherPath = () => path.join(baseDir(), 'launch.vbs')
/** PowerShell 兜底启动器（VBS 被安全软件拦截时使用） */
const psLauncherPath = () => path.join(baseDir(), 'launch.ps1')
/** 启动器日志：追写时间、参数、注册表配置、队列文件与唤起结果 */
const logPath = () => path.join(baseDir(), 'launch.log')

function readMeta() {
  try {
    return JSON.parse(fs.readFileSync(metaPath(), 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return {}
  }
}
const queueDir = () => path.join(baseDir(), 'queue')
const iconPath = () => path.join(baseDir(), 'logo.ico')
const metaPath = () => path.join(baseDir(), 'install.json')

/** ZTools 主程序路径；开发模式（electron.exe 跑源码）下无法定位，返回空串 */
function getZToolsExe() {
  if (process.defaultApp) return ''
  const exe = process.execPath || ''
  return /\.exe$/i.test(exe) ? exe : ''
}

function reg(args) {
  try {
    const res = spawnSync('reg.exe', args, { windowsHide: true, encoding: 'utf8' })
    return {
      code: typeof res.status === 'number' ? res.status : 1,
      out: `${res.stdout || ''}${res.stderr || ''}`.trim()
    }
  } catch (err) {
    return { code: 1, out: String((err && err.message) || err) }
  }
}

/** 当前配置里勾选的菜单项（只保留已知项，按 MENU_ITEMS 的顺序） */
function enabledItems() {
  let configured = DEFAULT_MENU_ITEMS
  try {
    const { getSettings } = require('./config')
    configured = getSettings().contextMenuItems
  } catch {
    configured = DEFAULT_MENU_ITEMS
  }
  const picked = new Set(configured)
  return MENU_ITEMS.filter((id) => picked.has(id))
}

/** 某个根键下实际应该注册的项（文件夹不注册解压项） */
function itemsForRoot(rootKey, items) {
  if (rootKey === MENU_KEY_FOLDER) return items.filter((id) => ITEMS[id] && ITEMS[id].kind === 'compress')
  return items.filter((id) => ITEMS[id])
}

/** 把 256×256 的 PNG 包装成 ICO（Vista+ 支持 PNG 压缩的图标项），无需额外依赖 */
function writeIcon(sourcePng, targetIco) {
  const png = fs.readFileSync(sourcePng)
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type = icon
  header.writeUInt16LE(1, 4) // count
  const entry = Buffer.alloc(16)
  entry[0] = 0 // 宽 256 用 0 表示
  entry[1] = 0 // 高 256
  entry[2] = 0
  entry[3] = 0
  entry.writeUInt16LE(1, 4) // planes
  entry.writeUInt16LE(32, 6) // bpp
  entry.writeUInt32LE(png.length, 8)
  entry.writeUInt32LE(22, 12) // 数据偏移 = 6 + 16
  fs.writeFileSync(targetIco, Buffer.concat([header, entry, png]))
}

/**
 * 启动器脚本：内容必须是纯 ASCII（WSH 按 ANSI 解析，非 ASCII 会变成非法字符），
 * 模式与路径都通过命令行参数（Unicode）传入，中文/空格路径再写进 UTF-16 队列文件。
 * 参数约定：第 1 个是模式标识，其后全部是要处理的路径；没有模式时按旧行为只记路径。
 */
function buildLauncherScript() {
  return [
    'Option Explicit',
    "' Generated by convenient-decompression: queue %mode% %path% then wake ZTools",
    'Dim fso, sh, key, folderKey, exe, qdir, i, p, f, n, mode, startIndex, base, logPath',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'Set sh = CreateObject("WScript.Shell")',
    'base = fso.GetParentFolderName(WScript.ScriptFullName)',
    'logPath = fso.BuildPath(base, "launch.log")',
    'If WScript.Arguments.Count > 0 Then',
    '  If LCase(WScript.Arguments(0)) = "--selftest" Then',
    '    LogLine "SELFTEST vbs ok"',
    '    WScript.Quit 0',
    '  End If',
    'End If',
    'LogLine "START argc=" & WScript.Arguments.Count',
    'key = "' + MENU_KEY + '"',
    'folderKey = "' + MENU_KEY_FOLDER + '"',
    'mode = ""',
    'startIndex = 0',
    'If WScript.Arguments.Count > 0 Then',
    '  mode = WScript.Arguments(0)',
    '  startIndex = 1',
    "  ' legacy menu entries pass a path (no mode) as the first argument",
    '  If fso.FileExists(mode) Or fso.FolderExists(mode) Then',
    '    startIndex = 0',
    '    mode = ""',
    '  End If',
    'End If',
    'LogLine "MODE=" & mode',
    'On Error Resume Next',
    "' config key is decoupled from menu structure and always exists",
    'exe = sh.RegRead("' + CONFIG_KEY + '\\ZToolsExe")',
    'qdir = sh.RegRead("' + CONFIG_KEY + '\\QueueDir")',
    "' fallback: legacy config written on menu keys",
    'If exe = "" Then exe = sh.RegRead(key & "\\ZToolsExe")',
    'If qdir = "" Then qdir = sh.RegRead(key & "\\QueueDir")',
    'If exe = "" Then exe = sh.RegRead(folderKey & "\\ZToolsExe")',
    'If qdir = "" Then qdir = sh.RegRead(folderKey & "\\QueueDir")',
    'LogLine "EXE=" & exe & " QUEUE=" & qdir & " ERR=" & Err.Description',
    'On Error GoTo 0',
    'If qdir = "" Or exe = "" Then',
    '  LogLine "ABORT missing registry config"',
    '  WScript.Quit 1',
    'End If',
    'If Not fso.FolderExists(qdir) Then EnsureFolder qdir',
    'LogLine "QUEUE ready=" & fso.FolderExists(qdir)',
    'For i = startIndex To WScript.Arguments.Count - 1',
    '  p = WScript.Arguments(i)',
    '  If fso.FileExists(p) Or fso.FolderExists(p) Then',
    '    n = fso.BuildPath(qdir, fso.GetTempName() & ".json")',
    '    Set f = fso.CreateTextFile(n, True, True)',
    '    f.Write "{" & Chr(34) & "path" & Chr(34) & ":" & Chr(34) & Replace(p, "\\", "\\\\") & Chr(34) & "," & Chr(34) & "mode" & Chr(34) & ":" & Chr(34) & mode & Chr(34) & "}"',
    '    f.Close',
    '    LogLine "QUEUED " & fso.GetFileName(n)',
    '  Else',
    '    LogLine "SKIP missing path=" & p',
    '  End If',
    'Next',
    'n = ""',
    'On Error Resume Next',
    'n = sh.Run(Chr(34) & exe & Chr(34), 1, False)',
    'LogLine "RUN rc=" & n & " ERR=" & Err.Description',
    'On Error GoTo 0',
    '',
    'Sub LogLine(text)',
    '  Dim file, d, line',
    '  On Error Resume Next',
    '  d = Now',
    '  line = Pad4(Year(d)) & "-" & Pad2(Month(d)) & "-" & Pad2(Day(d)) & " " & Pad2(Hour(d)) & ":" & Pad2(Minute(d)) & ":" & Pad2(Second(d)) & " " & text',
    '  Set file = fso.OpenTextFile(logPath, 8, True, False)',
    '  file.WriteLine line',
    '  file.Close',
    '  If Err.Number <> 0 Then Err.Clear',
    '  On Error GoTo 0',
    'End Sub',
    '',
    'Function Pad2(value)',
    '  Pad2 = Right("0" & CStr(value), 2)',
    'End Function',
    '',
    'Function Pad4(value)',
    '  Pad4 = CStr(value)',
    'End Function',
    '',
    'Sub EnsureFolder(target)',
    '  Dim parent',
    '  If fso.FolderExists(target) Then Exit Sub',
    '  parent = fso.GetParentFolderName(target)',
    '  If parent <> "" Then EnsureFolder parent',
    '  On Error Resume Next',
    '  fso.CreateFolder target',
    '  On Error GoTo 0',
    'End Sub',
    ''
  ].join('\r\n')
}

/** PowerShell 兜底启动器（VBS 被安全软件拦截时使用），日志格式与 VBS 一致 */
function buildPowerShellLauncher() {
  return [
    '# Generated by convenient-decompression: queue the selected path then wake ZTools',
    '$ErrorActionPreference = ' + "'SilentlyContinue'",
    // 用 $PSScriptRoot 而不是硬编码路径：用户名含中文时脚本仍保持纯 ASCII
    '$base = $PSScriptRoot',
    "$logPath = Join-Path $base 'launch.log'",
    'function Log([string]$text) {',
    "  $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $text",
    '  Add-Content -LiteralPath $logPath -Value $line -Encoding ASCII',
    '}',
    '$all = @($args)',
    "if ($all.Count -gt 0 -and $all[0] -eq '--selftest') { Log 'SELFTEST ps1 ok'; exit 0 }",
    "Log ('START argc=' + $all.Count)",
    "$key = 'HKCU:\\Software\\Classes\\*\\shell\\ConvenientDecompress'",
    "$folderKey = 'HKCU:\\Software\\Classes\\Directory\\shell\\ConvenientDecompress'",
    "$cfg = 'HKCU:\\Software\\ConvenientDecompress'",
    '$mode = ' + "''",
    '$start = 0',
    'if ($all.Count -gt 0) {',
    '  $mode = [string]$all[0]',
    '  $start = 1',
    '  if ($mode -and (Test-Path -LiteralPath $mode)) { $mode = ' + "''" + '; $start = 0 }',
    '}',
    "Log ('MODE=' + $mode)",
    '$exe = (Get-ItemProperty -LiteralPath $cfg -Name ZToolsExe).ZToolsExe',
    '$qdir = (Get-ItemProperty -LiteralPath $cfg -Name QueueDir).QueueDir',
    'if (-not $exe) { $exe = (Get-ItemProperty -LiteralPath $key -Name ZToolsExe).ZToolsExe }',
    'if (-not $qdir) { $qdir = (Get-ItemProperty -LiteralPath $key -Name QueueDir).QueueDir }',
    'if (-not $exe) { $exe = (Get-ItemProperty -LiteralPath $folderKey -Name ZToolsExe).ZToolsExe }',
    'if (-not $qdir) { $qdir = (Get-ItemProperty -LiteralPath $folderKey -Name QueueDir).QueueDir }',
    "Log ('EXE=' + $exe + ' QUEUE=' + $qdir)",
    "if (-not $exe -or -not $qdir) { Log 'ABORT missing registry config'; exit 1 }",
    'if (-not (Test-Path -LiteralPath $qdir)) { New-Item -ItemType Directory -Path $qdir -Force | Out-Null }',
    "Log ('QUEUE ready=' + (Test-Path -LiteralPath $qdir))",
    'for ($i = $start; $i -lt $all.Count; $i++) {',
    '  $p = [string]$all[$i]',
    '  if (Test-Path -LiteralPath $p) {',
    '    $name = [System.IO.Path]::GetRandomFileName() + ' + "'.json'" + '',
    '    $target = Join-Path $qdir $name',
    '    $json = @{ path = $p; mode = $mode } | ConvertTo-Json -Compress',
    '    [System.IO.File]::WriteAllText($target, $json, (New-Object System.Text.UTF8Encoding($false)))',
    "    Log ('QUEUED ' + $name)",
    '  } else {',
    "    Log ('SKIP missing path=' + $p)",
    '  }',
    '}',
    'Start-Process -FilePath $exe',
    "Log 'RUN issued'",
    ''
  ].join('\r\n')
}

/** 写入两种启动器（VBS 优先，PowerShell 兜底） */
function writeLaunchers() {
  fs.writeFileSync(launcherPath(), buildLauncherScript(), 'ascii')
  fs.writeFileSync(psLauncherPath(), buildPowerShellLauncher(), 'ascii')
}

/**
 * 用 --selftest 探测哪个启动器能真正跑起来（只写日志，不唤起 ZTools）。
 * 返回 'vbs' | 'ps1'，把结论写进 meta.json 供后续沿用。
 */
function pickLauncher() {
  const tryRun = (kind) => {
    const res =
      kind === 'vbs'
        ? spawnSync('wscript.exe', ['//nologo', launcherPath(), '--selftest'], { windowsHide: true, timeout: 8000 })
        : spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psLauncherPath(), '--selftest'], {
            windowsHide: true,
            timeout: 15000
          })
    const tail = readLogTail(20)
    return res.status === 0 && /SELFTEST (vbs|ps1) ok/.test(tail)
  }
  let kind = 'vbs'
  if (!tryRun('vbs')) kind = tryRun('ps1') ? 'ps1' : 'vbs'
  try {
    const meta = readMeta()
    fs.writeFileSync(
      metaPath(),
      JSON.stringify({ ...meta, launcherKind: kind, launcherTestedAt: Date.now() }, null, 2),
      'utf8'
    )
  } catch {
    // meta 写入失败不影响安装
  }
  return kind
}

/** 当前启用的启动器（默认 vbs；meta 里记录了自检结论） */
function activeLauncherKind() {
  try {
    return readMeta().launcherKind === 'ps1' ? 'ps1' : 'vbs'
  } catch {
    return 'vbs'
  }
}

/** 菜单 command 前缀：wscript 调 VBS，或 powershell 调 PS1 */
function launcherCommand(kind) {
  if (kind === 'ps1') {
    return `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${psLauncherPath()}"`
  }
  return `wscript.exe //nologo "${launcherPath()}"`
}

/** 读取 launch.log 末尾若干行（诊断用） */
function readLogTail(lines) {
  try {
    const text = fs.readFileSync(logPath(), 'utf8')
    const all = text.replace(/\r/g, '').split('\n').filter(Boolean)
    return all.slice(-Math.max(1, lines || 40)).join('\n')
  } catch {
    return ''
  }
}

/** 读取某个根键下实际存在的子菜单项 */
function installedChildren(rootKey) {
  const res = reg(['query', `${rootKey}\\shell`])
  if (res.code !== 0) return []
  const ids = []
  for (const raw of res.out.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('HKEY_')) continue
    const id = line.slice(line.lastIndexOf('\\') + 1)
    if (id && id !== 'shell' && ITEMS[id]) ids.push(id)
  }
  return ids
}

/** 读取某个键下的指定值：区分「值不存在」与「存在但为空」（级联菜单必须存在 ExtendedSubCommandsKey 值） */
function readValue(key, name) {
  const res = reg(['query', key, '/v', name])
  if (res.code !== 0) return null
  const line = res.out
    .replace(/\r/g, '')
    .split('\n')
    .map((item) => item.trim())
    .find((item) => item.startsWith(name))
  if (!line) return null
  const matched = /^(REG_[A-Z_]+)\s*(.*)$/.exec(line.slice(name.length).trim())
  if (!matched) return null
  return { type: matched[1], value: (matched[2] || '').trim() }
}

/** 用 PowerShell 兜底写值（极少数机器上 reg.exe 写空值/同名值会失败） */
function forceValue(key, name, value) {
  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "New-ItemProperty -LiteralPath ('HKCU:\\' + $env:ZD_KEY) -Name $env:ZD_NAME -PropertyType String -Value $env:ZD_VALUE -Force | Out-Null"
    ],
    {
      windowsHide: true,
      encoding: 'utf8',
      env: { ...process.env, ZD_KEY: key.replace(/^HKCU\\/i, ''), ZD_NAME: name, ZD_VALUE: value }
    }
  )
  if (res.status === 0) return ''
  return `${res.stdout || ''}${res.stderr || ''}`.trim()
}

/**
 * 级联菜单结构检测（ExtendedSubCommandsKey 方案）。
 * 父键必须同时具备 MUIVerb 与非空 ExtendedSubCommandsKey；引用的 <Sub>\shell 下还要有子项，
 * 否则表现为父项可见但悬停不展开。CommandStore 方案在本机实测不展开，已弃用。
 */
function readStructure(rootKey) {
  const muiVerb = readValue(rootKey, 'MUIVerb')
  const extended = readValue(rootKey, 'ExtendedSubCommandsKey')
  const extPath = extended ? extended.value : ''
  // 值相对 HKEY_CLASSES_ROOT；本插件只写 HKCU\Software\Classes，读取时补回这段前缀
  const subKey = extPath ? `HKCU\\Software\\Classes\\${extPath}` : subKeyOf(rootKey)
  const children = shellChildren(`${subKey}\\shell`).filter((name) => Boolean(ITEMS[name]))
  return {
    muiVerb: muiVerb ? muiVerb.value : '',
    extendedPath: extPath,
    children,
    ok: Boolean(muiVerb && muiVerb.value) && Boolean(extPath) && children.length > 0
  }
}

function getStatus() {
  const items = enabledItems()
  const info = {
    supported: process.platform === 'win32',
    installed: false,
    fileInstalled: false,
    folderInstalled: false,
    /** 注册表里的菜单项与当前勾选是否一致（不一致时提示「需更新」） */
    stale: false,
    devMode: !!process.defaultApp,
    key: MENU_KEY,
    folderKey: MENU_KEY_FOLDER,
    displayName: MENU_LABEL,
    displayNameFolder: MENU_LABEL,
    items,
    fileItems: [],
    folderItems: [],
    /** 父键结构：MUIVerb + ExtendedSubCommandsKey，以及子键里的条目 */
    fileStructure: { muiVerb: '', extendedPath: '', children: [], ok: false },
    folderStructure: { muiVerb: '', extendedPath: '', children: [], ok: false },
    structureOk: false,
    /** 当前菜单模式：submenu=父键级联（ExtendedSubCommandsKey），flat=一级平铺 */
    style: menuStyle(),
    /** CommandStore 里本插件（ZD_ 前缀）的残留命令（新结构已不再使用） */
    commandStore: [],
    /** 历史残留键（不是当前两处键）：存在时右键会出现重复项，界面要提示清理 */
    residualKeys: [],
    launcher: launcherPath(),
    queueDir: queueDir(),
    ztoolsExe: getZToolsExe(),
    baseDir: baseDir(),
    command: ''
  }
  if (!info.supported) return info
  const style = info.style
  const hasLauncher = fs.existsSync(launcherPath())
  const expectFile = itemsForRoot(MENU_KEY, items)
  const expectFolder = itemsForRoot(MENU_KEY_FOLDER, items)
  const needFolder = expectFolder.length > 0
  const storeIds = shellChildren(COMMAND_STORE).filter((name) => name.startsWith('ZD_'))
  info.commandStore = storeIds
  const sameSet = (a, b) => a.length === b.length && a.every((id) => b.includes(id))
  const installedFlat = (shellRoot) =>
    shellChildren(shellRoot)
      .filter((name) => name.startsWith(FLAT_PREFIX))
      .map((name) => name.slice(FLAT_PREFIX.length))
      .filter((id) => Boolean(ITEMS[id]))

  if (style === 'submenu') {
    const fileRootOk = hasLauncher && reg(['query', MENU_KEY, '/ve']).code === 0
    const folderRootOk = hasLauncher && reg(['query', MENU_KEY_FOLDER, '/ve']).code === 0
    info.fileStructure = fileRootOk ? readStructure(MENU_KEY) : info.fileStructure
    info.folderStructure = folderRootOk ? readStructure(MENU_KEY_FOLDER) : info.folderStructure
    info.fileItems = fileRootOk ? info.fileStructure.children : []
    info.folderItems = folderRootOk ? info.folderStructure.children : []
    info.fileInstalled = fileRootOk && info.fileItems.length > 0
    info.folderInstalled = folderRootOk && info.folderItems.length > 0
    info.installed = info.fileInstalled && (!needFolder || info.folderInstalled)
    // 结构合格 = 父键有 MUIVerb + ExtendedSubCommandsKey，且 Sub\shell 下有子项
    info.structureOk = info.fileStructure.ok && (!needFolder || info.folderStructure.ok)
    info.stale =
      info.installed &&
      (!info.structureOk ||
        !sameSet(expectFile, info.fileItems) ||
        (needFolder && !sameSet(expectFolder, info.folderItems)) ||
        storeIds.length > 0)
  } else {
    // 平铺模式：靠一级菜单键判断安装状态，结构天然合格
    info.fileItems = hasLauncher ? installedFlat(SHELL_ROOTS[0]) : []
    info.folderItems = hasLauncher ? installedFlat(SHELL_ROOTS[1]) : []
    info.fileInstalled = info.fileItems.length > 0
    info.folderInstalled = info.folderItems.length > 0
    info.installed = info.fileInstalled && (!needFolder || info.folderInstalled)
    info.structureOk = true
    info.stale =
      info.installed &&
      (!sameSet(expectFile, info.fileItems) || (needFolder && !sameSet(expectFolder, info.folderItems)))
    if (info.fileInstalled) {
      const res = reg(['query', `${flatKey(SHELL_ROOTS[0], info.fileItems[0])}\\command`, '/ve'])
      const matched = /REG_SZ\s+(.+)$/m.exec(res.out.replace(/\r/g, ''))
      info.command = matched ? matched[1].trim() : ''
    }
  }

  // 历史残留键（旧版本/测试版本/另一种模式留下的同插件菜单）会让右键出现重复项
  const currentKeys = new Set([MENU_KEY, MENU_KEY_FOLDER].map((key) => key.toLowerCase()))
  if (style === 'flat') {
    for (const id of expectFile) currentKeys.add(flatKey(SHELL_ROOTS[0], id).toLowerCase())
    for (const id of expectFolder) currentKeys.add(flatKey(SHELL_ROOTS[1], id).toLowerCase())
  }
  info.residualKeys = pluginKeys()
    .map((item) => item.key)
    .filter((key) => !currentKeys.has(key.toLowerCase()))
  // CommandStore 方案已弃用：任何 ZD_ 前缀命令都属于残留
  for (const id of storeIds) {
    info.residualKeys.push(`${COMMAND_STORE}\\${id}`)
  }
  if (info.residualKeys.length) info.stale = true
  if (!info.command && info.fileInstalled && style === 'submenu') {
    const res = reg(['query', `${subKeyOf(MENU_KEY)}\\shell\\${info.fileItems[0]}\\command`, '/ve'])
    const matched = /REG_SZ\s+(.+)$/m.exec(res.out.replace(/\r/g, ''))
    info.command = matched ? matched[1].trim() : ''
  }
  return info
}

/**
 * 回读并校验菜单 command：必须是单行、指向真实存在的启动器文件。
 * 之前出现过「command 指向临时目录 / 被拼进换行」导致点击报「无法找到脚本文件」的回归。
 */
function verifyCommandValue(key, expected) {
  const res = reg(['query', key, '/ve'])
  if (res.code !== 0) return { ok: false, message: '回读 command 失败（键不存在）' }
  const line = res.out
    .replace(/\r/g, '')
    .split('\n')
    .find((item) => /REG_SZ/.test(item))
  const value = String(line || '').replace(/^.*?REG_SZ\s+/, '').trim()
  if (/[\r\n]/.test(value)) return { ok: false, message: 'command 含换行符' }
  if (value !== expected) return { ok: false, message: `command 与预期不一致：${value}` }
  const matched = /"([^"]+\.(?:vbs|ps1))"/i.exec(value)
  if (!matched) return { ok: false, message: `command 未包含启动器路径：${value}` }
  if (!fs.existsSync(matched[1])) return { ok: false, message: `command 指向的启动器不存在：${matched[1]}` }
  return { ok: true }
}

/** 生成安装计划（dryRun 与真实安装共用，便于核对将写入的内容） */
function buildPlan(kind) {
  const items = enabledItems()
  const style = menuStyle()
  const launchBase = launcherCommand(kind || activeLauncherKind())
  const mapItems = (rootKey) =>
    itemsForRoot(rootKey, items).map((id) => ({
      id,
      label: ITEMS[id].label,
      /**
       * 必须保留 %1：本机 Explorer 在命令不含 %1 时不会追加选中文件（实测日志 START argc=1、只有 MODE），
       * 导致右键拿不到文件、无法推送到程序。多选由 Explorer「每个选中项各调用一次」实现，
       * 每次以 %1 传入一个路径，配合消费端「取走队列内全部项」合并成批处理。
       */
      command: `${launchBase} "${id}" "%1"`
    }))
  const fileItems = mapItems(MENU_KEY)
  const folderItems = mapItems(MENU_KEY_FOLDER)
  return {
    style,
    key: MENU_KEY,
    folderKey: MENU_KEY_FOLDER,
    displayName: MENU_LABEL,
    launcher: launcherPath(),
    queueDir: queueDir(),
    icon: iconPath(),
    ztoolsExe: getZToolsExe(),
    items,
    roots: [
      {
        key: MENU_KEY,
        shellRoot: SHELL_ROOTS[0],
        label: MENU_LABEL,
        /** 级联模式：子项挂在父键的 Sub\shell 下，父键用 ExtendedSubCommandsKey 引用 */
        subKey: subKeyOf(MENU_KEY),
        extendedPath: extendedPathOf(MENU_KEY),
        items: fileItems
      },
      {
        key: MENU_KEY_FOLDER,
        shellRoot: SHELL_ROOTS[1],
        label: MENU_LABEL,
        subKey: subKeyOf(MENU_KEY_FOLDER),
        extendedPath: extendedPathOf(MENU_KEY_FOLDER),
        items: folderItems
      }
    ]
  }
}

/** 把两种结构都清掉（父键 / 平铺键 / 过期命令），保证安装与切换模式都幂等 */
function clearRegistryStructure() {
  for (const key of [MENU_KEY, MENU_KEY_FOLDER]) reg(['delete', key, '/f'])
  for (const shellRoot of SHELL_ROOTS) {
    for (const name of shellChildren(shellRoot)) {
      if (name.startsWith(FLAT_PREFIX)) reg(['delete', `${shellRoot}\\${name}`, '/f'])
    }
  }
}

/**
 * 清理历史 CommandStore 方案留下的命令（ZD_ 前缀）。
 * 新结构不再依赖 CommandStore：子项直接写在父键的 Sub\shell 下，这里只做残留清理。
 */
function cleanupCommandStore() {
  const removed = []
  for (const name of shellChildren(COMMAND_STORE)) {
    if (!name.startsWith('ZD_')) continue
    if (reg(['delete', `${COMMAND_STORE}\\${name}`, '/f']).code === 0) removed.push(name)
  }
  return { ok: true, written: [], removed }
}

/**
 * 安装/更新右键菜单
 * @param {{dryRun?: boolean}} [options] dryRun 只返回将要写入的内容，不碰文件与注册表
 */
function install(options) {
  const dryRun = !!(options && options.dryRun)
  let plan = buildPlan()

  if (process.platform !== 'win32') {
    return { ok: false, reason: 'UNSUPPORTED_PLATFORM', message: '右键菜单仅支持 Windows', ...plan }
  }
  // WSH 按 ANSI 解析脚本，混入非 ASCII 会报「无效字符 800A0408」，这里先自检（dryRun 也检查）
  const script = `${buildLauncherScript()}\r\n${buildPowerShellLauncher()}`
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(script)) {
    return { ok: false, reason: 'FS_ERROR', message: '启动器脚本包含非 ASCII 字符，已中止安装', ...plan }
  }
  if (dryRun) return { ok: true, dryRun: true, ...plan }
  if (!plan.ztoolsExe) {
    return {
      ok: false,
      reason: 'DEV_MODE',
      message: '当前是开发模式（electron.exe 运行源码），无法定位 ZTools 主程序，请在正式安装的 ZTools 中安装',
      ...plan
    }
  }
  if (!plan.roots[0].items.length) {
    return { ok: false, reason: 'EMPTY_ITEMS', message: '没有勾选任何菜单项，请先在设置里选择要显示的右键操作', ...plan }
  }

  try {
    fs.mkdirSync(queueDir(), { recursive: true })
    // 两种启动器都写：VBS 优先，PowerShell 兜底（安全软件拦截 VBS 时仍能用）
    writeLaunchers()
    writeIcon(path.join(PLUGIN_DIR, 'logo.png'), iconPath())
    // 用 --selftest 实测哪个启动器能真正跑起来（只写日志，不唤起 ZTools）
    const launcherKind = pickLauncher()
    // command 只能指向稳定路径（baseDir），临时目录/未生成的文件一律中止安装
    const chosenLauncher = launcherKind === 'ps1' ? psLauncherPath() : launcherPath()
    if (!fs.existsSync(chosenLauncher)) {
      throw new Error(`启动器未生成，无法写入菜单命令：${chosenLauncher}`)
    }
    plan = buildPlan(launcherKind)
    fs.writeFileSync(
      metaPath(),
      JSON.stringify(
        {
          installedAt: Date.now(),
          ztoolsExe: plan.ztoolsExe,
          launcher: launcherKind === 'ps1' ? psLauncherPath() : launcherPath(),
          launcherKind,
          queueDir: queueDir(),
          items: plan.items
        },
        null,
        2
      ),
      'utf8'
    )
  } catch (err) {
    return { ok: false, reason: 'FS_ERROR', message: `写入启动器失败：${err.message}`, ...plan }
  }

  // 配置键：与菜单结构解耦，launch.vbs / launch.ps1 任何模式下都能读到
  for (const args of [
    ['add', CONFIG_KEY, '/v', 'ZToolsExe', '/t', 'REG_SZ', '/d', plan.ztoolsExe, '/f'],
    ['add', CONFIG_KEY, '/v', 'QueueDir', '/t', 'REG_SZ', '/d', queueDir(), '/f']
  ]) {
    reg(args)
  }

  // 先清掉历史版本/测试版本留下的同插件菜单键，避免一次右键出现两个「便捷解压缩」
  const removedLegacy = cleanupLegacyKeys([MENU_KEY, MENU_KEY_FOLDER])
  // 两种模式互斥：先清空两种结构再按当前模式写入（切换模式 / 重复安装都幂等）
  clearRegistryStructure()
  const commands = cleanupCommandStore()
  if (!commands.ok) {
    return { ok: false, reason: 'REG_ERROR', message: commands.message, ...plan }
  }

  if (plan.style === 'submenu') {
    /**
     * 级联模式：父键只负责「显示」，子项全部挂在 <父键>\Sub\shell\<itemId>。
     * 父键不放 command（否则会变成可点击项），也不用 SubCommands（本机实测不展开）。
     */
    for (const root of plan.roots) {
      if (!root.items.length) continue
      const steps = [
        ['add', root.key, '/ve', '/t', 'REG_SZ', '/d', root.label, '/f'],
        ['add', root.key, '/v', 'MUIVerb', '/t', 'REG_SZ', '/d', root.label, '/f'],
        ['add', root.key, '/v', 'Icon', '/t', 'REG_SZ', '/d', iconPath(), '/f'],
        ['add', root.key, '/v', 'ZToolsExe', '/t', 'REG_SZ', '/d', plan.ztoolsExe, '/f'],
        ['add', root.key, '/v', 'QueueDir', '/t', 'REG_SZ', '/d', queueDir(), '/f'],
        ['add', root.key, '/v', 'ExtendedSubCommandsKey', '/t', 'REG_SZ', '/d', root.extendedPath, '/f']
      ]
      for (const args of steps) {
        const res = reg(args)
        if (res.code !== 0) {
          return { ok: false, reason: 'REG_ERROR', message: `写入注册表失败（退出码 ${res.code}）：${res.out}`, ...plan }
        }
      }
      // 旧结构残留：SubCommands 值会与 ExtendedSubCommandsKey 混用，父键 command 会产生重复项
      reg(['delete', root.key, '/v', 'SubCommands', '/f'])
      reg(['delete', `${root.key}\\command`, '/f'])
      // 回读校验：ExtendedSubCommandsKey 必须与预期完全一致，否则父项可见但不展开
      const written = readValue(root.key, 'ExtendedSubCommandsKey')
      if (!written || written.value !== root.extendedPath) {
        const forced = forceValue(root.key, 'ExtendedSubCommandsKey', root.extendedPath)
        const verified = readValue(root.key, 'ExtendedSubCommandsKey')
        if (!verified || verified.value !== root.extendedPath) {
          return {
            ok: false,
            reason: 'REG_ERROR',
            message: `ExtendedSubCommandsKey 写入失败（期望 ${root.extendedPath}，实际 ${verified ? verified.value || '空值' : '缺失'}）${forced ? `：${forced}` : ''}`,
            ...plan
          }
        }
      }
      // 子项：默认值/MUIVerb 提供文案，command 子键指向启动器
      for (const item of root.items) {
        const key = `${root.subKey}\\shell\\${item.id}`
        const itemSteps = [
          ['add', key, '/ve', '/t', 'REG_SZ', '/d', item.label, '/f'],
          ['add', key, '/v', 'MUIVerb', '/t', 'REG_SZ', '/d', item.label, '/f'],
          ['add', key, '/v', 'Icon', '/t', 'REG_SZ', '/d', iconPath(), '/f'],
          ['add', `${key}\\command`, '/ve', '/t', 'REG_SZ', '/d', item.command, '/f']
        ]
        for (const args of itemSteps) {
          const res = reg(args)
          if (res.code !== 0) {
            return { ok: false, reason: 'REG_ERROR', message: `写入子菜单项失败（${item.id}）：${res.out}`, ...plan }
          }
        }
        const verified = verifyCommandValue(`${key}\\command`, item.command)
        if (!verified.ok) {
          return { ok: false, reason: 'REG_ERROR', message: `子菜单项校验失败（${item.id}）：${verified.message}`, ...plan }
        }
      }
    }
  } else {
    // 平铺模式：每个操作注册成一级菜单项，不依赖级联，任何系统都能显示
    for (const root of plan.roots) {
      for (const item of root.items) {
        const key = flatKey(root.shellRoot, item.id)
        const text = `${MENU_LABEL}：${item.label}`
        const steps = [
          ['add', key, '/ve', '/t', 'REG_SZ', '/d', text, '/f'],
          ['add', key, '/v', 'MUIVerb', '/t', 'REG_SZ', '/d', text, '/f'],
          ['add', key, '/v', 'Icon', '/t', 'REG_SZ', '/d', iconPath(), '/f'],
          ['add', `${key}\\command`, '/ve', '/t', 'REG_SZ', '/d', item.command, '/f']
        ]
        for (const args of steps) {
          const res = reg(args)
          if (res.code !== 0) {
            return { ok: false, reason: 'REG_ERROR', message: `写入平铺菜单项失败（${item.id}）：${res.out}`, ...plan }
          }
        }
        const verified = verifyCommandValue(`${key}\\command`, item.command)
        if (!verified.ok) {
          return {
            ok: false,
            reason: 'REG_ERROR',
            message: `平铺菜单项校验失败（${item.id}）：${verified.message}`,
            ...plan
          }
        }
      }
    }
  }

  return {
    ok: true,
    ...plan,
    keys: plan.roots.map((root) => root.key),
    removedLegacy,
    style: plan.style,
    commands: commands.written,
    removedCommands: commands.removed
  }
}

/**
 * 卸载：整棵删除两个根键（含子菜单）+ 清理启动器、队列、图标与安装标记。
 * 注意不能整目录删除：config.json（含设置与密码密文）也在这个目录里，必须保留。
 */
function uninstall() {
  if (process.platform !== 'win32') {
    return { ok: false, message: '右键菜单仅支持 Windows' }
  }
  // 当前键 + 所有历史/残留键（幂等：重复卸载结果一致）
  const targets = new Set([MENU_KEY, MENU_KEY_FOLDER, CONFIG_KEY, ...pluginKeys().map((item) => item.key)])
  const results = [...targets].map((key) => ({ key, res: reg(['delete', key, '/f']) }))
  // 平铺项与父键一起清掉，保证切换过模式也不残留
  clearRegistryStructure()
  // 再扫一遍 CommandStore 与删除后仍可能出现的残留
  cleanupLegacyKeys([])
  // 以「删除后再查询」为准：中文 Windows 下 reg.exe 输出是 OEM 编码，
  // 直接匹配「找不到」不可靠，第二次卸载会误报失败
  const failed = results.filter((item) => item.res.code !== 0 && reg(['query', item.key]).code === 0)
  for (const file of [launcherPath(), iconPath(), metaPath()]) {
    try {
      fs.rmSync(file, { force: true })
    } catch {
      // 文件被占用时忽略，注册表项已经移除，不影响后续重新安装
    }
  }
  try {
    fs.rmSync(queueDir(), { recursive: true, force: true })
  } catch {
    // 队列目录清理失败不影响卸载结果
  }
  if (!failed.length) return { ok: true, message: '已移除资源管理器右键菜单（文件与文件夹），设置与密码保留' }
  return { ok: false, message: `移除注册表项失败（退出码 ${failed[0].res.code}）：${failed[0].res.out}` }
}

/** 读取队列文件（兼容 UTF-16LE / UTF-8），返回 { path, mode } */
function readQueueEntry(file) {
  try {
    const buf = fs.readFileSync(file)
    let text
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      text = buf.subarray(2).toString('utf16le')
    } else if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb) {
      text = buf.subarray(3).toString('utf8')
    } else {
      text = buf.toString('utf8')
    }
    const data = JSON.parse(text.replace(/^\uFEFF/, '').trim())
    if (typeof data.path !== 'string' || !data.path) return null
    // 模式只接受白名单，避免队列文件被写入任意内容
    const mode = ITEMS[data.mode] ? data.mode : ''
    return { path: data.path, mode }
  } catch {
    return null
  }
}

/**
 * 取出队列中的待处理项（取出即删除）
 * - 去重（路径 + 模式，Windows 路径大小写不敏感）
 * - 丢弃超过 10 分钟的残留文件与已不存在的路径
 * - 按入队时间正序返回
 */
function popQueue() {
  const dir = queueDir()
  let names = []
  try {
    if (!fs.existsSync(dir)) return []
    names = fs.readdirSync(dir)
  } catch {
    return []
  }

  const items = []
  const seen = new Set()
  const now = Date.now()

  for (const name of names) {
    const full = path.join(dir, name)
    let stat
    try {
      stat = fs.statSync(full)
    } catch {
      continue
    }
    if (!stat.isFile()) continue

    if (now - stat.mtimeMs < QUEUE_STALE_MS) {
      const entry = readQueueEntry(full)
      if (entry && fs.existsSync(entry.path)) {
        const normalized = process.platform === 'win32' ? entry.path.toLowerCase() : entry.path
        const key = `${normalized}\u0000${entry.mode}`
        if (!seen.has(key)) {
          seen.add(key)
          items.push({ path: entry.path, mode: entry.mode, time: stat.mtimeMs })
        }
      }
    }
    try {
      fs.unlinkSync(full)
    } catch {
      // 删除失败下次再处理
    }
  }

  items.sort((a, b) => a.time - b.time)
  // 回执：确认插件确实消费到了队列，便于对照 launch.log 排查链路
  if (names.length) {
    appendLog(
      `CONSUMED n=${items.length} files=${names.length} names=${names.slice(0, 5).join(',')}`
    )
  }
  // 记录「右键菜单真的用过」的时间：级联模式从未消费过时，设置页提示切平铺
  if (items.length) {
    try {
      updateSettings({ lastMenuConsumedAt: Date.now() })
    } catch {
      // 记录失败不影响任务执行
    }
  }
  return items.map((item) => ({ path: item.path, mode: item.mode }))
}

/** 追写启动器日志（ASCII 文本，便于与 VBS/PS 日志对照） */
function appendLog(text) {
  try {
    const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${text}\r\n`
    fs.appendFileSync(logPath(), line, 'utf8')
  } catch {
    // 日志失败不影响主流程
  }
}

/**
 * 导出当前菜单结构（父键 + Sub 子树 + 平铺键 + 配置键），用于定位「父项可见但不展开」。
 * 返回纯文本，界面直接展示/复制即可，不写文件。
 */
function exportStructure() {
  const lines = [`当前模式：${menuStyle()}`, `启动器：${launcherPath()}`, '']
  const dump = (label, key) => {
    lines.push(`==== ${label}：${key} ====`)
    const res = reg(['query', key, '/s'])
    lines.push(res.code === 0 ? res.out.replace(/\r/g, '') : '（键不存在）')
    lines.push('')
  }
  dump('配置键', CONFIG_KEY)
  dump('文件菜单父键（含 Sub 子树）', MENU_KEY)
  dump('文件夹菜单父键（含 Sub 子树）', MENU_KEY_FOLDER)
  for (const shellRoot of SHELL_ROOTS) {
    for (const itemId of Object.keys(ITEMS)) {
      dump(`平铺项：${itemId}`, flatKey(shellRoot, itemId))
    }
  }
  lines.push(`CommandStore 中本插件残留命令：${shellChildren(COMMAND_STORE).filter((n) => n.startsWith('ZD_')).join(', ') || '（无）'}`)
  return lines.join('\r\n')
}

/**
 * 重启资源管理器（异步、不阻塞界面）。
 * detached 后台执行 + 5 秒超时保护：只负责「发起」，不等待 taskkill/explorer 结束。
 */
function restartExplorer() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, message: '仅 Windows 支持' })
      return
    }
    let settled = false
    const done = (payload) => {
      if (settled) return
      settled = true
      resolve(payload)
    }
    const timer = setTimeout(() => done({ ok: true, message: '已发起重启（超时未完成，桌面可能仍在恢复）' }), 5000)
    try {
      const killer = spawn('taskkill.exe', ['/f', '/im', 'explorer.exe'], { detached: true, stdio: 'ignore', windowsHide: true })
      killer.on('error', (err) => done({ ok: false, message: `重启失败：${err.message}` }))
      killer.unref()
      setTimeout(() => {
        try {
          const explorer = spawn('explorer.exe', [], { detached: true, stdio: 'ignore', windowsHide: true })
          explorer.on('error', (err) => done({ ok: false, message: `拉起资源管理器失败：${err.message}` }))
          explorer.unref()
          done({ ok: true, message: '已发起重启资源管理器，重新打开右键菜单即可看到最新结构' })
        } catch (err) {
          done({ ok: false, message: `拉起资源管理器失败：${err.message}` })
        }
      }, 800)
    } catch (err) {
      done({ ok: false, message: `重启失败：${err.message}` })
    }
    timer.unref?.()
  })
}

/**
 * 测试启动器：用临时示例文件执行同一份启动器（默认只走 --selftest 写日志，不唤起 ZTools）。
 * 返回启动器类型、日志尾部、队列目录内容，便于定位「点了没反应」。
 */
function testLauncher(options = {}) {
  if (process.platform !== 'win32') return { ok: false, message: '仅 Windows 支持' }
  const kind = activeLauncherKind()
  let sample = ''
  try {
    sample = path.join(baseDir(), 'launcher-selftest.tmp')
    fs.writeFileSync(sample, 'selftest', 'utf8')
  } catch {
    sample = ''
  }
  const run = (args) =>
    kind === 'ps1'
      ? spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psLauncherPath(), ...args], {
          windowsHide: true,
          timeout: 15000,
          encoding: 'utf8'
        })
      : spawnSync('wscript.exe', ['//nologo', launcherPath(), ...args], { windowsHide: true, timeout: 8000, encoding: 'utf8' })
  const args = options.wake && sample ? [sample] : ['--selftest']
  const res = run(args)
  if (sample) {
    try {
      fs.unlinkSync(sample)
    } catch {
      // 清理失败不影响结果
    }
  }
  let queueFiles = []
  try {
    queueFiles = fs.readdirSync(queueDir()).slice(0, 10)
  } catch {
    queueFiles = []
  }
  const tail = readLogTail(25)
  const ok = res.status === 0 && (tail.includes('SELFTEST') || tail.includes('START'))
  return {
    ok,
    launcher: kind === 'ps1' ? psLauncherPath() : launcherPath(),
    kind,
    code: res.status,
    args,
    log: tail,
    queueFiles,
    message: ok
      ? `启动器可执行（${kind === 'ps1' ? 'PowerShell' : 'VBS'}），日志与队列见下方`
      : `启动器未产生日志（退出码 ${res.status}），可能被安全软件拦截；可尝试重启资源管理器或改用平铺模式`
  }
}

module.exports = {
  getStatus,
  install,
  uninstall,
  popQueue,
  exportStructure,
  restartExplorer,
  testLauncher,
  readLogTail,
  appendLog,
  MENU_KEY,
  MENU_ITEMS: Object.keys(ITEMS),
  ITEMS
}
