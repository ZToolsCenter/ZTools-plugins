/**
 * 构建期获取原生 7-Zip 引擎（7z.exe + 7z.dll），让「新装即最新」。
 *
 * 流程：
 *   1. 解析官方最新稳定版：优先 GitHub Releases API（ip7z/7zip），失败再解析 7-zip.org 下载页；
 *   2. 官方 SHA-256：取 GitHub Release 资产摘要（digest: sha256:…），拿不到就拒绝（绝不使用未校验文件）；
 *   3. 下载 x64 / x86 安装包到 node_modules/.cache/native-7z，校验通过后落盘；
 *   4. 用随插件的 7z-wasm 解开安装包，抽取 7z.exe / 7z.dll / 许可文本到 vendor/native-7z/{x64,x86}；
 *   5. 写入 vendor/native-7z/version.json（运行时优先读它显示版本）并同步 engines/manifest.json。
 *
 * 用法：
 *   node scripts/fetch-native-7z.mjs                # 构建用：有网时自动取最新，已是最新则跳过下载
 *   node scripts/fetch-native-7z.mjs --force        # 忽略缓存强制重新下载
 *   node scripts/fetch-native-7z.mjs --use-cached   # 离线：只用上次校验通过的缓存，不联网
 *
 * 设计约束：
 *   - 任何文件只有在 SHA-256 与官方值一致时才会被解包使用；
 *   - 网络不可用时构建直接失败并给出中文提示，绝不静默沿用未校验文件；
 *   - 运行时仍是「%LOCALAPPDATA% 更新目录优先，其次随包 vendor」，所以新装即最新。
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const vendorRoot = join(projectRoot, 'src-ztools', 'preload', 'vendor')
const targetRoot = join(vendorRoot, 'native-7z')
const manifestFile = join(projectRoot, 'src-ztools', 'preload', 'engines', 'manifest.json')
const cacheRoot = join(projectRoot, 'node_modules', '.cache', 'native-7z')
const cacheMeta = join(cacheRoot, 'latest.json')

const OFFICIAL_PAGE = 'https://www.7-zip.org/download.html'
const RELEASE_API = 'https://api.github.com/repos/ip7z/7zip/releases/latest'
const force = process.argv.includes('--force')
const useCached = process.argv.includes('--use-cached')

const log = (message) => console.log(`[native-7z] ${message}`)

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

/** 带重试的 HTTPS 请求（GitHub 偶发 DNS 抖动） */
async function request(url, options = {}, attempt = 0) {
  try {
    const response = await fetch(url, { redirect: 'follow', ...options })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return Buffer.from(await response.arrayBuffer())
  } catch (err) {
    if (attempt < 2 && !useCached) {
      await new Promise((done) => setTimeout(done, 800))
      return request(url, options, attempt + 1)
    }
    throw err
  }
}

/** 官方最新版本 + 各架构资产哈希（GitHub Releases；失败时退回官网下载页解析版本号） */
async function resolveOfficial() {
  try {
    const raw = await request(RELEASE_API, {
      headers: { 'User-Agent': 'convenient-decompression-build', Accept: 'application/vnd.github+json' }
    })
    const release = JSON.parse(raw.toString('utf8'))
    const version = String(release.tag_name || '').trim()
    if (!/^\d+(\.\d+)+$/.test(version)) throw new Error(`版本号异常：${version}`)
    const compact = version.replace(/\./g, '')
    const pick = (name) => {
      const asset = (release.assets || []).find((item) => item.name === name)
      const digest = String((asset && asset.digest) || '')
      const matched = /^sha256:([0-9a-f]{64})$/i.exec(digest)
      return matched ? matched[1].toLowerCase() : ''
    }
    const targets = [
      { dir: 'x64', file: `7z${compact}-x64.exe`, arch: 'x64' },
      { dir: 'x86', file: `7z${compact}.exe`, arch: 'x86' }
    ].map((target) => ({ ...target, url: `https://www.7-zip.org/a/${target.file}`, sha256: pick(target.file) }))
    return { version, releasedAt: String(release.published_at || '').slice(0, 10), source: 'github-release', targets }
  } catch (err) {
    log(`GitHub Release 查询失败（${err.message}），尝试解析官网下载页版本号`)
    const html = (await request(OFFICIAL_PAGE)).toString('utf8')
    const versions = [...html.matchAll(/7z(\d{4})(?:-x64)?\.exe/g)].map((item) => item[1])
    if (!versions.length) throw new Error('无法从官网下载页解析版本号')
    const compact = versions.sort()[versions.length - 1]
    const version = `${compact.slice(0, 2)}.${compact.slice(2)}`
    // 只有版本号没有官方哈希：不允许继续，避免使用未校验文件
    throw new Error(
      `已解析到官方版本 ${version}，但取不到官方 SHA-256（GitHub API 不可用）。` +
        '请检查网络后重试，或使用 --use-cached 沿用上次校验通过的缓存'
    )
  }
}

