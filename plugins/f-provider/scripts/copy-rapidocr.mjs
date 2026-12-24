// Post-build: stage the RapidOCR engine assets and produce per-part
// distributable zips for the GitHub Release:
//   dist/rapidocr/
//     onnxruntime-node/   <- 当前平台 onnxruntime-node（仅保留当前平台二进制）
//     models/             <- fetch-rapidocr-models.cjs 拉取的 det/rec/cls + dict
//   dist/rapidocr-ort-{win,mac}.zip   <- 顶层 onnxruntime-node/
//   dist/rapidocr-models.zip          <- 顶层 models/
//
// 与 LaTeX 引擎的去重布局一致：models 跨平台一致只打一份（release.yml 仅在
// win job 上传），ORT 二进制按平台各打一个小 zip。插件端安装时组装为
// <userData>/f-provider/rapidocr/{onnxruntime-node, models}。
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const distDir = join(root, 'dist')
const staging = join(distDir, 'rapidocr')
const isMac = process.platform === 'darwin'
const ortZipName = isMac ? 'rapidocr-ort-mac.zip' : 'rapidocr-ort-win.zip'
const modelsZipName = 'rapidocr-models.zip'

if (!existsSync(distDir)) {
  console.warn('[copy-rapidocr] dist/ not found, skipping')
  process.exit(0)
}

mkdirSync(staging, { recursive: true })

// 1) 复制 onnxruntime-node（当前平台）
const ortSrc = join(root, 'node_modules', 'onnxruntime-node')
const ortDst = join(staging, 'onnxruntime-node')
if (!existsSync(ortSrc)) {
  console.warn('[copy-rapidocr] WARNING: node_modules/onnxruntime-node not found.')
  console.warn('             Run `npm install` first.')
} else {
  if (existsSync(ortDst)) rmSync(ortDst, { recursive: true, force: true })
  // 只保留运行时真正需要的部分：dist/lib/script/package.json + 当前平台二进制。
  // npm 包内含 darwin/linux/win32 三套二进制（解压后约 260MB），运行时只会
  // require bin/napi-v6/<platform>/<arch>，其余平台删除可显著缩小发布包。
  for (const entry of ['dist', 'lib', 'script', 'package.json']) {
    const src = join(ortSrc, entry)
    if (existsSync(src)) cpSync(src, join(ortDst, entry), { recursive: true, force: true })
  }
  const platformBin = join(ortSrc, 'bin', 'napi-v6', process.platform, process.arch)
  if (!existsSync(platformBin)) {
    console.error(`[copy-rapidocr] ERROR: onnxruntime-node binary not found: ${platformBin}`)
    process.exit(1)
  }
  cpSync(platformBin, join(ortDst, 'bin', 'napi-v6', process.platform, process.arch), {
    recursive: true,
    force: true
  })
  console.log(`[copy-rapidocr] onnxruntime-node copied (${process.platform}/${process.arch}) to dist/rapidocr/onnxruntime-node`)

  // 连带复制 onnxruntime-common：onnxruntime-node 运行时 require 它
  const commonSrc = join(root, 'node_modules', 'onnxruntime-common')
  const commonDst = join(ortDst, 'node_modules', 'onnxruntime-common')
  if (!existsSync(commonSrc)) {
    console.warn('[copy-rapidocr] WARNING: node_modules/onnxruntime-common not found.')
    console.warn('             onnxruntime-node 运行时 require 它，缺失会导致识别报错。')
  } else {
    mkdirSync(join(ortDst, 'node_modules'), { recursive: true })
    cpSync(commonSrc, commonDst, { recursive: true, force: true })
    console.log('[copy-rapidocr] onnxruntime-common copied to dist/rapidocr/onnxruntime-node/node_modules/')
  }
}

// 2) 校验 models/（由 fetch-rapidocr-models.cjs 拉取到 dist/rapidocr/models/）
const modelsDir = join(staging, 'models')
const required = ['det.onnx', 'rec.onnx', 'cls.onnx', 'dict.txt']
let modelsReady = true
for (const f of required) {
  if (!existsSync(join(modelsDir, f))) {
    console.warn(`[copy-rapidocr] WARNING: models/${f} not found.`)
    console.warn('             Run `npm run fetch:rapidocr` first.')
    modelsReady = false
  }
}
if (modelsReady) console.log('[copy-rapidocr] RapidOCR models present')

const ortReady = existsSync(join(ortDst, 'package.json'))
const commonReady = existsSync(join(ortDst, 'node_modules', 'onnxruntime-common', 'package.json'))
if (!ortReady || !commonReady || !modelsReady) {
  if (!ortReady) console.warn('[copy-rapidocr] WARNING: onnxruntime-node/package.json not found.')
  if (!commonReady) console.warn('[copy-rapidocr] WARNING: onnxruntime-node/node_modules/onnxruntime-common/package.json not found.')
  // CI 发布链路上 zip 缺失会被 softprops 静默跳过、release 资产不全且步骤仍显示
  // 成功，这里必须硬失败让 workflow 变红。
  console.error('[copy-rapidocr] ERROR: rapidocr assets incomplete, aborting zip packaging.')
  process.exit(1)
}

// 3) 打包单个目录为 zip（保留顶层目录名）
function zipDir(parentDir, baseName, zipPath, label) {
  if (existsSync(zipPath)) rmSync(zipPath, { force: true })
  let r
  if (isMac) {
    r = spawnSync('zip', ['-r', '-q', '-y', zipPath, baseName], {
      cwd: parentDir,
      encoding: 'utf8',
      shell: false
    })
  } else {
    // Windows 必须用 System32 bsdtar：Compress-Archive 写反斜杠条目，
    // PATH 上的 GNU tar 不支持 -a 按 zip 打包（详见 copy-latex.mjs）。
    const winTar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    r = spawnSync(winTar, ['-a', '-c', '-f', zipPath, baseName], {
      cwd: parentDir,
      encoding: 'utf8',
      shell: false
    })
  }
  if (r.status !== 0 || !existsSync(zipPath)) {
    console.warn(`[copy-rapidocr] WARNING: 生成 ${label} 失败。`)
    if (r.stderr) console.warn('             ' + r.stderr.toString().trim())
    if (r.stdout) console.warn('             ' + r.stdout.toString().trim())
    return false
  }
  const sizeMB = (statSync(zipPath).size / 1024 / 1024).toFixed(1)
  console.log(`[copy-rapidocr] ${label} generated (${sizeMB} MB)`)
  return true
}

// 4) 产出分发 zip：平台 ORT + 共享 models
zipDir(staging, 'onnxruntime-node', join(distDir, ortZipName), ortZipName)
zipDir(staging, 'models', join(distDir, modelsZipName), modelsZipName)
