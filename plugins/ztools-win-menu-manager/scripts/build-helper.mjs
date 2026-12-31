// 编译提权助手 WinMenuHelper.exe（依赖 Windows 自带的 .NET Framework 4.x csc.exe）
// 用法：node scripts/build-helper.mjs
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = path.join(root, 'helper', 'WinMenuHelper.cs')
const outDir = path.join(root, 'src-ztools', 'resources')
const out = path.join(outDir, 'WinMenuHelper.exe')

const candidates = [
  process.env.WIN_FRAMEWORK_CSC,
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'
].filter(Boolean)

const csc = candidates.find((p) => existsSync(p))
if (!csc) {
  console.error('未找到 csc.exe（.NET Framework 4.x），无法编译 WinMenuHelper.exe')
  process.exit(1)
}

mkdirSync(outDir, { recursive: true })

// csc 用 / 开头的参数会被部分 shell 改写，这里用 spawnSync 直接传参，改为 - 前缀更稳妥
function compile(outFile) {
  const args = [
    '-nologo',
    '-target:winexe',
    '-optimize+',
    '-r:System.Web.Extensions.dll',
    `-out:${outFile}`,
    src
  ]
  return spawnSync(csc, args, { stdio: 'inherit' })
}

const res = compile(out)
if (res.status !== 0) {
  // 助手正在运行（例如 ZTools 里插件会话仍存活）时，exe 会被 Windows 锁定无法覆盖。
  // 退而把新版本编译成 WinMenuHelper.new*.exe：preload 会优先选用最新 mtime 的助手文件。
  let altOut = path.join(outDir, 'WinMenuHelper.new.exe')
  let fallback = compile(altOut)
  if (fallback.status !== 0) {
    altOut = path.join(outDir, `WinMenuHelper.new-${Date.now()}.exe`)
    fallback = compile(altOut)
  }
  if (fallback.status === 0) {
    // 清理更早的临时新版本
    try {
      const keep = path.basename(altOut)
      for (const f of readdirSync(outDir)) {
        if (f !== keep && /^WinMenuHelper\.new(?:-\d+)?\.exe$/i.test(f)) unlinkSync(path.join(outDir, f))
      }
    } catch {}
    console.warn(
      `WinMenuHelper.exe 正在被运行中的会话占用，已生成 resources/${path.basename(altOut)}；插件下次加载会自动使用新版本（旧会话退出后可重新构建覆盖主文件）。`
    )
    process.exit(0)
  }
  console.error(`编译失败，退出码 ${res.status}`)
  process.exit(res.status ?? 1)
}

// 主文件更新成功：清理之前因占用而生成的临时新版本
try {
  for (const f of readdirSync(outDir)) {
    if (/^WinMenuHelper\.new(?:-\d+)?\.exe$/i.test(f)) unlinkSync(path.join(outDir, f))
  }
} catch {}

console.log(`已生成 ${path.relative(root, out)}`)