/** 用 7z-wasm 解开安装包，返回 { 文件名: Buffer } */
async function unpackInstaller(buffer) {
  const factory = require(join(vendorRoot, '7z-wasm', '7zz.umd.js'))
  const wasmBinary = readFileSync(join(vendorRoot, '7z-wasm', '7zz.wasm'))
  const mod = await factory({ wasmBinary, print: () => {}, printErr: () => {}, stdin: () => null })
  mod.FS.writeFile('/installer.exe', buffer)
  mod.FS.mkdir('/out')
  try {
    mod.callMain(['x', '/installer.exe', '-o/out', '-y'])
  } catch (err) {
    const code = typeof err === 'number' ? err : err && err.status
    if (code !== 0 && code !== 1) throw new Error(`解包安装包失败（退出码 ${code}）`)
  }
  const files = {}
  for (const name of mod.FS.readdir('/out')) {
    const stat = mod.FS.stat(`/out/${name}`)
    if (mod.FS.isFile(stat.mode)) files[name] = Buffer.from(mod.FS.readFile(`/out/${name}`))
  }
  return files
}

function vendorVersion() {
  try {
    return readJson(join(targetRoot, 'version.json'))
  } catch {
    return null
  }
}

function assetsReady(version) {
  if (!['x64', 'x86'].every((arch) => existsSync(join(targetRoot, arch, '7z.exe')) && existsSync(join(targetRoot, arch, '7z.dll')))) {
    return false
  }
  const info = vendorVersion()
  return Boolean(info && info.version === version)
}

/** 缓存命中：上次已下载并通过官方哈希校验的安装包 */
function cachedInstaller(target, expectedHash) {
  const file = join(cacheRoot, target.file)
  if (!existsSync(file)) return null
  const buffer = readFileSync(file)
  if (expectedHash && sha256(buffer) !== expectedHash) return null
  return buffer
}

/** 写入运行时读取的 version.json（新装用户看到的即构建时的官方最新版） */
function writeVersionJson(version, releasedAt, hashes) {
  writeFileSync(
    join(targetRoot, 'version.json'),
    JSON.stringify({ version, installedAt: Date.now(), source: OFFICIAL_PAGE, bundled: true, sha256: hashes, releasedAt }, null, 2)
  )
}

/** 同步清单：登记最新版本与哈希，运行时更新检测只负责「以后」的新版本 */
function updateManifest(version, releasedAt, targets, hashes) {
  try {
    const manifest = readJson(manifestFile)
    const resolveFile = (dir) => (targets || []).find((item) => item.dir === dir) || {}
    const entry = {
      version,
      releasedAt: releasedAt || '',
      notes: `7-Zip ${version}（构建期由官方 Release 摘要校验后随包发布）`,
      sourceUrl: OFFICIAL_PAGE,
      files: {
        x64: { url: resolveFile('x64').url || `https://www.7-zip.org/a/7z${version.replace(/\./g, '')}-x64.exe`, sha256: hashes.x64 || '', kind: 'installer' },
        x86: { url: resolveFile('x86').url || `https://www.7-zip.org/a/7z${version.replace(/\./g, '')}.exe`, sha256: hashes.x86 || '', kind: 'installer' }
      }
    }
    const rest = (manifest.releases || []).filter((item) => String(item.version) !== version)
    manifest.latest = version
    manifest.releases = [entry, ...rest].slice(0, 6)
    writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)
    log(`已更新 engines/manifest.json：latest=${version}`)
  } catch (err) {
    log(`更新 manifest.json 失败（不影响引擎落盘）：${err.message}`)
  }
}

/** 校验并写入 vendor/native-7z */
async function install(targets, version, releasedAt) {
  const hashes = {}
  for (const target of targets) {
    const dir = join(targetRoot, target.dir)
    let buffer = null

    if (!force) {
      buffer = cachedInstaller(target, target.sha256)
      if (buffer) log(`${target.dir} 命中缓存（已校验），跳过下载`)
    }
    if (!buffer && useCached) {
      throw new Error(`离线模式下缺少可用缓存：${target.file}。请先联网执行一次 node scripts/fetch-native-7z.mjs`)
    }
    if (!buffer) {
      log(`下载 ${target.url}`)
      buffer = await request(target.url)
      writeFileSync(join(cacheRoot, target.file), buffer)
    }

    const actual = sha256(buffer)
    if (!target.sha256) {
      throw new Error(`${target.file} 没有可用的官方 SHA-256，拒绝使用未校验文件`)
    }
    if (actual !== target.sha256) {
      throw new Error(`${target.file} SHA-256 不一致（官方 ${target.sha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…），已中止`)
    }
    const files = await unpackInstaller(buffer)
    for (const required of ['7z.exe', '7z.dll']) {
      if (!files[required]) throw new Error(`${target.file} 中没有 ${required}`)
    }
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '7z.exe'), files['7z.exe'])
    writeFileSync(join(dir, '7z.dll'), files['7z.dll'])
    // 许可文本统一取 WASM 引擎里的官方文本，保证分发合规
    for (const name of ['License.txt', 'unRarLicense.txt']) {
      const source = join(vendorRoot, '7z-wasm', name)
      if (existsSync(source)) copyFileSync(source, join(dir, name))
    }
    hashes[target.dir] = actual
    log(`${target.dir} 已就绪（7-Zip ${version}，SHA-256 ${actual.slice(0, 12)}…）`)
  }

  writeVersionJson(version, releasedAt, hashes)
  updateManifest(version, releasedAt, targets, hashes)
}

/** 冒烟：能跑出版本号才算可用；x86 在部分环境跑不起来只告警 */
function smokeTest() {
  for (const arch of ['x64', 'x86']) {
    const exe = join(targetRoot, arch, '7z.exe')
    if (!existsSync(exe)) continue
    try {
      const out = execFileSync(exe, ['i'], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
      const matched = /7-Zip\s+([\d.]+)/.exec(out)
      log(`${arch} 自检通过：7-Zip ${matched ? matched[1] : '未知版本'}`)
    } catch (err) {
      log(`${arch} 自检未通过（该架构可能无法在当前机器运行）：${err.message}`)
    }
  }
}

async function main() {
  mkdirSync(cacheRoot, { recursive: true })

  if (useCached) {
    if (!existsSync(cacheMeta)) {
      throw new Error('离线模式下没有缓存记录（node_modules/.cache/native-7z/latest.json），请先联网构建一次')
    }
    const meta = readJson(cacheMeta)
    if (assetsReady(meta.version) && !force) {
      log(`离线模式：vendor 已是 ${meta.version}，跳过`)
      return
    }
    log(`离线模式：使用缓存安装 ${meta.version}`)
    await install(meta.targets, meta.version, meta.releasedAt)
    smokeTest()
    return
  }

  const official = await resolveOfficial()
  log(`官方最新稳定版：${official.version}`)

  if (!force && assetsReady(official.version)) {
    log(`vendor 已是 ${official.version}，跳过下载`)
    // 只补写 version.json 与清单，避免手工替换过 vendor 后清单落后
    const recorded = (vendorVersion() || {}).sha256 || {}
    const hashes = {}
    for (const target of official.targets) hashes[target.dir] = recorded[target.dir] || target.sha256
    if (hashes.x64 && hashes.x86) {
      writeVersionJson(official.version, official.releasedAt, hashes)
      updateManifest(official.version, official.releasedAt, official.targets, hashes)
    } else {
      log('取不到完整官方哈希，保留现有 version.json 与清单')
    }
    writeFileSync(cacheMeta, JSON.stringify(official, null, 2))
    smokeTest()
    return
  }

  writeFileSync(cacheMeta, JSON.stringify(official, null, 2))
  await install(official.targets, official.version, official.releasedAt)
  smokeTest()
}

main().catch((err) => {
  console.error(`[native-7z] 失败：${err.message}`)
  console.error('[native-7z] 若处于离线环境，可执行 node scripts/fetch-native-7z.mjs --use-cached 沿用上次校验通过的缓存')
  process.exitCode = 1
})
